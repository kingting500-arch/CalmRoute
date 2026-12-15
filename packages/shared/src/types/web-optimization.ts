import type { InsightEnrichments, TripSnapshot } from './insight';
import type { SupportedLocale } from './locale';
import type { TripNode } from './node';
import type { CalmProof, OptimizeOp } from './optimization';
import type { Trip } from './trip';

export type DemoSlug = 'hangzhou-2d-messy' | 'chengdu-1d-foodie' | 'beijing-2d-family';

export interface DemoSummary {
  slug: DemoSlug;
  destination: string;
  title: string;
  description: string;
  days: number;
  nodeCount: number;
}

export interface DemoCloneResponse {
  trip: Trip & { origin: 'demo'; nodes: TripNode[] };
  optimization: TripOptimization;
}

export interface OptimizeRequest {
  expectedRevision?: number;
  locale?: SupportedLocale;
  pace?: 'relaxed' | 'balanced' | 'compact';
  /** Optional scheduling guidance. Never overrides locks or the verifier. */
  preference?: string;
  idempotencyKey?: string;
  /** Return the pending record immediately and subscribe to /:id/stream. */
  stream?: boolean;
}

export interface OptStreamEvent {
  stage: 'reading' | 'routing' | 'solving' | 'ai_refining' | 'verifying' | 'done' | 'error';
  at: string;
  /** The demo pipeline explicitly skips the remote refinement step. */
  skipped?: boolean;
}

export interface TripOptimization {
  id: string;
  tripId: string;
  idempotencyKey: string;
  expectedRevision: number;
  pace: NonNullable<OptimizeRequest['pace']>;
  locale: SupportedLocale;
  status: 'pending' | 'applied' | 'undone';
  progress: OptStreamEvent[];
  beforeSnapshot: TripSnapshot;
  /** The result and proof are null until the done event. */
  afterSnapshot: TripSnapshot | null;
  /** Directed legs of the original and proposed itineraries, without the solver matrix. */
  facts?: Pick<InsightEnrichments, 'routes'>;
  engineSource: CalmProof['engineSource'] | null;
  proof: CalmProof | null;
  /** Proposed operations while pending, accepted operations once applied. */
  appliedOps: OptimizeOp[];
  /** One final, localized change per affected node, in proposal order. */
  changes?: OptimizationChange[];
  reasons: string[];
  verifiedReasons: string[];
  acceptedAt: string | null;
  undoneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OptimizationChange {
  id: string;
  nodeId: string;
  type: 'to_backup' | 'reorder' | 'retime' | 'replace' | 'insert_rest' | 'insert';
  description: string;
}

export interface PreviewOptimizationRequest {
  changeIds: string[];
  locale?: SupportedLocale;
}

export interface OptimizationPreview {
  proof: CalmProof;
  verifiedReasons?: string[];
  valid: boolean;
  blockers: string[];
}

export interface ApplyOptimizationRequest {
  expectedRevision: number;
  locale?: SupportedLocale;
  /** IDs from changes. Omit selectedOpIndices when using this field. */
  changeIds?: string[];
  /** Zero-based indices in appliedOps. The server retains the proposal order. */
  selectedOpIndices?: number[];
}

export interface UndoOptimizationRequest {
  /** Defaults to the revision written by the corresponding apply. */
  expectedRevision?: number;
}

export interface OptimizationChangeResponse {
  optimization: TripOptimization;
  changeId: string;
  revision: number;
}
