import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InsightConfidence,
  PlaceFact,
  ProviderAttribution,
  RouteFact,
  RouteOptimizationFact,
} from '@huaixu/shared';
import { ProviderCacheService } from '../provider-cache.service';
import { fetchJsonWithTimeout } from './fetch-timeout';
import { PlaceRequest, ProviderResult, roadMode, RouteEndpoint, RouteProviderResult, RouteRequest } from './types';

const MAX_ADJACENT_PAIRS = 20;
const MAX_CONCURRENCY = 2;
const REQUEST_TIMEOUT_MS = 1_500;
const QPS_LIMIT_STATUS = 120;
const QPS_RETRY_DELAYS_MS = [280, 560, 900, 1_300];
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('tencent_map_aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('tencent_map_aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
const MIN_OPTIMIZATION_IMPROVEMENT_RATIO = 0.15;
const MIN_OPTIMIZATION_DISTANCE_METERS = 1_000;
const MIN_OPTIMIZATION_SAVINGS_MINUTES = 15;
const MAX_WAYPOINTS = 16;

type Point = [number, number];
type DirectionMode = Exclude<RouteRequest['mode'], 'mixed' | undefined> | 'transit';

function requestedMode({ mode, transportPreference }: RouteRequest): DirectionMode | 'mixed' {
  return transportPreference === 'public' ? 'transit' : roadMode(transportPreference, mode);
}

interface TencentRoute {
  duration?: number;
  distance?: number;
  waypoint_order?: number[];
  polyline?: number[];
  steps?: Array<{ mode?: string; polyline?: number[]; lines?: Array<{ polyline?: number[] }> }>;
}

interface TencentDirectionResponse {
  status?: number;
  result?: {
    waypoint_order?: number[];
    routes?: TencentRoute[];
  };
}

function firstDirection(payload: TencentDirectionResponse) {
  if (payload.status !== 0) throw new Error('tencent_map_invalid_response');
  for (const route of payload.result?.routes ?? []) {
    const { duration, distance, waypoint_order } = route;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) continue;
    if (distance !== undefined && (!Number.isFinite(distance) || distance < 0)) continue;
    if (duration === 0 && distance === undefined) continue;
    // Direction reports minutes and metres. Only a nonzero leg needs a one-minute floor.
    return {
      route,
      durationMinutes: Math.max((distance ?? 0) > 0 ? 1 : 0, Math.round(duration)),
      distanceMeters: distance,
      order: waypoint_order ?? payload.result?.waypoint_order,
    };
  }
  throw new Error('tencent_map_invalid_response');
}

interface TencentGeocoderResponse {
  status?: number;
  result?: {
    title?: string;
    address?: string;
    reliability?: number;
    location?: { lat?: number; lng?: number };
    address_components?: {
      province?: string;
      city?: string;
      district?: string;
      street?: string;
      street_number?: string;
    };
  };
}

interface TencentSuggestionResponse {
  status?: number;
  data?: Array<{
    title?: string;
    city?: string;
    district?: string;
    address?: string;
    location?: { lat?: number; lng?: number };
  }>;
}

interface GeocodeCacheValue {
  latitude: number;
  longitude: number;
  normalizedAddress: string;
  confidence: InsightConfidence;
}

interface ResolvedEndpoint extends GeocodeCacheValue {
  place?: PlaceFact;
}

interface Coordinate {
  latitude: number;
  longitude: number;
}

interface OptimizationPoint extends Coordinate {
  nodeId: string;
  sequenceIndex: number;
}

export const TENCENT_MAP_ATTRIBUTION: ProviderAttribution = {
  provider: 'tencent_map',
  displayName: '腾讯位置服务',
  url: 'https://lbs.qq.com/',
};

function validCoordinate(latitude: number | null | undefined, longitude: number | null | undefined): latitude is number {
  return typeof latitude === 'number'
    && Number.isFinite(latitude)
    && latitude >= -90
    && latitude <= 90
    && typeof longitude === 'number'
    && Number.isFinite(longitude)
    && longitude >= -180
    && longitude <= 180;
}

export function decodeTencentPolyline(coors: number[]): Point[] {
  if (!Array.isArray(coors) || coors.length % 2 !== 0) return [];
  const points: Point[] = [];
  let lat = 0;
  let lng = 0;
  for (let i = 0; i < coors.length; i += 2) {
    if (!Number.isFinite(coors[i]) || !Number.isFinite(coors[i + 1])) return [];
    lat = i === 0 ? coors[i] : lat + coors[i] / 1_000_000;
    lng = i === 0 ? coors[i + 1] : lng + coors[i + 1] / 1_000_000;
    // A corrupt delta makes all subsequent positions unreliable.
    if (!validCoordinate(lat, lng)) return [];
    points.push([lat, lng]);
  }
  return points;
}

export function simplifyPolyline(points: Point[], maxPoints = 80): Point[] {
  const path: Point[] = [];
  for (const [latitude, longitude] of points) {
    if (!validCoordinate(latitude, longitude)) continue;
    const lat = Math.round(latitude * 100_000) / 100_000;
    const lng = Math.round(longitude * 100_000) / 100_000;
    const last = path[path.length - 1];
    if (!last || last[0] !== lat || last[1] !== lng) path.push([lat, lng]);
  }
  const limit = Math.max(2, Math.floor(maxPoints));
  if (path.length <= limit) return path;

  // Best-first Douglas-Peucker: adapt the tolerance to the largest remaining
  // segment error. Split at most limit - 2 times, including on long zigzags.
  const scale = Math.cos(path[0][0] * Math.PI / 180);
  const segments: Array<{ start: number; end: number; split: number; error: number }> = [];
  function addSegment(start: number, end: number) {
    const [lat, lng] = path[start];
    const dx = (path[end][1] - lng) * scale;
    const dy = path[end][0] - lat;
    const lengthSquared = dx * dx + dy * dy;
    let error = 0;
    let split = start;
    for (let i = start + 1; i < end; i++) {
      const x = (path[i][1] - lng) * scale;
      const y = path[i][0] - lat;
      const t = lengthSquared ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared)) : 0;
      const squared = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (squared > error) {
        error = squared;
        split = i;
      }
    }
    if (error > 0) segments.push({ start, end, split, error });
  }
  const kept = [0, path.length - 1];
  addSegment(0, path.length - 1);
  while (kept.length < limit && segments.length) {
    const index = segments.reduce((best, s, i) => s.error > segments[best].error ? i : best, 0);
    const [{ start, end, split }] = segments.splice(index, 1);
    kept.push(split);
    addSegment(start, split);
    addSegment(split, end);
  }
  return kept.sort((a, b) => a - b).map(index => path[index]);
}

function routePolyline(route: TencentRoute, mode: DirectionMode): Point[] {
  const points = mode === 'transit' && Array.isArray(route.steps)
    ? route.steps.flatMap(step => {
      const line = step?.lines?.[0]?.polyline;
      return decodeTencentPolyline((step?.mode === 'TRANSIT' ? line : step?.polyline ?? line) ?? []);
    })
    : decodeTencentPolyline(route.polyline ?? []);
  return simplifyPolyline(points);
}

function distanceMeters(a: Coordinate, b: Coordinate): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitude = radians(b.latitude - a.latitude);
  const longitude = radians(b.longitude - a.longitude);
  const value = Math.sin(latitude / 2) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitude / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(Math.max(0, 1 - value)));
}

function routeLength(points: OptimizationPoint[]): number {
  return points.slice(1).reduce((sum, point, index) => sum + distanceMeters(points[index], point), 0);
}

function nearestNeighbour(points: OptimizationPoint[]): OptimizationPoint[] {
  const ordered = [points[0]];
  const remaining = points.slice(1);
  while (remaining.length > 0) {
    const current = ordered[ordered.length - 1];
    remaining.sort((a, b) => distanceMeters(current, a) - distanceMeters(current, b) || a.sequenceIndex - b.sequenceIndex);
    ordered.push(remaining.shift()!);
  }
  return ordered;
}

function confidenceForReliability(reliability: number | undefined): InsightConfidence {
  if (typeof reliability !== 'number') return 'medium';
  if (reliability >= 7) return 'high';
  if (reliability >= 5) return 'medium';
  return 'low';
}

function normalizedAddress(payload: TencentGeocoderResponse, fallback: string): string {
  const result = payload.result;
  const direct = result?.title?.trim() || result?.address?.trim();
  if (direct) return direct;
  const parts = result?.address_components;
  const joined = [parts?.province, parts?.city, parts?.district, parts?.street, parts?.street_number]
    .filter((value): value is string => Boolean(value?.trim()))
    .join('');
  return joined || fallback;
}

function firstSuggestion(payload: TencentSuggestionResponse, query: string): GeocodeCacheValue {
  const hit = payload.data?.[0];
  const latitude = hit?.location?.lat;
  const longitude = hit?.location?.lng;
  if (payload.status !== 0 || !hit || !validCoordinate(latitude, longitude)) {
    throw new Error('tencent_geocoder_invalid_response');
  }
  const title = hit.title?.trim();
  const address = [hit.city?.trim(), hit.district?.trim(), hit.address?.trim() || title];
  return {
    latitude,
    longitude: longitude!,
    normalizedAddress: address.filter(Boolean).join('') || query,
    confidence: title === query ? 'high' : 'medium',
  };
}

@Injectable()
export class TencentMapProvider {
  private readonly geocodeInFlight = new Map<string, Promise<GeocodeCacheValue>>();

  constructor(
    private readonly config: ConfigService,
    private readonly cache: ProviderCacheService,
  ) {}

  async getPlaces(requests: PlaceRequest[], signal?: AbortSignal): Promise<ProviderResult<PlaceFact>> {
    const selected = requests.slice(0, MAX_ADJACENT_PAIRS);
    if (selected.length === 0) {
      return {
        facts: [],
        coverage: { status: 'not_requested', errorCode: 'NO_PLACE_LOOKUPS' },
        attribution: TENCENT_MAP_ATTRIBUTION,
      };
    }
    const key = this.config.get<string>('TENCENT_MAP_KEY')?.trim();
    if (!key) {
      return {
        facts: [],
        coverage: { status: 'not_configured', attribution: TENCENT_MAP_ATTRIBUTION },
        attribution: TENCENT_MAP_ATTRIBUTION,
      };
    }

    const facts: PlaceFact[] = [];
    let failures = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < selected.length) {
        const request = selected[cursor++];
        if (signal?.aborted) {
          failures += 1;
          continue;
        }
        try {
          const endpoint = await this.resolveEndpoint(
            request.nodeId,
            request.endpoint,
            request.region,
            key,
            signal,
          );
          if (endpoint.place) facts.push(endpoint.place);
        } catch {
          failures += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, selected.length) }, worker));
    return {
      facts,
      coverage: {
        status: failures > 0
          ? facts.length > 0 ? 'partial' : signal?.aborted ? 'timeout' : 'unavailable'
          : 'complete',
        checkedAt: new Date().toISOString(),
        attribution: TENCENT_MAP_ATTRIBUTION,
        errorCode: failures > 0 ? 'GEOCODE_LOOKUP_FAILED' : undefined,
      },
      attribution: TENCENT_MAP_ATTRIBUTION,
    };
  }

  async getRoutes(requests: RouteRequest[], signal?: AbortSignal): Promise<RouteProviderResult> {
    const selected = requests.slice(0, MAX_ADJACENT_PAIRS);
    if (selected.length === 0) {
      return {
        facts: [],
        places: [],
        optimizations: [],
        coverage: { status: 'not_requested', errorCode: 'NO_ROUTE_PAIRS' },
        attribution: TENCENT_MAP_ATTRIBUTION,
      };
    }
    const key = this.config.get<string>('TENCENT_MAP_KEY')?.trim() ?? '';
    const facts: RouteFact[] = [];
    const places = new Map<string, PlaceFact>();
    const pointsByGroup = new Map<string, Map<string, OptimizationPoint>>();
    let failures = 0;
    let cacheHits = 0;
    let cursor = 0;
    const addPoint = (request: RouteRequest, endpoint: ResolvedEndpoint, side: 'from' | 'to') => {
      if (endpoint.place) places.set(endpoint.place.nodeId, endpoint.place);
      const group = request.optimizationGroup;
      const sequenceIndex = side === 'from' ? request.fromSequenceIndex : request.toSequenceIndex;
      const nodeId = side === 'from' ? request.fromNodeId : request.toNodeId;
      if (!group || typeof sequenceIndex !== 'number') return;
      const groupPoints = pointsByGroup.get(group) ?? new Map<string, OptimizationPoint>();
      groupPoints.set(nodeId, {
        nodeId,
        sequenceIndex,
        latitude: endpoint.latitude,
        longitude: endpoint.longitude,
      });
      pointsByGroup.set(group, groupPoints);
    };
    const worker = async () => {
      while (cursor < selected.length) {
        const request = selected[cursor++];
        if (!key && (requestedMode(request) !== 'mixed'
          || !validCoordinate(request.from.latitude, request.from.longitude)
          || !validCoordinate(request.to.latitude, request.to.longitude))) continue;
        if (signal?.aborted) {
          failures += 1;
          continue;
        }
        try {
          const from = await this.resolveEndpoint(request.fromNodeId, request.from, request.region, key, signal);
          addPoint(request, from, 'from');
          const to = await this.resolveEndpoint(request.toNodeId, request.to, request.region, key, signal);
          addPoint(request, to, 'to');
          const result = await this.resolveRoute(request, from, to, key, signal);
          if (result.cached) cacheHits += 1;
          facts.push(result.fact);
        } catch {
          failures += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, selected.length) }, worker));

    if (!key) {
      return {
        facts, places: [], optimizations: [],
        coverage: { status: 'not_configured', attribution: TENCENT_MAP_ATTRIBUTION },
        attribution: TENCENT_MAP_ATTRIBUTION,
      };
    }
    const hasEstimates = facts.some(fact => fact.source === 'haversine');
    const status = failures > 0
      ? facts.length > 0 ? 'partial' : signal?.aborted ? 'timeout' : 'unavailable'
      : hasEstimates ? 'partial' : cacheHits === selected.length ? 'cached' : 'complete';
    const optimizations = await this.buildOptimizations(selected, pointsByGroup, facts, key, signal);
    return {
      facts,
      places: [...places.values()],
      optimizations,
      coverage: {
        status,
        checkedAt: new Date().toISOString(),
        attribution: TENCENT_MAP_ATTRIBUTION,
        errorCode: failures > 0 ? 'ROUTE_OR_GEOCODE_LOOKUP_FAILED' : hasEstimates ? 'MIXED_MODE_ESTIMATE' : undefined,
      },
      attribution: TENCENT_MAP_ATTRIBUTION,
    };
  }

  private async resolveEndpoint(
    nodeId: string,
    endpoint: RouteEndpoint,
    region: string | undefined,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<ResolvedEndpoint> {
    if (validCoordinate(endpoint.latitude, endpoint.longitude)) {
      return {
        latitude: endpoint.latitude,
        longitude: endpoint.longitude!,
        normalizedAddress: endpoint.location?.trim() || endpoint.title?.trim() || '',
        confidence: 'high',
      };
    }
    const query = endpoint.location?.trim() || endpoint.title?.trim();
    if (!query) throw new Error('tencent_map_missing_location');
    const resolved = await this.geocode(query, region, apiKey, signal);
    return {
      ...resolved,
      place: {
        nodeId,
        query,
        normalizedAddress: resolved.normalizedAddress,
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        source: 'tencent_map',
        confidence: resolved.confidence,
      },
    };
  }

  private async geocode(
    query: string,
    region: string | undefined,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<GeocodeCacheValue> {
    const normalized = { query: query.trim(), region: region?.trim() || undefined };
    const cacheKey = this.cache.key('tencent_map', 'geocode', normalized);
    try {
      const cached = await this.cache.get<GeocodeCacheValue>(cacheKey);
      if (cached) return cached;
    } catch {
      // Continue with a fresh request when cache storage is unavailable.
    }

    const inFlightKey = `${normalized.region ?? ''}\u0000${normalized.query}`;
    const existing = this.geocodeInFlight.get(inFlightKey);
    if (existing) return existing;
    const task = this.fetchGeocode(normalized.query, normalized.region, apiKey, cacheKey, signal)
      .finally(() => this.geocodeInFlight.delete(inFlightKey));
    this.geocodeInFlight.set(inFlightKey, task);
    return task;
  }

  private async fetchTencent<T extends { status?: number }>(url: string, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const payload = await fetchJsonWithTimeout<T>(url, { method: 'GET' }, REQUEST_TIMEOUT_MS, signal);
      if (payload?.status !== QPS_LIMIT_STATUS || attempt >= QPS_RETRY_DELAYS_MS.length) {
        return payload;
      }
      const jitter = Math.floor(Math.random() * 120);
      await sleepWithSignal(QPS_RETRY_DELAYS_MS[attempt] + jitter, signal);
    }
  }

  private async fetchGeocode(
    query: string,
    region: string | undefined,
    apiKey: string,
    cacheKey: string,
    signal?: AbortSignal,
  ): Promise<GeocodeCacheValue> {
    const regionParam = region ? `&region=${encodeURIComponent(region)}` : '';
    const params = `${encodeURIComponent(query)}${regionParam}&key=${encodeURIComponent(apiKey)}`;
    const url = `https://apis.map.qq.com/ws/geocoder/v1/?address=${params}`;
    const payload = await this.fetchTencent<TencentGeocoderResponse>(url, signal)
      .catch(() => null);
    const latitude = payload?.result?.location?.lat;
    const longitude = payload?.result?.location?.lng;
    let value: GeocodeCacheValue;
    if (payload?.status === 0 && validCoordinate(latitude, longitude)) {
      value = {
        latitude,
        longitude: longitude!,
        normalizedAddress: normalizedAddress(payload, query),
        confidence: confidenceForReliability(payload.result?.reliability),
      };
    } else {
      // Bare POI names can fail address geocoding (348) even when suggestions have an exact match.
      const suggestionUrl = `https://apis.map.qq.com/ws/place/v1/suggestion/?keyword=${params}`;
      const suggestions = await this.fetchTencent<TencentSuggestionResponse>(suggestionUrl, signal);
      value = firstSuggestion(suggestions, query);
    }
    try {
      await this.cache.put({
        provider: 'tencent_map',
        requestType: 'geocode',
        cacheKey,
        payload: value,
        ttlMs: CACHE_TTL_MS,
        attribution: TENCENT_MAP_ATTRIBUTION,
      });
    } catch {
      // Fresh coordinates remain usable when cache persistence fails.
    }
    return value;
  }

  private async resolveRoute(
    request: RouteRequest,
    fromPoint: ResolvedEndpoint,
    toPoint: ResolvedEndpoint,
    apiKey: string,
    signal?: AbortSignal,
  ) {
    const mode = requestedMode(request);
    const pair = { fromNodeId: request.fromNodeId, toNodeId: request.toNodeId };
    if (mode !== 'mixed') return this.direction(mode, pair, fromPoint, toPoint, apiKey, signal);

    const distance = distanceMeters(fromPoint, toPoint);
    const modes: DirectionMode[] = distance <= 1_500 ? ['walking'] : ['transit', 'driving'];
    for (const candidate of modes) {
      if (!apiKey || signal?.aborted) break;
      try {
        return await this.direction(candidate, pair, fromPoint, toPoint, apiKey, signal);
      } catch {
        // No usable direction. Try the next mode within the same caller deadline.
      }
    }
    const fact: RouteFact = {
      ...pair,
      durationMinutes: this.estimatedMinutes(distance, 'mixed'),
      distanceMeters: Math.round(distance),
      source: 'haversine',
      confidence: 'low',
    };
    return { fact, cached: false };
  }

  private async direction(
    mode: DirectionMode,
    pair: Pick<RouteFact, 'fromNodeId' | 'toNodeId'>,
    fromPoint: Coordinate,
    toPoint: Coordinate,
    apiKey: string,
    signal?: AbortSignal,
  ) {
    const requestType = `${mode}_direction`;
    const normalized = {
      from: [fromPoint.latitude.toFixed(5), fromPoint.longitude.toFixed(5)],
      to: [toPoint.latitude.toFixed(5), toPoint.longitude.toFixed(5)],
      mode,
    };
    const cacheKey = this.cache.key('tencent_map', requestType, normalized);
    try {
      const cached = await this.cache.get<Omit<RouteFact, 'fromNodeId' | 'toNodeId'>>(cacheKey);
      if (cached) return { fact: { ...cached, ...pair }, cached: true };
    } catch {
      // Continue with a fresh request.
    }

    const from = `${fromPoint.latitude},${fromPoint.longitude}`;
    const to = `${toPoint.latitude},${toPoint.longitude}`;
    const url = `https://apis.map.qq.com/ws/direction/v1/${mode}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&key=${encodeURIComponent(apiKey)}`;
    const payload = await this.fetchTencent<TencentDirectionResponse>(url, signal);
    const { route, durationMinutes, distanceMeters } = firstDirection(payload);
    const polyline = routePolyline(route, mode);
    const cachedFact = {
      durationMinutes,
      distanceMeters,
      ...(polyline.length >= 2 ? { polyline } : {}),
      source: 'tencent_map' as const,
      confidence: 'high' as const,
    };
    try {
      await this.cache.put({
        provider: 'tencent_map', requestType, cacheKey,
        payload: cachedFact, ttlMs: CACHE_TTL_MS, attribution: TENCENT_MAP_ATTRIBUTION,
      });
    } catch {
      // The fresh fact remains usable when cache persistence fails.
    }
    return { fact: { ...cachedFact, ...pair }, cached: false };
  }

  private async buildOptimizations(
    requests: RouteRequest[],
    pointsByGroup: Map<string, Map<string, OptimizationPoint>>,
    facts: RouteFact[],
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<RouteOptimizationFact[]> {
    const factByPair = new Map(facts.map(fact => [`${fact.fromNodeId}:${fact.toNodeId}`, fact]));
    const result: RouteOptimizationFact[] = [];
    for (const [groupKey, points] of pointsByGroup) {
      const allPoints = [...points.values()].sort((a, b) => a.sequenceIndex - b.sequenceIndex || a.nodeId.localeCompare(b.nodeId));
      // Tencent accepts at most 16 waypoints in addition to fixed start/end anchors.
      const current = allPoints.slice(0, MAX_WAYPOINTS + 2);
      if (current.length < 3) continue;
      const groupRequests = requests.filter(request => request.optimizationGroup === groupKey);
      if (groupRequests[0]?.transportPreference === 'drive' && current.length >= 4 && !signal?.aborted) {
        try {
          const native = await this.resolveWaypointOrder(groupKey, current, factByPair, apiKey, signal);
          if (native) {
            result.push(native);
            continue;
          }
        } catch {
          // A waypoint-order failure must not discard valid adjacent route facts.
        }
      }
      const suggested = nearestNeighbour(current);
      if (suggested.every((point, index) => point.nodeId === current[index].nodeId)) continue;
      const currentDistance = routeLength(current);
      const suggestedDistance = routeLength(suggested);
      const improvement = currentDistance - suggestedDistance;
      if (currentDistance <= 0
        || improvement < MIN_OPTIMIZATION_DISTANCE_METERS
        || improvement / currentDistance < MIN_OPTIMIZATION_IMPROVEMENT_RATIO) continue;

      const currentFacts = current.slice(1).map((point, index) => factByPair.get(`${current[index].nodeId}:${point.nodeId}`));
      const allCurrentRoutesResolved = currentFacts.every((fact): fact is RouteFact => Boolean(fact));
      const currentMinutes = allCurrentRoutesResolved
        ? currentFacts.reduce((sum, fact) => sum + fact.durationMinutes, 0)
        : this.estimatedMinutes(currentDistance, groupRequests[0]?.transportPreference);
      const savingsMinutes = Math.max(0, Math.round(currentMinutes * improvement / currentDistance));
      if (savingsMinutes < MIN_OPTIMIZATION_SAVINGS_MINUTES) continue;
      result.push({
        groupKey,
        currentNodeIds: current.map(point => point.nodeId),
        suggestedNodeIds: suggested.map(point => point.nodeId),
        currentDistanceMeters: Math.round(currentDistance),
        suggestedDistanceMeters: Math.round(suggestedDistance),
        estimatedSavingsMinutes: savingsMinutes,
        source: 'tencent_map',
        // The alternative order is a geometric heuristic, so it is never labelled high confidence.
        confidence: currentFacts.every(fact => fact?.source === 'tencent_map') ? 'medium' : 'low',
      });
    }
    return result;
  }

  private async resolveWaypointOrder(
    groupKey: string,
    current: OptimizationPoint[],
    factByPair: Map<string, RouteFact>,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<RouteOptimizationFact | null> {
    const waypoints = current.slice(1, -1);
    if (waypoints.length < 2 || waypoints.length > MAX_WAYPOINTS) return null;
    const normalized = {
      from: [current[0].latitude.toFixed(5), current[0].longitude.toFixed(5)],
      to: [current[current.length - 1].latitude.toFixed(5), current[current.length - 1].longitude.toFixed(5)],
      waypoints: waypoints.map(point => [point.latitude.toFixed(5), point.longitude.toFixed(5)]),
    };
    const cacheKey = this.cache.key('tencent_map', 'waypoint_order', normalized);
    type WaypointCacheValue = { order: number[]; durationMinutes: number; distanceMeters: number };
    let optimized: WaypointCacheValue | null = null;
    try {
      optimized = await this.cache.get<WaypointCacheValue>(cacheKey);
    } catch {
      // Continue with Tencent's route endpoint when cache storage is unavailable.
    }
    if (!optimized) {
      const from = `${current[0].latitude},${current[0].longitude}`;
      const toPoint = current[current.length - 1];
      const to = `${toPoint.latitude},${toPoint.longitude}`;
      const waypointParam = waypoints.map(point => `${point.latitude},${point.longitude}`).join(';');
      const url = `https://apis.map.qq.com/ws/direction/v1/driving?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&waypoints=${encodeURIComponent(waypointParam)}&waypoint_order=1&key=${encodeURIComponent(apiKey)}`;
      const payload = await this.fetchTencent<TencentDirectionResponse>(url, signal);
      const { order, durationMinutes, distanceMeters } = firstDirection(payload);
      const validOrder = Array.isArray(order)
        && order.length === waypoints.length
        && new Set(order).size === waypoints.length
        && order.every(index => Number.isInteger(index) && index >= 0 && index < waypoints.length);
      if (distanceMeters === undefined || !validOrder) return null;
      optimized = {
        order,
        durationMinutes,
        distanceMeters: Math.round(distanceMeters),
      };
      try {
        await this.cache.put({
          provider: 'tencent_map',
          requestType: 'waypoint_order',
          cacheKey,
          payload: optimized,
          ttlMs: CACHE_TTL_MS,
          attribution: TENCENT_MAP_ATTRIBUTION,
        });
      } catch {
        // A fresh optimized route remains usable when cache persistence fails.
      }
    }

    const suggested = [current[0], ...optimized.order.map(index => waypoints[index]), current[current.length - 1]];
    if (suggested.every((point, index) => point.nodeId === current[index].nodeId)) return null;
    const currentFacts = current.slice(1).map((point, index) => factByPair.get(`${current[index].nodeId}:${point.nodeId}`));
    const completeFacts = currentFacts.every((fact): fact is RouteFact => Boolean(fact));
    const currentDistance = completeFacts && currentFacts.every(fact => typeof fact.distanceMeters === 'number')
      ? currentFacts.reduce((sum, fact) => sum + fact.distanceMeters!, 0)
      : routeLength(current);
    const currentMinutes = completeFacts
      ? currentFacts.reduce((sum, fact) => sum + fact.durationMinutes, 0)
      : this.estimatedMinutes(currentDistance, 'drive');
    const savingsMinutes = currentMinutes - optimized.durationMinutes;
    if (savingsMinutes < MIN_OPTIMIZATION_SAVINGS_MINUTES
      || savingsMinutes / currentMinutes < MIN_OPTIMIZATION_IMPROVEMENT_RATIO) return null;
    return {
      groupKey,
      currentNodeIds: current.map(point => point.nodeId),
      suggestedNodeIds: suggested.map(point => point.nodeId),
      currentDistanceMeters: Math.round(currentDistance),
      suggestedDistanceMeters: optimized.distanceMeters,
      estimatedSavingsMinutes: savingsMinutes,
      source: 'tencent_map',
      confidence: completeFacts ? 'high' : 'medium',
    };
  }

  private estimatedMinutes(distance: number, preference: RouteRequest['transportPreference']): number {
    const kilometresPerHour = preference === 'drive' ? 30 : preference === 'public' ? 18 : preference === 'mixed' ? 12 : 4.5;
    return Math.ceil(distance / 1_000 / kilometresPerHour * 60);
  }
}
