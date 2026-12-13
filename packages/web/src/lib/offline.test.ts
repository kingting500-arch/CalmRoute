import 'fake-indexeddb/auto';
import type { ShareView } from '@huaixu/shared';
import { describe, expect, it } from 'vitest';
import { getRecordedDemo } from './demo-bundle';
import {
  deleteShare, listSavedTrips, readOptimization, readShare, readTrip,
  saveOptimization, saveShare, saveTrip,
} from './offline';

const { trip, optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
const { id, userId } = trip;

describe('offline snapshots', () => {
  it('scopes full trips to the owner and resists stale or partial updates', async () => {
    await saveTrip(userId, trip);
    await saveTrip('other', trip);
    await saveTrip(userId, { ...trip, nodes: undefined });
    await saveTrip(userId, { ...trip, revision: 0, nodes: [] });
    expect(await readTrip(userId, id)).toEqual({ value: trip, savedAt: expect.any(Number) });
    expect(await listSavedTrips(userId)).toEqual([trip]);
    expect(await listSavedTrips('other')).toEqual([]);
    expect(await readTrip('other', id)).toBeUndefined();
  });

  it('keys a preview by guest, trip and optimization, retaining the latest proof', async () => {
    await saveOptimization(userId, optimization);
    await saveOptimization(userId, { ...optimization, proof: null, updatedAt: '2025-01-01T00:00:00Z' });
    expect((await readOptimization(userId, id, optimization.id))?.value).toEqual(optimization);
    expect(await readOptimization(userId, 'other', optimization.id)).toBeUndefined();
    expect(await readOptimization('other', id, optimization.id)).toBeUndefined();
  });

  it('keeps public snapshots separate and forgets a revoked link', async () => {
    const share: ShareView = {
      trip: {
        id, title: trip.title, destination: trip.destination, status: trip.status, coverImage: '',
        startDate: trip.startDate, endDate: trip.endDate, timeZone: 'Asia/Shanghai',
        comfortScore: null, metadata: {}, nodes: [],
      },
      user: { nickname: 'Guest', avatarUrl: '' }, proof: null,
      analysis: { comfortScore: null, risks: [] },
      overview: { completionPercent: 0, pendingCount: 0, riskCount: 0, unresolvedCount: 0, nodeCount: 0, checklist: [] },
    };
    await saveShare('public', share);
    expect((await readShare('public'))?.value).toEqual(share);
    await deleteShare('public');
    expect(await readShare('public')).toBeUndefined();
  });

  it('does not reject the caller when IndexedDB cannot persist a value', async () => {
    const nodes = [{ ...trip.nodes[0], metadata: { uncloneable: () => 1 } }];
    await saveTrip(userId, { ...trip, id: 'uncloneable', nodes });
    expect(await readTrip(userId, 'uncloneable')).toBeUndefined();
  });
});
