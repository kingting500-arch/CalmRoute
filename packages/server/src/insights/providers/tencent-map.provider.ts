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
import { fetchWithTimeout } from './fetch-timeout';
import { PlaceRequest, ProviderResult, RouteEndpoint, RouteProviderResult, RouteRequest } from './types';

const MAX_ADJACENT_PAIRS = 20;
const MAX_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 1_500;
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const MIN_OPTIMIZATION_IMPROVEMENT_RATIO = 0.15;
const MIN_OPTIMIZATION_DISTANCE_METERS = 1_000;
const MIN_OPTIMIZATION_SAVINGS_MINUTES = 15;
const MAX_WAYPOINTS = 16;

interface TencentMatrixResponse {
  status?: number;
  result?: { rows?: Array<{ elements?: Array<{ distance?: number; duration?: number }> }> };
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

interface GeocodeCacheValue {
  latitude: number;
  longitude: number;
  normalizedAddress: string;
  confidence: InsightConfidence;
}

interface ResolvedEndpoint extends GeocodeCacheValue {
  place?: PlaceFact;
}

interface OptimizationPoint {
  nodeId: string;
  sequenceIndex: number;
  latitude: number;
  longitude: number;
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

function distanceMeters(a: OptimizationPoint, b: OptimizationPoint): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitude = radians(b.latitude - a.latitude);
  const longitude = radians(b.longitude - a.longitude);
  const value = Math.sin(latitude / 2) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitude / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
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
    const key = this.config.get<string>('TENCENT_MAP_KEY')?.trim();
    if (!key) {
      return {
        facts: [],
        places: [],
        optimizations: [],
        coverage: { status: 'not_configured', attribution: TENCENT_MAP_ATTRIBUTION },
        attribution: TENCENT_MAP_ATTRIBUTION,
      };
    }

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

    const status = failures > 0
      ? facts.length > 0 ? 'partial' : signal?.aborted ? 'timeout' : 'unavailable'
      : cacheHits === selected.length ? 'cached' : 'complete';
    const optimizations = await this.buildOptimizations(selected, pointsByGroup, facts, key, signal);
    return {
      facts,
      places: [...places.values()],
      optimizations,
      coverage: {
        status,
        checkedAt: new Date().toISOString(),
        attribution: TENCENT_MAP_ATTRIBUTION,
        errorCode: failures > 0 ? 'ROUTE_OR_GEOCODE_LOOKUP_FAILED' : undefined,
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

  private async fetchGeocode(
    query: string,
    region: string | undefined,
    apiKey: string,
    cacheKey: string,
    signal?: AbortSignal,
  ): Promise<GeocodeCacheValue> {
    const regionParam = region ? `&region=${encodeURIComponent(region)}` : '';
    const url = `https://apis.map.qq.com/ws/geocoder/v1/?address=${encodeURIComponent(query)}${regionParam}&key=${encodeURIComponent(apiKey)}`;
    const response = await fetchWithTimeout(url, { method: 'GET' }, REQUEST_TIMEOUT_MS, signal);
    if (!response.ok) throw new Error('tencent_geocoder_http_error');
    const payload = await response.json() as TencentGeocoderResponse;
    const latitude = payload.result?.location?.lat;
    const longitude = payload.result?.location?.lng;
    if (payload.status !== 0 || !validCoordinate(latitude, longitude)) {
      throw new Error('tencent_geocoder_invalid_response');
    }
    const value: GeocodeCacheValue = {
      latitude,
      longitude: longitude!,
      normalizedAddress: normalizedAddress(payload, query),
      confidence: confidenceForReliability(payload.result?.reliability),
    };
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
    if (request.transportPreference === 'public') {
      return this.resolveTransitRoute(request, fromPoint, toPoint, apiKey, signal);
    }
    const mode = request.mode ?? 'walking';
    const normalized = {
      from: [fromPoint.latitude.toFixed(5), fromPoint.longitude.toFixed(5)],
      to: [toPoint.latitude.toFixed(5), toPoint.longitude.toFixed(5)],
      mode,
    };
    const cacheKey = this.cache.key('tencent_map', 'route_matrix', normalized);
    try {
      const cached = await this.cache.get<Omit<RouteFact, 'fromNodeId' | 'toNodeId'>>(cacheKey);
      if (cached) return { fact: { ...cached, fromNodeId: request.fromNodeId, toNodeId: request.toNodeId }, cached: true };
    } catch {
      // A cache outage must not prevent the provider request itself.
    }

    const from = `${fromPoint.latitude},${fromPoint.longitude}`;
    const to = `${toPoint.latitude},${toPoint.longitude}`;
    const url = `https://apis.map.qq.com/ws/distance/v1/matrix?mode=${mode}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&key=${encodeURIComponent(apiKey)}`;
    const response = await fetchWithTimeout(url, { method: 'GET' }, REQUEST_TIMEOUT_MS, signal);
    if (!response.ok) throw new Error('tencent_map_http_error');
    const payload = await response.json() as TencentMatrixResponse;
    const element = payload.result?.rows?.[0]?.elements?.[0];
    if (payload.status !== 0 || typeof element?.duration !== 'number' || element.duration <= 0) {
      throw new Error('tencent_map_invalid_response');
    }
    const cachedFact = {
      durationMinutes: Math.max(1, Math.ceil(element.duration / 60)),
      distanceMeters: typeof element.distance === 'number' ? element.distance : undefined,
      source: 'tencent_map' as const,
      confidence: 'high' as const,
    };
    try {
      await this.cache.put({
        provider: 'tencent_map', requestType: 'route_matrix', cacheKey,
        payload: cachedFact, ttlMs: CACHE_TTL_MS, attribution: TENCENT_MAP_ATTRIBUTION,
      });
    } catch {
      // The fresh fact remains usable even when cache persistence fails.
    }
    return { fact: { ...cachedFact, fromNodeId: request.fromNodeId, toNodeId: request.toNodeId }, cached: false };
  }

  private async resolveTransitRoute(
    request: RouteRequest,
    fromPoint: ResolvedEndpoint,
    toPoint: ResolvedEndpoint,
    apiKey: string,
    signal?: AbortSignal,
  ) {
    const normalized = {
      from: [fromPoint.latitude.toFixed(5), fromPoint.longitude.toFixed(5)],
      to: [toPoint.latitude.toFixed(5), toPoint.longitude.toFixed(5)],
      mode: 'transit',
    };
    const cacheKey = this.cache.key('tencent_map', 'transit_direction', normalized);
    try {
      const cached = await this.cache.get<Omit<RouteFact, 'fromNodeId' | 'toNodeId'>>(cacheKey);
      if (cached) return { fact: { ...cached, fromNodeId: request.fromNodeId, toNodeId: request.toNodeId }, cached: true };
    } catch {
      // Continue with a fresh request.
    }

    const from = `${fromPoint.latitude},${fromPoint.longitude}`;
    const to = `${toPoint.latitude},${toPoint.longitude}`;
    const url = `https://apis.map.qq.com/ws/direction/v1/transit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&key=${encodeURIComponent(apiKey)}`;
    const response = await fetchWithTimeout(url, { method: 'GET' }, REQUEST_TIMEOUT_MS, signal);
    if (!response.ok) throw new Error('tencent_map_http_error');
    const payload = await response.json() as {
      status?: number;
      result?: { routes?: Array<{ duration?: number; distance?: number }> };
    };
    const route = payload.result?.routes?.find(item => typeof item.duration === 'number' && item.duration > 0);
    if (payload.status !== 0 || !route?.duration) throw new Error('tencent_map_invalid_response');
    const cachedFact = {
      // Tencent direction APIs return duration in seconds.
      durationMinutes: Math.max(1, Math.ceil(route.duration / 60)),
      distanceMeters: typeof route.distance === 'number' ? route.distance : undefined,
      source: 'tencent_map' as const,
      confidence: 'high' as const,
    };
    try {
      await this.cache.put({
        provider: 'tencent_map', requestType: 'transit_direction', cacheKey,
        payload: cachedFact, ttlMs: CACHE_TTL_MS, attribution: TENCENT_MAP_ATTRIBUTION,
      });
    } catch {
      // The fresh fact remains usable when cache persistence fails.
    }
    return { fact: { ...cachedFact, fromNodeId: request.fromNodeId, toNodeId: request.toNodeId }, cached: false };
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
        confidence: allCurrentRoutesResolved ? 'medium' : 'low',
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
      const response = await fetchWithTimeout(url, { method: 'GET' }, REQUEST_TIMEOUT_MS, signal);
      if (!response.ok) throw new Error('tencent_waypoint_order_http_error');
      const payload = await response.json() as {
        status?: number;
        result?: {
          waypoint_order?: number[];
          routes?: Array<{ duration?: number; distance?: number; waypoint_order?: number[] }>;
        };
      };
      const route = payload.result?.routes?.find(item => typeof item.duration === 'number' && item.duration > 0);
      const order = route?.waypoint_order ?? payload.result?.waypoint_order;
      const validOrder = Array.isArray(order)
        && order.length === waypoints.length
        && new Set(order).size === waypoints.length
        && order.every(index => Number.isInteger(index) && index >= 0 && index < waypoints.length);
      if (payload.status !== 0
        || !route?.duration
        || typeof route.distance !== 'number'
        || !validOrder) return null;
      optimized = {
        order,
        durationMinutes: Math.max(1, Math.ceil(route.duration / 60)),
        distanceMeters: Math.max(0, Math.round(route.distance)),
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
    return Math.max(1, Math.ceil(distance / 1_000 / kilometresPerHour * 60));
  }
}
