import { describe, expect, it } from 'vitest';
import {
  applyOptimizeOps, evaluateSchedule, minuteOfDay, NodeType, ScheduleFacts, TripNode, TripSnapshot, verifyScheduleCandidate,
} from '@huaixu/shared';
import { demoRouteFacts, demos } from '../src/planning/demo-fixtures';
import { solverCandidate } from '../src/planning/solver';

const date = '2026-12-14', zone = 'Asia/Shanghai';
const at = (minutes: number) => new Date(Date.parse(date + 'T00:00:00+08:00') + minutes * 60_000).toISOString();
function stop(id: string, start: number, length: number, patch: Partial<TripNode> = {}): TripNode {
  return { tripId: 't', id, title: id, location: id, type: NodeType.ATTRACTION, sortOrder: 0, notes: '', metadata: {},
    startTime: at(start), endTime: at(start + length), createdAt: at(0), updatedAt: at(0), ...patch };
}
const train = stop('杭州东站高铁', 1080, 60, {
  type: NodeType.TRANSPORT, metadata: { anchorKind: 'departure', locked: true, bufferMinutes: 40 },
});
const lunch = stop('河坊街吃午饭', 750, 60, { type: NodeType.DINING });
function trip(nodes: TripNode[], metadata?: TripSnapshot['metadata']): TripSnapshot {
  return { tripId: 't', revision: 1, destination: '杭州', timeZone: zone, startDate: date, endDate: date, nodes, metadata };
}
function solve(before: TripSnapshot, facts: ScheduleFacts) {
  const ops = solverCandidate(before, facts);
  const after = applyOptimizeOps(before, ops, facts);
  const { hardViolations, proof } = verifyScheduleCandidate(before, after, facts);
  expect(hardViolations).toEqual([]);
  expect(proof.commuteMinutesSaved).toBeGreaterThanOrEqual(0);
  expect(proof.scoreDelta).toBeGreaterThanOrEqual(0);
  return after;
}

describe('solver departure and dining guardrails', () => {
  it('backs up the detour instead of departing at 06:03 for the 18:00 train', () => {
    const wetland = stop('西溪湿地', 540, 150);
    const buffer = stop('检票预留缓冲', 1040, 40, { type: NodeType.FREE_TIME, isLocked: true, metadata: { kind: 'buffer' } });
    const before = trip([wetland, stop('灵隐寺', 680, 120), lunch, stop('西湖', 820, 170), buffer, train]);
    // 500 minutes of visits + 177 minutes of travel + 40 minutes of boarding time.
    const facts: ScheduleFacts = { travelMinutes: (a, b) => a === wetland.id || b === wetland.id ? 87 : 30 };
    const after = solve(before, facts);
    expect(after.backupNodes).toEqual([wetland]);
    expect(after.nodes.slice(-2)).toEqual([buffer, train]);
    expect(minuteOfDay(after.nodes[0].startTime, zone)).toBeGreaterThanOrEqual(480);
    const meal = after.nodes.find(node => node.id === lunch.id)!;
    expect(minuteOfDay(meal.startTime, zone)).toBeGreaterThanOrEqual(660);
    expect(minuteOfDay(meal.endTime, zone)).toBeLessThanOrEqual(885);
    expect(Date.parse(after.nodes.at(-3)!.endTime)).toBeLessThanOrEqual(Date.parse(at(1010)));
  });

  it.each([
    { metadata: {}, floor: 480 },
    { metadata: { pace: 'relaxed' as const }, floor: 510 },
    { metadata: { travelerProfile: 'family' as const, pace: 'relaxed' as const }, floor: 540 },
  ])('keeps a visit when it fits exactly at minute $floor', ({ metadata, floor }) => {
    const booking = { ...train, startTime: at(840), endTime: at(900) };
    const before = trip([stop('湖滨', 600, 840 - floor - 70), booking], metadata);
    const after = solve(before, { travelMinutes: () => 30 });
    expect(after.nodes[0].startTime).toBe(at(floor));
    expect(after.nodes[1]).toEqual(booking);
  });

  it('honors the user’s earlier start without allowing even an additional minute', () => {
    const early = stop('日出', 435, 180);
    const visit = stop('远郊', 660, 335, { metadata: { priority: 'low' } });
    const facts = { travelMinutes: () => 45 };
    const exact = solve(trip([early, visit, train]), facts);
    expect(exact.nodes[0].startTime).toBe(at(435));
    expect(exact.nodes).toHaveLength(3);
    const extra = { ...visit, endTime: at(996) };
    const after = solve(trip([early, extra, train]), facts);
    expect(after.backupNodes).toEqual([extra]);
    expect(minuteOfDay(after.nodes[0].startTime, zone)).toBeGreaterThanOrEqual(435);
  });

  it('defers two optional visits only when one omission cannot free enough time', () => {
    const first = stop('景点甲', 540, 245);
    const second = stop('景点乙', 670, 245);
    const favorite = stop('景点丙', 840, 245, { metadata: { priority: 'high' } });
    const after = solve(trip([first, second, lunch, favorite, train]), { travelMinutes: () => 30 });
    expect(after.backupNodes).toEqual([first, second]);
    expect(after.nodes.map(node => node.id)).toEqual([lunch.id, favorite.id, train.id]);
  });

  it('tries a different omission if the preferred backup would create a missing route', () => {
    const near = stop('near', 540, 150);
    const far = stop('far', 660, 270, { metadata: { priority: 'low' } });
    const facts = { travelMinutes: { near: { far: 50 }, far: { [lunch.id]: 50 }, [lunch.id]: { [train.id]: 50 } } };
    const after = solve(trip([near, far, lunch, train]), facts);
    expect(after.backupNodes).toEqual([near]);
    expect(after.nodes.map(node => node.id)).toEqual([far.id, lunch.id, train.id]);
  });

  it.each([[5, 870], [60, 825]])('respects both the lunch start and finish limits for a %i minute meal', (length, latest) => {
    const fixed = stop('讲解', 780, latest - 785, { isLocked: true });
    const meal = stop('中餐', latest - 4, length, { type: NodeType.DINING });
    const after = solve(trip([fixed, meal, train]), { travelMinutes: () => 5 });
    expect(after.nodes[1].startTime).toBe(at(latest));
    expect(after.nodes[1].endTime).toBe(at(latest + length));
  });

  it('keeps both time-inferred and explicitly named meals within their original windows', () => {
    const midday = stop('湖边餐馆', 720, 50, { type: NodeType.DINING });
    const evening = stop('聚会', 960, 60, { type: NodeType.DINING, notes: 'Dinner with friends' });
    const after = solve(trip([stop('公园', 540, 60), midday, stop('书店', 730, 65), evening]), { travelMinutes: () => 10 });
    expect(after.nodes).toHaveLength(4);
    for (const [id, open, close] of [[midday.id, 660, 885], [evening.id, 1020, 1260]] as const) {
      const meal = after.nodes.find(node => node.id === id)!;
      expect(minuteOfDay(meal.startTime, zone)).toBeGreaterThanOrEqual(open);
      expect(minuteOfDay(meal.endTime, zone)).toBeLessThanOrEqual(close);
    }
  });

  it('clears the overloaded Hangzhou demo without reducing meal availability', () => {
    const demo = demos.find(item => item.slug === 'hangzhou-2d-messy')!;
    const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    const nodes = demo.days.flatMap(({ stops }, day) => stops.map(([title, start, end, latitude, longitude, metadata, type]) =>
      stop(title, day * 1440 + minutes(start), minutes(end) - minutes(start), {
        latitude, longitude, metadata: metadata ?? {}, type: type ?? NodeType.ATTRACTION,
      })));
    const before = { ...trip(nodes), endDate: '2026-12-15' };
    const facts = demoRouteFacts(before);
    const after = solve(before, facts);
    const result = evaluateSchedule(after, facts);
    expect(result.pitfalls.map(p => p.category)).not.toContain('day_overload');
    expect(result.bars[4]).toBeGreaterThanOrEqual(evaluateSchedule(before, facts).bars[4]!);
    expect(after.backupNodes).toHaveLength(2);
  });
});
