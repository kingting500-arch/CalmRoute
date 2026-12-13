import { describe, expect, it } from 'vitest';
import { applyOptimizeOps, NodeType, ScheduleFacts, TripNode, TripSnapshot, verifyScheduleCandidate } from '@huaixu/shared';
import { solverCandidate } from '../src/planning/solver';
import { solveOrder } from '../src/planning/solver-search';

const date = '2026-10-12';
const at = (minutes: number) => new Date(Date.parse(date + 'T00:00:00+08:00') + minutes * 60_000).toISOString();
function node(id: string, start: number, length: number, patch: Partial<TripNode> = {}): TripNode {
  return { id, title: id, type: NodeType.ATTRACTION, location: id, tripId: 't', startTime: at(start),
    endTime: at(start + length), notes: '', metadata: {}, sortOrder: 0, createdAt: at(0), updatedAt: at(0), ...patch };
}
function solve(nodes: TripNode[], facts: ScheduleFacts = {}, patch: Partial<TripSnapshot> = {}) {
  const before = { tripId: 't', timeZone: 'Asia/Shanghai', startDate: date, endDate: date, revision: 1, nodes, ...patch };
  const original = JSON.stringify(before);
  const ops = solverCandidate(before, facts);
  const after = applyOptimizeOps(before, ops, facts);
  const result = verifyScheduleCandidate(before, after, facts);
  expect(result.hardViolations).toEqual([]);
  expect(JSON.stringify(before)).toBe(original);
  return { ...result, after, ops };
}

describe('deterministic per-day routing', () => {
  it('retains a more expensive early Pareto label needed to reach the final fixed slot', () => {
    const order = solveOrder({
      blocks: [[0, 1, 2], [3]], start: 0,
      visit: (slot, from, to, end) => {
        if ((slot === 2) !== (to === 2)) return;
        const cost = from === 0 && to === 1 ? 5 : 1;
        if (to === 3 && end > 12) return;
        return { end: Math.max(to === 1 ? 8 : 0, end + cost) + (to === 0 ? 5 : 0), cost };
      },
    }, 3);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it.each([8, 9])('minimizes directed travel for %i movable visits', count => {
    const order = [0, 2, 1, 4, 3, 5, 7, 6, 8].slice(0, count);
    const nodes = order.map((id, i) => node(String(id), 540 + i * 45, 15));
    const { after, proof } = solve(nodes, { travelMinutes: (a, b) => Number(b) === Number(a) + 1 ? 1 : 20 });
    expect(after.nodes.map(n => n.id)).toEqual(Array.from({ length: count }, (_, i) => String(i)));
    expect(proof.commuteMinutesAfter).toBe(count - 1);
    expect(proof.commuteMinutesSaved).toBeGreaterThan(0);
  });

  it('uses the only feasible opening order even when the reverse trip costs the same', () => {
    const late = node('late', 540, 30, { metadata: { openTime: '12:00' } });
    const early = node('early', 600, 30, { metadata: { closeTime: '10:00' } });
    const { after } = solve([late, early], { travelMinutes: { early: { late: 5 }, late: { early: 5 } } });
    expect(after.nodes.map(n => n.id)).toEqual(['early', 'late']);
    expect(after.nodes[1].startTime).toBe(at(720));
  });

  it('pulls a visit forward for travel and a separate pre-boarding buffer without moving the train', () => {
    const visit = node('a', 600, 100);
    const buffer = node('buffer', 690, 30, { type: NodeType.FREE_TIME, metadata: { kind: 'buffer', locked: true } });
    const train = node('train', 720, 60, { type: NodeType.TRANSPORT, metadata: { anchorKind: 'departure', bufferMinutes: 30 } });
    const { after } = solve([visit, buffer, train], { travelMinutes: { a: { train: 35 } } });
    expect(after.nodes.slice(1)).toEqual([buffer, train]);
    expect(after.nodes[0].endTime).toBe(at(655));
  });

  it('makes room for a shorter permutation before replaying a move against a tight lock', () => {
    const train = node('train', 720, 60, { type: NodeType.TRANSPORT, metadata: { anchorKind: 'departure', bufferMinutes: 30 } });
    const { after, proof } = solve([node('a', 600, 60), node('b', 660, 60), train],
      { travelMinutes: { a: { b: 40, train: 5 }, b: { a: 5, train: 40 } } });
    expect(after.nodes.map(n => n.id)).toEqual(['b', 'a', 'train']);
    expect(after.nodes[2]).toEqual(train);
    expect(proof.commuteMinutesSaved).toBe(70);
  });

  it('respects a fixed departure immediately after local midnight', () => {
    const flight = node('flight', 1450, 120, { type: NodeType.TRANSPORT, metadata: { anchorKind: 'departure' } });
    const { after } = solve([node('visit', 1380, 50), flight], { travelMinutes: { visit: { flight: 35 } } }, { endDate: '2026-10-13' });
    expect(after.nodes[1]).toEqual(flight);
  });

  it('protects a real break after four continuous hours', () => {
    const nodes = [0, 1, 2].map(i => node(String(i), 540 + i * 90, 90));
    const { after, proof } = solve(nodes);
    expect(proof.scoreDelta).toBeGreaterThan(0);
    expect(Date.parse(after.nodes[2].startTime) - Date.parse(after.nodes[1].endTime)).toBeGreaterThanOrEqual(30 * 60000);
  });

  it('uses the selected pace while repairing a short map transfer and preserving visit durations', () => {
    const nodes = [node('a', 540, 40), node('b', 590, 40)];
    const facts = { travelMinutes: { a: { b: 25 } } };
    const starts = (['relaxed', 'balanced', 'packed'] as const).map(pace =>
      solve(nodes, facts, { metadata: { pace } }).after.nodes[1].startTime);
    expect(starts).toEqual([at(625), at(615), at(605)]);
  });

  it('corrects a stale explicit commute even when neither endpoint moves in the order', () => {
    const commute = node('ab', 570, 10, { type: NodeType.TRANSPORT, metadata: { kind: 'commute' } });
    const { after } = solve([node('a', 540, 30), commute, node('b', 580, 40)], { travelMinutes: { a: { b: 30 } } });
    expect(after.nodes[1]).toMatchObject({ startTime: at(570), endTime: at(600),
      metadata: { fromNodeId: 'a', toNodeId: 'b', durationMinutes: 30 } });
  });

  it('keeps a known closed attraction in backup and leaves the open attraction available', () => {
    const closed = node('a', 540, 30, { metadata: { closedWeekdays: [1] } });
    const { after } = solve([closed, node('b', 590, 30)]);
    expect(after.backupNodes).toEqual([closed]);
    expect(after.nodes.map(n => n.id)).toEqual(['b']);
  });

  it('does not leave duplicate or orphaned transfers when backing up a closed stop', () => {
    const transit = { type: NodeType.TRANSPORT, metadata: { kind: 'commute' } };
    const nodes = [node('a', 540, 30), node('ab', 570, 20, transit), node('b', 590, 30),
      node('bc', 620, 20, transit), node('c', 640, 30)];
    const { after } = solve(nodes, { closures: [{ nodeId: 'b', date }],
      travelMinutes: { a: { b: 20, c: 12 }, b: { c: 20 } } });
    expect(after.nodes.map(n => n.id)).toEqual(['a', 'bc', 'c']);
    expect(after.nodes[1].metadata).toMatchObject({ fromNodeId: 'a', toNodeId: 'c', durationMinutes: 12 });
  });

  it('repairs overlapping stops in original order when shorter travel order increases backtrack ratio', () => {
    const a = node('a', 540, 90, { latitude: 30.240852, longitude: 120.101379 });
    const b = node('b', 610, 60, { latitude: 30.230963, longitude: 120.148931 });
    const c = node('c', 680, 40, { latitude: 30.256657, longitude: 120.150008 });
    const { after, proof } = solve([a, b, c], {
      travelMinutes: {
        a: { b: 14, c: 13 },
        b: { c: 12, a: 15 },
        c: { a: 14, b: 11 },
      },
    });
    expect(proof.blockedCountAfter).toBe(0);
    expect(proof.scoreDelta).toBeGreaterThan(0);
    expect(proof.backtrackIndexAfter).toBeLessThanOrEqual(proof.backtrackIndexBefore);
    expect(after.nodes.map(n => n.id)).toEqual(['a', 'b', 'c']);
  });
});
