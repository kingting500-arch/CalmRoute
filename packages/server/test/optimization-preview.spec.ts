import { applyOptimizeOps, isLocked, NodeType, TripOptimization, verifyScheduleCandidate } from '@huaixu/shared';
import { describe, expect, it, vi } from 'vitest';
import { AnalysisService, TripWithNodes } from '../src/analysis/analysis.service';
import { AdjustmentService } from '../src/planning/adjustment.service';
import { demoData, demoRouteFacts, demos } from '../src/planning/demo-fixtures';
import { OptimizationChanges } from '../src/planning/optimization-changes.service';
import { OptimizerService } from '../src/planning/optimizer.service';

function setup() {
  const source = demoData(demos[0], 'owner', 'zh-CN');
  const trip = {
    ...source, timeZone: 'Asia/Shanghai', revision: 1, id: 'trip',
    nodes: (source.nodes!.create as object[]).map((node, index) => ({
      ...node, notes: '', id: 'stop-' + index, tripId: 'trip', createdAt: new Date(), updatedAt: new Date(),
    })),
  } as TripWithNodes;
  const db = {
    trip: { findUnique: async () => trip, findFirst: async () => trip },
    tripChange: { findUnique: async () => null, upsert: vi.fn(async ({ create }) => ({ ...create, id: 'preview' })) },
    $transaction: vi.fn(),
  };
  const analysis = new AnalysisService(db as never);
  const cpa = { configured: true, complete: vi.fn() };
  const optimizer = new OptimizerService(analysis, {} as never, cpa as never, {} as never);
  const adjustments = new AdjustmentService(db as never, {} as never, {} as never, optimizer);
  return { db, trip, analysis, cpa, optimizer, adjustments };
}

describe('cloned Hangzhou demo', () => {
  it.each(['下午轻松点', '第二天下午留白喝茶，17:10 高铁别动', '晚点出门', '轻松一点', '少走路'])(
    'previews %s locally without moving the booked train or creating a new conflict', async text => {
      const { adjustments, trip, analysis, cpa } = setup();
      const before = analysis.toSnapshot(trip);
      const explicit = text.startsWith('第二天');
      const result = await adjustments.propose('trip', 'owner', 1, 'text', 'adjust-key', explicit ? trip.startDate.toISOString().slice(0, 10) : undefined, undefined, text);
      expect(result.source).toBe('rules');
      expect(result.changes.length).toBeGreaterThan(0);
      const train = before.nodes.find(isLocked)!;
      expect(train.title).toContain('杭州东站');
      expect(result.changes.some(change => change.nodeId === train.id)).toBe(false);
      if (explicit) {
        expect(result.changes).toMatchObject([{ before: { title: '龙井村' }, after: { title: '留白喝茶', type: NodeType.FREE_TIME } }]);
      } else if (text === '晚点出门') {
        expect(Date.parse(result.changes[0].after.startTime)).toBeGreaterThan(Date.parse(result.changes[0].before.startTime));
      } else {
        expect(result.changes.every(change => change.after.type === NodeType.FREE_TIME)).toBe(true);
      }
      expect(result.proof!.blockedCountAfter).toBeLessThanOrEqual(result.proof!.blockedCountBefore);
      expect(result.proof!.scoreDelta).toBeGreaterThanOrEqual(0);
      expect(analysis.toSnapshot(trip)).toEqual(before);
      expect(cpa.complete).not.toHaveBeenCalled();
    });

  it('rejects trading one blocking issue for another or changing a lock even on a blocked day', async () => {
    const { optimizer, trip } = setup();
    const context = await optimizer.prepare(trip);
    const candidate = structuredClone(context.before);
    const museum = candidate.nodes.find(n => n.title.includes('博物馆'))!;
    museum.metadata.closedWeekdays = [];
    candidate.nodes.find(isLocked)!.title = '换班';
    const check = optimizer.inspect(context, candidate, 'solver', true);
    expect(check.proof.blockedCountAfter).toBe(check.proof.blockedCountBefore);
    expect(check.valid).toBe(false);
    candidate.nodes.find(isLocked)!.title = '杭州东站高铁';
    candidate.nodes[0].metadata.closedWeekdays = [1];
    expect(optimizer.verify(context, candidate, 'solver', true)).toBeNull();
  });

  it('returns unique final rows and computes the exact proof for an unchecked museum without any writes', async () => {
    const { optimizer, db, analysis, trip } = setup();
    const result = await optimizer.preview(trip, {});
    const before = analysis.toSnapshot(trip);
    const facts = demoRouteFacts(before);
    const record = {
      ...result, beforeSnapshot: before, afterSnapshot: result.candidate, locale: 'zh-CN', pace: 'balanced',
      status: 'pending', appliedOps: result.ops, engineSource: result.source,
    } as unknown as TripOptimization;
    const changes = new OptimizationChanges(db as never, analysis, optimizer, {
      get: async () => record, forPreview: async () => ({ record, facts }),
    } as never);
    const ids = result.changes.map(item => item.id);
    expect(new Set(ids).size).toBe(result.ops.length);
    expect(result.changes.map(item => item.type)).toEqual(expect.arrayContaining(['to_backup', 'reorder', 'retime']));
    expect(result.changes.every(item => item.description.includes(before.nodes.find(n => n.id === item.nodeId)!.title))).toBe(true);
    expect(await changes.preview('trip', 'id', 'owner', { changeIds: [...ids].reverse() }))
      .toEqual({ valid: true, blockers: [], proof: result.proof });
    const excluded = before.nodes.find(node => node.title.includes('博物馆'))!;
    const changeIds = ids.filter(id => id !== excluded.id);
    const subset = applyOptimizeOps(before, result.ops.filter((_, i) => changeIds.includes(ids[i])), facts);
    expect(subset.nodes).toContainEqual(excluded);
    for (const [locale, pattern] of [['zh-CN', '周一闭馆'], ['zh-TW', '週一閉館'], ['en', 'closed on Monday']] as const) {
      const preview = await changes.preview('trip', 'id', 'owner', { changeIds, locale });
      expect(preview.valid).toBe(false);
      expect(preview.blockers[0]).toContain(excluded.title);
      expect(preview.blockers[0]).toContain(pattern);
      expect(preview.proof).toEqual(verifyScheduleCandidate(before, subset, facts).proof);
      await expect(changes.apply('trip', 'id', 'owner', { changeIds, expectedRevision: 1, locale }))
        .rejects.toMatchObject({ status: 409, response: { ...preview, message: preview.blockers[0] } });
    }
    expect(await changes.preview('trip', 'id', 'owner', { changeIds: [] }))
      .toMatchObject({ valid: false, proof: { scoreDelta: 0, commuteMinutesSaved: 0 } });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(analysis.toSnapshot(trip)).toEqual(before);
  });
});
