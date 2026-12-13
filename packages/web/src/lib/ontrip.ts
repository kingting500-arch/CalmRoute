import {
  dayKey, delayUnlockedNodes, isCommute, routeBetween, transferBuffer,
  type Trip, type TripNode, type TripInsight,
} from '@huaixu/shared';
import { api, ApiError } from './api';
import type { Snapshot } from './offline';
import { demoFacts } from './workbench';

export type StopAction = 'done' | 'skipped' | 'delay30';
type Edit = { nodeId: string; expectedRevision: number } & (
  | { action: 'done' | 'skipped'; metadata: TripNode['metadata'] }
  | { action: 'delay30'; selectedDate: string; fromTime: string; idempotencyKey: string;
      times: Pick<TripNode, 'id' | 'startTime' | 'endTime'>[] }
);
export interface OnTripDraft extends Snapshot<Trip> {
  pending: Edit[];
}

export function completed(node: TripNode) {
  const status = node.metadata.executionStatus;
  return status === 'done' || status === 'skipped' ? status : undefined;
}

export function todayStops(trip: Trip, now: number, insight?: TripInsight) {
  const zone = trip.timeZone ?? 'Asia/Shanghai';
  const all = [...(trip.nodes ?? [])].sort((a, b) =>
    Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder);
  const today = dayKey(new Date(now).toISOString(), zone);
  const date = today < trip.startDate || today > trip.endDate
    ? all.length ? dayKey(all[0].startTime, zone) : trip.startDate : today;
  const preview = date !== today;
  const day = all.filter(node => dayKey(node.startTime, zone) === date);
  const stops = day.filter(node => !isCommute(node));
  const [current, next] = stops.filter(node => !completed(node) && (preview || Date.parse(node.endTime) > now));
  const rest = stops.filter(node => node !== current && node !== next);
  const explicit = next && day.slice(day.indexOf(current) + 1, day.indexOf(next)).find(isCommute);
  const demo = trip.origin === 'demo';
  const facts = demo ? demoFacts(trip) : insight?.facts ?? {};
  const route = next && routeBetween(current, next, facts, trip.metadata?.preferredTransport);
  const source = route?.verified ? demo ? 'recorded' : 'measured' : explicit ? 'scheduled' : 'estimated';
  const minutes = explicit && !route?.verified
    ? Math.ceil((Date.parse(explicit.endTime) - Date.parse(explicit.startTime)) / 60_000)
    : route?.minutes ?? null;
  const leaveBy = minutes == null ? null
    : Math.min(explicit ? Date.parse(explicit.startTime) : Infinity,
      Date.parse(next.startTime) - (minutes + transferBuffer(next, 'before')) * 60_000);
  return { zone, date, preview, current, next, rest, source, minutes, leaveBy } as const;
}

// The revision stays at the last successful sync. Every queued action consumes
// exactly one revision, even if the delay changes several nodes.
export function editOnTrip(draft: OnTripDraft, node: TripNode, action: StopAction): OnTripDraft | null {
  const { value, pending } = draft;
  const expectedRevision = (value.revision ?? 1) + pending.length;
  const nodes = value.nodes ?? [];
  let changed: TripNode[];
  let edit: Edit;
  if (action === 'delay30') {
    const zone = value.timeZone ?? 'Asia/Shanghai';
    const selectedDate = dayKey(node.startTime, zone);
    const now = new Date(Date.now()).toISOString();
    const fromTime = selectedDate === dayKey(now, zone) ? now : node.startTime;
    changed = delayUnlockedNodes(nodes, fromTime, zone);
    const times = changed.filter((stop, i) => stop !== nodes[i]).map(({ id, startTime, endTime }) => ({ id, startTime, endTime }));
    if (!times.length) return null;
    edit = { nodeId: node.id, action, expectedRevision, selectedDate, fromTime,
      idempotencyKey: crypto.randomUUID(), times };
  } else {
    const metadata = { ...node.metadata, executionStatus: action };
    changed = nodes.map(stop => stop.id === node.id ? { ...stop, metadata } : stop);
    edit = { nodeId: node.id, action, metadata, expectedRevision };
  }
  return { ...draft, value: { ...value, nodes: changed }, pending: [...pending, edit] };
}

export async function syncOnTrip(tripId: string, edit: Edit) {
  if (edit.action !== 'delay30') {
    const { nodeId, metadata, expectedRevision } = edit;
    await api.patchNode(tripId, nodeId, { metadata, expectedRevision });
    return;
  }
  const { times, ...request } = edit;
  const preview = await api.adjust(tripId, request);
  if (preview.expectedRevision !== edit.expectedRevision || preview.changes.length !== times.length
    || !times.every(({ id, startTime, endTime }) => preview.changes.some(({ nodeId, after }) =>
      nodeId === id && Date.parse(after.startTime) === Date.parse(startTime) && Date.parse(after.endTime) === Date.parse(endTime)))) {
    throw new ApiError(409);
  }
  if (!preview.resultRevision) await api.applyAdjustment(tripId, preview.id, edit.expectedRevision);
}
