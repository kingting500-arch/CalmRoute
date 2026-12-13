import {
  compareTripNodes, dayKey, dayLoad, evaluateSchedule, groupDays, isStop, minuteOfDay, routeBetween,
  type Trip, type TripNode, type TripSnapshot, type TripInsight, type PitfallItem, type PitfallCategory,
  type TripRecommendation, type RecommendationKind, type ScheduleFacts,
} from '@huaixu/shared';
import recordings from './demo-recordings.json';

// Clones get fresh node IDs. Match the same coordinates as the demo solver, never the list position.
export function demoFacts(trip: Trip): ScheduleFacts {
  const sample = Object.values(recordings).find(item => item.trip.destination === trip.destination);
  if (!sample) return {};
  const remap = new Map(sample.beforeSnapshot.nodes.map(n =>
    [n.id, trip.nodes?.find(stop => stop.latitude === n.latitude && stop.longitude === n.longitude)?.id]));
  const travelMinutes: Record<string, Record<string, number>> = {};
  for (const [from, row] of Object.entries(sample.facts.travelMinutes)) {
    const a = remap.get(from);
    if (!a) continue;
    travelMinutes[a] = {};
    for (const [to, minutes] of Object.entries(row)) {
      const b = remap.get(to);
      if (b && typeof minutes === 'number') travelMinutes[a][b] = minutes;
    }
  }
  return { travelMinutes };
}

const categories: Partial<Record<RecommendationKind, PitfallCategory>> = {
  resolve_overlap: 'time_overlap', add_commute: 'insufficient_commute', adjust_open_hours: 'attraction_closed',
  protect_rest: 'rest_window', reduce_day_load: 'day_overload', weather_swap: 'weather_exposure', route_reorder: 'backtracking',
};

export type Issue = Omit<PitfallItem, 'severity' | 'category' | 'message'> & {
  severity: 'blocking' | 'warning' | 'tip';
  category: PitfallCategory | RecommendationKind | 'meal_gap';
  fix?: TripRecommendation;
};
const rank = { blocking: 0, warning: 1, tip: 2 };

function radar(pitfalls: PitfallItem[], recommendations: TripRecommendation[], snapshot: TripSnapshot) {
  const issues: Issue[] = pitfalls.map(p => ({ ...p }));
  for (const item of recommendations) {
    const nodeIds = item.affectedNodeIds;
    const category = categories[item.kind] ?? item.kind;
    const target = issues.find(issue => issue.category === category && nodeIds.every(id => issue.nodeIds.includes(id)));
    const fix = item.action?.mode === 'one_tap' ? item : undefined;
    if (target) {
      if (fix) target.fix = fix;
      continue;
    }
    const node = snapshot.nodes.find(n => n.id === nodeIds[0]);
    issues.push({ category, nodeIds, date: node ? dayKey(node.startTime, snapshot.timeZone) : '',
      severity: item.priority === 'blocking' ? 'blocking' : item.priority === 'important' && node ? 'warning' : 'tip',
      source: item.sources[0] ?? 'rules', fix });
  }
  return issues;
}

export function gap(from: TripNode, to: TripNode) {
  return Math.floor((Date.parse(to.startTime) - Date.parse(from.endTime)) / 60000);
}

function breakdown(snapshot: TripSnapshot, days: Map<string, TripNode[]>, issues: Issue[]) {
  // These six diagnostic bars show the proportion of checks passed, not a second scoring model.
  const checks: boolean[][] = [[], [], [], [], [], []];
  for (const [date, nodes] of days) {
    const problems = issues.filter(i => i.date === date);
    const pass = (id: string, ...cats: Issue['category'][]) =>
      !problems.some(p => cats.includes(p.category) && p.nodeIds.includes(id));
    const { active, hours, limit, scenic, scenicLimit, longest, first, last, early, late } = dayLoad(snapshot, nodes);
    for (const { id } of nodes) {
      checks[0].push(pass(id, 'time_overlap', 'attraction_closed', 'missed_deadline', 'invalid_schedule', 'locked_node', 'outside_trip_dates'));
    }
    for (const { id } of nodes.filter(isStop).slice(1)) {
      checks[1].push(pass(id, 'insufficient_commute', 'missed_deadline', 'backtracking'));
    }
    checks[2].push(hours <= limit, scenic <= scenicLimit);
    checks[3].push(longest <= 240, !problems.some(p => p.category === 'missing_buffer'));
    checks[5].push(first >= early, last <= late, !problems.some(p => p.category === 'weather_exposure'));
    for (const [start, end] of [[690, 810], [1050, 1170]]) {
      if (!active.length || first > start || last < end) continue;
      let cursor = start;
      let available = false;
      const occupied: string[] = [];
      for (const n of active) {
        const a = minuteOfDay(n.startTime, snapshot.timeZone);
        const b = minuteOfDay(n.endTime, snapshot.timeZone);
        if (a >= end || b <= start) continue;
        if (n.type === 'DINING' || a - cursor >= 30) available = true;
        cursor = Math.max(cursor, b);
        occupied.push(n.id);
      }
      available ||= end - cursor >= 30;
      checks[4].push(available);
      if (!available) issues.push({ category: 'meal_gap', severity: 'tip', nodeIds: occupied, date, source: 'rules' });
    }
  }
  return checks.map(row => row.length ? Math.round(row.filter(Boolean).length * 100 / row.length) : null);
}

export function diagnose(trip: Trip, insight?: TripInsight) {
  if (insight && (insight.tripId !== trip.id || insight.tripRevision !== trip.revision)) insight = undefined;
  const demo = trip.origin === 'demo';
  const facts: ScheduleFacts = demo ? demoFacts(trip) : insight?.facts ?? {};
  const nodes = [...(trip.nodes ?? [])].sort(compareTripNodes).map(node => {
    const place = facts.places?.find(p => p.nodeId === node.id);
    return place && (node.latitude == null || node.longitude == null)
      ? { ...node, latitude: place.latitude, longitude: place.longitude } : node;
  });
  const snapshot: TripSnapshot = { ...trip, nodes, timeZone: trip.timeZone ?? 'Asia/Shanghai',
    tripId: trip.id, revision: trip.revision ?? 0 };
  const days = groupDays(nodes, snapshot.timeZone);
  const result = evaluateSchedule(snapshot, facts);
  const issues = radar(demo ? result.pitfalls : insight?.pitfalls ?? result.pitfalls, insight?.recommendations ?? [], snapshot);
  const bars = breakdown(snapshot, days, issues);
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const score = nodes.length ? (!demo && insight ? insight.comfort.score : result.score) : null;
  const leg = (a: TripNode, b: TripNode) => routeBetween(a, b, facts, trip.metadata?.preferredTransport);
  const blocked = issues.filter(issue => issue.severity === 'blocking').length;
  const known = result.commuteMinutes || result.routingCoverageRatio || nodes.filter(isStop).length < 2;
  const travel = known ? result.commuteMinutes : null;
  return { snapshot, days, facts, issues, bars, score, blocked, travel, leg, demo, insight };
}

export type Diagnosis = ReturnType<typeof diagnose>;

export function clock(zone: string) {
  const format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone, hourCycle: 'h23' });
  return (value: string) => format.format(Date.parse(value));
}

// Resolve a wall-clock time in the trip zone (not the browser zone), rejecting a DST gap.
export function localInstant(date: string, time: string, zone: string) {
  const wall = Date.parse(date + 'T' + time + ':00Z');
  if (!Number.isFinite(wall)) return;
  let stamp = wall;
  const format = clock(zone);
  for (let i = 0; i < 3; i++) {
    const iso = new Date(stamp).toISOString();
    const local = Date.parse(dayKey(iso, zone) + 'T' + format(iso) + ':00Z');
    if (local === wall) return iso;
    stamp += wall - local;
  }
}
