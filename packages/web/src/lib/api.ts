import type {
  ApplyOptimizationRequest, CalmProof, DemoCloneResponse, DemoSlug, DemoSummary, GatewayStatus,
  GuestAuthRequest, GuestAuthResponse, ImportCommitRequest, ImportCommitResult, ImportDraft,
  ImportExtractRequest, OptimizationChangeResponse, OptimizationPreview, OptimizeRequest, OptStreamEvent,
  PlanningJobView, PlanningSessionView, PreviewOptimizationRequest, ShareForkResponse, ShareView,
  SupportedLocale, Trip, TripDerived, TripNode, TripOptimization, UndoOptimizationRequest, TripInsight,
  UpdateNodeDto, CreateNodeDto,
} from '@huaixu/shared';
import { getLocale } from '../i18n/locale';

export class ApiError extends Error {
  constructor(readonly status: number, readonly detail?: string, readonly blockers: string[] = []) {
    super(detail || `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

// Do not show an old snapshot in place of an authorization, deletion or revision error.
export function isUnavailable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status >= 500);
}

type Method = 'GET' | 'POST' | 'PATCH';
const READ_TIMEOUT = 3_000;

async function send<T>(path: string, method: Method = 'GET', body?: object, timeout = method === 'GET' ? READ_TIMEOUT : 60_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`/api${path}`, {
      method, credentials: 'include', signal: controller.signal,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CalmRoute': '1' },
      body: body && JSON.stringify(body),
    });
    if (response.status === 409) {
      const error = await response.json().catch(() => null);
      const message = typeof error?.message === 'string' ? error.message : undefined;
      const blockers = Array.isArray(error?.blockers)
        ? error.blockers.filter((line: unknown): line is string => typeof line === 'string') : [];
      throw new ApiError(response.status, message, blockers);
    }
    if (!response.ok) throw new ApiError(response.status);
    return await response.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof SyntaxError) throw new ApiError(502, 'Expected a JSON response');
    throw new ApiError(0, controller.signal.aborted ? 'Request timed out' : 'Network unavailable');
  } finally {
    clearTimeout(timer);
  }
}

let session: Promise<GuestAuthResponse> | undefined;
let sessionLocale: SupportedLocale | undefined;
let guestId: string | undefined;

export function getGuestId() {
  return guestId;
}

function forgetSession(stale: Promise<GuestAuthResponse>) {
  // A concurrent 401 may already have started a replacement.
  if (session === stale) {
    session = undefined;
    guestId = undefined;
  }
}

function guest(): Promise<GuestAuthResponse> {
  const locale = getLocale();
  if (session && sessionLocale === locale) return session;
  const previous = session;
  sessionLocale = locale;
  const start = async () => {
    // Serialize different locales so a switch during the first visit cannot create two guests.
    if (previous) await previous.catch(() => undefined);
    const body: GuestAuthRequest = { locale };
    const data = await send<GuestAuthResponse>('/auth/guest', 'POST', body, READ_TIMEOUT);
    if (!data?.user?.id) throw new ApiError(502, 'Missing guest ID');
    guestId = data.user.id;
    return data;
  };
  const active = start();
  session = active;
  void active.catch(() => forgetSession(active));
  return active;
}

async function request<T>(path: string, body?: object, method: Method = body ? 'POST' : 'GET', retry = true): Promise<T> {
  const active = guest();
  await active;
  try {
    return await send<T>(path, method, body);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      forgetSession(active);
      if (retry) return request<T>(path, body, method, false);
    }
    throw error;
  }
}

const trip = (id: string) => `/trips/${encodeURIComponent(id)}`;
const optimizationPath = (id: string, optId: string) => `${trip(id)}/optimize/${encodeURIComponent(optId)}`;
const plan = (id: string) => `/planning/sessions/${encodeURIComponent(id)}`;
const share = (token: string) => `/shares/${encodeURIComponent(token)}`;
// Strict DTOs reject extra body keys on answer, adopt, commit, apply and undo.
const localized = (path: string) => path + '?locale=' + getLocale();
const stages: readonly OptStreamEvent['stage'][] = [
  'reading', 'routing', 'solving', 'ai_refining', 'verifying', 'done', 'error',
];

function stream(id: string, optId: string, onEvent: (event: OptStreamEvent) => void, onError?: (error: Error) => void,
  onConnected?: (connected: boolean) => void) {
  let source: EventSource | undefined;
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    source?.close();
  }
  function fail(error: Error) {
    if (stopped) return;
    close();
    onError?.(error);
  }
  void guest().then(() => {
    if (stopped) return;
    source = new EventSource(localized(`/api${optimizationPath(id, optId)}/stream`), { withCredentials: true });
    source.onopen = () => { if (!stopped) onConnected?.(true); };
    source.onmessage = ({ data }) => {
      if (stopped) return;
      let event: OptStreamEvent;
      try {
        event = JSON.parse(data);
        if (!stages.includes(event.stage) || typeof event.at !== 'string'
          || (event.skipped !== undefined && typeof event.skipped !== 'boolean')) {
          throw new Error();
        }
      } catch {
        return fail(new ApiError(502, 'Invalid optimization event'));
      }
      if (event.stage === 'done' || event.stage === 'error') close();
      onEvent(event);
    };
    source.onerror = () => {
      if (!stopped) onConnected?.(false);
      // Keep the native Last-Event-ID reconnect while CONNECTING.
      if (source?.readyState === EventSource.CLOSED) fail(new ApiError(0, 'Optimization stream closed'));
    };
  }).catch(fail);
  return close;
}

// These two controllers predate the web DTOs in shared.
type Question = 'destination' | 'duration' | 'dates' | 'mood' | 'transport' | 'companions' | 'lateStart' | 'notes' | 'constraints';
export interface AdjustmentRequest {
  expectedRevision: number;
  action: 'later' | 'relax' | 'replace' | 'text' | 'delay30';
  idempotencyKey?: string;
  selectedDate?: string;
  fromTime?: string;
  nodeId?: string;
  text?: string;
}
type NodeState = Omit<TripNode, 'id' | 'tripId' | 'createdAt' | 'updatedAt' | 'sortOrder'> & { sortOrder?: number };
export interface AdjustmentPreview {
  id: string;
  expectedRevision: number;
  resultRevision: number | null;
  changes: { nodeId: string; before: NodeState; after: NodeState }[];
  source: 'llm_verified' | 'solver' | 'rules' | 'tencent_map';
  proof?: CalmProof;
  reasons?: string[];
  explanationSource?: 'llm_verified' | 'deterministic';
  providerStatus?: string;
  aiDegradedReason?: string;
  model?: string;
}

export const api = {
  guest,
  // Give the service worker's three-second NetworkFirst fallback time to respond.
  demos: () => send<DemoSummary[]>(`/demos?locale=${getLocale()}`, 'GET', undefined, READ_TIMEOUT + 1_000),
  share: (token: string) => send<ShareView>(share(token)),
  status: () => send<GatewayStatus>('/status'),

  listTrips: () => request<Trip[]>('/trips'),
  getTrip: (id: string) => request<TripDerived & { trip: Trip }>(trip(id)),
  createNode: (id: string, body: CreateNodeDto & { expectedRevision?: number }) =>
    request<TripDerived & { node: TripNode; tripId: string }>(trip(id) + '/nodes', body),
  patchNode: (id: string, nodeId: string, body: UpdateNodeDto & { isLocked?: boolean; expectedRevision?: number }) =>
    request<TripDerived & { node: TripNode; tripId: string }>(trip(id) + '/nodes/' + encodeURIComponent(nodeId), body, 'PATCH'),
  insights: (id: string) => request<TripInsight>(trip(id) + '/insights'),
  refreshInsights: (id: string) => request<TripInsight>(trip(id) + '/insights/refresh', {}),
  applyInsight: (id: string, snapshotId: string, recommendationId: string, expectedTripRevision: number) =>
    request<{ tripRevision: number; insight: TripInsight }>(trip(id) + '/insights/apply', {
      snapshotId, recommendationId, expectedTripRevision, idempotencyKey: crypto.randomUUID(),
    }),
  createShare: (id: string) => request<{ shareToken: string; expiresAt: string }>(trip(id) + '/share', {}),
  cloneDemo: (slug: DemoSlug) => request<DemoCloneResponse>(`/trips/from-demo/${slug}`, { locale: getLocale() }),
  fork: (token: string) => request<ShareForkResponse>(`${share(token)}/fork`, {}),
  extract: (text: string) => request<ImportDraft>('/import/extract', { text, locale: getLocale() } satisfies ImportExtractRequest),
  // CommitDto accepts only the draft and the confirmed fields. The draft already stores its extraction language.
  commit: (body: ImportCommitRequest) => request<ImportCommitResult>(localized('/import/commit'), body),

  createPlan: (prompt: string, idempotencyKey: string = crypto.randomUUID()) =>
    request<PlanningSessionView>('/planning/sessions', { prompt, idempotencyKey, locale: getLocale() }),
  plan: (id: string) => request<PlanningSessionView>(localized(plan(id))),
  answer: (id: string, expectedVersion: number, questionId: Question, value: string) =>
    request<PlanningSessionView>(localized(`${plan(id)}/answers`), { expectedVersion, questionId, value }, 'PATCH'),
  generate: (id: string, expectedVersion: number, idempotencyKey: string = crypto.randomUUID()) =>
    request<PlanningJobView>(`${plan(id)}/generate`, { expectedVersion, idempotencyKey, locale: getLocale() }),
  job: (id: string) => request<PlanningJobView>(localized(`/planning/jobs/${encodeURIComponent(id)}`)),
  adopt: (id: string, draftVersion: number, startDate?: string) =>
    request<{ session: PlanningSessionView; tripId: string | null }>(localized(`${plan(id)}/adopt`), { draftVersion, startDate }),

  adjust: (id: string, body: AdjustmentRequest) => request<AdjustmentPreview>(`${trip(id)}/adjustments/propose`, {
    ...body, idempotencyKey: body.idempotencyKey ?? crypto.randomUUID(), locale: getLocale(),
  }),
  applyAdjustment: (id: string, changeId: string, expectedRevision: number) =>
    request<AdjustmentPreview>(`${trip(id)}/adjustments/${encodeURIComponent(changeId)}/apply`, { expectedRevision }),
  undoAdjustment: (id: string, changeId: string) =>
    request<{ undone: true }>(`${trip(id)}/changes/${encodeURIComponent(changeId)}/undo`, {}),

  optimize: (id: string, options: OptimizeRequest = {}) => request<TripOptimization>(`${trip(id)}/optimize`, {
    ...options, locale: getLocale(), stream: true, idempotencyKey: options.idempotencyKey ?? crypto.randomUUID(),
  } satisfies OptimizeRequest),
  stream,
  optimization: (id: string, optId: string) => request<TripOptimization>(localized(optimizationPath(id, optId))),
  preview: (id: string, optId: string, body: PreviewOptimizationRequest) =>
    request<OptimizationPreview>(`${optimizationPath(id, optId)}/preview`, body),
  apply: (id: string, optId: string, body: ApplyOptimizationRequest) =>
    request<OptimizationChangeResponse>(localized(`${optimizationPath(id, optId)}/apply`), body),
  undo: (id: string, optId: string, body: UndoOptimizationRequest = {}) =>
    request<OptimizationChangeResponse>(localized(`${optimizationPath(id, optId)}/undo`), body),
};
