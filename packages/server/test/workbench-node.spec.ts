import { isLocked, NodeType, transferBuffer } from '@huaixu/shared';
import { describe, expect, it, vi } from 'vitest';
import { NodeService } from '../src/node/node.service';

const anchor = { anchorKind: 'departure', fixedAnchor: true, bufferMinutes: 55 };
const booking = { ...anchor, locked: true, isLocked: true, city: '杭州' };

function setup() {
  const trip = { id: 'trip', userId: 'guest', revision: 3 };
  const node = {
    id: 'train', tripId: trip.id, type: NodeType.TRANSPORT, title: '杭州东站高铁', metadata: { ...booking },
    startTime: new Date('2026-12-14T17:10:00+08:00'), endTime: new Date('2026-12-14T18:10:00+08:00'),
    createdAt: new Date(), updatedAt: new Date(),
  };
  const tx = {
    trip: { updateMany: vi.fn(async ({ where, data }) => {
      if (where.id !== trip.id || where.revision !== trip.revision) return { count: 0 };
      trip.revision += data.revision.increment;
      return { count: 1 };
    }) },
    tripNode: {
      findUnique: vi.fn(async () => ({ ...node, trip })),
      update: vi.fn(async ({ data }) => {
        node.metadata = data.metadata;
        return { ...node };
      }),
    },
  };
  const db = { ...tx, $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) };
  const analysis = { recomputeAndPersist: vi.fn().mockResolvedValue({}) };
  const service = new NodeService(db as never, analysis as never);
  return { service, trip, tx, analysis };
}

describe('workbench node updates', () => {
  it('suspends all anchor fields on unlock and restores the original boarding buffer on relock', async () => {
    const { service, trip, analysis } = setup();
    const unlocked = await service.update('train', 'guest', { isLocked: false, expectedRevision: 3 }, trip.id);
    expect(unlocked.node.metadata).toEqual({ locked: false, isLocked: false, city: '杭州', unlockedAnchor: anchor });
    expect(isLocked(unlocked.node)).toBe(false);
    expect(transferBuffer(unlocked.node, 'before')).toBe(0);
    const locked = await service.update('train', 'guest', { isLocked: true, expectedRevision: 4 }, trip.id);
    expect(locked.node.metadata).toEqual(booking);
    expect(isLocked(locked.node)).toBe(true);
    expect(transferBuffer(locked.node, 'before')).toBe(55);
    expect(trip.revision).toBe(5);
    expect(analysis.recomputeAndPersist).toHaveBeenCalledTimes(2);
  });

  it.each([['different-trip', 3, 404], ['trip', 2, 409]] as const)(
    'rejects trip %s at revision %i before writing', async (id, expectedRevision, status) => {
      const { service, trip, tx, analysis } = setup();
      await expect(service.update('train', 'guest', { isLocked: false, expectedRevision }, id)).rejects.toMatchObject({ status });
      expect(tx.tripNode.update).not.toHaveBeenCalled();
      expect(analysis.recomputeAndPersist).not.toHaveBeenCalled();
      expect(trip.revision).toBe(3);
    },
  );

  it.each(['done', 'skipped'])('keeps the booking locked after marking it %s in Today', async executionStatus => {
    const { service, trip, tx } = setup();
    const metadata = { ...booking, executionStatus };
    const result = await service.update('train', 'guest', { metadata, expectedRevision: 3 }, trip.id);
    expect(result.node.metadata).toEqual(metadata);
    await expect(service.update('train', 'guest', { isLocked: false, expectedRevision: 4 }, trip.id)).rejects.toMatchObject({ status: 409 });
    expect(tx.tripNode.update).toHaveBeenCalledOnce();
  });
});
