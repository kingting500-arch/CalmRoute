import { TripMetadata } from './trip';
import { TripNode } from './node';
import { TripAnalysis, TripOverview } from './analysis';
import type { ComfortBars, PitfallItem } from './optimization';

export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export type InsightStatus = 'complete' | 'partial';
export type InsightPriority = 'blocking' | 'important' | 'optional';
export type InsightConfidence = 'high' | 'medium' | 'low';
export type InsightSource = 'rules' | 'map' | 'weather' | 'ai';
export type CoverageStatus =
  | 'complete'
  | 'partial'
  | 'cached'
  | 'not_requested'
  | 'not_configured'
  | 'unavailable'
  | 'timeout';

export type RecommendationKind =
  | 'resolve_overlap'
  | 'add_commute'
  | 'adjust_open_hours'
  | 'fill_missing_anchor'
  | 'fill_missing_transport'
  | 'fill_missing_accommodation'
  | 'reduce_day_load'
  | 'protect_rest'
  | 'route_reorder'
  | 'weather_swap'
  | 'place_idea'
  | 'complete_location'
  | 'outside_trip_dates';

export type RecommendationOperation =
  | 'shift_node'
  | 'set_node_window'
  | 'insert_commute_and_shift'
  | 'reorder_nodes';

export interface RecommendationEvidence {
  code: string;
  label: string;
  value?: string | number;
  unit?: string;
}

export interface RecommendationAction {
  mode: 'one_tap' | 'preview' | 'open_editor';
  label: string;
  operation?: RecommendationOperation;
  params?: Record<string, string | number | boolean>;
}

export interface TripRecommendation {
  id: string;
  kind: RecommendationKind;
  priority: InsightPriority;
  sources: InsightSource[];
  confidence: InsightConfidence;
  title: string;
  reason: string;
  affectedNodeIds: string[];
  evidence: RecommendationEvidence[];
  action?: RecommendationAction;
}

export interface ProviderAttribution {
  provider: string;
  displayName: string;
  url?: string;
}

export interface InsightCoverageItem {
  status: CoverageStatus;
  checkedAt?: string;
  attribution?: ProviderAttribution;
  errorCode?: string;
}

export interface TripInsight {
  schemaVersion: 1;
  engineVersion: string;
  snapshotId: string;
  inputHash: string;
  tripId: string;
  tripRevision: number;
  generatedAt: string;
  status: InsightStatus;
  readiness: {
    score: number;
    missingKeys: string[];
  };
  comfort: {
    score: number | null;
    bars?: ComfortBars;
    confidence: InsightConfidence;
  };
  analysis: TripAnalysis;
  overview: TripOverview;
  recommendations: TripRecommendation[];
  pitfalls?: PitfallItem[];
  /** Only unexpired per-leg and forecast facts, on an owner's itinerary. */
  facts?: Pick<InsightEnrichments, 'routes' | 'places' | 'weather'>;
  coverage: Record<InsightSource, InsightCoverageItem>;
  attributions: ProviderAttribution[];
}

export interface TripSnapshot {
  tripId: string;
  revision: number;
  /** Destination is used only as a geocoding region hint; location text stays authoritative. */
  destination?: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  metadata?: TripMetadata;
  nodes: TripNode[];
  backupNodes?: TripNode[];
}

export interface RouteFact {
  fromNodeId: string;
  toNodeId: string;
  durationMinutes: number;
  distanceMeters?: number;
  /** GCJ-02 [latitude, longitude] road coordinates, rounded to 5 decimals, at most 80 points. */
  polyline?: Array<[number, number]>;
  source: 'tencent_map' | 'haversine';
  confidence: InsightConfidence;
}

export interface PlaceFact {
  nodeId: string;
  query: string;
  normalizedAddress: string;
  latitude: number;
  longitude: number;
  source: 'tencent_map';
  confidence: InsightConfidence;
}

export interface RouteOptimizationFact {
  groupKey: string;
  currentNodeIds: string[];
  suggestedNodeIds: string[];
  currentDistanceMeters: number;
  suggestedDistanceMeters: number;
  estimatedSavingsMinutes: number;
  source: 'tencent_map';
  confidence: InsightConfidence;
}

export interface WeatherDailyFact {
  date: string;
  summary: string;
  minC?: number;
  maxC?: number;
  precipitationMm?: number;
  adverse: boolean;
}

export interface InsightEnrichments {
  routes?: RouteFact[];
  places?: PlaceFact[];
  routeOptimizations?: RouteOptimizationFact[];
  weather?: WeatherDailyFact[];
  coverage?: Partial<Record<'map' | 'weather', InsightCoverageItem>>;
  refreshedAt?: string;
}

export interface InsightBuildContext {
  snapshotId: string;
  inputHash: string;
  generatedAt: string;
  engineVersion: string;
}
