import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { InsightEnrichments, NodeType, TripInsight } from '@huaixu/shared';
import { AnalysisService, INSIGHT_ENGINE_VERSION } from '../src/analysis/analysis.service';
import { PROVIDER_CACHE_VERSION } from '../src/insights/provider-cache.service';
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

function instant(time: string, day = '2026-08-13') {
  return new Date(`${day}T${time}:00+08:00`);
}

function visit(id: string, sortOrder: number, start: string, end: string, metadata: Record<string, unknown> = {}) {
  return {
    id, tripId: 'trip-1', type: NodeType.ATTRACTION, title: id.toUpperCase(), location: id,
    sortOrder, startTime: instant(start), endTime: instant(end), metadata, notes: '',
    latitude: null, longitude: null, createdAt: instant('00:00'), updatedAt: instant('00:00'),
  };
}

const locks = [
  { locked: true }, { isLocked: true }, { fixedAnchor: true }, { anchorKind: 'departure' },
  { executionStatus: 'done' }, { executionStatus: 'skipped' },
];

function fixture(revision = 1) {
  const insight = storedInsight();
  const node = visit('node-1', 1, '09:00', '10:00');
  const enrichments: InsightEnrichments = {};
  const tx = {
    insightApplication: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    trip: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'trip-1', userId: 'user-1', revision, timeZone: 'Asia/Shanghai',
        startDate: new Date('2026-08-13'), endDate: new Date('2026-08-14'), metadata: { preferredTransport: 'mixed' },
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    tripInsightSnapshot: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'snapshot-1', tripId: 'trip-1', tripRevision: 1, result: insight, enrichments,
        engineVersion: `${INSIGHT_ENGINE_VERSION}+providers.${PROVIDER_CACHE_VERSION}`,
      }),
    },
    tripNode: {
      findFirst: vi.fn().mockResolvedValue(node),
      findMany: vi.fn(),
      update: vi.fn().mockResolvedValue(node),
      updateMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  const prisma = {
    insightApplication: { findUnique: vi.fn().mockResolvedValue(null) },
    trip: { findUnique: vi.fn().mockResolvedValue({ userId: 'user-1' }) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const analysis = {
    toSnapshot: AnalysisService.prototype.toSnapshot,
    recomputeAndPersist: vi.fn().mockResolvedValue({}),
  };
  const service = new InsightsService(prisma as never, analysis as never, {} as never, {} as never);
  vi.spyOn(service, 'getInsights').mockResolvedValue(insight);
  const apply = () => service.apply('trip-1', 'snapshot-1', insight.recommendations[0].id, 'user-1', {
    expectedTripRevision: 1, idempotencyKey: 'apply-0001',
  });
  return { service, prisma, tx, analysis, node, insight, apply, enrichments };
}

describe('recommendation application concurrency', () => {
  it.each(locks)('refuses a direct shift for %j', async metadata => {
    const { service, tx, node } = fixture();
    tx.tripNode.findFirst.mockResolvedValue({ ...node, metadata });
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

});

function reorderFixture() {
  const context = fixture();
  const nodes = [
    visit('a', 0, '09:00', '10:00'),
    visit('b', 1, '11:00', '12:30'),
    visit('c', 2, '13:30', '14:00'),
  ];
  context.insight.recommendations[0] = {
    id: 'rec-reorder', kind: 'route_reorder', priority: 'optional', sources: ['map'], confidence: 'high',
    title: '调整顺序', reason: '少走回头路', affectedNodeIds: ['a', 'b', 'c'], evidence: [],
    action: {
      mode: 'preview', label: '应用顺序', operation: 'reorder_nodes',
      params: { currentNodeIds: 'a,b,c', orderedNodeIds: 'a,c,b' },
    },
  };
  context.tx.tripNode.findMany.mockResolvedValue(nodes);
  return { ...context, nodes };
}

function route(fromNodeId: string, toNodeId: string, durationMinutes: number) {
  return { fromNodeId, toNodeId, durationMinutes, confidence: 'high', source: 'tencent_map' } as const;
}

describe('P10 route reordering', () => {
  it('uses directed minutes and mixed-mode geocodes, preserving visit durations and assigning slot order', async () => {
    const { apply, tx, enrichments } = reorderFixture();
    enrichments.routes = [route('a', 'c', 12), route('b', 'c', 55)];
    enrichments.places = ['c', 'b'].map((nodeId, index) => ({
      nodeId, query: nodeId, normalizedAddress: nodeId, latitude: 0, longitude: index * 0.09,
      source: 'tencent_map', confidence: 'high',
    }));
    await apply();
    // a -> c uses 12 minutes. c -> b is ~10 km at 12 km/h, not the reverse b -> c route.
    expect(tx.tripNode.update.mock.calls.map(([call]) => call)).toEqual([
      { where: { id: 'c' }, data: { startTime: instant('10:12'), endTime: instant('10:42'), sortOrder: 1 } },
      { where: { id: 'b' }, data: { startTime: instant('11:33'), endTime: instant('13:03'), sortOrder: 2 } },
    ]);
    expect(tx.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'trip-1', userId: 'user-1', revision: 1 },
    }));
  });

  it('rewrites an explicit transfer and cascades beyond the reordered segment', async () => {
    const { apply, tx, enrichments, nodes } = reorderFixture();
    enrichments.routes = [route('a', 'c', 45), route('c', 'b', 60), route('b', 'd', 30)];
    tx.tripNode.findMany.mockResolvedValue([
      nodes[0], { ...visit('ab', 1, '10:00', '11:00', { kind: 'commute' }), type: NodeType.TRANSPORT },
      nodes[1], nodes[2], visit('d', 3, '14:00', '15:00'), visit('e', 4, '15:10', '16:00'),
    ]);
    await apply();
    expect(tx.tripNode.update).toHaveBeenCalledWith({
      where: { id: 'ab' },
      data: expect.objectContaining({
        title: '前往C', startTime: instant('10:00'), endTime: instant('10:45'),
        metadata: { kind: 'commute', fromNodeId: 'a', toNodeId: 'c', durationMinutes: 45 },
      }),
    });
    expect(tx.tripNode.update).toHaveBeenCalledWith({
      where: { id: 'e' }, data: { startTime: instant('15:25'), endTime: instant('16:15'), sortOrder: 4 },
    });
  });

  it('drops only the obsolete generated transfer when the new leg has zero travel time', async () => {
    const { apply, tx, enrichments, nodes } = reorderFixture();
    enrichments.routes = [route('a', 'c', 0), route('c', 'b', 12)];
    tx.tripNode.findMany.mockResolvedValue([
      nodes[0], { ...visit('ab', 1, '10:00', '11:00', { kind: 'commute' }), type: NodeType.TRANSPORT },
      nodes[1], nodes[2],
    ]);
    await apply();
    expect(tx.tripNode.deleteMany).toHaveBeenCalledWith({ where: { tripId: 'trip-1', id: { in: ['ab'] } } });
    expect(tx.tripNode.update).toHaveBeenCalledWith({
      where: { id: 'c' }, data: { startTime: instant('10:00'), endTime: instant('10:30'), sortOrder: 1 },
    });
  });

  it('refuses to push an outside fixed appointment or persist any partial reorder', async () => {
    const { apply, nodes, tx, enrichments } = reorderFixture();
    nodes.push(visit('fixed', 3, '14:00', '15:00', { fixedAnchor: true }));
    enrichments.routes = [route('a', 'c', 60), route('c', 'b', 60), route('b', 'fixed', 5)];
    await expect(apply()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
    expect(tx.insightApplication.create).not.toHaveBeenCalled();
  });

  it('rejects a recomputed route that crosses local midnight', async () => {
    const { apply, tx, enrichments } = reorderFixture();
    enrichments.routes = [route('a', 'c', 850)];
    await expect(apply()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
  });
});

function commuteFixture() {
  const context = fixture();
  context.insight.recommendations[0] = {
    id: 'rec-commute', kind: 'add_commute', priority: 'important', sources: ['map'], confidence: 'high',
    title: '补路程', reason: '通勤时间不足', affectedNodeIds: ['a', 'b'], evidence: [],
    action: {
      mode: 'preview', label: '预览补路程', operation: 'insert_commute_and_shift',
      params: { fromNodeId: 'a', toNodeId: 'b', durationMinutes: 30 },
    },
  };
  const nodes = [
    visit('a', 0, '09:00', '10:00'), visit('b', 1, '10:05', '11:05'),
    visit('c', 2, '11:10', '12:10'), visit('d', 3, '12:20', '12:50'),
  ];
  context.tx.tripNode.findMany.mockResolvedValue(nodes);
  return { ...context, nodes };
}

describe('P9 commute insertion', () => {
  it('shifts all three later visits by the missing 25 minutes, keeping gaps and the next local day intact', async () => {
    const { apply, tx, nodes } = commuteFixture();
    nodes.push({
      ...visit('tomorrow', 4, '00:05', '01:05'),
      startTime: instant('00:05', '2026-08-14'), endTime: instant('01:05', '2026-08-14'),
    });
    await apply();
    expect(tx.tripNode.findMany).toHaveBeenCalledWith({
      where: { tripId: 'trip-1' }, orderBy: [{ startTime: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    });
    expect(tx.tripNode.update.mock.calls.map(([{ where, data }]) => [where.id, data.startTime, data.endTime])).toEqual([
      ['b', instant('10:30'), instant('11:30')], ['c', instant('11:35'), instant('12:35')],
      ['d', instant('12:45'), instant('13:15')],
    ]);
    expect(tx.tripNode.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      type: NodeType.TRANSPORT, startTime: instant('10:00'), endTime: instant('10:30'),
      metadata: expect.objectContaining({ fromNodeId: 'a', toNodeId: 'b', durationMinutes: 30 }),
    }) });
  });

  it.each(locks)('rolls back when a later visit with %j blocks the cascade', async metadata => {
    const { apply, tx, nodes, analysis } = commuteFixture();
    nodes[3].metadata = metadata;
    await expect(apply()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
    expect(tx.tripNode.create).not.toHaveBeenCalled();
    expect(tx.insightApplication.create).not.toHaveBeenCalled();
    expect(analysis.recomputeAndPersist).not.toHaveBeenCalled();
  });

  it('leaves a fixed slot and later appointments alone if the delay fits', async () => {
    const { apply, tx, nodes } = commuteFixture();
    nodes[2] = visit('c', 2, '11:30', '12:10', { anchorKind: 'activity' });
    await apply();
    expect(tx.tripNode.update).toHaveBeenCalledTimes(1);
    expect(tx.tripNode.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'b' } }));
  });

  it('rejects a delay that pushes only the last end time beyond local midnight', async () => {
    const { apply, tx, nodes } = commuteFixture();
    nodes[3] = visit('d', 3, '23:00', '23:45');
    await expect(apply()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.tripNode.update).not.toHaveBeenCalled();
    expect(tx.tripNode.create).not.toHaveBeenCalled();
  });
});
