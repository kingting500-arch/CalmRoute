import type { QueryClient } from '@tanstack/react-query';
import type { TripOptimization, SupportedLocale } from '@huaixu/shared';
import { getGuestId } from './api';
import { saveOptimization } from './offline';
import { loadTrip } from './travel';

export async function refreshChange(cache: QueryClient, result: TripOptimization) {
  const proofKey = ['proof', result.tripId, result.id];
  const tripKey = ['trip', result.tripId];
  await Promise.all([cache.cancelQueries({ queryKey: proofKey }), cache.cancelQueries({ queryKey: tripKey })]);
  cache.setQueriesData({ queryKey: proofKey }, { value: result });
  void saveOptimization(getGuestId() ?? '', result);
  void cache.invalidateQueries({ queryKey: ['trips'] });
  void cache.invalidateQueries({ queryKey: tripKey });
}

// 409 can mean a failed subset verification or a newer trip. Re-read both
// records before deciding whether the user can safely try another selection.
export async function refreshConflict(cache: QueryClient, tripId: string, optId: string, locale: SupportedLocale) {
  await cache.invalidateQueries({ queryKey: ['trip', tripId], refetchType: 'none' });
  const [, trip] = await Promise.all([
    cache.invalidateQueries({ queryKey: ['proof', tripId, optId], refetchType: 'all' }),
    cache.fetchQuery({ queryKey: ['trip', tripId, locale], queryFn: () => loadTrip(tripId, locale) }).catch(() => undefined),
  ]);
  return trip?.value.revision;
}
