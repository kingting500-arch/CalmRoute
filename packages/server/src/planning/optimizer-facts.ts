import { Injectable } from '@nestjs/common';
import {
  compareTripNodes, CoverageStatus, NodeType, PlaceFact, PreferredTransport, RouteFact, ScheduleFacts, TravelTimeMatrix,
  TripNode, TripSnapshot, WeatherDailyFact,
} from '@huaixu/shared';
import { QWeatherProvider } from '../insights/providers/qweather.provider';
import { TencentMapProvider } from '../insights/providers/tencent-map.provider';
import { roadMode, RouteRequest } from '../insights/providers/types';
import { distanceKm, groupDays, isLocked, isStop } from './schedule-utils';

const ROUTE_BATCH = 20; // TencentMapProvider processes at most 20 pairs per call.
type Days = Map<string, TripNode[]>;

function optimizerRoadMode(transportPreference?: PreferredTransport | 'walking') {
  // Trip metadata is raw JSON and can specify walking outside the typed preferences.
  return transportPreference === 'walking' ? 'walking' : roadMode(transportPreference, 'driving');
}

function* itineraryPairs(days: Days): Generator<[TripNode, TripNode]> {
  // Cover the original itinerary first, even if the provider times out midway.
  let previous: TripNode | undefined;
  for (const stops of days.values()) {
    for (const [i, to] of stops.entries()) {
      const departure = isLocked(to) && to.type === NodeType.TRANSPORT && to.metadata.anchorKind !== 'arrival';
      if (previous && (i > 0 || departure)) yield [previous, to];
      previous = to;
    }
  }
}

function* directedPairs(days: Days): Generator<[TripNode, TripNode]> {
  yield* itineraryPairs(days);
  let yesterday: TripNode[] = [];
  for (const stops of days.values()) {
    const first = stops[0];
    if (isLocked(first) && first.type === NodeType.TRANSPORT && first.metadata.anchorKind !== 'arrival') {
      for (const from of yesterday.slice(0, -1)) yield [from, first];
    }
    for (const [i, from] of stops.entries()) {
      for (const [j, to] of stops.entries()) {
        if (j !== i && j !== i + 1) yield [from, to];
      }
    }
    yesterday = stops;
  }
}

// The solver needs all directed minutes, but only legs shown on the two
// itineraries need geometry. Never infer a reverse route from its opposite.
export function itineraryRoutes(routes: RouteFact[], ...snapshots: TripSnapshot[]): RouteFact[] {
  const edges = new Set<string>();
  for (const snapshot of snapshots) {
    const days = groupDays(snapshot.nodes.filter(isStop).sort(compareTripNodes), snapshot.timeZone);
    for (const [from, to] of itineraryPairs(days)) edges.add(`${from.id}:${to.id}`);
  }
  return routes.filter(route => edges.has(`${route.fromNodeId}:${route.toNodeId}`));
}

@Injectable()
export class OptimizerFacts {
  constructor(private readonly map: TencentMapProvider, private readonly weather: QWeatherProvider) {}

  async collect(snapshot: TripSnapshot): Promise<ScheduleFacts> {
    const days = groupDays(snapshot.nodes.filter(isStop).sort(compareTripNodes), snapshot.timeZone);
    const transportPreference = snapshot.metadata?.preferredTransport;
    const mode = optimizerRoadMode(transportPreference);
    const routes: RouteFact[] = [];
    const places = new Map<string, PlaceFact>();
    const matrix: Record<string, Record<string, number>> = Object.create(null);
    const signal = AbortSignal.timeout(10_000);
    const pairs = directedPairs(days);
    while (!signal.aborted) {
      const batch: RouteRequest[] = [];
      while (batch.length < ROUTE_BATCH) {
        const next = pairs.next();
        if (next.done) break;
        const [from, to] = next.value;
        batch.push({ fromNodeId: from.id, toNodeId: to.id, from, to, mode, transportPreference, region: snapshot.destination });
      }
      if (!batch.length) break;
      const result = await this.map.getRoutes(batch, signal).catch(() => null);
      if (!result) break;
      for (const place of result.places ?? []) places.set(place.nodeId, place);
      for (const route of result.facts) {
        if (!Number.isFinite(route.durationMinutes) || route.durationMinutes < 0) continue;
        // Only measured edges enter the verified matrix. Retain their geometry
        // until the solver has picked the candidate's directed legs.
        if (route.source === 'tencent_map') {
          const row = matrix[route.fromNodeId] ??= Object.create(null);
          row[route.toNodeId] = Math.ceil(route.durationMinutes);
          if (route.polyline) routes.push(route);
        } else routes.push(route);
      }
      if (result.coverage?.status === 'not_configured') break;
    }
    const travelMinutes: TravelTimeMatrix = matrix;
    const { weather, status } = await this.forecasts(days, places, snapshot.destination);
    return { travelMinutes, routes, weather, coverage: { weather: { status } } };
  }

  private async forecasts(days: Days, places: Map<string, PlaceFact>, region?: string) {
    const weather: WeatherDailyFact[] = [];
    const statuses: CoverageStatus[] = [];
    const signal = AbortSignal.timeout(5_000);
    for (const [date, stops] of days) {
      if (signal.aborted) break;
      const located = stops.map(node => places.get(node.id) ?? node);
      const anchor = located.find(point => point.latitude != null && point.longitude != null);
      let point = anchor;
      if (!point && stops.length === 1 && stops[0].location) {
        const node = stops[0];
        const result = await this.map.getPlaces([{ nodeId: node.id, endpoint: node, region }], signal).catch(() => null);
        point = result?.facts[0];
      }
      if (point?.latitude == null || point.longitude == null) continue;
      // T1 weather is date-based. Don't apply one city's forecast to another.
      const origin = { ...stops[0], latitude: point.latitude, longitude: point.longitude };
      if (located.some((p, i) => (distanceKm(origin, { ...stops[i], latitude: p.latitude, longitude: p.longitude }) ?? 0) > 80)) continue;
      const result = await this.weather.getForecast({
        startDate: date, endDate: date, latitude: point.latitude, longitude: point.longitude,
      }, signal).catch(() => null);
      const forecast = result?.facts.find(item => item.date === date);
      if (forecast) weather.push(forecast);
      statuses.push(result?.coverage?.status ?? (forecast ? 'complete' : 'unavailable'));
    }
    let status: CoverageStatus = 'not_requested';
    if (weather.length === days.size && days.size) status = statuses.every(s => s === 'cached') ? 'cached' : 'complete';
    else if (weather.length) status = 'partial';
    else if (signal.aborted) status = 'timeout';
    else if (statuses.length) status = statuses[0];
    return { weather, status };
  }
}
