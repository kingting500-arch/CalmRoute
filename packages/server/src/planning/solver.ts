import {
  applyOptimizeOps, compareTripNodes, evaluateSchedule, NodeType, OptimizeOp, ScheduleConflictError,
  ScheduleFacts, TripNode, TripSnapshot,
} from '@huaixu/shared';
import {
  groupDays, isBuffer, isCommute, isLocked, isStop, minuteOfDay, parseClock, transferBuffer, travelMinutes,
} from './schedule-utils';
import { solveOrder, TimeWindowRoute } from './solver-search';

const minute = 60_000;
const start = (node: TripNode) => Date.parse(node.startTime) / minute;
const finish = (node: TripNode) => Date.parse(node.endTime) / minute;
const duration = (node: TripNode) => finish(node) - start(node);
const fixed = (node: TripNode) => isLocked(node) || node.type === NodeType.ACCOMMODATION;
const iso = (time: number) => new Date(Math.round(time * minute)).toISOString();

function closed(node: TripNode, date: string, facts: ScheduleFacts) {
  const { closedDates, closedWeekdays } = node.metadata;
  return node.type === NodeType.ATTRACTION && !fixed(node) && (
    (Array.isArray(closedDates) && closedDates.includes(date))
    || (Array.isArray(closedWeekdays) && closedWeekdays.includes(new Date(date).getUTCDay()))
    || facts.closures?.some(item => item.nodeId === node.id && item.date === date)
  );
}

function closureOps(nodes: TripNode[], date: string, facts: ScheduleFacts): OptimizeOp[] {
  const removed = new Set(nodes.filter(node => closed(node, date, facts)));
  if (!removed.size) return [];
  // Keep just one travel slot to the next open stop. Its endpoints will
  // be recomputed below. Don't orphan a locked transfer or an initial leg.
  let previous: TripNode | undefined, hasOrigin = false;
  for (const [i, node] of nodes.entries()) {
    if (isStop(node)) {
      previous = node;
      if (!removed.has(node)) hasOrigin = true;
    } else if (isCommute(node)) {
      const next = nodes.slice(i + 1).find(isStop);
      const fromClosed = previous && removed.has(previous);
      const toClosed = next && removed.has(next);
      if (isLocked(node) && (fromClosed || toClosed)) return [];
      if (toClosed || (fromClosed && (!hasOrigin || !next))) removed.add(node);
    }
  }
  return [...removed].map(node => ({ type: 'to_backup', nodeId: node.id }));
}

interface Window {
  node: TripNode;
  open: number;
  close: number;
  middle: TripNode[];
}
interface Timing {
  start: number;
  end: number;
  leg?: { from: TripNode; to: TripNode };
}

/** Work in absolute minutes. Local hours constrain visits, and an early
 * departure tomorrow can still bound the final stop tonight. */
function dayRoute(day: TripSnapshot, facts: ScheduleFacts, nextDeparture?: TripNode) {
  const { nodes, timeZone, metadata } = day;
  const midnight = Math.floor(start(nodes[0])) - minuteOfDay(nodes[0].startTime, timeZone);
  const family = metadata?.travelerProfile === 'family';
  const early = midnight + (family ? 540 : 480), late = midnight + (family ? 1200 : 1260);
  const padding = { relaxed: 20, balanced: 10, packed: 0 }[metadata?.pace ?? 'balanced'];
  const blocks: number[][] = [];
  const slots: Window[] = [];
  let middle: TripNode[] = [], unlocked = 0;
  for (const node of nextDeparture ? [...nodes, nextDeparture] : nodes) {
    if (!isStop(node)) {
      middle.push(node);
      continue;
    }
    const index = slots.length;
    if (!index || fixed(node) || fixed(slots[index - 1].node) || middle.some(isLocked)) blocks.push([]);
    blocks[blocks.length - 1].push(index);
    if (!fixed(node)) unlocked++;
    slots.push({
      node, middle,
      open: fixed(node) ? start(node) : midnight + (parseClock(node.metadata.openTime) ?? 0),
      close: fixed(node) ? finish(node) : midnight + (parseClock(node.metadata.closeTime) ?? 1439),
    });
    middle = [];
  }
  const travel = slots.map(from => slots.map(to =>
    travelMinutes(from.node, to.node, facts, metadata?.preferredTransport)));

  function transition(softHours: boolean, times?: Map<string, Timing>, paced = false): TimeWindowRoute['visit'] {
    let activeMinutes = 0;
    return (slot, fromIndex, toIndex, end) => {
      const { node: to, open, close } = slots[toIndex];
      const from = fromIndex === undefined ? undefined : slots[fromIndex].node;
      const travelTime = fromIndex === undefined ? 0 : travel[fromIndex][toIndex];
      // A missing route is not a shortcut. Keep existing unknown legs but
      // never select a newly linked pair without any duration estimate.
      const gap = slots[slot].middle;
      if (travelTime == null && (fromIndex !== slot - 1 || toIndex !== slot)) return;
      if (gap.some(item => isCommute(item) && isLocked(item)) && (fromIndex !== slot - 1 || toIndex !== slot)) return;
      const reserve = from ? transferBuffer(from, 'after') + transferBuffer(to, 'before') : 0;
      let cursor = end;
      let implicit = gap.some(isCommute) ? 0 : travelTime ?? 0;
      let breaks = 0;
      for (const item of gap) {
        if (isBuffer(item) && transferBuffer(to, 'before')) {
          cursor += implicit;
          implicit = 0;
        }
        if (fixed(item)) {
          if (cursor > start(item)) return;
          cursor = finish(item);
        } else {
          const leg = from && isCommute(item) && travelTime ? { from, to } : undefined;
          const length = leg ? travelTime! : duration(item);
          times?.set(item.id, { start: cursor, end: cursor + length, leg });
          cursor += length;
        }
        if (!isCommute(item) && !isBuffer(item)) breaks += duration(item);
      }
      cursor = Math.max(cursor + implicit, end + (travelTime ?? 0) + reserve + breaks);
      const meal = to.type === NodeType.DINING;
      if (paced && from && !fixed(to)) {
        const rest = !meal && activeMinutes + duration(to) > 240 ? 30 : 0;
        cursor += Math.max(padding, rest);
      }
      const at = Math.max(open, cursor, softHours && !fixed(to) ? early : -Infinity);
      const until = at + duration(to);
      if (until > close || (softHours && !fixed(to) && until > late)) return;
      if (times) {
        if (!fixed(to)) times.set(to.id, { start: at, end: until });
        if (meal || breaks > 0 || at - end >= 30) activeMinutes = 0;
        if (!meal) activeMinutes += duration(to);
      }
      return { end: until, cost: travelTime ?? 0 };
    };
  }

  function retime(order: number[], softHours: boolean, paced: boolean, begin: number) {
    const times = new Map<string, Timing>();
    const visit = transition(softHours, times, paced);
    let end = begin;
    for (let i = 0; i < order.length; i++) {
      const result = visit(i, order[i - 1], order[i], end);
      if (!result) return;
      end = result.end;
    }
    return times;
  }
  function place(order: number[], softHours: boolean) {
    for (const paced of [true, false]) {
      // Preserve the original departure where possible. If an anchor is
      // tight, move it earlier only as much as the time window requires.
      let low = midnight, high = start(nodes[0]);
      const preferred = retime(order, softHours, paced, high);
      if (preferred) return preferred;
      let best = retime(order, softHours, paced, low);
      if (!best) continue;
      while (high - low > 1) {
        const pivot = Math.floor((low + high) / 2);
        const attempt = retime(order, softHours, paced, pivot);
        if (attempt) { best = attempt; low = pivot; }
        else high = pivot;
      }
      return best;
    }
  }
  const original = slots.map(slot => slot.node);
  const preserveIndices = original.map((_, i) => i);
  for (const softHours of [true, false]) {
    const order = solveOrder({ blocks, start: midnight, visit: transition(softHours) }, unlocked);
    if (!order) continue;
    const times = place(order, softHours);
    if (!times) continue;
    const reordered = order.some((index, pos) => index !== pos);
    const fallbackTimes = reordered ? place(preserveIndices, softHours) : undefined;
    return {
      original,
      ordered: order.map(i => original[i]),
      times,
      preserve: fallbackTimes ? { original, ordered: original, times: fallbackTimes } : undefined,
    };
  }
}

function moves(original: TripNode[], ordered: TripNode[], reverse: boolean): OptimizeOp[] {
  const ops: OptimizeOp[] = [];
  const current = reverse ? [...original].reverse() : [...original];
  for (const [i, node] of (reverse ? [...ordered].reverse() : ordered).entries()) {
    if (current[i].id === node.id) continue;
    const anchor = current[i].id;
    ops.push(reverse ? { type: 'move', nodeId: node.id, afterNodeId: anchor }
      : { type: 'move', nodeId: node.id, beforeNodeId: anchor });
    current.splice(current.indexOf(node), 1);
    current.splice(i, 0, node);
  }
  return ops;
}

function timingOps(moved: TripSnapshot, times: Map<string, Timing>): OptimizeOp[] {
  const earlier: OptimizeOp[] = [], later: OptimizeOp[] = [];
  for (const node of moved.nodes) {
    const target = times.get(node.id);
    if (!target) continue;
    const { leg } = target;
    const window = { startTime: iso(target.start), endTime: iso(target.end) };
    const ops = target.end <= finish(node) ? earlier : later;
    if (leg && (duration(node) !== target.end - target.start || node.metadata.durationMinutes !== target.end - target.start
      || node.metadata.toNodeId !== leg.to.id
      || node.metadata.fromNodeId !== leg.from.id)) {
      ops.push({ type: 'replace', nodeId: node.id, node: {
        ...node, ...window, title: '前往' + leg.to.title,
        location: [leg.from.location, leg.to.location].filter(Boolean).join(' → '),
        metadata: { ...node.metadata, kind: 'commute', fromNodeId: leg.from.id, toNodeId: leg.to.id,
          durationMinutes: target.end - target.start },
      } });
    } else if (start(node) !== target.start || finish(node) !== target.end) {
      ops.push({ type: 'retime', nodeId: node.id, ...window });
    }
  }
  // Pull visits forward from the left, then push them back from the right.
  // This gives the shared engine room to cascade without touching a lock.
  return earlier.concat(later.reverse());
}

export function solverCandidate(before: TripSnapshot, facts: ScheduleFacts): OptimizeOp[] {
  const days = [...groupDays([...before.nodes].sort(compareTripNodes), before.timeZone)];
  const ops: OptimizeOp[] = [];
  for (const [i, [date, nodes]] of days.entries()) {
    const day = { ...before, startDate: date, endDate: date, nodes };
    const backup = closureOps(nodes, date, facts);
    const available = applyOptimizeOps(day, backup, facts);
    if (!available.nodes.some(isStop)) continue;
    const next = days[i + 1]?.[1].find(isStop);
    const departure = next && isLocked(next) && next.type === NodeType.TRANSPORT && next.metadata.anchorKind !== 'arrival';
    const route = dayRoute(available, facts, departure ? next : undefined);
    if (!route) continue;
    const baseline = evaluateSchedule(day, facts);
    const variants = route.preserve
      ? [{ original: route.original, ordered: route.ordered, times: route.times }, route.preserve]
      : [{ original: route.original, ordered: route.ordered, times: route.times }];
    for (const variant of variants) {
      const advance: OptimizeOp[] = [];
      variant.original.forEach((node, slot) => {
        const target = variant.times.get(variant.ordered[slot].id);
        if (target && target.start < start(node)) advance.push({
          type: 'retime', nodeId: node.id, startTime: iso(target.start), endTime: iso(target.start + duration(node)),
        });
      });
      let applied = false;
      for (const attempt of ['forward', 'reverse', 'advance']) {
        try {
          const reorder = moves(variant.original, variant.ordered, attempt === 'reverse');
          if (attempt === 'advance') reorder.unshift(...advance);
          const moved = applyOptimizeOps(available, reorder, facts);
          const timing = timingOps(moved, variant.times);
          const result = evaluateSchedule(applyOptimizeOps(moved, timing, facts), facts);
          if (result.score >= baseline.score && result.commuteMinutes <= baseline.commuteMinutes
            && result.backtrackIndex <= baseline.backtrackIndex && (result.score > baseline.score
              || result.commuteMinutes < baseline.commuteMinutes || departure
              || baseline.pitfalls.some(item => item.severity === 'blocking'))) {
            ops.push(...backup, ...reorder, ...timing);
            applied = true;
          }
          break;
        } catch (error) {
          if (!(error instanceof ScheduleConflictError)) throw error;
        }
      }
      if (applied) break;
    }
  }
  // A cross-day conflict must not escape the solver, even provisionally.
  try {
    applyOptimizeOps(before, ops, facts);
    return ops;
  } catch (error) {
    if (error instanceof ScheduleConflictError) return [];
    throw error;
  }
}
