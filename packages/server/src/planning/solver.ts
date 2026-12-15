import {
  applyOptimizeOps, compareTripNodes, dayLoad, departureFloor, evaluateSchedule, mealWindow, NodeType, OptimizeOp,
  ScheduleConflictError, ScheduleFacts, TripNode, TripSnapshot,
} from '@huaixu/shared';
import {
  groupDays, isBuffer, isCommute, isLocked, isStop, minuteOfDay, parseClock, transferBuffer, travelMinutes,
} from './schedule-utils';
import { solveOrder, TimeWindowRoute } from './solver-search';
import { afternoon, evaluatePreferenceFit, ParsedPreference, unsafeMorningMove } from './preference-policy';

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

function backupOps(nodes: TripNode[], visits: TripNode[]): OptimizeOp[] | undefined {
  const removed = new Set(visits);
  if (!removed.size) return [];
  // Keep just one travel slot to the next retained stop. Its endpoints will
  // be recomputed below. Don't orphan a locked transfer or an initial leg.
  let previous: TripNode | undefined, hasOrigin = false;
  for (const [i, node] of nodes.entries()) {
    if (isStop(node)) {
      previous = node;
      if (!removed.has(node)) hasOrigin = true;
    } else if (isCommute(node)) {
      const next = nodes.slice(i + 1).find(isStop);
      const fromRemoved = previous && removed.has(previous);
      const toRemoved = next && removed.has(next);
      if (isLocked(node) && (fromRemoved || toRemoved)) return;
      if (toRemoved || (fromRemoved && (!hasOrigin || !next))) removed.add(node);
    }
  }
  return [...removed].map(node => ({ type: 'to_backup', nodeId: node.id }));
}

interface Window {
  node: TripNode;
  lunch: boolean;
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
function* dayRoute(day: TripSnapshot, facts: ScheduleFacts, floor: number,
  predecessor: Map<string, string>, nextDeparture?: TripNode, pref?: ParsedPreference, allowMorning = false) {
  const { nodes, timeZone, metadata } = day;
  const midnight = Math.floor(start(nodes[0])) - minuteOfDay(nodes[0].startTime, timeZone);
  const family = metadata?.travelerProfile === 'family';
  const early = midnight + (pref?.lateStart ? pref.minStartMinute ?? 600 : departureFloor(day, []));
  const timingPreference = pref?.lateStart || pref?.afternoonRest;
  const late = midnight + (family ? 1200 : 1260);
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
    const meal = mealWindow(node, timeZone);
    // Opening hours, the original day's departure floor and meal windows
    // remain binding even if the preferred rest hours have to be relaxed.
    slots.push({
      node, middle, lunch: meal?.open === 660,
      open: fixed(node) ? start(node) : midnight + Math.max(floor, parseClock(node.metadata.openTime) ?? 0, meal?.open ?? 0),
      close: fixed(node) ? finish(node) : midnight + Math.min(parseClock(node.metadata.closeTime) ?? 1439,
        meal ? Math.min(meal.close, meal.latestStart + duration(node)) : Infinity),
    });
    middle = [];
  }
  const travel = slots.map(from => slots.map(to =>
    travelMinutes(from.node, to.node, facts, metadata?.preferredTransport)));
  const hasLunch = slots.some(slot => slot.lunch);
  const windowStart = midnight + afternoon.start, windowEnd = midnight + afternoon.end;

  function transition(softHours: boolean, preferLunch: boolean, times?: Map<string, Timing>,
    paced = false, mealBreaks = false, restMinutes = 0): TimeWindowRoute['visit'] {
    let activeMinutes = 0;
    let afterLunch = !hasLunch, rested = false;
    const breaksDue = new Set([690, 1050]);
    return (slot, fromIndex, toIndex, end) => {
      const { node: to, open, close, lunch } = slots[toIndex];
      const from = fromIndex === undefined ? undefined : slots[fromIndex].node;
      const travelTime = fromIndex === undefined ? 0 : travel[fromIndex][toIndex];
      // A missing route is not a shortcut. Keep existing unknown legs but
      // never select a newly linked pair without any duration estimate.
      const gap = slots[slot].middle;
      if (travelTime == null && predecessor.get(to.id) !== from?.id) return;
      if (gap.some(item => isCommute(item) && isLocked(item)) && (fromIndex !== slot - 1 || toIndex !== slot)) return;
      const reserve = from ? transferBuffer(from, 'after') + transferBuffer(to, 'before') : 0;
      let cursor = end;
      const explicitTravel = gap.some(isCommute);
      let implicit = explicitTravel ? 0 : travelTime ?? 0;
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
          if (isCommute(item)) cursor = Math.max(cursor, Math.min(start(item), midnight + floor));
          const leg = from && isCommute(item) && travelTime ? { from, to } : undefined;
          const length = leg ? travelTime! : duration(item);
          times?.set(item.id, { start: cursor, end: cursor + length, leg });
          cursor += length;
        }
        if (!isCommute(item) && !isBuffer(item)) {
          breaks += duration(item);
          if (afterLunch && Math.min(cursor, windowEnd) - Math.max(cursor - duration(item), windowStart) >= afternoon.minimum) rested = true;
        }
      }
      cursor = Math.max(cursor + implicit, end + (travelTime ?? 0) + reserve + breaks);
      const meal = to.type === NodeType.DINING;
      // Use the verifier's unlocated-leg reserve only when measuring a gap.
      const freeFrom = Math.max(cursor + (travelTime == null && !explicitTravel ? 30 : 0), windowStart);
      if (paced && from && !fixed(to)) {
        let rest = !meal && activeMinutes + duration(to) > 240 ? 30 : 0;
        if (mealBreaks) {
          for (const hour of breaksDue) {
            if (end < midnight + hour || end > midnight + hour + 90) continue;
            if (!meal && from.type !== NodeType.DINING) rest = 30;
            breaksDue.delete(hour);
          }
        }
        cursor += Math.max(padding, rest);
      }
      if (restMinutes && !rested && afterLunch && !meal && !fixed(to) && fromIndex !== undefined
        && (end >= midnight + 750 || slots[fromIndex].lunch)
        && Math.max(cursor, open) < windowEnd && freeFrom + afternoon.minimum <= windowEnd) {
        if (freeFrom + restMinutes > windowEnd) return;
        cursor = Math.max(cursor, freeFrom + restMinutes);
      }
      const protectAfternoon = timingPreference && !allowMorning && !meal && !fixed(to) && start(to) >= midnight + 750;
      const at = Math.max(open, cursor, softHours && !fixed(to) ? early : -Infinity,
        protectAfternoon ? midnight + 750 : -Infinity);
      const until = at + duration(to);
      if (lunch && preferLunch && !slot && toIndex > 0) return;
      if (lunch && !fixed(to) && (preferLunch || (paced && timingPreference)) && until > midnight + 840) return;
      if (until > close || (softHours && !fixed(to) && until > late)) return;
      if (times) {
        if (afterLunch && from && Math.min(at, windowEnd) - freeFrom >= afternoon.minimum) rested = true;
        if (lunch) afterLunch = true;
        if (!fixed(to)) times.set(to.id, { start: at, end: until });
        if (meal || breaks > 0 || at - end >= 30) activeMinutes = 0;
        if (!meal) activeMinutes += duration(to);
      }
      return { end: until, cost: travelTime ?? 0 };
    };
  }

  function retime(order: number[], softHours: boolean, preferLunch: boolean, begin: number,
    paced: boolean, mealBreaks: boolean, restMinutes: number) {
    const times = new Map<string, Timing>();
    const visit = transition(softHours, preferLunch, times, paced, mealBreaks, restMinutes);
    let end = begin;
    for (let i = 0; i < order.length; i++) {
      const result = visit(i, order[i - 1], order[i], end);
      if (!result) return;
      end = result.end;
    }
    if (mealBreaks) {
      const proposed = nodes.map(node => {
        const time = times.get(node.id);
        return time ? { ...node, startTime: iso(time.start), endTime: iso(time.end) } : node;
      });
      if ((evaluateSchedule({ ...day, nodes: proposed }, facts).bars[4] ?? 100) < 100) return;
    }
    return times;
  }
  const passes: [boolean, boolean, number][] = pref?.afternoonRest
    ? [[true, true, pref.restMinutes], [true, true, afternoon.minimum], [true, false, afternoon.minimum],
      [false, false, pref.restMinutes], [false, false, afternoon.minimum],
      [true, false, 0], [false, false, 0]]
    : [[true, true, 0], [true, false, 0], [false, false, 0]];
  function place(order: number[], softHours: boolean, preferLunch: boolean) {
    const desired = pref?.lateStart ? Math.max(start(nodes[0]), early) : start(nodes[0]);
    // A leading fixed booking can precede the first flexible start.
    const begin = fixed(nodes[0]) ? start(nodes[0]) : desired;
    function latest(attempt: (at: number) => Map<string, Timing> | undefined) {
      let high = begin, low = Math.min(high, midnight + floor);
      const preferred = attempt(high);
      if (preferred) return { at: high, times: preferred };
      let times = attempt(low);
      if (!times) return;
      while (high - low > 1) {
        const pivot = Math.floor((low + high) / 2);
        const result = attempt(pivot);
        if (result) { times = result; low = pivot; }
        else high = pivot;
      }
      return { at: low, times };
    }
    // First find the latest start that fits the hard windows alone. An early
    // closing time must not discard a feasible break later in the day.
    const hardStart = pref?.lateStart && !softHours
      ? latest(at => retime(order, false, preferLunch, at, false, false, 0))?.at : undefined;
    if (pref?.lateStart && !softHours && hardStart === undefined) return;
    for (const [paced, mealBreaks, restMinutes] of passes) {
      // Preserve the original departure where possible. If an anchor is
      // tight, move it earlier only as much as the time window requires.
      const attemptAt = (at: number) => retime(order, softHours, preferLunch, at, paced, mealBreaks, restMinutes);
      const times = hardStart === undefined ? latest(attemptAt)?.times : attemptAt(hardStart);
      if (times) return times;
    }
  }
  const original = slots.map(slot => slot.node);
  const preserveIndices = original.map((_, i) => i);
  for (const softHours of [true, false]) {
    for (const preferLunch of timingPreference && hasLunch ? [true, false] : [false]) {
      const order = solveOrder({ blocks, start: midnight, visit: transition(softHours, preferLunch) }, unlocked);
      if (!order) continue;
      const variants = [order];
      if (order.some((index, pos) => index !== pos)) variants.push(preserveIndices);
      // The cheapest permutation can increase backtracking. Try moving just
      // lunch ahead of a long morning visit, without crossing any anchor.
      if (preferLunch) {
        const lunch = slots.findIndex(slot => slot.lunch);
        const block = blocks.find(indices => indices.includes(lunch))!;
        for (let i = lunch - 1; i >= Math.max(1, block[0]); i--) {
          const earlier = [...preserveIndices];
          earlier.splice(i, 0, ...earlier.splice(lunch, 1));
          variants.push(earlier);
        }
      }
      for (const indices of variants) {
        const times = place(indices, softHours, preferLunch);
        if (times) yield { original, ordered: indices.map(i => original[i]), times };
      }
      if (!timingPreference) return;
    }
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

function rankedAttractions(day: TripSnapshot, facts: ScheduleFacts, removed: TripNode[], deadline: number) {
  const stops = day.nodes.filter(node => isStop(node) && !removed.includes(node));
  const travel = (a?: TripNode, b?: TripNode) =>
    a && b ? travelMinutes(a, b, facts, day.metadata?.preferredTransport) ?? 0 : 0;
  return stops.flatMap((node, i) => {
    if (fixed(node) || node.type !== NodeType.ATTRACTION || start(node) >= deadline) return [];
    const { priority } = node.metadata;
    const rank = typeof priority === 'number' ? priority
      : priority === 'low' || priority === 'optional' ? -1 : priority === 'high' || priority === 'important' ? 1 : 0;
    const prev = stops[i - 1], next = stops[i + 1];
    const detour = travel(prev, node) + travel(node, next) - travel(prev, next);
    return [{ node, rank, detour }];
  }).sort((a, b) => a.rank - b.rank || b.detour - a.detour || duration(b.node) - duration(a.node));
}

function solveDay(day: TripSnapshot, facts: ScheduleFacts, nextDeparture?: TripNode, pref?: ParsedPreference): OptimizeOp[] {
  const { nodes, startDate } = day;
  const baseline = evaluateSchedule(day, facts);
  const active = pref?.lateStart || pref?.afternoonRest;
  const initialFit = active ? evaluatePreferenceFit(day, day, pref, facts).score : 0;
  const blocked = baseline.pitfalls.some(item => item.severity === 'blocking');
  const floor = departureFloor(day, nodes);
  const stops = nodes.filter(isStop);
  if (nextDeparture) stops.push(nextDeparture);
  const predecessor = new Map(stops.slice(1).map((node, i) => [node.id, stops[i].id]));
  function propose(removed: TripNode[], allowMorning = false) {
    const backup = backupOps(nodes, removed);
    if (!backup) return;
    const available = applyOptimizeOps(day, backup, facts);
    const stopCount = available.nodes.filter(isStop).length;
    if (!stopCount) return;
    let best: { ops: OptimizeOp[]; result: typeof baseline; fit: number } | undefined;
    for (const variant of dayRoute(available, facts, floor, predecessor, nextDeparture, pref, allowMorning)) {
      const advance: OptimizeOp[] = [];
      variant.original.forEach((node, slot) => {
        const target = variant.times.get(variant.ordered[slot].id);
        if (target && target.start < start(node)) advance.push({
          type: 'retime', nodeId: node.id, startTime: iso(target.start), endTime: iso(target.start + duration(node)),
        });
      });
      for (const attempt of ['forward', 'reverse', 'advance']) {
        try {
          const reorder = moves(variant.original, variant.ordered, attempt === 'reverse');
          if (attempt === 'advance') reorder.unshift(...advance);
          const moved = applyOptimizeOps(available, reorder, facts);
          const timing = timingOps(moved, variant.times);
          const candidate = applyOptimizeOps(moved, timing, facts);
          if (allowMorning && pref && unsafeMorningMove(day, candidate, pref, facts)) break;
          const result = evaluateSchedule(candidate, facts);
          const fit = active ? evaluatePreferenceFit(day, candidate, pref, facts).score : 0;
          if (!result.pitfalls.some(item => item.severity === 'blocking')
            && (stopCount <= 1 || result.routingCoverageRatio >= baseline.routingCoverageRatio)
            && result.score >= baseline.score && result.commuteMinutes <= baseline.commuteMinutes
            && result.backtrackIndex <= baseline.backtrackIndex && (result.score > baseline.score
              || result.commuteMinutes < baseline.commuteMinutes || nextDeparture || blocked || fit > initialFit)) {
            if (!best || fit > best.fit) best = { ops: [...backup, ...reorder, ...timing], result, fit };
            if (!active || fit === 0) return best;
          }
          break;
        } catch (error) {
          if (!(error instanceof ScheduleConflictError)) throw error;
        }
      }
    }
    return best;
  }
  const removed = nodes.filter(node => closed(node, startDate, facts));
  const primary = propose(removed) ?? (blocked && pref?.lateStart ? propose(removed, true) : undefined);
  if (!blocked) return primary?.ops ?? [];

  // On an already blocked day one sightseeing stop over the pace limit,
  // only consider an extra backup if it clears the warning and improves the day.
  if (primary) {
    if (!primary.result.pitfalls.some(item => item.category === 'day_overload')) return primary.ops;
    const { scenic, scenicLimit } = dayLoad(day, nodes.filter(node => !removed.includes(node)));
    if (scenic !== scenicLimit + 1) return primary.ops;
  }
  const deadline = primary ? Infinity : Math.max(...nodes.filter(node => isLocked(node) && isStop(node)).map(start));
  // Try single omissions in priority/detour order before combining them.
  // Each retry reroutes the retained visits, including the leg to the booking.
  while (removed.length < nodes.length) {
    const choices = rankedAttractions(day, facts, removed, deadline);
    if (!choices.length) break;
    for (const { node } of choices) {
      const option = propose([...removed, node]);
      if (!option) continue;
      if (primary && (option.result.score <= primary.result.score
        || (option.result.bars[4] ?? 100) < (primary.result.bars[4] ?? 100)
        || option.result.pitfalls.some(item => item.category === 'day_overload'))) continue;
      return option.ops;
    }
    if (primary) break;
    removed.push(choices[0].node);
  }
  return primary?.ops ?? [];
}

export function solverCandidate(before: TripSnapshot, facts: ScheduleFacts, pref?: ParsedPreference): OptimizeOp[] {
  const days = [...groupDays([...before.nodes].sort(compareTripNodes), before.timeZone)];
  const ops: OptimizeOp[] = [];
  for (const [i, [date, nodes]] of days.entries()) {
    const day = { ...before, startDate: date, endDate: date, nodes };
    const next = days[i + 1]?.[1].find(isStop);
    const departure = next && isLocked(next) && next.type === NodeType.TRANSPORT && next.metadata.anchorKind !== 'arrival';
    ops.push(...solveDay(day, facts, departure ? next : undefined, pref));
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
