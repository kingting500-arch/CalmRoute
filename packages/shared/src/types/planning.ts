import type { SupportedLocale } from './locale';

export type PlanningMood = 'slow' | 'culture' | 'food' | 'nature';
export interface PlanningAnchor {
  /** Anchors are fixed. Older saved profiles may omit this explicit marker. */
  locked?: true;
  dayIndex: number;
  kind: 'arrival' | 'departure' | 'activity';
  title: string;
  location: string;
  city: string;
  start: string;
  end: string;
  bufferMinutes: number;
}
export interface PlanningProfile {
  locale?: SupportedLocale;
  destination: string;
  days: number | null;
  startDate: string | null;
  datesDecided: boolean;
  mood: PlanningMood | null;
  transport: 'public' | 'drive' | 'mixed';
  companions: 'solo' | 'couple' | 'family' | 'friends';
  lateStart: boolean;
  notes: string;
  avoidPlaces?: string[];
  anchors?: PlanningAnchor[];
  constraintsReviewed?: boolean;
  origins?: Record<string, { origin: 'user' | 'inferred' | 'default'; confirmed: boolean; quote?: string }>;
}
export interface PlanningQuestion {
  id: 'destination' | 'duration' | 'dates' | 'mood' | 'constraints' | 'confirm';
  title: string;
  hint: string;
  options: Array<{ value: string; label: string; description?: string }>;
}
export interface PlanningCandidate {
  id: string;
  title: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  category: string;
  source: 'tencent_map';
  checkedAt: string;
}
export interface PlanItem {
  id: string;
  dayIndex: number;
  start: string;
  end: string;
  type: 'attraction' | 'dining' | 'free' | 'transport';
  title: string;
  reason: string;
  place?: PlanningCandidate;
  locked?: boolean;
  location?: string;
}
export interface PlanDraft {
  title: string;
  destination: string;
  days: number;
  timeZone: 'Asia/Shanghai';
  quality: 'partial' | 'basic' | 'validated';
  rationale: string;
  notices: string[];
  items: PlanItem[];
  sources: string[];
  planningMethod?: 'llm' | 'fallback';
  model?: string;
  preferenceSummary?: string[];
}
export interface PlanningQuotaView {
  mode: 'testing' | 'standard';
  dailyLimit: number | null;
  used: number;
  reserved: number;
  remaining: number | null;
  resetsAt: string;
}
export type PlanningJobStatus = 'queued' | 'running' | 'succeeded' | 'degraded' | 'failed' | 'cancelled' | 'expired';
export interface PlanningJobView {
  id: string;
  sessionId: string;
  kind: string;
  status: PlanningJobStatus;
  stage: string;
  errorCode: string | null;
  deadline: string;
  inputVersion?: number;
  quota?: PlanningQuotaView;
  session?: PlanningSessionView;
}
export interface PlanningSessionView {
  id: string;
  version: number;
  profile: PlanningProfile;
  question: PlanningQuestion | null;
  ready: boolean;
  draft: PlanDraft | null;
  draftVersion: number;
  acceptedAt: string | null;
  adoptedTripId: string | null;
  job: Omit<PlanningJobView, 'session'> | null;
  updatedAt: string;
  feedback?: { fit: 'yes' | 'no'; reason: 'too_busy' | 'too_generic' | 'places' | 'other' | null } | null;
  quota?: PlanningQuotaView;
}
