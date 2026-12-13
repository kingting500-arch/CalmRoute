import { describe, expect, it } from 'vitest';
import {
  buildCoreInsight,
  compareTripNodes,
  mergeInsightEnrichments,
  NodeType,
  TripNode,
  TripSnapshot,
} from '../src';

const context = {
  snapshotId: 'snapshot-1',
  inputHash: 'input-1',
  generatedAt: '2026-08-12T00:00:00.000Z',
  engineVersion: 'test',
};

function node(id: string, startTime: string, endTime: string, patch: Partial<TripNode> = {}): TripNode {
  return {
    id,
    tripId: 'trip-1',
    type: NodeType.ATTRACTION,
    title: id,
    location: '上海',
    latitude: 31.23,
    longitude: 121.47,
    startTime,
    endTime,
    sortOrder: 0,
    notes: '',
    metadata: {},
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...patch,
  };
}

function snapshot(nodes: TripNode[], patch: Partial<TripSnapshot> = {}): TripSnapshot {
  return {
    tripId: 'trip-1', revision: 3,
    startDate: '2026-08-12', endDate: '2026-08-12', timeZone: 'Asia/Shanghai',
    metadata: { pace: 'balanced', travelerProfile: 'couple' }, nodes,
    ...patch,
  };
}

describe('deterministic insight engine', () => {
  it('orders by instant, then sortOrder, then id', () => {
    const late = node('late', '2026-08-12T02:00:00Z', '2026-08-12T03:00:00Z');
    const tiedB = node('b', '2026-08-12T01:00:00Z', '2026-08-12T01:30:00Z', { sortOrder: 2 });
    const tiedA = node('a', '2026-08-12T01:00:00Z', '2026-08-12T01:30:00Z', { sortOrder: 1 });
    expect([late, tiedB, tiedA].sort(compareTripNodes).map(item => item.id)).toEqual(['a', 'b', 'late']);
  });

  it('detects overlap and emits a stable, executable shift recommendation', () => {
    const input = snapshot([
      node('a', '2026-08-12T01:00:00Z', '2026-08-12T02:00:00Z'),
      node('b', '2026-08-12T01:30:00Z', '2026-08-12T03:00:00Z'),
    ]);
    const first = buildCoreInsight(input, context);
    const second = buildCoreInsight(input, context);
    const overlap = first.recommendations.find(item => item.kind === 'resolve_overlap');
    expect(first.analysis.risks.some(risk => risk.type === 'time_overlap')).toBe(true);
    expect(overlap?.action?.operation).toBe('shift_node');
    expect(overlap?.action?.params?.shiftMinutes).toBe(30);
    expect(second.recommendations.map(item => item.id)).toEqual(first.recommendations.map(item => item.id));
  });

  it('uses the trip IANA time zone at a UTC date boundary', () => {
    const input = snapshot(
      [node('tokyo-evening', '2026-08-12T15:30:00Z', '2026-08-12T16:30:00Z')],
      { startDate: '2026-08-13', endDate: '2026-08-13', timeZone: 'Asia/Tokyo' },
    );
    const insight = buildCoreInsight(input, context);
    expect(insight.recommendations.some(item => item.kind === 'outside_trip_dates')).toBe(false);
  });

  it('replaces a rough commute suggestion with a high-confidence map fact', () => {
    const input = snapshot([
      node('a', '2026-08-12T01:00:00Z', '2026-08-12T02:00:00Z'),
      node('b', '2026-08-12T02:10:00Z', '2026-08-12T03:00:00Z'),
    ]);
    const core = buildCoreInsight(input, context);
    const merged = mergeInsightEnrichments(core, input, {
      routes: [{ fromNodeId: 'a', toNodeId: 'b', durationMinutes: 42, source: 'tencent_map', confidence: 'high' }],
      coverage: { map: { status: 'complete' }, weather: { status: 'not_configured' } },
      refreshedAt: '2026-08-12T00:01:00.000Z',
    });
    const commute = merged.recommendations.filter(item => item.kind === 'add_commute');
    expect(commute).toHaveLength(1);
    expect(commute[0].sources).toEqual(['map']);
    expect(commute[0].action?.params?.durationMinutes).toBe(42);
  });

  it('turns a route optimization fact into a versioned reorder operation', () => {
    const input = snapshot([
      node('a', '2026-08-12T01:00:00Z', '2026-08-12T02:00:00Z', { title: '外滩' }),
      node('b', '2026-08-12T03:00:00Z', '2026-08-12T04:00:00Z', { title: '虹桥' }),
      node('c', '2026-08-12T05:00:00Z', '2026-08-12T06:00:00Z', { title: '豫园' }),
    ]);
    const core = buildCoreInsight(input, context);
    const merged = mergeInsightEnrichments(core, input, {
      routeOptimizations: [{
        groupKey: '2026-08-12:0',
        currentNodeIds: ['a', 'b', 'c'],
        suggestedNodeIds: ['a', 'c', 'b'],
        currentDistanceMeters: 40_000,
        suggestedDistanceMeters: 20_000,
        estimatedSavingsMinutes: 35,
        source: 'tencent_map',
        confidence: 'medium',
      }],
      coverage: { map: { status: 'complete' }, weather: { status: 'not_configured' } },
    });
    const reorder = merged.recommendations.find(item => item.kind === 'route_reorder');
    expect(reorder?.reason).toContain('保留每个地点原有时长和节点间隔');
    expect(reorder?.evidence.find(item => item.code === 'suggested_order')?.value).toBe('外滩 → 豫园 → 虹桥');
    expect(reorder?.action).toMatchObject({
      mode: 'preview',
      operation: 'reorder_nodes',
      params: { currentNodeIds: 'a,b,c', orderedNodeIds: 'a,c,b' },
    });
  });
});
