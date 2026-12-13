import { isDeepStrictEqual } from 'node:util';
import {
  CalmProof, evaluateSchedule, isCommute, isLocked, NodeType, PitfallItem,
  ScheduleFacts, TripNode, TripSnapshot, verifyScheduleCandidate,
} from '@huaixu/shared';

function newBlockers(original: PitfallItem[], current: PitfallItem[]) {
  // A new conflict can replace a resolved one without changing the total.
  // Keep multiplicity and the direction of travel for deadline/buffer checks.
  const key = ({ date, category, nodeIds }: PitfallItem) =>
    JSON.stringify([date, category, category === 'time_overlap' ? [...nodeIds].sort() : nodeIds]);
  const remaining = original.filter(p => p.severity === 'blocking').map(key);
  return current.filter(item => {
    const i = remaining.indexOf(key(item));
    if (i < 0) return true;
    remaining.splice(i, 1);
    return false;
  }).length;
}

function auditNodes(before: TripSnapshot, after: TripSnapshot) {
  const all = (trip: TripSnapshot) => [...trip.nodes, ...(trip.backupNodes ?? [])];
  const source = new Map(all(before).map(n => [n.id, n]));
  const seen = new Set<string>();
  let fabricated = 0;
  for (const node of all(after)) {
    const old = source.get(node.id);
    if (!old || seen.has(node.id)) { fabricated++; continue; }
    seen.add(node.id);
    if (old.type === node.type && old.title === node.title && old.location === node.location
      && (old.latitude ?? null) === (node.latitude ?? null) && (old.longitude ?? null) === (node.longitude ?? null)
      && old.metadata.placeId === node.metadata.placeId && old.metadata.city === node.metadata.city) continue;
    // AdjustmentService can turn a visit into a rest, and the solver can
    // rebuild a commute. Neither may introduce a new place.
    if (node.type === NodeType.FREE_TIME && !node.location && node.latitude == null && node.longitude == null
      && !node.metadata.placeId && ['给自己留点空白', '不用赶路的时间'].includes(node.title)) continue;
    if (isCommute(old) && isCommute(node)) {
      const from = source.get(String(node.metadata.fromNodeId)), to = source.get(String(node.metadata.toNodeId));
      if (from && to && node.title === '前往' + to.title
        && node.location === [from.location, to.location].filter(Boolean).join(' → ')) continue;
    }
    fabricated++;
  }
  const missingNodes = [...source.values()].filter(n => !isCommute(n) && !seen.has(n.id)).length;
  const changedLocks = (original: TripNode[], candidate: TripNode[]) => original.filter(n => isLocked(n)
    && !isDeepStrictEqual(n, candidate.find(other => n.id === other.id))).length;
  const lockViolations = changedLocks(before.nodes, after.nodes)
    + changedLocks(before.backupNodes ?? [], after.backupNodes ?? []);
  return { fabricated, missingNodes, lockViolations };
}

function auditNumbers(actual: CalmProof, expected: CalmProof, reasons: string[], before: TripSnapshot, after: TripSnapshot) {
  let errors = 0;
  for (const field of Object.keys(expected) as (keyof CalmProof)[]) {
    const value = actual[field], reference = expected[field];
    if (typeof reference !== 'number') continue;
    const tolerance = field.startsWith('commuteMinutes') ? 1 : 0;
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value - reference) > tolerance) errors++;
  }
  // Check the text actually delivered, independently of the model's input validator.
  for (const reason of reasons) {
    const rest = reason.normalize('NFKC')
      .replace(/(?:舒适度|舒適度|comfort score)\s*(\d+)\s*→\s*(\d+)/gi, (_, a, b) => {
        if (+a !== expected.scoreBefore || +b !== expected.scoreAfter) errors++;
        return '';
      })
      .replace(/(?:节省|節省|省下|缩短|縮短|减少|減少|save[ds]?|saving|travel time saved:)\s*(?:通勤时间|通勤時間|了|约|約|about|around)?\s*(-?\d+(?:\.\d+)?)\s*(?:分钟|分鐘|mins?\b|minutes?\b|m\b)/gi, (_, amount) => {
        if (Math.abs(+amount - expected.commuteMinutesSaved) > 1) errors++;
        return '';
      })
      .replace(/推迟一小时|延後一小時|one hour later/gi, () => {
        const changed = before.nodes.filter(n => !isLocked(n)).flatMap(n => {
          const next = after.nodes.find(item => item.id === n.id);
          if (!next || next.startTime === n.startTime) return [];
          return [Date.parse(next.startTime) - Date.parse(n.startTime), Date.parse(next.endTime) - Date.parse(n.endTime)];
        });
        if (!changed.length || changed.some(ms => Math.abs(ms / 60000 - 60) > 1)) errors++;
        return '';
      });
    // Fail closed on unsupported numbers instead of trusting unverified claims.
    if (/\d|[零〇一二两兩三四五六七八九十百千万萬半]+\s*(?:分钟|分鐘|小时|小時|分|次|天|公里)|\b(?:minutes?|hours?)\b/i.test(rest)) errors++;
  }
  return errors;
}

export function audit(before: TripSnapshot, after: TripSnapshot, facts: ScheduleFacts, proof: CalmProof, reasons: string[]) {
  const baseline = evaluateSchedule(before, facts);
  const { proof: expected, hardViolations } = verifyScheduleCandidate(before, after, facts, proof.engineSource);
  const { scoreBefore, scoreAfter, blockedCountBefore: blockedBefore, blockedCountAfter: blockedAfter,
    commuteMinutesBefore: commuteBefore, commuteMinutesAfter: commuteAfter } = expected;
  const newBlocking = newBlockers(baseline.pitfalls, hardViolations);
  const { fabricated, missingNodes, lockViolations } = auditNodes(before, after);
  const numericDiscrepancies = auditNumbers(proof, expected, reasons, before, after);
  const regressed = scoreAfter < scoreBefore || commuteAfter > commuteBefore
    || expected.backtrackIndexAfter > expected.backtrackIndexBefore
    || newBlocking > 0 || fabricated > 0 || missingNodes > 0 || lockViolations > 0;
  const improved = !regressed && (scoreAfter > scoreBefore || blockedAfter < blockedBefore);
  return { scoreBefore, scoreAfter, blockedBefore, blockedAfter, commuteBefore, commuteAfter,
    newBlocking, fabricated, missingNodes, lockViolations, numericDiscrepancies, regressed, improved };
}

export type Audit = ReturnType<typeof audit>;
