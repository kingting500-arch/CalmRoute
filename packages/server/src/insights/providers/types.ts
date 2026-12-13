import {
  InsightCoverageItem,
  PlaceFact,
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
  /** Tencent matrix supports road modes only; transit uses a separate API. */
  mode?: 'driving' | 'walking' | 'bicycling';
  transportPreference?: 'public' | 'drive' | 'mixed';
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
