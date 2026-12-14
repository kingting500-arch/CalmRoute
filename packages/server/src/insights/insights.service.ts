import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { InsightApplication, Prisma, Trip, TripInsightSnapshot } from '@prisma/client';
import {
  applyOptimizeOps,
  compareTripNodes,
  InsightCoverageItem,
  InsightEnrichments,
  isStop,
  mergeInsightEnrichments,
  NodeType,
  PlaceFact,
  ProviderAttribution,
  reorderNodes,
  RouteFact,
  ScheduleConflictError,
  TripInsight,
  TripNode,
  TripRecommendation,
  TripSnapshot,
  WeatherDailyFact,
} from '@huaixu/shared';
import { AnalysisService, INSIGHT_ENGINE_VERSION } from '../analysis/analysis.service';
import { assertNodeWindow, parseRfc3339 } from '../common/date-contract';
import { jsonObject, tripNodeOrderBy } from '../prisma/mappers';
import { PrismaService } from '../prisma/prisma.service';
import { ApplyRecommendationDto } from './insights.dto';
import { PROVIDER_CACHE_VERSION } from './provider-cache.service';
import { QWEATHER_ATTRIBUTION, QWeatherProvider } from './providers/qweather.provider';
import { TENCENT_MAP_ATTRIBUTION, TencentMapProvider } from './providers/tencent-map.provider';
import { PlaceRequest, ProviderResult, roadMode, RouteProviderResult, RouteRequest, WeatherRequest } from './providers/types';

// GET and refresh can reuse a stored result before either provider is called.
const SNAPSHOT_ENGINE_VERSION = `${INSIGHT_ENGINE_VERSION}+providers.${PROVIDER_CACHE_VERSION}`;
const REFRESH_MERGE_MS = 5 * 60 * 1_000;
const FIRST_VIEW_WAIT_MS = 1_800;
const REFRESH_BUDGET_MS = 7_000;
const PROVIDER_BUDGET_MS = 5_000;
const DATABASE_RESERVE_MS = 1_500;
const MAX_WEATHER_LOCATIONS = 3;
const MULTI_LOCATION_DISTANCE_METERS = 80_000;
type MapProviderResult = Awaited<ReturnType<TencentMapProvider['getRoutes']>>;
type PlaceProviderResult = Awaited<ReturnType<TencentMapProvider['getPlaces']>>;
type WeatherProviderResult = Awaited<ReturnType<QWeatherProvider['getForecast']>>;

interface SnapshotResolution {
  demo: boolean;
  record: TripInsightSnapshot;
  snapshot: TripSnapshot;
  core: TripInsight;
  result: TripInsight;
}

interface ApplyResult {
  applicationId: string;
  recommendationId: string;
  tripRevision: number;
  appliedAt: string;
}

interface WeatherPlanItem {
  request: WeatherRequest;
  dates: Set<string>;
}

interface WeatherPlan {
  items: WeatherPlanItem[];
  skippedCodes: string[];
}

function parseInsight(value: Prisma.JsonValue): TripInsight | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as unknown as Partial<TripInsight>;
  return candidate.schemaVersion === 1 && typeof candidate.tripId === 'string' && Array.isArray(candidate.recommendations)
    ? candidate as TripInsight
    : null;
}

function parseObject(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringParam(recommendation: TripRecommendation, key: string): string {
  const value = recommendation.action?.params?.[key];
  if (typeof value !== 'string' || !value) throw new BadRequestException(`Recommendation is missing ${key}`);
  return value;
}

function numberParam(recommendation: TripRecommendation, key: string): number {
  const value = recommendation.action?.params?.[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new BadRequestException(`Recommendation is missing ${key}`);
  return value;
}

function stringListParam(recommendation: TripRecommendation, key: string): string[] {
  const value = stringParam(recommendation, key);
  const items = value.split(',').map(item => item.trim()).filter(Boolean);
  if (items.length < 2 || new Set(items).size !== items.length) {
    throw new BadRequestException(`Recommendation has invalid ${key}`);
  }
  return items;
}

function providerFallback<T>(
  attribution: ProviderAttribution,
  status: 'timeout' | 'unavailable',
  errorCode: string,
): ProviderResult<T> {
  return {
    facts: [],
    coverage: { status, checkedAt: new Date().toISOString(), attribution, errorCode },
    attribution,
  };
}

function mapProviderFallback(
  status: 'timeout' | 'unavailable',
  errorCode: string,
): RouteProviderResult {
  return {
    ...providerFallback<RouteFact>(TENCENT_MAP_ATTRIBUTION, status, errorCode),
    places: [],
    optimizations: [],
  };
}

function localDate(value: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(value));
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return value.slice(0, 10);
  }
}

function isFixed({ metadata, isLocked }: Pick<TripNode, 'metadata' | 'isLocked'>): boolean {
  return isLocked === true || metadata.locked === true || metadata.isLocked === true
    || metadata.fixedAnchor === true || metadata.anchorKind !== undefined
    || ['done', 'skipped'].includes(String(metadata.executionStatus));
}

function coordinateDistanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLatitude = radians(b.latitude - a.latitude);
  const dLongitude = radians(b.longitude - a.longitude);
  const value = Math.sin(dLatitude / 2) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLongitude / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function mergeMapProviderResults(
  routes: RouteProviderResult,
  places: ProviderResult<PlaceFact>,
): RouteProviderResult {
  const placeMap = new Map<string, PlaceFact>();
  [...places.facts, ...(routes.places ?? [])].forEach(place => placeMap.set(place.nodeId, place));
  const statuses = [places.coverage.status, routes.coverage.status]
    .filter(status => status !== 'not_requested');
  const hasFacts = routes.facts.length > 0 || placeMap.size > 0;
  let status: InsightCoverageItem['status'];
  if (statuses.length === 0) status = 'not_requested';
  else if (statuses.every(item => item === 'complete' || item === 'cached')) {
    status = statuses.every(item => item === 'cached') ? 'cached' : 'complete';
  } else if (statuses.includes('not_configured') && !hasFacts) status = 'not_configured';
  else if (statuses.includes('timeout') && !hasFacts) status = 'timeout';
  else if (statuses.includes('unavailable') && !hasFacts) status = 'unavailable';
  else status = 'partial';
  const errorCodes = [places.coverage.errorCode, routes.coverage.errorCode].filter(Boolean);
  return {
    facts: routes.facts,
    places: [...placeMap.values()],
    optimizations: routes.optimizations ?? [],
    coverage: {
      status,
      checkedAt: new Date().toISOString(),
      attribution: TENCENT_MAP_ATTRIBUTION,
      errorCode: errorCodes.length ? [...new Set(errorCodes)].join(',') : undefined,
    },
    attribution: TENCENT_MAP_ATTRIBUTION,
  };
}

@Injectable()
export class InsightsService {
  private readonly refreshInFlight = new Map<string, Promise<TripInsight>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly analysis: AnalysisService,
    private readonly maps: TencentMapProvider,
    private readonly weather: QWeatherProvider,
  ) {}

  async getInsights(tripId: string, userId: string): Promise<TripInsight> {
    const startedAt = Date.now();
    const resolution = await this.resolveSnapshot(tripId, userId);
    const current = this.withFreshFacts(resolution);
    if (resolution.demo || this.recentlyRefreshed(resolution.record)) return current;
    const requests = this.routeRequests(resolution.snapshot);
    const missing = requests.some(({ from, to, fromNodeId, toNodeId }) =>
      from.latitude != null && from.longitude != null && to.latitude != null && to.longitude != null
      && !current.facts?.routes?.some(route => route.fromNodeId === fromNodeId
        && route.toNodeId === toNodeId && route.source === 'tencent_map'));
    if (!missing) return current;

    // Slow lookups can finish and persist in the background. A concurrent POST
    // joins the same work and can wait for the full refresh budget.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.refreshSnapshot(resolution, startedAt, requests).catch(() => current),
        new Promise<TripInsight>(resolve => {
          timer = setTimeout(() => resolve(current), Math.max(0, FIRST_VIEW_WAIT_MS - (Date.now() - startedAt)));
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private withFreshFacts({ record, result }: SnapshotResolution): TripInsight {
    if (!record.expiresAt || record.expiresAt.getTime() <= Date.now()) return result;
    const { routes, places, weather }: InsightEnrichments = parseObject(record.enrichments);
    return routes || places || weather ? { ...result, facts: { routes, places, weather } } : result;
  }

  private recentlyRefreshed(record: TripInsightSnapshot) {
    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) return false;
    const enrichments = parseObject(record.enrichments) as InsightEnrichments;
    const mapStatus = enrichments.coverage?.map?.status;
    if (mapStatus === 'partial' || mapStatus === 'timeout') return false;
    return typeof enrichments.refreshedAt === 'string' && Date.now() - Date.parse(enrichments.refreshedAt) < REFRESH_MERGE_MS;
  }

  async refresh(tripId: string, userId: string): Promise<TripInsight> {
    const startedAt = Date.now();
    const resolution = await this.resolveSnapshotWithinBudget(tripId, userId, startedAt);
    if (resolution.demo || this.recentlyRefreshed(resolution.record)) return this.withFreshFacts(resolution);
    return this.refreshSnapshot(resolution, startedAt, this.routeRequests(resolution.snapshot));
  }

  private refreshSnapshot(resolution: SnapshotResolution, startedAt: number, requests: RouteRequest[]) {
    const key = `${resolution.snapshot.tripId}:${resolution.snapshot.revision}:${resolution.record.inputHash}`;
    const running = this.refreshInFlight.get(key);
    if (running) return running;
    const controller = new AbortController();
    const work = this.performRefresh(resolution, startedAt, controller, requests);
    const task = this.capRefreshAtSevenSeconds(work, resolution, startedAt, controller)
      .finally(() => this.refreshInFlight.delete(key));
    this.refreshInFlight.set(key, task);
    return task;
  }

  private async resolveSnapshotWithinBudget(
    tripId: string,
    userId: string,
    startedAt: number,
  ): Promise<SnapshotResolution> {
    const remaining = REFRESH_BUDGET_MS - (Date.now() - startedAt);
    if (remaining <= 0) throw new RequestTimeoutException({ code: 'REFRESH_BUDGET_EXCEEDED' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new RequestTimeoutException({ code: 'REFRESH_BUDGET_EXCEEDED' })),
          remaining,
        );
      });
      return await Promise.race([this.resolveSnapshot(tripId, userId), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async capRefreshAtSevenSeconds(
    work: Promise<TripInsight>,
    resolution: SnapshotResolution,
    startedAt: number,
    controller: AbortController,
  ): Promise<TripInsight> {
    const remaining = Math.max(0, REFRESH_BUDGET_MS - (Date.now() - startedAt));
    if (remaining === 0) {
      controller.abort(new Error('refresh_budget_exceeded'));
      return this.refreshBudgetFallback(resolution);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<TripInsight>(resolve => {
        timer = setTimeout(() => {
          controller.abort(new Error('refresh_budget_exceeded'));
          resolve(this.refreshBudgetFallback(resolution));
        }, remaining);
      });
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private refreshBudgetFallback(resolution: SnapshotResolution): TripInsight {
    const refreshedAt = new Date().toISOString();
    return mergeInsightEnrichments(resolution.core, resolution.snapshot, {
      routes: [],
      places: [],
      routeOptimizations: [],
      weather: [],
      coverage: {
        map: mapProviderFallback('timeout', 'REFRESH_BUDGET_EXCEEDED').coverage,
        weather: providerFallback(QWEATHER_ATTRIBUTION, 'timeout', 'REFRESH_BUDGET_EXCEEDED').coverage,
      },
      refreshedAt,
    });
  }

  async apply(
    tripId: string,
    snapshotId: string,
    recommendationId: string,
    userId: string,
    dto: ApplyRecommendationDto,
  ) {
    const existing = await this.prisma.insightApplication.findUnique({
      where: { tripId_idempotencyKey: { tripId, idempotencyKey: dto.idempotencyKey } },
    });
    if (existing) return this.idempotentResponse(existing, tripId, userId);

    let applied: ApplyResult;
    try {
      applied = await this.prisma.$transaction(async tx => {
        const repeated = await tx.insightApplication.findUnique({
          where: { tripId_idempotencyKey: { tripId, idempotencyKey: dto.idempotencyKey } },
        });
        if (repeated) return repeated.result as unknown as ApplyResult;

        const trip = await tx.trip.findUnique({ where: { id: tripId } });
        if (!trip) throw new NotFoundException('Trip not found');
        if (trip.userId !== userId) throw new ForbiddenException();
        if (trip.revision !== dto.expectedTripRevision) {
          throw new ConflictException({
            code: 'TRIP_REVISION_CONFLICT',
            message: 'Trip changed after this recommendation was generated',
            currentRevision: trip.revision,
          });
        }

        const snapshotRecord = await tx.tripInsightSnapshot.findFirst({ where: { id: snapshotId, tripId } });
        const insight = snapshotRecord ? parseInsight(snapshotRecord.result) : null;
        if (!snapshotRecord || !insight) throw new NotFoundException('Insight snapshot not found');
        if (snapshotRecord.tripRevision !== dto.expectedTripRevision) {
          throw new ConflictException({ code: 'SNAPSHOT_STALE', message: 'Insight snapshot is stale' });
        }
        const recommendation = insight.recommendations.find(item => item.id === recommendationId);
        if (!recommendation) throw new NotFoundException('Recommendation not found');
        const bumped = await tx.trip.updateMany({
          where: { id: tripId, userId, revision: dto.expectedTripRevision },
          data: { revision: { increment: 1 } },
        });
        if (bumped.count !== 1) throw new ConflictException({ code: 'TRIP_REVISION_CONFLICT', message: 'Trip changed while applying recommendation' });
        await this.applyOperation(tx, trip, recommendation, snapshotRecord);

        const result: ApplyResult = {
          applicationId: randomUUID(),
          recommendationId,
          tripRevision: dto.expectedTripRevision + 1,
          appliedAt: new Date().toISOString(),
        };
        await tx.insightApplication.create({
          data: {
            id: result.applicationId,
            tripId,
            snapshotId,
            idempotencyKey: dto.idempotencyKey,
            recommendationId,
            sourceRevision: dto.expectedTripRevision,
            result: result as unknown as Prisma.InputJsonValue,
          },
        });
        return result;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof ScheduleConflictError) {
        throw new ConflictException({ code: error.code, nodeIds: error.nodeIds, message: error.message });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const repeated = await this.prisma.insightApplication.findUnique({
          where: { tripId_idempotencyKey: { tripId, idempotencyKey: dto.idempotencyKey } },
        });
        if (repeated) return this.idempotentResponse(repeated, tripId, userId);
      }
      throw error;
    }

    await this.analysis.recomputeAndPersist(tripId);
    return { ...applied, idempotent: false, insight: await this.getInsights(tripId, userId) };
  }

  private async resolveSnapshot(tripId: string, userId: string): Promise<SnapshotResolution> {
    const trip = await this.analysis.loadOwnedTrip(tripId, userId);
    const snapshot = this.analysis.toSnapshot(trip);
    const demo = trip.origin === 'demo' || snapshot.metadata?.planningSource === 'demo';
    const inputHash = this.analysis.hashSnapshot(snapshot);
    const unique = {
      tripId,
      tripRevision: snapshot.revision,
      inputHash,
      engineVersion: SNAPSHOT_ENGINE_VERSION,
    };
    let record = await this.prisma.tripInsightSnapshot.findUnique({
      where: { tripId_tripRevision_inputHash_engineVersion: unique },
    });
    if (record) {
      const core = parseInsight(record.core);
      const result = parseInsight(record.result);
      if (core && result) {
        const currentResult = record.expiresAt && record.expiresAt.getTime() <= Date.now() ? core : result;
        return { record, snapshot, demo, core, result: currentResult };
      }
    }

    const id = randomUUID();
    const core = {
      ...this.analysis.buildCore(snapshot, { snapshotId: id, inputHash, generatedAt: new Date().toISOString() }),
      engineVersion: SNAPSHOT_ENGINE_VERSION,
    };
    try {
      record = await this.prisma.tripInsightSnapshot.create({
        data: {
          id,
          ...unique,
          status: core.status,
          core: core as unknown as Prisma.InputJsonValue,
          result: core as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      record = await this.prisma.tripInsightSnapshot.findUnique({
        where: { tripId_tripRevision_inputHash_engineVersion: unique },
      });
      if (!record) throw error;
      const winnerCore = parseInsight(record.core);
      const winnerResult = parseInsight(record.result);
      if (winnerCore && winnerResult) return { record, snapshot, demo, core: winnerCore, result: winnerResult };
    }
    return { record, snapshot, demo, core, result: core };
  }

  private placeRequests(snapshot: TripSnapshot): PlaceRequest[] {
    return snapshot.nodes
      .filter(node => (node.latitude == null || node.longitude == null) && Boolean(node.location.trim()))
      .slice(0, 20)
      .map(node => ({
        nodeId: node.id,
        endpoint: { location: node.location, title: node.title },
        region: snapshot.destination,
      }));
  }

  private weatherPlan(snapshot: TripSnapshot, places: PlaceFact[]): WeatherPlan {
    const placeByNode = new Map(places.map(place => [place.nodeId, place]));
    const nodesByDay = new Map<string, TripSnapshot['nodes']>();
    [...snapshot.nodes].sort(compareTripNodes).forEach(node => {
      const day = localDate(node.startTime, snapshot.timeZone);
      const nodes = nodesByDay.get(day) ?? [];
      nodes.push(node);
      nodesByDay.set(day, nodes);
    });

    const selectedByDay = new Map<string, { latitude: number; longitude: number }>();
    const skippedCodes: string[] = [];
    for (const [day, nodes] of nodesByDay) {
      const coordinates: Array<{ latitude: number; longitude: number }> = [];
      let unresolvedLocation = false;
      for (const node of nodes) {
        if (node.latitude != null && node.longitude != null) {
          coordinates.push({ latitude: node.latitude, longitude: node.longitude });
          continue;
        }
        const place = placeByNode.get(node.id);
        if (place) coordinates.push({ latitude: place.latitude, longitude: place.longitude });
        else if (node.location.trim()) unresolvedLocation = true;
      }
      if (coordinates.length === 0 || unresolvedLocation) {
        skippedCodes.push(`WEATHER_LOCATION_UNRESOLVED:${day}`);
        continue;
      }
      const anchor = coordinates[0];
      if (coordinates.some(point => coordinateDistanceMeters(anchor, point) > MULTI_LOCATION_DISTANCE_METERS)) {
        // The result model is date-based. Applying one city's weather to every
        // node on a cross-region day would be misleading, so omit that day.
        skippedCodes.push(`MULTI_LOCATION_DAY_OMITTED:${day}`);
        continue;
      }
      selectedByDay.set(day, anchor);
    }

    const grouped = new Map<string, { coordinate: { latitude: number; longitude: number }; dates: Set<string> }>();
    [...selectedByDay.entries()].sort(([a], [b]) => a.localeCompare(b)).forEach(([date, coordinate]) => {
      const key = `${coordinate.latitude.toFixed(2)},${coordinate.longitude.toFixed(2)}`;
      const group = grouped.get(key) ?? { coordinate, dates: new Set<string>() };
      group.dates.add(date);
      grouped.set(key, group);
    });
    const selectedGroups = [...grouped.values()].slice(0, MAX_WEATHER_LOCATIONS);
    if (grouped.size > MAX_WEATHER_LOCATIONS) skippedCodes.push('WEATHER_LOCATION_GROUP_LIMIT');
    return {
      items: selectedGroups.map(group => {
        const dates = [...group.dates].sort();
        return {
          request: {
            latitude: group.coordinate.latitude,
            longitude: group.coordinate.longitude,
            startDate: dates[0],
            endDate: dates[dates.length - 1],
          },
          dates: group.dates,
        };
      }),
      skippedCodes,
    };
  }

  private async fetchWeatherPlan(plan: WeatherPlan, signal: AbortSignal): Promise<ProviderResult<WeatherDailyFact>> {
    if (plan.items.length === 0) {
      return {
        facts: [],
        coverage: {
          status: plan.skippedCodes.length ? 'partial' : 'not_requested',
          checkedAt: new Date().toISOString(),
          attribution: QWEATHER_ATTRIBUTION,
          errorCode: plan.skippedCodes.join(',') || 'NO_SCHEDULED_LOCATIONS',
        },
        attribution: QWEATHER_ATTRIBUTION,
      };
    }
    const results = await Promise.all(plan.items.map(item => this.weather.getForecast(item.request, signal)
      .catch(() => providerFallback<WeatherDailyFact>(QWEATHER_ATTRIBUTION, 'unavailable', 'WEATHER_PROVIDER_FAILED'))));
    const factsByDate = new Map<string, WeatherDailyFact>();
    results.forEach((result, index) => {
      result.facts
        .filter(fact => plan.items[index].dates.has(fact.date))
        .forEach(fact => factsByDate.set(fact.date, fact));
    });
    const statuses = results.map(result => result.coverage.status);
    const allDatesCovered = plan.items.every(item => [...item.dates].every(date => factsByDate.has(date)));
    let status: InsightCoverageItem['status'];
    // Distinguish the caller's refresh deadline from an unavailable upstream forecast.
    if (signal.aborted && factsByDate.size === 0 && statuses.every(item => item === 'timeout')) {
      status = 'timeout';
    } else if (factsByDate.size === 0 && statuses.every(item =>
      item === 'unavailable' || item === 'not_configured' || item === 'timeout')) {
      status = 'unavailable';
    } else if (allDatesCovered && plan.skippedCodes.length === 0
      && statuses.every(item => item === 'complete' || item === 'cached')) {
      status = statuses.every(item => item === 'cached') ? 'cached' : 'complete';
    } else status = 'partial';
    const errorCodes = [
      ...plan.skippedCodes,
      ...results.map(result => result.coverage.errorCode).filter((value): value is string => Boolean(value)),
    ];
    return {
      facts: [...factsByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
      coverage: {
        status,
        checkedAt: new Date().toISOString(),
        attribution: QWEATHER_ATTRIBUTION,
        errorCode: errorCodes.length ? [...new Set(errorCodes)].join(',') : undefined,
      },
      attribution: QWEATHER_ATTRIBUTION,
    };
  }

  private routeRequests(snapshot: TripSnapshot): RouteRequest[] {
    const stops = [...snapshot.nodes].sort(compareTripNodes).filter(isStop);
    const preferredTransport = snapshot.metadata?.preferredTransport;
    const mode = roadMode(preferredTransport);
    const routeRequests: RouteRequest[] = [];
    let optimizationSegment = 0;
    for (let index = 0; index < stops.length - 1 && routeRequests.length < 20; index += 1) {
      const from = stops[index];
      const to = stops[index + 1];
      const fromDay = localDate(from.startTime, snapshot.timeZone);
      const toDay = localDate(to.startTime, snapshot.timeZone);
      const fromHasPlace = (from.latitude != null && from.longitude != null) || Boolean(from.location.trim());
      const toHasPlace = (to.latitude != null && to.longitude != null) || Boolean(to.location.trim());
      if (from.type === NodeType.ACCOMMODATION
        || to.type === NodeType.ACCOMMODATION
        || fromDay !== toDay
        || !fromHasPlace
        || !toHasPlace) {
        optimizationSegment += 1;
        continue;
      }
      const reorderable = from.type !== NodeType.TRANSPORT
        && to.type !== NodeType.TRANSPORT
        && !isFixed(from)
        && !isFixed(to);
      if (!reorderable) optimizationSegment += 1;
      routeRequests.push({
        fromNodeId: from.id, toNodeId: to.id,
        from: {
          latitude: from.latitude,
          longitude: from.longitude,
          location: from.location,
          title: from.title,
        },
        to: {
          latitude: to.latitude,
          longitude: to.longitude,
          location: to.location,
          title: to.title,
        },
        ...(reorderable ? {
          optimizationGroup: `${fromDay}:${optimizationSegment}`,
          fromSequenceIndex: index,
          toSequenceIndex: index + 1,
        } : {}),
        region: snapshot.destination,
        mode,
        transportPreference: preferredTransport,
      });
    }
    return routeRequests;
  }

  private async performRefresh(
    resolution: SnapshotResolution,
    refreshStartedAt: number,
    controller: AbortController,
    routeRequests: RouteRequest[],
  ): Promise<TripInsight> {
    const refreshedAt = new Date().toISOString();
    let providerAbortBudget: ReturnType<typeof setTimeout> | undefined;
    let providerHardBudget: ReturnType<typeof setTimeout> | undefined;
    try {
      let mapResult: MapProviderResult | undefined;
      let weatherResult: WeatherProviderResult | undefined;
      const placeWork: Promise<PlaceProviderResult> = this.maps
        .getPlaces(this.placeRequests(resolution.snapshot), controller.signal)
        .catch(() => providerFallback<PlaceFact>(TENCENT_MAP_ATTRIBUTION, 'unavailable', 'GEOCODE_PROVIDER_FAILED'));
      const mapWork = placeWork
        .then(async placeResult => {
          const routeResult = await this.maps.getRoutes(routeRequests, controller.signal);
          mapResult = mergeMapProviderResults(routeResult, placeResult);
        })
        .catch(() => { mapResult = mapProviderFallback('unavailable', 'ROUTE_PROVIDER_FAILED'); });
      // Weather waits for this refresh's geocoding stage, so text-only places
      // receive a forecast without persisting third-party coordinates to nodes.
      const weatherWork = placeWork
        .then(placeResult => this.fetchWeatherPlan(
          this.weatherPlan(resolution.snapshot, placeResult.facts),
          controller.signal,
        ))
        .then(result => { weatherResult = result; })
        .catch(() => { weatherResult = providerFallback(QWEATHER_ATTRIBUTION, 'unavailable', 'WEATHER_PROVIDER_FAILED'); });
      const providerWork = Promise.all([mapWork, weatherWork]);

      // External providers receive a materially smaller budget than the endpoint;
      // the remaining time is reserved for revision checks and snapshot persistence.
      const providerBudget = Math.max(0, Math.min(
        PROVIDER_BUDGET_MS,
        REFRESH_BUDGET_MS - DATABASE_RESERVE_MS - (Date.now() - refreshStartedAt),
      ));
      providerAbortBudget = setTimeout(() => {
        controller.abort(new Error('refresh_budget_exceeded'));
      }, providerBudget);
      const providerDeadline = new Promise<void>(resolve => {
        providerHardBudget = setTimeout(resolve, providerBudget);
      });
      await Promise.race([providerWork.then(() => undefined), providerDeadline]);
      const resolvedMap = mapResult
        ?? mapProviderFallback('timeout', 'REFRESH_BUDGET_EXCEEDED');
      const resolvedWeather = weatherResult
        ?? providerFallback(QWEATHER_ATTRIBUTION, 'timeout', 'REFRESH_BUDGET_EXCEEDED');
      const current = await this.prisma.trip.findUnique({ where: { id: resolution.snapshot.tripId }, select: { revision: true } });
      if (!current) throw new NotFoundException('Trip not found');
      if (current.revision !== resolution.snapshot.revision) {
        throw new ConflictException({ code: 'TRIP_CHANGED_DURING_REFRESH', message: 'Trip changed while external facts were refreshing' });
      }
      const enrichments: InsightEnrichments = {
        routes: resolvedMap.facts,
        places: resolvedMap.places,
        routeOptimizations: resolvedMap.optimizations,
        weather: resolvedWeather.facts,
        coverage: { map: resolvedMap.coverage, weather: resolvedWeather.coverage },
        refreshedAt,
      };
      const merged = mergeInsightEnrichments(resolution.core, resolution.snapshot, enrichments);
      await this.prisma.tripInsightSnapshot.update({
        where: { id: resolution.record.id },
        data: {
          status: merged.status,
          enrichments: enrichments as unknown as Prisma.InputJsonValue,
          result: merged as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + 60 * 60 * 1_000),
        },
      });
      return { ...merged, facts: { routes: enrichments.routes, places: enrichments.places, weather: enrichments.weather } };
    } finally {
      if (providerAbortBudget) clearTimeout(providerAbortBudget);
      if (providerHardBudget) clearTimeout(providerHardBudget);
    }
  }

  private async applyOperation(
    tx: Prisma.TransactionClient,
    trip: Trip,
    recommendation: TripRecommendation,
    record: TripInsightSnapshot,
  ): Promise<void> {
    const tripId = trip.id;
    const operation = recommendation.action?.operation;
    if (!operation) throw new BadRequestException('This recommendation must be completed in the editor');
    const assertMutable = (node: { metadata: Prisma.JsonValue; isLocked?: boolean }) => {
      if (isFixed({ metadata: jsonObject(node.metadata), isLocked: node.isLocked })) {
        throw new ConflictException('固定、已完成或已跳过的安排不会自动改动，请手动编辑');
      }
    };

    if (operation === 'shift_node') {
      const nodeId = stringParam(recommendation, 'nodeId');
      const shiftMinutes = Math.max(1, Math.round(numberParam(recommendation, 'shiftMinutes')));
      const node = await tx.tripNode.findFirst({ where: { id: nodeId, tripId } });
      if (!node) throw new NotFoundException('Recommendation target node not found');
      assertMutable(node);
      await tx.tripNode.update({
        where: { id: node.id },
        data: {
          startTime: new Date(node.startTime.getTime() + shiftMinutes * 60_000),
          endTime: new Date(node.endTime.getTime() + shiftMinutes * 60_000),
        },
      });
      return;
    }

    if (operation === 'set_node_window') {
      const nodeId = stringParam(recommendation, 'nodeId');
      const startTime = parseRfc3339(stringParam(recommendation, 'startTime'), 'startTime');
      const endTime = parseRfc3339(stringParam(recommendation, 'endTime'), 'endTime');
      assertNodeWindow(startTime, endTime);
      const node = await tx.tripNode.findFirst({ where: { id: nodeId, tripId } });
      if (!node) throw new NotFoundException('Recommendation target node not found');
      assertMutable(node);
      const updated = await tx.tripNode.updateMany({ where: { id: nodeId, tripId }, data: { startTime, endTime } });
      if (updated.count !== 1) throw new NotFoundException('Recommendation target node not found');
      return;
    }

    if (operation !== 'reorder_nodes' && operation !== 'insert_commute_and_shift') {
      throw new BadRequestException('Recommendation operation is not supported');
    }

    // Include neighbors outside the recommendation so shared scheduling can detect
    // fixed slots and local midnight, and propagate delays beyond the selected stops.
    const nodes = await tx.tripNode.findMany({ where: { tripId }, orderBy: tripNodeOrderBy() });
    const before = this.analysis.toSnapshot({ ...trip, nodes });
    for (const node of before.nodes) node.isLocked = isFixed(node);

    if (operation === 'reorder_nodes') {
      const current = stringListParam(recommendation, 'currentNodeIds');
      const ordered = stringListParam(recommendation, 'orderedNodeIds');
      if (current.length !== ordered.length || current.some(id => !ordered.includes(id))) {
        throw new BadRequestException('Recommendation node order is inconsistent');
      }
      const targets = before.nodes.filter(node => current.includes(node.id));
      if (targets.length !== current.length) throw new NotFoundException('Recommendation target node not found');
      if (targets.some((node, index) => node.id !== current[index])) {
        throw new ScheduleConflictError('invalid_target', current);
      }

      // Reuse directed minutes only for the same snapshot version. For new edges
      // shared uses the trip's transport preference and coordinates, including geocodes.
      const facts: InsightEnrichments = record.engineVersion === SNAPSHOT_ENGINE_VERSION
        && (!record.expiresAt || record.expiresAt.getTime() > Date.now())
        ? parseObject(record.enrichments) : {};
      const places = new Map(facts.places?.map(place => [place.nodeId, place]));
      for (const node of before.nodes) {
        const place = places.get(node.id);
        if (place && (node.latitude == null || node.longitude == null)) {
          node.latitude = place.latitude;
          node.longitude = place.longitude;
        }
      }
      const after = reorderNodes(before, ordered, facts);
      await this.persistSchedule(tx, before, after);
      return;
    }

    const fromNodeId = stringParam(recommendation, 'fromNodeId');
    const toNodeId = stringParam(recommendation, 'toNodeId');
    const durationMinutes = Math.max(1, Math.round(numberParam(recommendation, 'durationMinutes')));
    const fromIndex = before.nodes.findIndex(node => node.id === fromNodeId);
    const from = before.nodes[fromIndex];
    const to = before.nodes.find(node => node.id === toNodeId);
    if (!from || !to) throw new NotFoundException('Recommendation target node not found');
    if (before.nodes[fromIndex + 1] !== to) throw new ScheduleConflictError('invalid_target', [fromNodeId, toNodeId]);
    if (localDate(from.startTime, trip.timeZone) !== localDate(to.startTime, trip.timeZone)) {
      throw new ScheduleConflictError('day_boundary', [fromNodeId, toNodeId]);
    }

    const now = new Date().toISOString();
    const commute: TripNode = {
      id: randomUUID(), tripId, type: NodeType.TRANSPORT,
      title: `路上：${from.title} → ${to.title}`,
      location: [from.location, to.location].filter(Boolean).join(' → '),
      startTime: from.endTime,
      endTime: new Date(Date.parse(from.endTime) + durationMinutes * 60_000).toISOString(),
      sortOrder: from.sortOrder + 1, notes: '', createdAt: now, updatedAt: now,
      metadata: {
        kind: 'commute', fromNodeId, toNodeId, durationMinutes,
        source: 'insight_recommendation', recommendationId: recommendation.id,
      },
    };
    const after = applyOptimizeOps(before, [{ type: 'insert', afterNodeId: fromNodeId, node: commute }]);
    await this.persistSchedule(tx, before, after);
  }

  private async persistSchedule(tx: Prisma.TransactionClient, before: TripSnapshot, after: TripSnapshot) {
    const existing = new Map(before.nodes.map(node => [node.id, node]));
    const retained = new Set(after.nodes.map(node => node.id));
    const changes = after.nodes.filter(node => {
      const previous = existing.get(node.id);
      // Rebuilt commute slots get new edge metadata even when their times are unchanged.
      if (previous && previous.startTime === node.startTime && previous.endTime === node.endTime
        && previous.sortOrder === node.sortOrder && previous.metadata === node.metadata) return false;
      if (previous?.isLocked) throw new ScheduleConflictError('locked_node', [node.id]);
      // Shared checks moved starts. A longer leg may also push just the end past midnight.
      if (localDate(previous?.endTime ?? node.startTime, before.timeZone) !== localDate(node.endTime, before.timeZone)) {
        throw new ScheduleConflictError('day_boundary', [node.id]);
      }
      return true;
    });

    // A zero-length leg or duplicate transfer can disappear when a route is rebuilt.
    const removed = before.nodes.filter(node => !retained.has(node.id));
    for (const node of removed) {
      if (node.isLocked) throw new ScheduleConflictError('locked_node', [node.id]);
      const generated = node.metadata.kind === 'commute' || node.metadata.source === 'insight_recommendation';
      if (node.type !== NodeType.TRANSPORT || !generated) throw new ScheduleConflictError('invalid_target', [node.id]);
    }
    if (removed.length) {
      await tx.tripNode.deleteMany({ where: { tripId: before.tripId, id: { in: removed.map(node => node.id) } } });
    }
    for (const node of changes) {
      const previous = existing.get(node.id);
      const timing = { startTime: new Date(node.startTime), endTime: new Date(node.endTime), sortOrder: node.sortOrder };
      const transfer = { title: node.title, location: node.location, metadata: node.metadata as Prisma.InputJsonObject };
      if (!previous) {
        await tx.tripNode.create({ data: { tripId: before.tripId, type: node.type, notes: node.notes, ...timing, ...transfer } });
      } else {
        const rebuilt = node.type === NodeType.TRANSPORT && previous.metadata !== node.metadata;
        await tx.tripNode.update({
          where: { id: node.id },
          data: rebuilt ? { ...timing, ...transfer, latitude: null, longitude: null } : timing,
        });
      }
    }
  }

  private async idempotentResponse(application: InsightApplication, tripId: string, userId: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { userId: true } });
    if (!trip) throw new NotFoundException('Trip not found');
    if (trip.userId !== userId) throw new ForbiddenException();
    return {
      ...(application.result as unknown as ApplyResult),
      idempotent: true,
      insight: await this.getInsights(tripId, userId),
    };
  }
}
