import type { TripSnapshot } from './insight';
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
  /** Optional guidance for model refinement. Never overrides locks or the verifier. */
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
  engineSource: CalmProof['engineSource'] | null;
  proof: CalmProof | null;
  /** Proposed operations while pending, accepted operations once applied. */
  appliedOps: OptimizeOp[];
  reasons: string[];
  verifiedReasons: string[];
  acceptedAt: string | null;
  undoneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApplyOptimizationRequest {
  expectedRevision: number;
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
