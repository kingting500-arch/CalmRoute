import { NodeType } from '../enums/nodeType';
import { CoverageStatus, InsightEnrichments, InsightSource, ISO_DATE_PATTERN, RFC3339_PATTERN } from './insight';
import type { TripNode } from './node';
import type { TravelPace } from './trip';

const engineSources = ['llm_verified', 'solver', 'no_significant_change'] as const;
export type ComfortBars = [
  feasibility: number | null, transit: number | null, pace: number | null,
  rest: number | null, meals: number | null, conditions: number | null,
];
export const COMFORT_WEIGHTS = [30, 20, 20, 10, 10, 10] as const;

export interface CalmProof {
  scoreBefore: number;
  scoreAfter: number;
  scoreDelta: number;
  commuteMinutesBefore: number;
  commuteMinutesAfter: number;
  commuteMinutesSaved: number;
  blockedCountBefore: number;
  blockedCountAfter: number;
  backtrackIndexBefore: number;
  backtrackIndexAfter: number;
  routingCoverageRatio: number;
  weatherCoverage: CoverageStatus;
  engineSource: typeof engineSources[number];
}

const categories = [
  'time_overlap', 'insufficient_commute', 'missed_deadline', 'missing_buffer',
  'backtracking', 'day_overload', 'no_break', 'rest_window', 'attraction_closed',
  'weather_exposure', 'locked_node', 'invalid_schedule', 'outside_trip_dates',
] as const;
export type PitfallCategory = typeof categories[number];
export interface PitfallItem {
  category: PitfallCategory;
  severity: 'blocking' | 'warning';
  date: string;
  nodeIds: string[];
  source: InsightSource;
  message: string;
}

/** A move targets another stop on the same local day. All windows are RFC 3339 instants. */
export type OptimizeOp = (
  | { type: 'move'; nodeId: string; beforeNodeId: string; afterNodeId?: never }
  | { type: 'move'; nodeId: string; afterNodeId: string; beforeNodeId?: never }
  | { type: 'retime'; nodeId: string; startTime: string; endTime: string; sortOrder?: number }
  | { type: 'to_backup'; nodeId: string }
  | { type: 'insert'; node: TripNode; afterNodeId?: string }
  | { type: 'replace'; nodeId: string; node: TripNode }
  | { type: 'set_pace'; pace: TravelPace }
) & { /** Final per-node targets are simultaneous, without implicit cascades. */ final?: true };

export type TravelTimeMatrix = Readonly<Record<string, Readonly<Record<string, number>>>>;
export type TravelTimeLookup = (fromNodeId: string, toNodeId: string) => number | null | undefined;
/**
 * Place-specific facts can also live on TripNode.metadata: city, outdoor, openTime,
 * closeTime, closedDates and closedWeekdays (0 = Sunday). Use kind for commute,
 * buffer or rest slots, and anchorKind plus bufferMinutes for fixed bookings.
 */
export interface ScheduleFacts extends InsightEnrichments {
  /** Directed minutes keyed by node id. Never infer the reverse edge. */
  travelMinutes?: TravelTimeMatrix | TravelTimeLookup;
  closures?: ReadonlyArray<{ nodeId: string; date: string }>;
}

export interface ScheduleVerification {
  proof: CalmProof;
  pitfalls: PitfallItem[];
  hardViolations: PitfallItem[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validWindow(value: Record<string, unknown>): boolean {
  const { startTime, endTime } = value;
  return id(startTime) && id(endTime) && RFC3339_PATTERN.test(startTime) && RFC3339_PATTERN.test(endTime)
    && Date.parse(startTime) < Date.parse(endTime);
}

function validNode(value: unknown): boolean {
  return record(value) && id(value.id) && id(value.tripId) && Object.values(NodeType).includes(value.type as NodeType)
    && ['title', 'location', 'notes', 'createdAt', 'updatedAt'].every(key => typeof value[key] === 'string')
    && (value.isLocked === undefined || typeof value.isLocked === 'boolean')
    && [value.latitude, value.longitude].every(coord => coord == null || Number.isFinite(coord))
    && Number.isInteger(value.sortOrder) && record(value.metadata) && validWindow(value);
}

function validOp(value: unknown): value is OptimizeOp {
  if (!record(value)) return false;
  if (value.final !== undefined && (value.final !== true || value.type === 'move' || value.type === 'set_pace')) return false;
  if (value.type === 'set_pace') return id(value.pace) && ['relaxed', 'balanced', 'packed'].includes(value.pace);
  if (value.type === 'insert') return validNode(value.node) && (value.afterNodeId === undefined || id(value.afterNodeId));
  if (!id(value.nodeId)) return false;
  switch (value.type) {
    case 'move':
      return (id(value.beforeNodeId) && value.afterNodeId === undefined)
        || (id(value.afterNodeId) && value.beforeNodeId === undefined);
    case 'retime': return validWindow(value) && (value.sortOrder === undefined || Number.isInteger(value.sortOrder));
    case 'replace': return validNode(value.node);
    case 'to_backup': return true;
    default: return false;
  }
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && value >= 0 && value <= max;
}

function validProof(value: unknown): value is CalmProof {
  const coverage: CoverageStatus[] = ['complete', 'partial', 'cached', 'not_requested', 'not_configured', 'unavailable', 'timeout'];
  return record(value) && engineSources.includes(value.engineSource as CalmProof['engineSource'])
    && coverage.includes(value.weatherCoverage as CoverageStatus)
    && inRange(value.scoreBefore, 100) && inRange(value.scoreAfter, 100)
    && value.scoreDelta === value.scoreAfter - value.scoreBefore
    && inRange(value.commuteMinutesBefore, Number.MAX_SAFE_INTEGER) && inRange(value.commuteMinutesAfter, Number.MAX_SAFE_INTEGER)
    && value.commuteMinutesSaved === value.commuteMinutesBefore - value.commuteMinutesAfter
    && [value.blockedCountBefore, value.blockedCountAfter].every(n => Number.isInteger(n) && inRange(n, Number.MAX_SAFE_INTEGER))
    && [value.backtrackIndexBefore, value.backtrackIndexAfter, value.routingCoverageRatio].every(n => inRange(n, 1));
}

function validPitfall(value: unknown): value is PitfallItem {
  return record(value) && categories.includes(value.category as PitfallCategory)
    && (value.severity === 'blocking' || value.severity === 'warning')
    && id(value.date) && ISO_DATE_PATTERN.test(value.date) && id(value.message)
    && Array.isArray(value.nodeIds) && value.nodeIds.every(id)
    && id(value.source) && ['rules', 'map', 'weather', 'ai'].includes(value.source);
}

// Small runtime boundary for JSON from providers and proposed operations. No runtime dependencies.
function schema<T>(name: string, validate: (value: unknown) => value is T) {
  return {
    parse(value: unknown): T {
      if (!validate(value)) throw new TypeError(`Invalid ${name}`);
      return value;
    },
    safeParse(value: unknown) {
      return validate(value)
        ? { success: true as const, data: value }
        : { success: false as const, error: new TypeError(`Invalid ${name}`) };
    },
  };
}

export const CalmProofSchema = schema('CalmProof', validProof);
export const OptimizeOpSchema = schema('OptimizeOp', validOp);
export const PitfallItemSchema = schema('PitfallItem', validPitfall);
