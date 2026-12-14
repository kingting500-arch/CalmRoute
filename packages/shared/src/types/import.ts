import type { NodeType } from '../enums/nodeType';
import type { TripDerived } from './analysis';
import type { InsightConfidence } from './insight';
import type { SupportedLocale } from './locale';
import type { Trip } from './trip';

export interface ImportExtractRequest {
  text: string;
  /** Optional city hint for geocoding the extracted stops. */
  destination?: string;
  locale?: SupportedLocale;
}

/** One-based days, local HH:mm in Asia/Shanghai. An end of 24:00 means midnight. */
export interface ImportRow {
  dayIndex: number;
  start: string;
  end: string;
  title: string;
  type: NodeType;
  isLocked: boolean;
  quote: string;
  /** True only when the start was inferred. A missing end alone does not count. */
  timeEstimated: boolean;
  /** Geocoding confidence. Missing coordinates always count as low confidence. */
  confidence: InsightConfidence;
  latitude?: number;
  longitude?: number;
}

export interface ImportDraft {
  draftId: string;
  source: 'ai' | 'rules';
  locale: SupportedLocale;
  expiresAt: string;
  /** Optional YYYY-MM-DD date from the paste, resolved in Asia/Shanghai. */
  suggestedStartDate?: string;
  rows: ImportRow[];
}

/** Confirmation may edit, remove or add rows. Quote and confidence are display-only. */
export type ImportCommitRow = Pick<ImportRow, 'dayIndex' | 'start' | 'end' | 'title'> & Partial<ImportRow>;

export interface ImportCommitRequest {
  draftId: string;
  startDate: string;
  title?: string;
  destination?: string;
  rows: ImportCommitRow[];
}

export interface ImportCommitResult extends TripDerived {
  trip: Trip;
}
