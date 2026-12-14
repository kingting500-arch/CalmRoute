import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyOptimizeOps, CalmProofSchema, computeComfortScoreV2, NodeType, shouldAcceptCandidate, verifyScheduleCandidate } from '@huaixu/shared';
import type { TripNode } from '@prisma/client';
import { AnalysisService, TripWithNodes } from '../src/analysis/analysis.service';
import type { RouteRequest } from '../src/insights/providers/types';
import { CpaAdapter } from '../src/planning/cpa.adapter';
import { itineraryRoutes, OptimizerFacts } from '../src/planning/optimizer-facts';
import { OptimizerService } from '../src/planning/optimizer.service';
import { PlanningQuotaError } from '../src/planning/quota-policy';

const date = '2026-08-10'; // Monday in Shanghai
const time = (clock: string, day = date) => new Date(day + 'T' + clock + ':00+08:00');
function stop(id: string, start: string, end: string, patch: Partial<TripNode> = {}): TripNode {
  return {
    tripId: 'trip', id, title: id.toUpperCase(), location: id, type: NodeType.ATTRACTION, sortOrder: 0,
    latitude: 30, longitude: 120, notes: 'private notes', metadata: {},
    startTime: time(start), endTime: time(end), createdAt: time('08:00'), updatedAt: time('08:00'), ...patch,
  };
}

const train = stop('train', '12:00', '13:00', {
  type: NodeType.TRANSPORT, metadata: { anchorKind: 'departure', bufferMinutes: 30 },
});
const zigzag = [
  stop('a', '09:00', '10:00', { longitude: 120, metadata: { locked: true } }),
  stop('b', '11:00', '12:00', { longitude: 120.16 }),
  stop('c', '13:00', '14:00', { longitude: 120.02 }),
];
const move = { type: 'move', nodeId: 's2', beforeNodeId: 's1' };
const detour: Record<string, number> = { ab: 60, bc: 55, ac: 10, cb: 15, ba: 65, ca: 25 };
const sse = (payload: unknown) => new Response([
  'event: response.output_text.delta', 'data: ' + JSON.stringify({ delta: JSON.stringify(payload) }), '',
  'event: response.completed', 'data: {"response":{"usage":{"input_tokens":31,"output_tokens":15}}}', '', '',
].join('\r\n'));

function setup(nodes: TripNode[], options: {
  ai?: boolean; adverse?: boolean; minutes?: number | Record<string, number>; mixed?: boolean; demo?: boolean;
} = {}) {
  const trip: TripWithNodes = {
    id: 'trip', revision: 4, userId: 'owner', destination: '杭州', timeZone: 'Asia/Shanghai',
    title: '周一出行', coverImage: '', shareToken: null, shareExpiresAt: null, comfortScore: null, status: 'active',
    createdAt: new Date(date), updatedAt: new Date(date),
    startDate: new Date(date), endDate: new Date(date), nodes,
    metadata: { preferredTransport: options.mixed ? 'mixed' : 'drive', planningSource: options.demo ? 'demo' : 'manual' },
  };
  const analysis = new AnalysisService({ trip: { findUnique: async () => trip } } as never);
  const getRoutes = vi.fn(async (pairs: RouteRequest[]) => ({
    coverage: { status: 'complete' }, places: [],
    facts: pairs.slice(0, 20).map(({ fromNodeId, toNodeId }) => ({
      fromNodeId, toNodeId, durationMinutes: typeof options.minutes === 'number'
        ? options.minutes : options.minutes?.[fromNodeId + toNodeId] ?? 10,
      source: options.mixed ? 'haversine' : 'tencent_map', confidence: 'high',
    })),
  }));
  const getForecast = vi.fn(async () => ({
    facts: [{ date, adverse: !!options.adverse, summary: options.adverse ? '大雨' : '晴' }], coverage: { status: 'complete' },
  }));
  const collector = new OptimizerFacts({ getRoutes } as never, { getForecast } as never);
  const collect = vi.spyOn(collector, 'collect');
  const finish = vi.fn(async (_success: boolean) => undefined);
  const reserve = vi.fn(async () => finish);
  const settings: Record<string, string> = options.ai ? { AI_API_KEY: 'mock' } : {};
  const cpa = new CpaAdapter({ get: (key: string) => settings[key] } as ConfigService);
  const service = new OptimizerService(analysis, collector, cpa, { reserve } as never);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  async function run(input: Parameters<OptimizerService['optimize']>[2] = {}) {
    const original = structuredClone(trip);
    const result = await service.optimize('trip', 'owner', input);
    expect(trip).toEqual(original);
    expect(collect).toHaveBeenCalledTimes(1);
    const before = collect.mock.calls[0][0];
    const facts = await collect.mock.results[0].value;
    const replay = applyOptimizeOps(before, result.ops, facts);
    expect(result.candidate).toEqual(replay);
    const verified = verifyScheduleCandidate(before, replay, facts, result.source);
    expect(result.proof).toEqual(verified.proof);
    expect(CalmProofSchema.safeParse(result.proof).success).toBe(true);
    expect(result.before.score).toBe(computeComfortScoreV2(before, facts));
    expect(result.after.score).toBe(computeComfortScoreV2(replay, facts));
    if (result.source !== 'no_significant_change') {
      expect(shouldAcceptCandidate(verified)).toBe(true);
      expect(result.proof.commuteMinutesSaved).toBeGreaterThanOrEqual(0);
      expect(result.proof.blockedCountAfter).toBe(0);
    }
    return result;
  }
  return { run, fetch, finish, reserve, service, getRoutes, getForecast, trip };
}
afterEach(() => vi.unstubAllGlobals());

describe('12 end-to-end schedule pitfalls', () => {
  it('keeps measured polylines alongside the matrix and selects only original and proposed legs', async () => {
    const { trip, service, getRoutes } = setup(zigzag);
    const polyline = [[30, 120], [30, 120.1]];
    getRoutes.mockImplementationOnce(async pairs => ({
      coverage: { status: 'complete' }, places: [],
      facts: pairs.map(({ fromNodeId, toNodeId }) => ({
        fromNodeId, toNodeId, durationMinutes: 15, source: 'tencent_map', confidence: 'high', polyline,
      })),
    }));
    const { facts, before } = await service.prepare(trip);
    expect(facts.travelMinutes).toMatchObject({ a: { b: 15, c: 15 }, b: { a: 15, c: 15 }, c: { a: 15, b: 15 } });
    const [a, b, c] = before.nodes;
    const candidate = { ...before, nodes: [a, { ...b, id: c.id }, { ...c, id: b.id }] };
    const routes = itineraryRoutes(facts.routes!, before, candidate);
    expect(routes.map(r => r.fromNodeId + r.toNodeId).sort()).toEqual(['ab', 'ac', 'bc', 'cb']);
    for (const route of routes) expect(route.polyline).toEqual(polyline);
  });

  it('01 removes a time overlap without shortening either visit', async () => {
    const { run } = setup([stop('a', '09:00', '10:30'), stop('b', '10:00', '11:00')]);
    const result = await run();
    expect(result.before.pitfalls[0].category).toBe('time_overlap');
    expect(result.proof.scoreDelta).toBeGreaterThan(0);
    expect(result.candidate.nodes.map(n => (Date.parse(n.endTime) - Date.parse(n.startTime)) / 60000)).toEqual([90, 60]);
  });

  it('02 inserts time for a real directed commute and honors relaxed pace', async () => {
    const { run } = setup([stop('a', '09:00', '10:00'), stop('b', '10:05', '11:05')], { minutes: 40 });
    const result = await run({ pace: 'relaxed' });
    expect(result.before.pitfalls[0].category).toBe('insufficient_commute');
    expect(result.proof).toMatchObject({ scoreDelta: 20, routingCoverageRatio: 1, commuteMinutesAfter: 40 });
    expect(Date.parse(result.candidate.nodes[1].startTime)).toBeGreaterThan(time('10:40').getTime());
  });

  it('03 repairs a missed train without moving the booked departure', async () => {
    const { run } = setup([stop('a', '10:00', '11:40'), train], { minutes: 35 });
    const result = await run();
    expect(result.before.pitfalls[0].category).toBe('missed_deadline');
    expect(result.proof.scoreDelta).toBe(50);
    expect(result.candidate.nodes[1].startTime).toBe(train.startTime.toISOString());
    expect(Date.parse(result.candidate.nodes[0].endTime)).toBeLessThanOrEqual(time('10:55').getTime());
  });

  it('04 reserves buffer on top of travel, not instead of it', async () => {
    const result = await setup([stop('a', '10:00', '11:20'), train], { minutes: 20 }).run();
    expect(result.before.pitfalls[0].category).toBe('missing_buffer');
    expect(result.proof.scoreDelta).toBe(5); // One of two rest checks.
    expect(result.after.pitfalls).toEqual([]);
  });

  it('05 fixes backtracking, replays one matrix and accepts a localized proposal with a one-minute rounding error', async () => {
    const { run, fetch, getRoutes, finish } = setup(zigzag, { minutes: detour, ai: true });
    fetch.mockResolvedValueOnce(sse({ ops: [move], reasons: ['Save 91 minutes by visiting C first.'], scoreAfter: -500 }));
    const result = await run({ locale: 'en' });
    expect(result).toMatchObject({ source: 'llm_verified', model: 'gpt-6-luna', explanationSource: 'llm_verified',
      usage: { inputTokens: 31, outputTokens: 15 }, proof: { commuteMinutesBefore: 115, commuteMinutesAfter: 25, commuteMinutesSaved: 90 } });
    expect(result.proof.scoreDelta).toBeGreaterThan(0);
    expect(result.candidate.nodes.map(node => node.id)).toEqual(['a', 'c', 'b']);
    expect(getRoutes).toHaveBeenCalledTimes(1);
    expect(getRoutes.mock.calls[0][0]).toHaveLength(6);
    expect(finish).toHaveBeenCalledWith(true);
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ stream: true, store: false, model: 'gpt-6-luna' });
    expect(body.input).not.toContain('private notes');
    const input = JSON.parse(body.input);
    expect(input.locale).toBe('en');
    expect(input.nodes[0]).toMatchObject({ id: 's0', locked: true });
    expect(input.solverHint).toContainEqual(move);
  });

  it('06 handles a weekday closure by retaining the visit in backup, never deleting a booking', async () => {
    const { run, fetch } = setup([stop('museum', '09:00', '10:00', { metadata: { closedWeekdays: [1] } }),
      stop('park', '11:00', '12:00')], { ai: true });
    fetch.mockResolvedValueOnce(sse({ ops: [{ type: 'to_backup', nodeId: 's1' }] }));
    const result = await run();
    expect(result.source).toBe('solver');
    expect(result.proof.scoreDelta).toBe(15); // One of two feasibility checks.
    expect(result.candidate.backupNodes?.map(n => n.id)).toEqual(['museum']);
    expect(JSON.parse(JSON.parse(String(fetch.mock.calls[0][1]?.body)).input).warnings[0].category).toBe('attraction_closed');
  });

  it('07 keeps mixed 12 km/h estimates distinct from verified routes', async () => {
    const { run, getRoutes } = setup([stop('a', '09:00', '10:00'), stop('b', '10:10', '11:00', { longitude: 120.1 })],
      { minutes: 49, mixed: true });
    const result = await run({ pace: 'compact' });
    expect(result.candidate.metadata?.pace).toBe('packed');
    expect(getRoutes.mock.calls[0][0][0].mode).toBe('mixed');
    expect(result.proof).toMatchObject({ routingCoverageRatio: 0, commuteMinutesAfter: 49, scoreDelta: 20 });
  });

  it('08 leaves accommodation out of active time and returns no change for a comfortable day', async () => {
    const { run, reserve } = setup([stop('hotel', '00:00', '10:00', { type: NodeType.ACCOMMODATION }), stop('a', '11:00', '12:00')]);
    expect(await run()).toMatchObject({ source: 'no_significant_change', ops: [], proof: { scoreBefore: 100, scoreAfter: 100 },
      providerStatus: 'unconfigured', aiDegradedReason: 'CPA_NOT_CONFIGURED' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('09 creates a break during a long uninterrupted run and leaves tomorrow unchanged', async () => {
    const tomorrow = stop('e', '10:00', '11:00', { startTime: time('10:00', '2026-08-11'), endTime: time('11:00', '2026-08-11') });
    const { run, trip } = setup([stop('a', '09:00', '11:00'), stop('b', '11:00', '13:00'), stop('c', '13:00', '14:00'), tomorrow], { minutes: 0 });
    trip.endDate = new Date('2026-08-11');
    const result = await run();
    expect(result.before.pitfalls[0].category).toBe('no_break');
    expect(result.proof.scoreDelta).toBeGreaterThan(0);
    expect(result.candidate.nodes[3].startTime).toBe(tomorrow.startTime.toISOString());
    expect(result.after.pitfalls).toHaveLength(0);
  });

  it('10 rebuilds materialized commute titles, endpoints and durations when the order changes', async () => {
    const transit = { type: NodeType.TRANSPORT, metadata: { kind: 'commute' } };
    const result = await setup([zigzag[0], stop('ab', '10:00', '11:00', transit), zigzag[1],
      stop('bc', '12:00', '12:55', transit), zigzag[2]], { minutes: detour }).run();
    expect(result.proof.commuteMinutesSaved).toBe(90);
    expect(result.candidate.nodes[1]).toMatchObject({ title: '前往C', metadata: { toNodeId: 'c', durationMinutes: 10 } });
    expect(result.candidate.nodes[3]).toMatchObject({ title: '前往B', metadata: { toNodeId: 'b', durationMinutes: 15 } });
  });

  it('11 rejects model edits to fixed bookings and any indirect collision with them', async () => {
    const { run, fetch, finish } = setup(zigzag, { ai: true, minutes: detour });
    fetch.mockResolvedValueOnce(sse({ ops: [move, { type: 'retime', nodeId: 's0', startTime: time('07:00'), endTime: time('08:00') }] }));
    const result = await run();
    expect(result).toMatchObject({ source: 'solver', aiDegradedReason: 'MODEL_PROPOSAL_REJECTED' });
    expect(result.candidate.nodes[0].startTime).toBe(zigzag[0].startTime.toISOString());
    expect(finish).toHaveBeenCalledWith(false);
  });

  it('12 combines weather with opening hours, fixes only the known timing issue and keeps the weather warning', async () => {
    const { run, fetch, getForecast } = setup([stop('park', '07:00', '08:00', {
      metadata: { outdoor: true, openTime: '10:00', closeTime: '17:00' },
    })], { ai: true, adverse: true });
    fetch.mockResolvedValueOnce(sse({ ops: [] }));
    const result = await run({ locale: 'zh-TW' });
    const input = JSON.parse(JSON.parse(String(fetch.mock.calls[0][1]?.body)).input);
    expect(input).toMatchObject({ locale: 'zh-TW', weather: [{ adverse: true }] });
    expect(getForecast).toHaveBeenCalledOnce();
    expect(result.proof).toMatchObject({ scoreBefore: 63, scoreAfter: 97, scoreDelta: 34, weatherCoverage: 'complete' });
    expect(result.after.pitfalls.map(item => item.category)).toEqual(['weather_exposure']);
    expect(result.reasons[0]).toContain('舒適度');
  });
});

describe('optimizer transport preferences', () => {
  it('uses driving for every leg of an older import without a preference and resolves a 30-minute overlap', async () => {
    const { trip, run, getRoutes } = setup([
      stop('a', '09:00', '10:30', { longitude: 120.10, metadata: { locked: true } }),
      stop('b', '10:00', '11:00', { longitude: 120.16 }),
      stop('c', '12:00', '13:00', { longitude: 120.22, metadata: { locked: true } }),
    ], { minutes: 15 });
    trip.origin = 'import';
    trip.metadata = {};

    const result = await run();
    const pairs = getRoutes.mock.calls.flatMap(([requests]) => requests);
    expect(pairs).toHaveLength(6);
    expect(new Set(pairs.map(pair => pair.mode))).toEqual(new Set(['driving']));
    expect(result.before.pitfalls.map(item => item.category)).toContain('time_overlap');
    expect(result.source).toBe('solver');
    expect(result.after.pitfalls).toEqual([]);
  });

  it('honors an explicit walking mode stored in trip metadata', async () => {
    const { trip, run, getRoutes } = setup([stop('a', '09:00', '10:00'), stop('b', '10:30', '11:30')]);
    trip.metadata = { preferredTransport: 'walking' };
    await run();
    expect(getRoutes.mock.calls[0][0][0].mode).toBe('walking');
  });
});

describe('hybrid selection and provider failures', () => {
  it('rejects a model that hides a stale ten-minute transit slot in a forty-minute gap', async () => {
    const { run, fetch } = setup([
      stop('a', '09:00', '10:00'),
      stop('ab', '10:00', '10:10', { type: NodeType.TRANSPORT, metadata: { kind: 'commute', durationMinutes: 10 } }),
      stop('b', '10:10', '11:10'),
    ], { ai: true, minutes: 30 });
    fetch.mockResolvedValueOnce(sse({ ops: [{ type: 'retime', nodeId: 's2', startTime: time('10:40'), endTime: time('11:40') }] }));
    const result = await run();
    expect(result).toMatchObject({ source: 'solver', aiDegradedReason: 'MODEL_PROPOSAL_REJECTED' });
    expect(result.candidate.nodes[1]).toMatchObject({ endTime: time('10:30').toISOString(),
      metadata: { durationMinutes: 30, fromNodeId: 'a', toNodeId: 'b' } });
  });

  it('keeps the deterministic result after 503 retries and releases the failed reservation', async () => {
    const { run, fetch, finish } = setup(zigzag, { minutes: detour, ai: true });
    fetch.mockImplementation(async () => new Response('', { status: 503 }));
    const result = await run();
    expect(result).toMatchObject({ source: 'solver', providerStatus: 'unavailable', aiDegradedReason: 'CPA_HTTP_503',
      proof: { commuteMinutesSaved: 90 } });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(finish).toHaveBeenCalledWith(false);
  });

  it('preserves the solver if the standalone reservation cannot be settled', async () => {
    const { run, fetch, finish } = setup(zigzag, { minutes: detour, ai: true });
    finish.mockRejectedValueOnce(new Error('database unavailable'));
    fetch.mockResolvedValueOnce(sse({ ops: [move] }));
    expect(await run()).toMatchObject({ source: 'solver', aiDegradedReason: 'BUDGET_SETTLEMENT_FAILED' });
  });

  it.each([['demo', 'demo'], ['limit', 'budget_exhausted']])('does not use the provider for %s, but still solves', async (mode, status) => {
    const { run, reserve, fetch } = setup(zigzag, { minutes: detour, ai: true, demo: mode === 'demo' });
    if (mode === 'limit') reserve.mockRejectedValueOnce(new PlanningQuotaError('预算不足', 'PLANNING_PROVIDER_BUDGET'));
    expect(await run()).toMatchObject({ providerStatus: status, source: 'solver', proof: { commuteMinutesSaved: 90 } });
    expect(fetch).not.toHaveBeenCalled();
    if (mode === 'demo') expect(reserve).not.toHaveBeenCalled();
  });

  it.each(['省下了 500 分钟。', '预计节省 92 分钟', '节省九十七分钟', '减少 90 分钟，评分达到 120'])(
    'replaces unverifiable numeric claims while keeping a verified order: %s', async reason => {
      const { run, fetch } = setup(zigzag, { minutes: detour, ai: true });
      fetch.mockResolvedValueOnce(sse({ ops: [move], reasons: [reason] }));
      const result = await run();
      expect(result).toMatchObject({ source: 'llm_verified', explanationSource: 'deterministic' });
      expect(result.reasons[0]).toContain('90 分钟');
      expect(result.reasons[0]).not.toBe(reason);
    });

  it('keeps a better solver when the AI improves baseline but introduces a late finish', async () => {
    const { run, fetch } = setup(zigzag, { minutes: detour, ai: true });
    fetch.mockResolvedValueOnce(sse({ ops: [move, { type: 'retime', nodeId: 's1', startTime: time('21:00'), endTime: time('22:00') }] }));
    expect(await run()).toMatchObject({ source: 'solver', aiDegradedReason: 'MODEL_BELOW_SOLVER', proof: { scoreAfter: 100 } });
  });

  it('rejects lower comfort even without a hard violation despite a fabricated perfect score', async () => {
    const { run, fetch } = setup(zigzag, { minutes: detour, ai: true });
    fetch.mockResolvedValueOnce(sse({ ops: [{ type: 'retime', nodeId: 's2', startTime: time('21:00'), endTime: time('22:00') }], scoreAfter: 100 }));
    expect(await run()).toMatchObject({ source: 'solver', aiDegradedReason: 'MODEL_PROPOSAL_REJECTED' });
  });

  it('does not report a cosmetic time shift as a verified gain', async () => {
    const { run, fetch } = setup([stop('a', '09:00', '10:00')], { ai: true });
    fetch.mockResolvedValueOnce(sse({ ops: [{ type: 'retime', nodeId: 's0', startTime: time('10:00'), endTime: time('11:00') }] }));
    expect(await run()).toMatchObject({ source: 'no_significant_change', ops: [], proof: { scoreDelta: 0, commuteMinutesSaved: 0 } });
  });

  it('collects each directed pair exactly once across provider batches, with baseline legs first', async () => {
    const nodes = Array.from({ length: 9 }, (_, i) => stop('n' + i, String(i + 9).padStart(2, '0') + ':00', (i + 10) + ':00'));
    const { run, getRoutes } = setup(nodes);
    await run();
    const batches = getRoutes.mock.calls.map(([requests]) => requests);
    expect(batches.map(batch => batch.length)).toEqual([20, 20, 20, 12]);
    const keys = batches.flat().map(r => r.fromNodeId + '-' + r.toNodeId);
    expect(new Set(keys).size).toBe(72);
    expect(keys.slice(0, 8)).toEqual(nodes.slice(1).map((node, i) => nodes[i].id + '-' + node.id));
  });

  it('checks ownership and revision before sending any facts or prompt', async () => {
    const { service, getRoutes, fetch } = setup(zigzag, { ai: true });
    await expect(service.optimize('trip', 'stranger')).rejects.toMatchObject({ status: 403 });
    await expect(service.optimize('trip', 'owner', { expectedRevision: 3 })).rejects.toMatchObject({ status: 409 });
    expect(getRoutes).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
