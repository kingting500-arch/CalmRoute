import type { ShareView, Trip, TripOptimization } from '@huaixu/shared';
import type { Dexie, Table } from 'dexie';
import type { OnTripDraft } from './ontrip';

export { delayUnlockedNodes as shiftLate, isLocked as isFixed } from '@huaixu/shared';

export interface Snapshot<T> {
  value: T;
  savedAt: number;
}

type Snapshots = Dexie & {
  trips: Table<Snapshot<Trip>, [string, string]>;
  today: Table<OnTripDraft, [string, string]>;
  optimizations: Table<Snapshot<TripOptimization>, [string, string, string]>;
  shares: Table<Snapshot<ShareView>, string>;
};

async function openSnapshots() {
  // Keep IndexedDB out of the initial landing-page bundle. Workbox precaches the chunk.
  const { default: Database } = await import('dexie');
  const db = new Database('CalmRoute') as Snapshots;
  db.version(1).stores({ trips: ',value.userId', optimizations: '', shares: '' });
  db.version(2).stores({ today: '' });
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
  return cached(async db => {
    const local = await db.today.get([guestId, id]);
    return local ? { value: local.value, savedAt: local.savedAt } : db.trips.get([guestId, id]);
  });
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

// Keep the pending snapshot separate: background GETs may refresh the synced
// itinerary, but must not erase offline actions or advance its last-sync clock.
export function readOnTrip(guestId: string, id: string) {
  return cached(db => db.today.get([guestId, id]));
}

export async function saveOnTrip(draft: OnTripDraft) {
  const { userId, id } = draft.value;
  return Boolean(await cached(db => db.today.put(draft, [userId, id])));
}

export async function clearOnTrip(guestId: string, id: string) {
  await cached(db => db.today.delete([guestId, id]));
}
