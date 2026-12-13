import type { ShareView, Trip, TripNode, TripOptimization } from '@huaixu/shared';
import type { Dexie, Table } from 'dexie';

export interface Snapshot<T> {
  value: T;
  savedAt: number;
}

type Snapshots = Dexie & {
  trips: Table<Snapshot<Trip>, [string, string]>;
  optimizations: Table<Snapshot<TripOptimization>, [string, string, string]>;
  shares: Table<Snapshot<ShareView>, string>;
};

async function openSnapshots() {
  // Keep IndexedDB out of the initial landing-page bundle. Workbox precaches the chunk.
  const { default: Database } = await import('dexie');
  const db = new Database('CalmRoute') as Snapshots;
  db.version(1).stores({ trips: ',value.userId', optimizations: '', shares: '' });
  return db;
}

let database: Promise<Snapshots> | undefined;

// Blocked storage and quota errors must not turn a successful API call into a failure.
async function cached<T>(operation: (db: Snapshots) => Promise<T>): Promise<T | undefined> {
  try {
    database ??= openSnapshots();
    return await operation(await database);
  } catch {
    return undefined;
  }
}

export async function saveTrip(guestId: string, value: Trip) {
  // GET /trips summaries must never replace the full offline itinerary.
  if (!guestId || guestId !== value.userId || !value.nodes) return;
  await cached(db => db.transaction('rw', db.trips, async () => {
    const key: [string, string] = [guestId, value.id];
    const previous = await db.trips.get(key);
    if ((previous?.value.revision ?? 0) > (value.revision ?? 0)) return;
    await db.trips.put({ value, savedAt: Date.now() }, key);
  }));
}

export function readTrip(guestId: string, id: string) {
  return cached(db => db.trips.get([guestId, id]));
}

export async function listSavedTrips(guestId: string): Promise<Trip[]> {
  const rows = await cached(db => db.trips.where('value.userId').equals(guestId).toArray());
  return (rows ?? []).map(row => row.value).sort((a, b) => b.startDate.localeCompare(a.startDate));
}

export async function saveOptimization(guestId: string, value: TripOptimization) {
  if (!guestId) return;
  await cached(db => db.transaction('rw', db.optimizations, async () => {
    const key: [string, string, string] = [guestId, value.tripId, value.id];
    const previous = await db.optimizations.get(key);
    if (previous && Date.parse(previous.value.updatedAt) > Date.parse(value.updatedAt)) return;
    await db.optimizations.put({ value, savedAt: Date.now() }, key);
  }));
}

export function readOptimization(guestId: string, tripId: string, optId: string) {
  return cached(db => db.optimizations.get([guestId, tripId, optId]));
}

export async function saveShare(token: string, value: ShareView) {
  await cached(db => db.shares.put({ value, savedAt: Date.now() }, token));
}

export function readShare(token: string) {
  return cached(db => db.shares.get(token));
}

export async function deleteShare(token: string) {
  await cached(db => db.shares.delete(token));
}

// Same lock semantics as shared/insights/schedule, including legacy metadata.
export function isFixed({ isLocked, metadata }: TripNode): boolean {
  return isLocked === true || metadata.locked === true || metadata.isLocked === true
    || metadata.fixedAnchor === true || metadata.anchorKind != null
    || metadata.executionStatus === 'done' || metadata.executionStatus === 'skipped';
}

function reserveBefore(node: TripNode): number {
  const { anchorKind, bufferMinutes, kind, isBuffer } = node.metadata;
  if (anchorKind === 'arrival' || kind === 'buffer' || isBuffer) return 0;
  if (typeof bufferMinutes === 'number') return Math.max(0, bufferMinutes);
  return node.type === 'TRANSPORT' ? 30 : 0;
}

/** A local preview only. Work backwards so an immovable stop also protects its approach. */
export function shiftLate(nodes: TripNode[], fromTime: string, timeZone: string): TripNode[] {
  const delay = 30 * 60_000;
  const now = Date.parse(fromTime);
  const calendar = new Intl.DateTimeFormat('en', { timeZone });
  const today = calendar.format(now);
  const result = [...nodes];
  const order = nodes.map((node, i) => ({ i, start: Date.parse(node.startTime), end: Date.parse(node.endTime) }))
    .sort((a, b) => b.start - a.start);

  let nextStart = Infinity;
  for (const { i, start, end } of order) {
    const node = nodes[i];
    if (isFixed(node)) {
      nextStart = Math.min(nextStart, start - reserveBefore(node) * 60_000);
    } else if (end > now && end + delay <= nextStart && calendar.format(start) === today
      && calendar.format(end + delay - 1) === today) {
      // End times are exclusive, so 24:00 is a valid end for today's last stop.
      result[i] = {
        ...node,
        startTime: new Date(start + delay).toISOString(),
        endTime: new Date(end + delay).toISOString(),
      };
      nextStart = start + delay;
    } else {
      nextStart = Math.min(nextStart, start);
    }
  }
  return result;
}
