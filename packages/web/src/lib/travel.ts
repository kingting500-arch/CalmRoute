import type { DemoSlug, SupportedLocale, Trip, TripOptimization } from '@huaixu/shared';
import { api, ApiError, getGuestId, isUnavailable } from './api';
import { getDemoSummaries, getRecordedDemo } from './demo-bundle';
import {
  deleteShare, listSavedTrips, readOptimization, readShare, readTrip,
  saveOptimization, saveShare, saveTrip, type Snapshot,
} from './offline';

export type Reading<T> = { value: T; savedAt?: number; recorded?: boolean };
const ownerKey = 'calmroute.lastGuest';
function owner() {
  const active = getGuestId();
  try {
    if (active) localStorage.setItem(ownerKey, active);
    return active ?? localStorage.getItem(ownerKey) ?? '';
  } catch { return active ?? ''; }
}

// A 401, rejected revision, missing trip or revoked share is authoritative.
// Restrict fallback to transport failures and unavailable services.
async function networkFirst<T>(
  fetchValue: () => Promise<T>,
  save: (value: T) => Promise<void>,
  read: () => Promise<Snapshot<T> | undefined>,
): Promise<Reading<T>> {
  try {
    if (!navigator.onLine) throw new ApiError(0);
    const value = await fetchValue();
    await save(value);
    return { value };
  } catch (error) {
    if (isUnavailable(error)) {
      const snapshot = await read();
      if (snapshot) return snapshot;
    }
    throw error;
  }
}

export async function myTrips() {
  try {
    if (!navigator.onLine) throw new ApiError(0);
    const trips = await api.listTrips();
    owner();
    return trips;
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    const lastGuest = owner();
    return lastGuest ? listSavedTrips(lastGuest) : [];
  }
}

export function recording(id: string, locale: SupportedLocale) {
  const demo = getDemoSummaries(locale).find(item => 'recorded-' + item.slug === id);
  return demo && getRecordedDemo(demo.slug, locale);
}

export async function openDemo(slug: DemoSlug, locale: SupportedLocale) {
  try {
    if (!navigator.onLine) throw new ApiError(0);
    const demo = await api.cloneDemo(slug);
    await Promise.all([saveTrip(owner(), demo.trip), saveOptimization(owner(), demo.optimization)]);
    return demo;
  } catch (error) {
    if (!isUnavailable(error) && !(error instanceof ApiError && error.status === 429)) throw error;
    return getRecordedDemo(slug, locale);
  }
}

export async function loadTrip(id: string, locale: SupportedLocale): Promise<Reading<Trip>> {
  const demo = recording(id, locale);
  if (demo) return { value: demo.trip, recorded: true };
  return networkFirst(
    async () => (await api.getTrip(id)).trip,
    trip => saveTrip(owner(), trip), () => readTrip(owner(), id),
  );
}

export async function loadProof(id: string, optId: string, locale: SupportedLocale): Promise<Reading<TripOptimization>> {
  const demo = recording(id, locale);
  if (demo) {
    if (demo.optimization.id !== optId) throw new ApiError(404);
    return { value: demo.optimization, recorded: true };
  }
  return networkFirst(
    () => api.optimization(id, optId),
    value => saveOptimization(owner(), value), () => readOptimization(owner(), id, optId),
  );
}

export async function loadShare(token: string) {
  try {
    return await networkFirst(() => api.share(token), view => saveShare(token, view), () => readShare(token));
  } catch (error) {
    if (error instanceof ApiError && [403, 404, 410].includes(error.status)) await deleteShare(token);
    throw error;
  }
}
