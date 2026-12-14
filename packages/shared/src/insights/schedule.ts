import { NodeType } from '../enums/nodeType';
import type { TripSnapshot } from '../types/insight';
import type { TripNode } from '../types/node';
import type { ScheduleFacts } from '../types/optimization';
import type { PreferredTransport } from '../types/trip';

export const MINUTE_MS = 60_000;

export function compareTripNodes(a: TripNode, b: TripNode): number {
  const time = Date.parse(a.startTime) - Date.parse(b.startTime);
  if (time !== 0) return time;
  const order = a.sortOrder - b.sortOrder;
  return order !== 0 ? order : a.id.localeCompare(b.id);
}

function validTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format(0);
    return timeZone;
  } catch {
    return 'UTC';
  }
}

// Reuse the current trip's formatter across repeated solver evaluations.
let localFormatter: { zone: string; formatter: Intl.DateTimeFormat } | undefined;
function zonedParts(value: string, timeZone: string): Record<string, string> {
  if (localFormatter?.zone !== timeZone) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: validTimeZone(timeZone),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    localFormatter = { zone: timeZone, formatter };
  }
  return localFormatter.formatter.formatToParts(new Date(value)).reduce<Record<string, string>>((result, part) => {
    if (part.type !== 'literal') result[part.type] = part.value;
    return result;
  }, {});
}

export function dayKey(value: string, timeZone: string): string {
  const parts = zonedParts(value, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function minuteOfDay(value: string, timeZone: string): number {
  const parts = zonedParts(value, timeZone);
  return Number(parts.hour) * 60 + Number(parts.minute);
}

export function parseClock(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
}

export function getDaySpan(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

export function durationMs(node: TripNode): number {
  return Date.parse(node.endTime) - Date.parse(node.startTime);
}

type ScheduleNode = Pick<TripNode, 'title' | 'location' | 'type' | 'isLocked'> & Partial<Pick<TripNode, 'metadata'>>;

export function isLocked(node: Pick<ScheduleNode, 'metadata' | 'isLocked'>): boolean {
  const meta = node.metadata ?? {};
  return node.isLocked === true || meta.locked === true || meta.isLocked === true
    || meta.fixedAnchor === true || meta.anchorKind != null
    || meta.executionStatus === 'done' || meta.executionStatus === 'skipped';
}

export function isBuffer(node: ScheduleNode): boolean {
  return node.metadata?.kind === 'buffer' || node.metadata?.isBuffer === true
    || (isLocked(node) && (node.title.endsWith('预留缓冲') || node.title === '抵达与转换安排的余地'));
}

export function isRest(node: ScheduleNode): boolean {
  return node.type === NodeType.ACCOMMODATION || isBuffer(node) || node.metadata?.kind === 'rest'
    || (node.type === NodeType.FREE_TIME && !node.location.trim() && !isLocked(node)
      && node.metadata?.outdoor !== true && node.metadata?.isOutdoor !== true);
}

export function isCommute(node: ScheduleNode): boolean {
  if (node.metadata?.anchorKind != null || node.metadata?.fixedAnchor === true) return false;
  return node.type === NodeType.TRANSPORT && !isBuffer(node) && (
    node.metadata?.kind === 'commute' || node.metadata?.isCommute === true
    || node.metadata?.source === 'insight_recommendation' || node.metadata?.fromNodeId != null
    || (!isLocked(node) && node.title.startsWith('前往'))
  );
}

export function isStop(node: ScheduleNode): boolean {
  return !isCommute(node) && (!isRest(node) || node.type === NodeType.ACCOMMODATION);
}

export function groupDays(nodes: TripNode[], timeZone: string): Map<string, TripNode[]> {
  const days = new Map<string, TripNode[]>();
  for (const node of nodes) {
    const day = dayKey(node.startTime, timeZone);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(node);
  }
  return days;
}

/** Earliest flexible departure on this local day. An early booking is not permission to start earlier. */
export function departureFloor(snapshot: TripSnapshot, day: TripNode[]): number {
  const standard = snapshot.metadata?.lateStart ? 600 : snapshot.metadata?.travelerProfile === 'family' ? 540
    : snapshot.metadata?.pace === 'relaxed' ? 510 : 480;
  return day.reduce((floor, node) => !isLocked(node) && isStop(node) && node.type !== NodeType.ACCOMMODATION
    ? Math.min(floor, minuteOfDay(node.startTime, snapshot.timeZone)) : floor, standard);
}

/** Classify against the original visit, never the solver's proposed time. */
export function mealWindow(node: TripNode, timeZone: string) {
  if (node.type !== NodeType.DINING) return;
  const lunch = { open: 660, latestStart: 870, close: 885 };
  const dinner = { open: 1020, latestStart: 1230, close: 1260 };
  const text = node.title + ' ' + node.notes;
  if (/午饭|午飯|午餐|中饭|中飯|中餐|lunch/i.test(text)) return lunch;
  if (/晚饭|晚飯|晚餐|dinner/i.test(text)) return dinner;
  const at = minuteOfDay(node.startTime, timeZone);
  return [lunch, dinner].find(window => at >= window.open && at <= window.latestStart);
}

type Coordinates = Pick<TripNode, 'latitude' | 'longitude'>;
export function distanceKm(a: Coordinates, b: Coordinates): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null;
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const earthKm = 6371;
  const latitude = radians(b.latitude - a.latitude);
  const longitude = radians(b.longitude - a.longitude);
  const value = Math.sin(latitude / 2) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitude / 2) ** 2;
  return earthKm * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(Math.max(0, 1 - value)));
}

export function estimateMinutes(a: Coordinates, b: Coordinates, mode?: PreferredTransport): number | null {
  const km = distanceKm(a, b);
  if (km == null || !Number.isFinite(km)) return null;
  // Match the provider's urban fallback, with transfers included in the mixed average.
  const kmPerHour = mode === 'mixed' ? 12 : mode === 'public' ? 18 : 30;
  return Math.ceil(km / kmPerHour * 60);
}

type Endpoint = Coordinates & Pick<TripNode, 'id'>;
export function routeBetween(from: Endpoint, to: Endpoint, facts: ScheduleFacts, mode?: PreferredTransport) {
  const matrix = facts.travelMinutes;
  const minutes = typeof matrix === 'function' ? matrix(from.id, to.id) : matrix?.[from.id]?.[to.id];
  const route = minutes == null
    ? facts.routes?.find(fact => fact.fromNodeId === from.id && fact.toNodeId === to.id)
    : undefined;
  const supplied = minutes ?? route?.durationMinutes;
  if (supplied != null && Number.isFinite(supplied) && supplied >= 0) {
    return { minutes: Math.ceil(supplied), verified: minutes != null || route?.source === 'tencent_map' };
  }
  return { minutes: estimateMinutes(from, to, mode), verified: false };
}
