import {
  InsightCoverageItem,
  PlaceFact,
  PreferredTransport,
  ProviderAttribution,
  RouteFact,
  RouteOptimizationFact,
} from '@huaixu/shared';

export interface ProviderResult<T> {
  facts: T[];
  coverage: InsightCoverageItem;
  attribution?: ProviderAttribution;
}

export interface RouteRequest {
  fromNodeId: string;
  toNodeId: string;
  from: RouteEndpoint;
  to: RouteEndpoint;
  /** Same-day, uninterrupted sequence used only to produce a non-destructive reorder recommendation. */
  optimizationGroup?: string;
  fromSequenceIndex?: number;
  toSequenceIndex?: number;
  /** Destination/city hint for ambiguous address geocoding. */
  region?: string;
  /** Road mode hint. Public transport always uses transit directions regardless of the hint. */
  mode?: 'driving' | 'walking' | 'bicycling' | 'mixed';
  transportPreference?: PreferredTransport;
}

export function roadMode(
  preference?: PreferredTransport,
  fallback: NonNullable<RouteRequest['mode']> = 'walking',
): NonNullable<RouteRequest['mode']> {
  if (preference === 'drive') return 'driving';
  if (preference === 'mixed') return 'mixed';
  return fallback;
}

export interface RouteEndpoint {
  latitude?: number | null;
  longitude?: number | null;
  location?: string;
  title?: string;
}

export interface PlaceRequest {
  nodeId: string;
  endpoint: RouteEndpoint;
  /** Destination/city hint for ambiguous address geocoding. */
  region?: string;
}

export interface RouteProviderResult extends ProviderResult<RouteFact> {
  places: PlaceFact[];
  optimizations: RouteOptimizationFact[];
}

export interface WeatherRequest {
  latitude: number;
  longitude: number;
  startDate: string;
  endDate: string;
}
