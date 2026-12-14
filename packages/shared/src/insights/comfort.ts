import { NodeType } from '../enums/nodeType';
import { RFC3339_PATTERN, TripSnapshot } from '../types/insight';
import type { TripNode } from '../types/node';
import { CalmProof, CalmProofSchema, COMFORT_WEIGHTS, ComfortBars, PitfallCategory, PitfallItem, ScheduleFacts, ScheduleVerification } from '../types/optimization';
import {
  compareTripNodes, dayKey, distanceKm, durationMs, getDaySpan, groupDays, isBuffer, isCommute, isLocked,
  isRest, isStop, MINUTE_MS, minuteOfDay, parseClock, routeBetween,
} from './schedule';

export function dayLoad(snapshot: TripSnapshot, day: TripNode[]) {
  const active = day.filter(node => !isRest(node));
  const pace = snapshot.metadata?.pace ?? 'balanced';
  const limit = { relaxed: 7, balanced: 8, packed: 10 }[pace];
  const scenicLimit = { relaxed: 3, balanced: 4, packed: 6 }[pace];
  const scenic = active.filter(node => node.type === NodeType.ATTRACTION).length;
  const hours = active.reduce((total, node) => total + durationMs(node), 0) / (60 * MINUTE_MS);
  let continuous = 0;
  let longest = 0;
  let previousEnd = 0;
  for (const node of day) {
    if (isRest(node) || node.type === NodeType.DINING || Date.parse(node.startTime) - previousEnd >= 30 * MINUTE_MS) {
      continuous = 0;
    }
    if (!isRest(node) && node.type !== NodeType.DINING) continuous += durationMs(node) / MINUTE_MS;
    longest = Math.max(longest, continuous);
    previousEnd = Date.parse(node.endTime);
  }
  const family = snapshot.metadata?.travelerProfile === 'family';
  const early = family ? 540 : 480;
  const late = family ? 1200 : 1260;
  const first = active.length ? minuteOfDay(active[0].startTime, snapshot.timeZone) : early;
  const last = active.length ? minuteOfDay(active[active.length - 1].endTime, snapshot.timeZone) : late;
  return { active, hours, limit, scenic, scenicLimit, longest, early, late, first, last };
}

function isClosed(node: TripNode, date: string, zone: string, facts: ScheduleFacts): boolean {
  if (node.type !== NodeType.ATTRACTION) return false;
  const { openTime, closeTime, closedWeekdays, closedDates } = node.metadata;
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay(); // Sunday = 0, Monday = 1.
  const open = parseClock(openTime);
  const close = parseClock(closeTime);
  return Boolean(facts.closures?.some(item => item.nodeId === node.id && item.date === date))
    || (Array.isArray(closedWeekdays) && closedWeekdays.includes(weekday))
    || (Array.isArray(closedDates) && closedDates.includes(date))
    || (open !== null && minuteOfDay(node.startTime, zone) < open)
    || (close !== null && minuteOfDay(node.endTime, zone) > close);
}

// Maximum avoidable fraction of a two-leg detour. A return to a previous city
// is a reversal even if some of the stops have no coordinates.
function backtracking(stops: TripNode[], facts: ScheduleFacts): number {
  const visited = new Set<string>();
  let previousCity: string | undefined;
  let worst = 0;
  for (const [index, stop] of stops.entries()) {
    const city = stop.metadata.city;
    if (typeof city === 'string' && city && city !== previousCity) {
      if (visited.has(city)) return 1;
      visited.add(city);
      previousCity = city;
    }
    if (index < 2) continue;
    const a = stops[index - 2];
    const b = stops[index - 1];
    const pairs = [[a, b], [b, stop], [a, stop]];
    const distances = pairs.map(([from, to]) => distanceKm(from, to));
    const hasGeometry = distances.every(d => d != null && Number.isFinite(d)) && distances.some(d => d && d > 0);
    const [ab, bc, ac] = hasGeometry
      ? distances : pairs.map(([from, to]) => routeBetween(from, to, facts).minutes);
    if (ab != null && bc != null && ac != null && ab + bc > 0) {
      worst = Math.max(worst, 1 - ac / (ab + bc));
    }
  }
  return Math.round(worst * 1000) / 1000;
}

export function transferBuffer(node: TripNode, side: 'before' | 'after'): number {
  if (isBuffer(node) || isCommute(node)) return 0;
  const { anchorKind, bufferMinutes } = node.metadata;
  if (side === 'before' && anchorKind === 'arrival') return 0;
  if (side === 'after' && anchorKind !== 'arrival' && anchorKind !== 'activity') return 0;
  if (typeof bufferMinutes === 'number' && Number.isFinite(bufferMinutes)) return Math.max(0, bufferMinutes);
  return isLocked(node) && node.type === NodeType.TRANSPORT ? 30 : 0;
}

/** Score the rounded percentages shown to the traveler. An inapplicable check cannot cost points. */
export function weightedComfortScore(bars: ComfortBars): number {
  if (bars.every(value => value === null)) return 0;
  return Math.round(bars.reduce<number>((sum, value, i) => sum + (value ?? 100) * COMFORT_WEIGHTS[i], 0) / 100);
}

function comfortBars(snapshot: TripSnapshot, days: Map<string, TripNode[]>, pitfalls: PitfallItem[]): ComfortBars {
  const feasible: boolean[] = [], transit: boolean[] = [], pace: boolean[] = [];
  const rest: boolean[] = [], meals: boolean[] = [], conditions: boolean[] = [];
  for (const [date, day] of days) {
    const problems = pitfalls.filter(p => p.date === date);
    const passes = (id: string, ...categories: PitfallCategory[]) =>
      !problems.some(p => categories.includes(p.category) && p.nodeIds.includes(id));
    for (const { id } of day) {
      feasible.push(passes(id, 'time_overlap', 'attraction_closed', 'missed_deadline', 'invalid_schedule', 'locked_node', 'outside_trip_dates'));
    }
    for (const { id } of day.filter(isStop).slice(1)) {
      transit.push(passes(id, 'insufficient_commute', 'missed_deadline', 'backtracking'));
    }
    const { active, hours, limit, scenic, scenicLimit, longest, first, last, early, late } = dayLoad(snapshot, day);
    pace.push(hours <= limit, scenic <= scenicLimit);
    rest.push(longest <= 240, !problems.some(p => p.category === 'missing_buffer'));
    conditions.push(first >= early, last <= late, !problems.some(p => p.category === 'weather_exposure'));
    for (const [start, end] of [[690, 810], [1050, 1170]]) {
      if (!active.length || first > start || last < end) continue;
      let cursor = start;
      const available = active.some(node => {
        const a = minuteOfDay(node.startTime, snapshot.timeZone);
        const b = minuteOfDay(node.endTime, snapshot.timeZone);
        if (a >= end || b <= start) return false;
        if (node.type === NodeType.DINING || a - cursor >= 30) return true;
        cursor = Math.max(cursor, b);
        return false;
      });
      meals.push(available || end - cursor >= 30);
    }
  }
  const percent = (checks: boolean[]) => checks.length ? Math.round(checks.filter(Boolean).length * 100 / checks.length) : null;
  return [percent(feasible), percent(transit), percent(pace), percent(rest), percent(meals), percent(conditions)];
}

export function evaluateSchedule(snapshot: TripSnapshot, facts: ScheduleFacts = {}) {
  const pitfalls: PitfallItem[] = [];
  function add(date: string, category: PitfallItem['category'], nodes: TripNode[],
    message: string, severity: PitfallItem['severity'] = 'warning', source: PitfallItem['source'] = 'rules') {
    pitfalls.push({ date, category, nodeIds: nodes.map(node => node.id), message, severity, source });
  }

  const ids = new Set<string>();
  const nodes = snapshot.nodes.filter(node => {
    if (!node.id || ids.has(node.id) || node.tripId !== snapshot.tripId || !RFC3339_PATTERN.test(node.startTime)
      || !RFC3339_PATTERN.test(node.endTime) || !(durationMs(node) > 0)) {
      add(snapshot.startDate, 'invalid_schedule', [node], '节点重复、归属错误或时段无效。', 'blocking');
      return false;
    }
    ids.add(node.id);
    return true;
  }).sort(compareTripNodes);
  const zone = snapshot.timeZone;
  // Keep the furthest end, so a long event enclosing multiple others cannot mask a collision.
  let furthest: TripNode | undefined;
  for (const node of nodes) {
    const date = dayKey(node.startTime, zone);
    if (date < snapshot.startDate || date > snapshot.endDate) {
      add(date, 'outside_trip_dates', [node], '安排超出行程日期。', 'blocking');
    }
    if (furthest && Date.parse(furthest.endTime) > Date.parse(node.startTime)) {
      add(date, 'time_overlap', [furthest, node], '两个安排时间重叠。', 'blocking');
    }
    if (!furthest || Date.parse(node.endTime) > Date.parse(furthest.endTime)) furthest = node;
    if (isClosed(node, date, zone, facts)) {
      add(date, 'attraction_closed', [node], '到访时段与已知开放安排冲突。', 'blocking');
    }
    if ((node.metadata.outdoor === true || node.metadata.isOutdoor === true) && !isRest(node)
      && facts.weather?.some(item => item.date === date && item.adverse)) {
      add(date, 'weather_exposure', [node], '预报有不利天气，户外安排可能受影响。', 'warning', 'weather');
    }
  }

  let commuteMinutes = 0;
  let edges = 0;
  let covered = 0;
  let backtrackIndex = 0;
  const days = groupDays(nodes, zone);
  for (const [date, day] of days) {
    const { active, hours, limit, scenic, scenicLimit, longest, first, last, early, late } = dayLoad(snapshot, day);
    if (hours > limit || scenic > scenicLimit) add(date, 'day_overload', active, '活动时长或景点数量超出当天节奏。');
    if (longest > 240) add(date, 'no_break', active, '连续活动超过 4 小时，建议留出休息时间。');
    if (first < early || last > late) add(date, 'rest_window', active, '出发过早或结束过晚。');

    const stops = day.filter(isStop);
    const index = backtracking(stops, facts);
    backtrackIndex = Math.max(backtrackIndex, index);
    if (index > 0.25) add(date, 'backtracking', stops, '相邻地点之间存在明显折返。');
  }

  let from: TripNode | undefined;
  let restMinutes = 0;
  let explicitMinutes = 0;
  for (const [index, to] of nodes.entries()) {
    if (!isStop(to)) {
      if (isCommute(to)) explicitMinutes += durationMs(to) / MINUTE_MS;
      else if (!isBuffer(to)) restMinutes += durationMs(to) / MINUTE_MS;
      continue;
    }
    const date = dayKey(to.startTime, zone);
    const departure = isLocked(to) && to.type === NodeType.TRANSPORT && to.metadata.anchorKind !== 'arrival';
    // Ordinary days are independent, but midnight does not reset a fixed departure deadline.
    if (from && (departure || dayKey(from.startTime, zone) === date)) {
      const route = routeBetween(from, to, facts, snapshot.metadata?.preferredTransport);
      const travel = route.verified ? route.minutes ?? 0 : explicitMinutes || route.minutes || 0;
      edges++;
      if (route.verified) covered++;
      commuteMinutes += travel;
      const available = (Date.parse(to.startTime) - Date.parse(from.endTime)) / MINUTE_MS - restMinutes;
      // Match the unlocated adjacent-stop check in the core recommendations
      // without pretending an unmeasured journey is a verified travel fact.
      const required = route.minutes == null && nodes[index - 1] === from
        && from.type !== NodeType.TRANSPORT && to.type !== NodeType.TRANSPORT ? 30 : travel;
      const buffer = transferBuffer(from, 'after') + transferBuffer(to, 'before');
      const pair = [from, to];
      if (available < travel && departure) {
        add(date, 'missed_deadline', pair, '预计到达时间晚于固定班次。', 'blocking', route.verified ? 'map' : 'rules');
      } else if (available >= 0 && available < required) {
        add(date, 'insufficient_commute', pair, '两项之间的通勤时间不足。',
          route.verified ? 'blocking' : 'warning', route.verified ? 'map' : 'rules');
      } else if (buffer > 0 && available >= travel && available - travel < buffer) {
        add(date, 'missing_buffer', pair, '扣除路程后，换乘缓冲时间不足。', 'blocking');
      }
    }
    from = to;
    explicitMinutes = restMinutes = 0;
  }
  const bars = comfortBars(snapshot, days, pitfalls);
  return { score: weightedComfortScore(bars), bars, pitfalls, commuteMinutes: Math.round(commuteMinutes), backtrackIndex,
    routingCoverageRatio: edges ? covered / edges : 0 };
}

/** An entirely empty plan scores 0. */
export function computeComfortScoreV2(snapshot: TripSnapshot, facts: ScheduleFacts = {}): number {
  return evaluateSchedule(snapshot, facts).score;
}

// Compare all JSON fields, including lock metadata, independently of object key order.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) =>
    Object.prototype.hasOwnProperty.call(b, key) && sameValue(value, (b as Record<string, unknown>)[key]));
}

export function verifyScheduleCandidate(
  before: TripSnapshot, candidate: TripSnapshot, facts: ScheduleFacts = {},
  engineSource: CalmProof['engineSource'] = 'solver',
): ScheduleVerification {
  const baseline = evaluateSchedule(before, facts);
  const after = evaluateSchedule(candidate, facts);
  const pitfalls = after.pitfalls;
  if (before.tripId !== candidate.tripId || before.timeZone !== candidate.timeZone || before.revision !== candidate.revision
    || before.startDate !== candidate.startDate || before.endDate !== candidate.endDate) {
    pitfalls.push({ date: before.startDate, category: 'invalid_schedule', severity: 'blocking', source: 'rules',
      nodeIds: [], message: '候选行程与原行程的版本或日期范围不一致。' });
  }
  for (const node of before.nodes.filter(isLocked)) {
    if (!sameValue(node, candidate.nodes.find(item => item.id === node.id))) {
      pitfalls.push({ date: dayKey(node.startTime, before.timeZone), category: 'locked_node', severity: 'blocking', source: 'rules',
        nodeIds: [node.id], message: '候选行程改动了固定安排。' });
    }
  }
  const hardViolations = pitfalls.filter(item => item.severity === 'blocking');
  const weatherDays = new Set(facts.weather?.map(item => item.date)
    .filter(date => date >= before.startDate && date <= before.endDate)).size;
  const weatherCoverage = facts.coverage?.weather?.status ?? (weatherDays === 0 ? 'not_requested'
    : weatherDays >= getDaySpan(before.startDate, before.endDate) ? 'complete' : 'partial');
  const proof: CalmProof = {
    scoreBefore: baseline.score, scoreAfter: after.score, scoreDelta: after.score - baseline.score,
    commuteMinutesBefore: baseline.commuteMinutes, commuteMinutesAfter: after.commuteMinutes,
    commuteMinutesSaved: baseline.commuteMinutes - after.commuteMinutes,
    blockedCountBefore: baseline.pitfalls.filter(item => item.severity === 'blocking').length,
    blockedCountAfter: hardViolations.length,
    backtrackIndexBefore: baseline.backtrackIndex, backtrackIndexAfter: after.backtrackIndex,
    routingCoverageRatio: after.routingCoverageRatio, weatherCoverage, engineSource,
  };
  return { proof, pitfalls, hardViolations };
}

/** Use a verification computed locally from both snapshots, never a model-supplied score. */
export function shouldAcceptCandidate({ proof, hardViolations, pitfalls }: ScheduleVerification): boolean {
  return CalmProofSchema.safeParse(proof).success && proof.scoreDelta >= 0 && proof.blockedCountAfter === 0
    && hardViolations.length === 0 && !pitfalls.some(item => item.severity === 'blocking');
}
