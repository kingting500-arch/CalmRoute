import { describe, expect, it } from 'vitest';
import {
  applyOptimizeOps, buildCoreInsight, CalmProofSchema, computeComfortScoreV2, evaluateSchedule,
  mergeInsightEnrichments, NodeType, OptimizeOp, OptimizeOpSchema, PitfallItemSchema, reorderNodes,
  ScheduleConflictError, ScheduleFacts, shouldAcceptCandidate, TripNode, TripSnapshot, verifyScheduleCandidate,
} from '../src';

const monday = '2026-08-10';
const tuesday = '2026-08-11';
const time = (clock: string, date = monday) => `${date}T${clock}:00+08:00`;
const instant = (clock: string) => new Date(time(clock)).toISOString();
const context = { engineVersion: 'v2', snapshotId: 's', inputHash: 'h', generatedAt: instant('08:00') };

function node(id: string, start: string, end: string, patch: Partial<TripNode> = {}): TripNode {
  return {
    id, tripId: 'trip', type: NodeType.ATTRACTION, title: id, location: id,
    startTime: time(start), endTime: time(end), sortOrder: 0, metadata: {}, notes: '',
    createdAt: time('08:00'), updatedAt: time('08:00'), ...patch,
  };
}

function trip(nodes: TripNode[], endDate = monday): TripSnapshot {
  return { tripId: 'trip', revision: 2, startDate: monday, endDate, timeZone: 'Asia/Shanghai', nodes };
}

const transport = NodeType.TRANSPORT;
const categories = (snapshot: TripSnapshot, facts?: ScheduleFacts) =>
  evaluateSchedule(snapshot, facts).pitfalls.map(item => item.category);
const train = node('train', '12:00', '13:00', {
  type: transport, title: '高铁', isLocked: true, metadata: { anchorKind: 'departure', bufferMinutes: 30 },
});
const consecutive = [
  node('a', '09:00', '10:00'), node('b', '10:00', '11:00'),
  node('c', '11:00', '12:00'), node('d', '12:00', '13:00'),
];
const rest: OptimizeOp = {
  type: 'insert', afterNodeId: 'a',
  node: node('rest', '10:00', '10:25', { type: NodeType.FREE_TIME, metadata: { kind: 'rest' } }),
};

describe('schedule operations and verified pitfalls', () => {
  it('resolves overlapping windows and reports the improvement without mutating the original', () => {
    const input = trip([node('a', '09:00', '10:30'), node('b', '10:00', '11:00')]);
    expect(categories(input)).toContain('time_overlap');
    const output = applyOptimizeOps(input, [{ type: 'retime', nodeId: 'b', startTime: time('10:30'), endTime: time('11:30') }]);
    const result = verifyScheduleCandidate(input, output, { travelMinutes: { a: { b: 0 } } });
    expect(result.proof).toMatchObject({ blockedCountBefore: 1, blockedCountAfter: 0, scoreDelta: 30 });
    expect(shouldAcceptCandidate(result)).toBe(true);
    expect(input.nodes[1].startTime).toBe(time('10:00'));
  });

  it('detects nested overlaps even after a short intermediate visit ends', () => {
    const input = trip([node('long', '09:00', '13:00'), node('b', '09:30', '10:00'), node('c', '11:00', '12:00')]);
    expect(evaluateSchedule(input).pitfalls.filter(p => p.category === 'time_overlap')).toHaveLength(2);
  });

  it('penalizes returning to a city and rewards reducing the detour on a directional matrix', () => {
    const input = trip([
      node('a', '09:00', '10:00', { metadata: { city: '杭州' } }),
      node('b', '11:00', '12:00', { metadata: { city: '嘉兴' } }),
      node('c', '13:00', '14:00', { metadata: { city: '杭州' } }),
    ]);
    const facts = { travelMinutes: { a: { b: 60, c: 10 }, b: { c: 60 }, c: { b: 50 } } };
    const output = applyOptimizeOps(input, [{ type: 'move', nodeId: 'c', beforeNodeId: 'b' }], facts);
    expect(categories(input, facts)).toContain('backtracking');
    expect(categories(output, facts)).not.toContain('backtracking');
    const { proof } = verifyScheduleCandidate(input, output, facts, 'llm_verified');
    expect(proof).toMatchObject({ backtrackIndexBefore: 1, backtrackIndexAfter: 0, commuteMinutesSaved: 60,
      routingCoverageRatio: 1, engineSource: 'llm_verified' });
    expect(proof.scoreDelta).toBeGreaterThan(0);
    expect(CalmProofSchema.parse(proof)).toEqual(proof);
  });

  it('blocks a missed train and protects fixed anchors even when the overlap is indirect', () => {
    const input = trip([node('a', '10:00', '11:40'), train]);
    const facts = { travelMinutes: { a: { train: 35 } } };
    const verification = verifyScheduleCandidate(input, input, facts);
    expect(verification.hardViolations[0].category).toBe('missed_deadline');
    expect(shouldAcceptCandidate(verification)).toBe(false);
    expect(() => applyOptimizeOps(input, [{ type: 'retime', nodeId: 'train', startTime: time('12:30'), endTime: time('13:30') }]))
      .toThrow('locked_node: train');
  });

  it('detects a spatial reversal using coordinates without city labels or a matrix', () => {
    const input = trip([
      node('a', '09:00', '10:00', { latitude: 31, longitude: 121 }),
      node('b', '11:00', '12:00', { latitude: 31, longitude: 121.09 }),
      node('c', '13:00', '14:00', { latitude: 31, longitude: 121.01 }),
    ]);
    const output = reorderNodes(input, ['a', 'c', 'b']);
    const { proof } = verifyScheduleCandidate(input, output);
    expect(proof.backtrackIndexBefore).toBeGreaterThan(0.9);
    expect(proof.backtrackIndexAfter).toBeLessThan(0.01);
    expect(proof.routingCoverageRatio).toBe(0);
    expect(proof.scoreDelta).toBeGreaterThan(0);
  });

  it('requires a separate transfer buffer after travel and credits a reserved buffer once', () => {
    const facts = { travelMinutes: { a: { train: 20 } } };
    expect(categories(trip([node('a', '10:00', '11:20'), train]), facts)).toContain('missing_buffer');
    const reserved = node('buffer', '11:30', '12:00', { type: transport, metadata: { kind: 'buffer', locked: true } });
    expect(categories(trip([node('a', '10:00', '11:10'), reserved, train]), facts)).not.toContain('missing_buffer');
  });

  it('checks a locked flight across local midnight even if its title resembles a commute', () => {
    const flight = { ...train, title: '前往北京的航班', startTime: time('00:10', tuesday), endTime: time('02:10', tuesday) };
    const input = trip([node('a', '23:00', '23:55'), flight], tuesday);
    const facts = { travelMinutes: { a: { train: 30 } } };
    const result = verifyScheduleCandidate(input, input, facts);
    expect(result.hardViolations).toContainEqual(expect.objectContaining({ category: 'missed_deadline', date: tuesday }));
    expect(shouldAcceptCandidate(result)).toBe(false);
  });

  it('P7 estimates mixed urban travel at 12 km/h and gives directed map data precedence', () => {
    const input = trip([
      node('a', '09:00', '10:00', { latitude: 0, longitude: 0 }),
      node('b', '10:10', '11:00', { latitude: 0, longitude: 0.09 }),
    ]);
    input.metadata = { preferredTransport: 'mixed' };
    const core = buildCoreInsight(input, context);
    expect(core.recommendations.find(r => r.kind === 'add_commute')?.action?.params?.durationMinutes).toBe(51);
    expect(evaluateSchedule(input).commuteMinutes).toBe(51);
    const merged = mergeInsightEnrichments(core, input, {
      routes: [{ fromNodeId: 'a', toNodeId: 'b', durationMinutes: 9, confidence: 'high', source: 'tencent_map' }],
    });
    expect(merged.analysis.risks).toEqual([]);
    expect(merged.comfort.score).toBe(100);
    expect(merged.pitfalls).toEqual([]);
  });

  it('P8 excludes lodging from activity hours, density, late hours and fatigue', () => {
    const hotel = node('hotel', '00:00', '10:00', { type: NodeType.ACCOMMODATION });
    const stay = trip([hotel, node('a', '11:00', '13:00')]);
    const core = buildCoreInsight(stay, context);
    expect(core.comfort.score).toBe(100);
    expect(core.pitfalls).toEqual([]);
    expect(core.recommendations.map(r => r.kind)).not.toContain('reduce_day_load');
    expect(core.recommendations.map(r => r.kind)).not.toContain('protect_rest');
    expect(categories(trip([hotel, node('a', '09:00', '11:00')]))).toContain('time_overlap');
  });

  it('P9 cascades a rest through three consecutive visits and leaves tomorrow intact', () => {
    const tomorrow = node('e', '08:00', '09:00', { startTime: time('08:00', tuesday), endTime: time('09:00', tuesday) });
    const input = trip([...consecutive, tomorrow], tuesday);
    const output = applyOptimizeOps(input, [rest]);
    expect(output.nodes.slice(2, 5).map(item => item.startTime)).toEqual(['10:25', '11:25', '12:25'].map(instant));
    expect(output.nodes[5]).toEqual(tomorrow);
    expect(categories(output)).not.toContain('time_overlap');
    expect(applyOptimizeOps(input, [rest])).toEqual(output);
    expect(input.nodes).toHaveLength(5);
  });

  it('P9 refuses a cascading collision with a locked node atomically', () => {
    const input = trip([...consecutive.slice(0, 3), train]);
    const original = JSON.stringify(input);
    expect(() => applyOptimizeOps(input, [rest])).toThrow(ScheduleConflictError);
    expect(() => applyOptimizeOps(input, [rest])).toThrow('locked_node: train');
    expect(JSON.stringify(input)).toBe(original);
    const legacy = trip([...consecutive.slice(0, 3), { ...consecutive[3], metadata: { locked: true } }]);
    expect(() => applyOptimizeOps(legacy, [rest])).toThrow('locked_node: d');
  });

  it('P9 honors a fixed slot that can absorb a delay and protects its original window', () => {
    const input = trip([consecutive[0], consecutive[1], train, node('later', '14:00', '15:00')]);
    const output = applyOptimizeOps(input, [{ type: 'insert', afterNodeId: 'a',
      node: node('commute', '10:00', '10:20', { type: transport, metadata: { kind: 'commute' } }) }]);
    expect(output.nodes[2].endTime).toBe(instant('11:20'));
    expect(output.nodes.slice(3)).toEqual(input.nodes.slice(2));
  });

  it('P10 rebuilds explicit commute edges, labels and durations instead of reusing old slots', () => {
    const input = trip([
      node('a', '09:00', '10:00'),
      node('ab', '10:00', '10:50', { type: transport, metadata: { source: 'insight_recommendation' } }),
      node('b', '10:50', '11:50'),
      node('bc', '11:50', '12:40', { type: transport, title: '前往c' }),
      node('c', '12:40', '13:10'),
    ]);
    const facts = { travelMinutes: { a: { c: 10 }, c: { b: 15 } } };
    const output = applyOptimizeOps(input, [{ type: 'move', nodeId: 'b', afterNodeId: 'c' }], facts);
    expect(output.nodes.map(item => item.id)).toEqual(['a', 'ab', 'c', 'bc', 'b']);
    expect(output.nodes[1]).toMatchObject({ title: '前往c', startTime: instant('10:00'), endTime: instant('10:10'),
      metadata: { fromNodeId: 'a', toNodeId: 'c', durationMinutes: 10 } });
    expect(output.nodes[3].metadata).toMatchObject({ fromNodeId: 'c', toNodeId: 'b', durationMinutes: 15 });
    expect(output.nodes[4].startTime).toBe(instant('10:55'));
    expect(output.nodes[4].endTime).toBe(instant('11:55'));
    expect(verifyScheduleCandidate(input, output, facts).proof.commuteMinutesSaved).toBe(75);
  });

  it('P10 retimes both outer legs of a partial reorder through the lookup, and rejects lock crossings', () => {
    const minutes = new Map([['a-c', 5], ['c-b', 20], ['b-d', 7]]);
    const facts = { travelMinutes: (a: string, b: string) => minutes.get(a + '-' + b) };
    const output = reorderNodes(trip(consecutive), ['c', 'b'], facts);
    expect(output.nodes.slice(1).map(n => n.startTime)).toEqual(['10:05', '11:25', '12:32'].map(instant));
    expect(() => reorderNodes(trip([...consecutive.slice(0, 3), train]), ['c', 'b'], facts)).toThrow('locked_node: train');
  });

  it('P10 preserves the next unchanged transfer when the outer neighbor is delayed', () => {
    const input = trip([...consecutive, node('e', '13:30', '14:30')]);
    const facts = { travelMinutes: { a: { c: 5 }, c: { b: 5 }, b: { d: 5 }, d: { e: 30 } } };
    const output = reorderNodes(input, ['c', 'b'], facts);
    expect(output.nodes[4].startTime).toBe(instant('13:45'));
    expect(verifyScheduleCandidate(input, output, facts).hardViolations).toEqual([]);
  });

  it('P10 schedules travel before a fixed departure buffer and leaves both anchors untouched', () => {
    const buffer = node('buffer', '11:30', '12:00', { type: transport, metadata: { locked: true, kind: 'buffer' } });
    const input = trip([node('a', '09:00', '09:50'), node('b', '10:00', '10:50'), buffer, train]);
    const facts = { travelMinutes: { b: { a: 10 }, a: { train: 20 } } };
    const output = reorderNodes(input, ['b', 'a'], facts);
    expect(output.nodes.slice(2)).toEqual([buffer, train]);
    expect(verifyScheduleCandidate(input, output, facts).hardViolations).toEqual([]);
  });

  it('does not dilute the six checks with empty days', () => {
    const full = [node('long', '08:00', '20:00')];
    const single = computeComfortScoreV2(trip(full));
    const weekend = computeComfortScoreV2(trip(full, tuesday));
    expect(evaluateSchedule(trip(full)).bars).toEqual([100, null, 50, 50, 0, 100]);
    expect(single).toBe(75);
    expect(weekend).toBe(single);
    expect(computeComfortScoreV2(trip(full, '2026-08-16'))).toBe(weekend);
    const twoHardDays = [...full, node('extra', '08:00', '18:00', { startTime: time('08:00', tuesday), endTime: time('18:00', tuesday) })];
    expect(computeComfortScoreV2(trip(twoHardDays, '2026-08-16'))).toBe(weekend);
  });

  it('scores the same six rounded metrics in core, map refresh, saved analysis and proof', () => {
    const input = trip([
      node('a', '09:00', '09:30'), node('b', '10:00', '10:30'), node('c', '10:35', '11:00'),
      node('meal', '11:30', '12:30', { type: NodeType.DINING }),
      node('d', '13:00', '13:30'), node('tea', '14:00', '14:30', { type: NodeType.DINING }),
    ]);
    const core = buildCoreInsight(input, context);
    expect(core.comfort.bars).toEqual([100, 60, 100, 100, 100, 100]);
    expect(core.comfort.score).toBe(92);
    expect(core.analysis.comfortScore).toBe(92);
    expect(computeComfortScoreV2(input)).toBe(92);
    expect(verifyScheduleCandidate(input, input).proof.scoreAfter).toBe(92);
    const refreshed = mergeInsightEnrichments(core, input, {
      routes: [{ fromNodeId: 'b', toNodeId: 'c', durationMinutes: 4, confidence: 'high', source: 'tencent_map' }],
    });
    expect(refreshed.comfort.bars).toEqual([100, 100, 100, 100, 100, 100]);
    for (const insight of [core, refreshed, buildCoreInsight(trip([train]), context)]) {
      const total = insight.comfort.bars!.reduce<number>((sum, bar, index) => sum + (bar ?? 100) * [30, 20, 20, 10, 10, 10][index], 0);
      expect(insight.analysis.comfortScore).toBe(Math.round(total / 100));
      expect(insight.comfort.score).toBe(insight.analysis.comfortScore);
    }
  });

  it('requests missing locations only for real stops without coordinates or geocoding', () => {
    const blank = { location: '' };
    const input = trip([
      node('rest', '08:00', '08:45', { ...blank, type: NodeType.FREE_TIME }),
      node('lake', '09:00', '10:00', { ...blank, latitude: 30, longitude: 120 }),
      node('lunch', '11:30', '12:00', { ...blank, type: NodeType.DINING }),
      node('missing', '13:30', '14:00', blank),
    ]);
    const core = buildCoreInsight(input, context);
    expect(core.recommendations.filter(r => r.kind === 'complete_location').flatMap(r => r.affectedNodeIds)).toEqual(['missing']);
    const merged = mergeInsightEnrichments(core, input, { places: [{ nodeId: 'missing', latitude: 30, longitude: 120,
      source: 'tencent_map', confidence: 'high' }] });
    expect(merged.recommendations.some(r => r.kind === 'complete_location')).toBe(false);
  });

  it('uses local Monday closure and adverse forecast only for verified outdoor exposure', () => {
    const input = trip([
      node('museum', '07:00', '08:00', { startTime: instant('07:00'), metadata: { closedWeekdays: [1], outdoor: false } }),
      node('park', '10:00', '11:00', { metadata: { outdoor: true } }),
    ]);
    const facts = { weather: [{ date: monday, summary: '暴雨', adverse: true }] };
    const core = buildCoreInsight(input, context);
    const merged = mergeInsightEnrichments(core, input, facts);
    expect(merged.pitfalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'attraction_closed', nodeIds: ['museum'], severity: 'blocking' }),
      expect.objectContaining({ category: 'weather_exposure', nodeIds: ['park'], source: 'weather' }),
    ]));
    expect(merged.pitfalls?.every(item => PitfallItemSchema.safeParse(item).success)).toBe(true);
    expect(merged.comfort.score).toBeLessThan(core.comfort.score!);
    expect(verifyScheduleCandidate(input, input, facts).proof.weatherCoverage).toBe('complete');
    expect(shouldAcceptCandidate(verifyScheduleCandidate(input, input, facts))).toBe(false);
  });

  it('does not mistake a free outdoor activity with no street address for a rest', () => {
    const walk = node('walk', '11:00', '12:00', { type: NodeType.FREE_TIME, location: '', metadata: { isOutdoor: true } });
    const facts = { weather: [{ date: monday, summary: '暴雨', adverse: true }] };
    expect(categories(trip([walk]), facts)).toContain('weather_exposure');
  });

  it('rejects a lower score without hard violations, and any fixed-node edit or removal', () => {
    const input = trip([node('a', '09:00', '10:00'), train]);
    const worse = trip([node('a', '06:00', '10:00'), train]);
    const regressed = verifyScheduleCandidate(input, worse);
    expect(regressed.hardViolations).toEqual([]);
    expect(regressed.proof.scoreDelta).toBeLessThan(0);
    expect(shouldAcceptCandidate(regressed)).toBe(false);
    for (const candidate of [trip([input.nodes[0], { ...train, title: 'other' }]), trip([input.nodes[0]])]) {
      const result = verifyScheduleCandidate(input, candidate);
      expect(result.hardViolations.map(item => item.category)).toContain('locked_node');
      expect(shouldAcceptCandidate(result)).toBe(false);
    }
  });

  it('supports backup, replacement and pace operations and fails closed on malformed provider JSON', () => {
    const input = trip(consecutive.slice(0, 2));
    const output = applyOptimizeOps(input, [
      { type: 'to_backup', nodeId: 'b' }, { type: 'replace', nodeId: 'a', node: node('x', '09:00', '10:00') },
      { type: 'set_pace', pace: 'relaxed' },
    ]);
    expect(output.backupNodes).toEqual([consecutive[1]]);
    expect(output.nodes.map(item => item.id)).toEqual(['x']);
    expect(output.metadata?.pace).toBe('relaxed');
    expect(OptimizeOpSchema.safeParse({ type: 'move', nodeId: 'x' }).success).toBe(false);
    expect(OptimizeOpSchema.safeParse({ type: 'insert', node: { id: 'x' } }).success).toBe(false);
    const checked = verifyScheduleCandidate(input, output);
    expect(CalmProofSchema.safeParse({ ...checked.proof, scoreDelta: -999 }).success).toBe(false);
    expect(shouldAcceptCandidate(verifyScheduleCandidate(input, trip([node('a', '10:00', '09:00')])))).toBe(false);
  });
});
