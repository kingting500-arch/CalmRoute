import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { TripInsight } from '@huaixu/shared';
import { InsightsService } from '../src/insights/insights.service';

function storedInsight(): TripInsight {
  return {
    schemaVersion: 1,
    engineVersion: 'test',
    snapshotId: 'snapshot-1',
    inputHash: 'hash',
    tripId: 'trip-1',
    tripRevision: 1,
    generatedAt: '2026-08-13T00:00:00.000Z',
    status: 'complete',
    readiness: { score: 100, missingKeys: [] },
    comfort: { score: 80, confidence: 'high' },
    analysis: { comfortScore: 80, risks: [] },
    overview: { completionPercent: 100, pendingCount: 0, riskCount: 0, unresolvedCount: 0, nodeCount: 1, checklist: [] },
    recommendations: [{
      id: 'rec-shift',
      kind: 'resolve_overlap',
      priority: 'blocking',
      sources: ['rules'],
      confidence: 'high',
      title: '后移',
      reason: '重叠',
      affectedNodeIds: ['node-1'],
      evidence: [],
      action: { mode: 'one_tap', label: '后移', operation: 'shift_node', params: { nodeId: 'node-1', shiftMinutes: 30 } },
    }],
    coverage: {
      rules: { status: 'complete' }, map: { status: 'not_requested' },
      weather: { status: 'not_requested' }, ai: { status: 'not_configured' },
    },
    attributions: [],
  };
}

function fixture(revision = 1) {
  const insight = storedInsight();
  const node = {
    id: 'node-1', tripId: 'trip-1', title: 'B', location: '', sortOrder: 1,
    startTime: new Date('2026-08-13T01:00:00.000Z'), endTime: new Date('2026-08-13T02:00:00.000Z'),
  };
  const tx = {
    insightApplication: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    trip: {
      findUnique: vi.fn().mockResolvedValue({ id: 'trip-1', userId: 'user-1', revision }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    tripInsightSnapshot: {
      findFirst: vi.fn().mockResolvedValue({ id: 'snapshot-1', tripId: 'trip-1', tripRevision: 1, result: insight }),
    },
    tripNode: {
      findFirst: vi.fn().mockResolvedValue(node),
      findMany: vi.fn(),
      update: vi.fn().mockResolvedValue(node),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  };
  const prisma = {
    insightApplication: { findUnique: vi.fn().mockResolvedValue(null) },
    trip: { findUnique: vi.fn().mockResolvedValue({ userId: 'user-1' }) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const analysis = { recomputeAndPersist: vi.fn().mockResolvedValue({}) };
  const service = new InsightsService(prisma as never, analysis as never, {} as never, {} as never);
  vi.spyOn(service, 'getInsights').mockResolvedValue(insight);
  return { service, prisma, tx, analysis, node, insight };
}

describe('recommendation application concurrency', () => {
  it('does not automatically move a user-fixed node', async () => {
    const { service, tx, node } = fixture();
    tx.tripNode.findFirst.mockResolvedValue({ ...node, metadata: { locked: true } });
    await expect(service.apply('trip-1', 'snapshot-1', 'rec-shift', 'user-1', { expectedTripRevision: 1, idempotencyKey: 'fixed-0001' })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
  });
  it('applies a server-stored action and atomically bumps the expected revision', async () => {
    const { service, prisma, tx, node } = fixture();
    const result = await service.apply('trip-1', 'snapshot-1', 'rec-shift', 'user-1', {
      expectedTripRevision: 1,
      idempotencyKey: 'request-0001',
    });
    expect(result.idempotent).toBe(false);
    expect(result.tripRevision).toBe(2);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(tx.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'trip-1', userId: 'user-1', revision: 1 },
    }));
    expect(tx.tripNode.update).toHaveBeenCalledWith({
      where: { id: 'node-1' },
      data: {
        startTime: new Date(node.startTime.getTime() + 30 * 60_000),
        endTime: new Date(node.endTime.getTime() + 30 * 60_000),
      },
    });
  });

  it('returns 409 before mutation when the trip revision changed', async () => {
    const { service, tx } = fixture(2);
    await expect(service.apply('trip-1', 'snapshot-1', 'rec-shift', 'user-1', {
      expectedTripRevision: 1,
      idempotencyKey: 'request-0002',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
  });

  it('returns the stored result for a repeated idempotency key without a second transaction', async () => {
    const { service, prisma } = fixture();
    prisma.insightApplication.findUnique.mockResolvedValue({
      id: 'application-1', tripId: 'trip-1', result: {
        applicationId: 'application-1', recommendationId: 'rec-shift', tripRevision: 2, appliedAt: '2026-08-13T00:00:00.000Z',
      },
    });
    const result = await service.apply('trip-1', 'snapshot-1', 'rec-shift', 'user-1', {
      expectedTripRevision: 1,
      idempotencyKey: 'request-0003',
    });
    expect(result.idempotent).toBe(true);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('transactionally applies a stored route order while preserving durations and gaps', async () => {
    const { service, tx, insight } = fixture();
    const nodes = [
      { id: 'a', tripId: 'trip-1', title: 'A', sortOrder: 0, startTime: new Date('2026-08-13T01:00:00Z'), endTime: new Date('2026-08-13T02:00:00Z') },
      { id: 'b', tripId: 'trip-1', title: 'B', sortOrder: 1, startTime: new Date('2026-08-13T03:00:00Z'), endTime: new Date('2026-08-13T04:30:00Z') },
      { id: 'c', tripId: 'trip-1', title: 'C', sortOrder: 2, startTime: new Date('2026-08-13T05:30:00Z'), endTime: new Date('2026-08-13T06:00:00Z') },
    ];
    insight.recommendations = [{
      id: 'rec-reorder',
      kind: 'route_reorder',
      priority: 'optional',
      sources: ['map'],
      confidence: 'high',
      title: '调整顺序',
      reason: '少走回头路',
      affectedNodeIds: ['a', 'b', 'c'],
      evidence: [],
      action: {
        mode: 'preview',
        label: '应用顺序',
        operation: 'reorder_nodes',
        params: { currentNodeIds: 'a,b,c', orderedNodeIds: 'a,c,b' },
      },
    }];
    tx.tripNode.findMany.mockResolvedValue(nodes);

    await service.apply('trip-1', 'snapshot-1', 'rec-reorder', 'user-1', {
      expectedTripRevision: 1,
      idempotencyKey: 'request-reorder-0001',
    });

    expect(tx.tripNode.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'a' },
      data: { startTime: new Date('2026-08-13T01:00:00Z'), endTime: new Date('2026-08-13T02:00:00Z'), sortOrder: 0 },
    });
    expect(tx.tripNode.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'c' },
      data: { startTime: new Date('2026-08-13T03:00:00Z'), endTime: new Date('2026-08-13T03:30:00Z'), sortOrder: 1 },
    });
    expect(tx.tripNode.update).toHaveBeenNthCalledWith(3, {
      where: { id: 'b' },
      data: { startTime: new Date('2026-08-13T04:30:00Z'), endTime: new Date('2026-08-13T06:00:00Z'), sortOrder: 2 },
    });
    expect(tx.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'trip-1', userId: 'user-1', revision: 1 },
    }));
  });
});
