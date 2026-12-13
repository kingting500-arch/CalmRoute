import { describe, expect, it } from 'vitest';
import { NodeType, TripNode, TripSnapshot, verifyScheduleCandidate } from '@huaixu/shared';
import { audit } from '../eval/audit';
import { summary } from '../src/planning/optimizer-model';

const date = '2026-12-14';
const at = (clock: string) => date + 'T' + clock + ':00+08:00';
function stop(id: string, start: string, end: string, patch: Partial<TripNode> = {}): TripNode {
  return {
    id, tripId: 'test', title: id, type: NodeType.ATTRACTION, location: id, metadata: {}, notes: '',
    startTime: at(start), endTime: at(end), sortOrder: 0, createdAt: at('07:00'), updatedAt: at('07:00'), ...patch,
  };
}
const a = stop('a', '09:00', '10:30');
const b = stop('b', '10:00', '11:00');
const c = stop('c', '13:00', '14:00', { isLocked: true });
const trip: TripSnapshot = {
  tripId: 'test', timeZone: 'Asia/Shanghai', revision: 2, startDate: date, endDate: date, nodes: [a, b, c],
};
const fixed = { ...trip, nodes: [a, stop('b', '11:00', '12:00'), c] };
const facts = { travelMinutes: { a: { b: 15, c: 10 }, b: { c: 10 } } };
const proof = verifyScheduleCandidate(trip, fixed, facts).proof;
const check = (candidate: TripSnapshot) =>
  audit(trip, candidate, facts, verifyScheduleCandidate(trip, candidate, facts).proof, []);

describe('live eval independent acceptance checks', () => {
  it('compares blocker identities even when counts stay constant', () => {
    expect(check(trip)).toMatchObject({ newBlocking: 0, improved: false });
    const swapped = { ...trip, nodes: [a, stop('b', '12:30', '13:30'), c] };
    expect(check(swapped)).toMatchObject({ blockedBefore: 1, blockedAfter: 1, newBlocking: 1, improved: false });
    expect(check(fixed)).toMatchObject({ newBlocking: 0, improved: true, regressed: false });
  });

  it('recognizes a backup and catches dropped visits, changed POIs and duplicate ids', () => {
    const next = { ...trip, nodes: [a, c] };
    expect(check(next)).toMatchObject({ missingNodes: 1, improved: false });
    expect(check({ ...next, backupNodes: [b] })).toMatchObject({ missingNodes: 0, fabricated: 0 });
    expect(check({ ...next, backupNodes: [{ ...b, title: 'new stop' }] }).fabricated).toBe(1);
    expect(check({ ...fixed, backupNodes: [a] }).fabricated).toBe(1);
    expect(check({ ...fixed, nodes: [{ ...a, latitude: 31 }, fixed.nodes[1], c] }).fabricated).toBe(1);
  });

  it('checks lock metadata and membership for active and backup nodes', () => {
    expect(check({ ...trip, nodes: [a, b, { ...c, isLocked: false }] }).lockViolations).toBe(1);
    const moved = { ...trip, nodes: [a, b], backupNodes: [c] };
    expect(check(moved).lockViolations).toBe(1);
    expect(audit(moved, trip, facts, verifyScheduleCandidate(moved, trip, facts).proof, []).lockViolations).toBe(1);
  });

  it('recomputes the score and validates the displayed reasons against verifier values', () => {
    const localized = (['zh-CN', 'zh-TW', 'en'] as const).map(locale => summary(proof, locale));
    expect(audit(trip, fixed, facts, proof, localized).numericDiscrepancies).toBe(0);
    const falseProof = { ...proof, scoreAfter: proof.scoreAfter + 1, commuteMinutesBefore: proof.commuteMinutesBefore + 2 };
    expect(audit(trip, fixed, facts, falseProof, [summary(falseProof, 'en')])).toMatchObject({
      numericDiscrepancies: 3, scoreAfter: proof.scoreAfter,
    });
  });

  it('allows a one-minute rounding error and rejects invented quantities', () => {
    const detour = { ...trip, nodes: [a, c], backupNodes: [b] };
    const valid = verifyScheduleCandidate(trip, detour, facts).proof;
    expect(valid.commuteMinutesSaved).toBe(15);
    const count = (...reasons: string[]) => audit(trip, detour, facts, valid, reasons).numericDiscrepancies;
    expect(count('节省了１４分钟', '節省約 16 分鐘', 'Save about 15 minutes.')).toBe(0);
    expect(count('节省 13 分钟', 'Save 17 min', '缩短半小时', '预计减少 8 公里')).toBe(4);
  });

  it('checks the hour in a deterministic adjustment against actual edited windows', () => {
    expect(audit(trip, fixed, facts, proof, ['可调整的活动推迟一小时，保留固定安排。']).numericDiscrepancies).toBe(0);
    expect(audit(trip, trip, facts, verifyScheduleCandidate(trip, trip, facts).proof,
      ['Move flexible activities one hour later and keep fixed bookings in place.']).numericDiscrepancies).toBe(1);
  });
});
