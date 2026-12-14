import { ConfigService } from '@nestjs/config';
import { NodeType } from '@huaixu/shared';
import type { TripChange, TripNode } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisService } from '../src/analysis/analysis.service';
import { AdjustmentService } from '../src/planning/adjustment.service';
import { CpaAdapter } from '../src/planning/cpa.adapter';
import { OptimizerService } from '../src/planning/optimizer.service';

const date = '2026-10-01';
const at = (time: string) => new Date(`${date}T${time}:00+08:00`);
const retime = (nodeId: string, start: string, end: string) => ({
  type: 'retime', nodeId, startTime: at(start).toISOString(), endTime: at(end).toISOString(),
});
const visit = (id: string, title: string, start: string, end: string, locked = false): TripNode => ({
  id, tripId: 'trip', title, location: title, type: NodeType.ATTRACTION, metadata: { locked },
  startTime: at(start), endTime: at(end), latitude: null, longitude: null, notes: '', sortOrder: 0,
  createdAt: new Date(date), updatedAt: new Date(date),
});

function setup(payload: object, status = 200) {
  const trip = {
    id: 'trip', userId: 'owner', revision: 3, timeZone: 'Asia/Shanghai', metadata: {}, destination: '杭州',
    startDate: new Date(date), endDate: new Date(date),
    nodes: [visit('museum', '博物馆', '07:00', '08:00'), visit('ticket', '演出', '13:00', '14:00', true)],
  };
  let preview: TripChange | null = null;
  const tx = {
    trip: {
      findFirst: vi.fn(async () => trip),
      updateMany: vi.fn(async ({ where }) => {
        if (where.id !== trip.id || where.userId !== trip.userId || where.revision !== trip.revision) return { count: 0 };
        trip.revision++;
        return { count: 1 };
      }),
    },
    tripNode: { update: vi.fn(async ({ where, data }) => Object.assign(trip.nodes.find(n => n.id === where.id)!, data)) },
    tripChange: {
      findUnique: vi.fn(async () => preview), findFirst: vi.fn(async () => preview),
      upsert: vi.fn(async ({ create }) => (preview ??= { ...create, id: 'preview', resultRevision: null })),
      update: vi.fn(async ({ data }) => Object.assign(preview!, data)),
    },
  };
  const db = { ...tx, $transaction: vi.fn(async (fn: (value: typeof tx) => Promise<unknown>) => fn(tx)) };
  const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => new Response(status !== 200 ? '' : [
    'event: response.output_text.delta', 'data: ' + JSON.stringify({ delta: JSON.stringify(payload) }), '',
    'event: response.completed', 'data: {"response":{"usage":{"input_tokens":50,"output_tokens":10}}}', '', '',
  ].join('\n'), { status, headers: { 'Content-Type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetchMock);
  const cpa = new CpaAdapter(new ConfigService({ AI_API_KEY: 'local-test', AI_BASE_URL: 'https://example.test/v1' }));
  const collect = vi.fn().mockResolvedValue({ travelMinutes: { museum: { ticket: 20 } } });
  const finish = vi.fn().mockResolvedValue(undefined);
  const budget = { reserve: vi.fn().mockResolvedValue(finish) };
  const optimizer = new OptimizerService(new AnalysisService(db as never), { collect } as never, cpa, budget as never);
  const service = new AdjustmentService(db as never, {} as never, {} as never, optimizer);
  const propose = (text = '把博物馆改到上午九点半，演出照旧') =>
    service.propose('trip', 'owner', 3, 'text', 'adjust-123', date, undefined, text);
  const apply = () => service.apply('trip', 'preview', 'owner', 3);
  return { propose, apply, fetchMock, collect, finish, budget, db, trip, service };
}

describe('verified natural-language adjustment previews and application', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('replays a 30-minute on-trip delay once, without AI, network calls or changing fixed bookings', async () => {
    const { service, trip, apply, fetchMock, collect } = setup({});
    const delay = () => service.propose('trip', 'owner', 3, 'delay30', 'delay-123', date, 'museum');
    expect((await delay()).changes).toMatchObject([{ nodeId: 'museum', after: {
      startTime: at('07:30').toISOString(), endTime: at('08:30').toISOString(),
    } }]);
    await apply();
    expect((await delay()).resultRevision).toBe(4);
    await apply();
    expect(trip.nodes.map(node => node.startTime)).toEqual([at('07:30'), at('13:00')]);
    expect(trip.revision).toBe(4);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
  });

  it('refuses to apply a delay if a stop became fixed after the preview', async () => {
    const { service, trip, apply, db } = setup({});
    await service.propose('trip', 'owner', 3, 'delay30', 'delay-123', date, 'museum');
    trip.nodes[0].metadata = { fixedAnchor: true };
    await expect(apply()).rejects.toMatchObject({ status: 409 });
    expect(db.tripNode.update).not.toHaveBeenCalled();
  });

  it('preserves already ended stops even if another stop overlaps them', async () => {
    const { service, trip } = setup({});
    trip.nodes.splice(1, 0, visit('past', '已结束', '07:10', '07:20'), visit('future', '稍后', '10:00', '11:00'));
    const preview = await service.propose('trip', 'owner', 3, 'delay30', 'delay-123', date, 'museum',
      undefined, 'en', at('07:30').toISOString());
    expect(preview.changes.map(change => change.nodeId)).toEqual(['future']);
  });

  it('shares one pending proposal and rejects a concurrent conflicting payload', async () => {
    const { propose, fetchMock, db } = setup({ ops: [retime('s0', '09:30', '10:30')] });
    const first = propose();
    const replay = propose();
    await expect(propose('换一种调整')).rejects.toMatchObject({ status: 409 });
    expect(await replay).toEqual(await first);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(db.tripChange.upsert).toHaveBeenCalledOnce();
  });

  it('parses a non-rule request through light Responses, rechecks facts on apply and replays without a second call', async () => {
    const { propose, apply, fetchMock, collect, finish, budget, db, trip } = setup({ ops: [retime('s0', '09:30', '10:30')] });
    const preview = await propose();
    expect(preview).toMatchObject({
      source: 'llm_verified', providerStatus: 'available', model: 'gpt-5.6-luna',
      proof: { scoreBefore: 97, scoreAfter: 100, blockedCountAfter: 0, engineSource: 'llm_verified' },
      changes: [{ nodeId: 'museum', after: { startTime: at('09:30').toISOString() } }],
    });
    expect(trip.nodes[0].startTime).toEqual(at('07:00'));
    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://example.test/v1/responses');
    const request = JSON.parse(String(options.body));
    expect(request).toMatchObject({ model: 'gpt-5.6-luna', store: false, stream: true });
    expect(JSON.parse(request.input)).toMatchObject({
      locale: 'zh-CN', text: '把博物馆改到上午九点半，演出照旧', selectedDate: date,
      nodes: [{ id: 's0', locked: false }, { id: 's1', locked: true }],
    });
    expect(await propose()).toEqual(preview);
    await expect(propose('把演出提前半小时')).rejects.toMatchObject({ status: 409 });
    const applied = await apply();
    expect(applied).toMatchObject({ source: 'llm_verified', resultRevision: 4, proof: preview.proof });
    expect(await apply()).toEqual(applied);
    expect(trip.nodes.map(node => node.startTime)).toEqual([at('09:30'), at('13:00')]);
    expect(db.tripNode.update).toHaveBeenCalledOnce();
    expect(collect).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(budget.reserve).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(true);
  });

  it.each(['revision', 'lock', 'traffic'])('rejects a preview when %s changes before application', async change => {
    const { propose, apply, trip, collect, db, fetchMock } = setup({ ops: [retime('s0', '09:30', '10:30')] });
    await propose();
    if (change === 'revision') trip.revision++;
    if (change === 'lock') trip.nodes[0].metadata = { locked: true };
    if (change === 'traffic') collect.mockResolvedValue({ travelMinutes: { museum: { ticket: 180 } } });
    await expect(apply()).rejects.toMatchObject({ status: 409 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(db.tripNode.update).not.toHaveBeenCalled();
  });

  it.each([
    ['locked target', retime('s1', '14:00', '15:00')],
    ['overlapping visit', retime('s0', '12:30', '13:30')],
    ['comfort regression', retime('s0', '06:00', '07:00')],
    ['unindexed database id', retime('museum', '09:30', '10:30')],
  ])('rejects %s without storing a preview or consuming a slot', async (_reason, op) => {
    const { propose, trip, db, finish } = setup({ ops: [op], proof: { scoreAfter: 100 } });
    trip.nodes[0] = visit('museum', '博物馆', '09:00', '10:00');
    await expect(propose()).rejects.toMatchObject({ status: 400, response: { aiDegradedReason: 'MODEL_PROPOSAL_REJECTED' } });
    expect(db.tripChange.upsert).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(false);
  });

  it('uses a verified model intent when the request needs semantic parsing', async () => {
    const { propose } = setup({ action: 'later', selectedDate: date });
    const preview = await propose('我想多睡一个钟头再出发');
    expect(preview).toMatchObject({ source: 'llm_verified', changes: [{ nodeId: 'museum', after: { startTime: at('08:00').toISOString() } }] });
  });

  it.each([
    ['轻松一点', 'relax'], ['轻松点', 'relax'], ['少安排点', 'relax'], ['take it easy', 'relax'],
    ['下午轻松点', 'rest_afternoon'], ['下午休息', 'rest_afternoon'],
    ['晚点出门', 'later'], ['推迟一小时', 'later'], ['leave later', 'later'],
  ] as const)('sends an explicit action mapping for "%s" and verifies %s without rule fallback', async (text, action) => {
    const { service, trip, fetchMock, finish } = setup({ action, selectedDate: date });
    trip.nodes.push(visit('garden', '花园', '15:30', '16:30'));
    const locale = /[a-z]/.test(text) ? 'en' : 'zh-CN';
    const preview = await service.propose('trip', 'owner', 3, 'text', 'chip', date, undefined, text, locale);
    const request = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(request.model).toBe('gpt-5.6-luna');
    expect(JSON.parse(request.input)).toMatchObject({ text, locale, selectedDate: date });
    const mapping = request.instructions.split('\n').find((line: string) => line.split(' → ')[0].split(', ').includes(text));
    expect(mapping).toContain(JSON.stringify({ action }));
    expect(preview.source).toBe('llm_verified');
    expect(preview.aiDegradedReason).toBeUndefined();
    expect(preview.changes).toMatchObject(action === 'later' ? [
      { nodeId: 'museum', after: { startTime: at('08:00').toISOString() } },
      { nodeId: 'garden', after: { startTime: at('16:30').toISOString() } },
    ] : [{ nodeId: 'garden', after: { type: NodeType.FREE_TIME } }]);
    expect(finish).toHaveBeenCalledWith(true);
  });

  it.each(['明天股票会涨吗', '把锁定的演出提前两小时'])('accepts no adjustment for "%s" when the model returns {}', async text => {
    const { propose, fetchMock, db, finish } = setup({});
    await expect(propose(text)).rejects.toMatchObject({ status: 400 });
    const { instructions } = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(instructions).toMatch(/Return \{\} for unrelated.*impossible requests/);
    expect(db.tripChange.upsert).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(false);
  });

  it.each([[401, 'CPA_HTTP_401'], [200, 'MODEL_PROPOSAL_REJECTED']] as const)(
    'labels a safe rule fallback after %s, including on apply', async (status, reason) => {
      const { propose, apply, finish } = setup({ ops: [retime('s1', '14:00', '15:00')] }, status);
      const preview = await propose('晚一小时出发');
      expect(preview).toMatchObject({
        source: 'rules', aiDegradedReason: reason,
        changes: [{ nodeId: 'museum', after: { startTime: at('08:00').toISOString() } }],
      });
      expect(finish).toHaveBeenCalledWith(false);
      expect(await apply()).toMatchObject({ source: 'rules', aiDegradedReason: reason });
    },
  );

  it('uses the verified solver on a route request if the model proposes an invalid node', async () => {
    const { propose, apply, trip, collect, finish } = setup({ ops: [retime('s8', '09:30', '10:30')] });
    trip.nodes = [visit('a', '出发站', '09:00', '10:00', true), visit('b', '远处', '12:00', '13:00'), visit('c', '近处', '15:00', '16:00')];
    collect.mockResolvedValue({ travelMinutes: { a: { b: 60, c: 10 }, b: { a: 60, c: 50 }, c: { a: 10, b: 50 } } });
    const preview = await propose('减少折返');
    expect(preview).toMatchObject({
      source: 'solver', aiDegradedReason: 'MODEL_PROPOSAL_REJECTED',
      proof: { commuteMinutesSaved: 50, blockedCountAfter: 0 },
    });
    expect(finish).toHaveBeenCalledWith(false);
    expect(await apply()).toMatchObject({ source: 'solver' });
    expect(trip.nodes[0].startTime).toEqual(at('09:00'));
    expect(trip.nodes[2].startTime.getTime()).toBeLessThan(trip.nodes[1].startTime.getTime());
  });
});
