import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { NodeType } from '@huaixu/shared';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisService } from '../src/analysis/analysis.service';
import { StatusController } from '../src/health/status.controller';
import { AdjustmentService } from '../src/planning/adjustment.service';
import { CpaAdapter } from '../src/planning/cpa.adapter';
import { initialProfile } from '../src/planning/interview-policy';
import { OptimizerService } from '../src/planning/optimizer.service';
import { buildDraft } from '../src/planning/scheduler';
import { PrismaService } from '../src/prisma/prisma.service';

const stream = (payload: object) => new Response('data: ' + JSON.stringify({
  type: 'response.completed', response: { output_text: JSON.stringify(payload), usage: { input_tokens: 12, output_tokens: 8 } },
}) + '\n\n');
const completion = { tier: 'light', input: 'private paste', instructions: 'JSON', maxOutputTokens: 400, task: 'import' } as const;
const settings = (options = {}) => {
  const values = { AI_API_KEY: 'test-only', AI_BASE_URL: 'http://127.0.0.1:6666', ...options };
  return { get: (key: keyof typeof values) => values[key] } as ConfigService;
};
function setup(options = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const aiCall = { create: vi.fn().mockResolvedValue({}), groupBy: vi.fn().mockResolvedValue([]) };
  const adapter = new CpaAdapter(settings(options), { aiCall } as never);
  return { adapter, aiCall, fetch };
}
let app: INestApplication | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  app = undefined;
});

describe('trilingual gateway instructions and dispatch telemetry', () => {
  it.each([
    ['zh-CN', 'Simplified Chinese', '晚点出门，留足休息时间。'],
    ['zh-TW', 'Traditional Chinese', '晚點出門，留足休息時間。'],
    ['en', 'English', 'Start later at 西湖 to allow more rest.'],
  ] as const)('keeps the canonical POI and forwards %s through planning, optimization and adjustment', async (locale, language, reason) => {
    const { adapter, fetch, aiCall } = setup();
    const profile = { ...initialProfile('杭州一天看西湖'), locale };
    const place = { id: 'lake', city: '杭州', title: '西湖', address: '杭州市', category: '景点', latitude: 30.25,
      longitude: 120.15, source: 'tencent_map' as const, checkedAt: '2026-12-13T00:00:00Z' };
    fetch.mockResolvedValueOnce(stream({ fields: {} }))
      .mockResolvedValueOnce(stream({
        rationale: reason, preferenceSummary: [reason],
        days: [{ items: [{ type: 'attraction', start: '09:00', end: '10:00', candidateId: 'lake', title: 'Translation', reason }] }],
      }))
      .mockResolvedValueOnce(stream({ ops: [] }))
      .mockResolvedValueOnce(stream({ action: 'later', reasons: [reason] }));
    const signal = new AbortController().signal;
    const interpreted = await adapter.interpret(profile, signal, 'owner');
    const plan = await adapter.plan(interpreted.profile, [place], signal, 'owner');
    expect(buildDraft(profile, [place], plan.selection)).toMatchObject({
      rationale: reason, preferenceSummary: [reason], items: [{ title: '西湖', reason }],
    });

    const day = new Date('2026-12-13');
    const trip = {
      id: 'trip', userId: 'owner', startDate: day, endDate: day, timeZone: 'Asia/Shanghai', destination: '杭州',
      metadata: {}, revision: 1, nodes: [{
        id: 'visit', tripId: 'trip', title: place.title, type: NodeType.ATTRACTION, location: place.address,
        startTime: new Date('2026-12-13T07:00:00+08:00'), endTime: new Date('2026-12-13T08:00:00+08:00'),
        latitude: place.latitude, longitude: place.longitude, notes: '', sortOrder: 0, metadata: {}, createdAt: day, updatedAt: day,
      }],
    };
    const db = {
      trip: { findUnique: async () => trip, findFirst: async () => trip },
      tripChange: {
        findUnique: async () => null, upsert: vi.fn().mockImplementation(({ create }) => ({ id: 'preview', ...create })),
      },
    };
    const optimizer = new OptimizerService(new AnalysisService(db as never), { collect: async () => ({}) } as never,
      adapter, { reserve: async () => vi.fn() } as never);
    await optimizer.optimize('trip', 'owner', { locale });
    const adjustments = new AdjustmentService(db as never, {} as never, {} as never, optimizer);
    const result = await adjustments.propose('trip', 'owner', 1, 'text', 'adjust-later', undefined, undefined, 'Start later', locale);
    expect(result).toMatchObject({ reasons: [reason], explanationSource: 'llm_verified' });
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const [, init] of fetch.mock.calls) {
      const { instructions } = JSON.parse(String(init?.body));
      expect(instructions).toContain(language);
      expect(instructions).toContain(locale);
      expect(instructions).toContain('canonical Chinese place names');
    }
    const rows = aiCall.create.mock.calls.map(([{ data }]) => data);
    expect(rows.map(row => row.task)).toEqual(['interpret', 'plan', 'optimize', 'adjustment']);
    expect(rows[3]).toMatchObject({
      tier: 'light', route: 'responses', model: 'gpt-5.6-luna', status: 'success', userId: 'owner', tripId: 'trip',
      inputTokens: 12, outputTokens: 8, latencyMs: expect.any(Number),
    });
    expect(JSON.stringify(rows)).not.toMatch(/西湖|Start later|test-only|127\.0\.0\.1/);
  });

  it('forwards locale on chat fallback and counts only one completion with the final model', async () => {
    const { adapter, fetch, aiCall } = setup({ AI_FALLBACK_MODEL: 'alternate' });
    fetch.mockResolvedValueOnce(new Response('internal error', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{}' } }] }));
    await adapter.complete({ ...completion, locale: 'zh-TW' });
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).messages[0].content).toContain('Traditional Chinese');
    expect(aiCall.create).toHaveBeenCalledOnce();
    expect(aiCall.create.mock.calls[0][0].data).toMatchObject({
      model: 'alternate', route: 'chat/completions', degradedReason: 'CPA_HTTP_404', status: 'success',
    });
  });

  it.each([
    [{ AI_API_KEY: '' }, 'CPA_NOT_CONFIGURED'],
    [{ AI_BASE_URL: 'http://insecure.example' }, 'CPA_CONFIG_INVALID'],
  ] as const)('does not count a local refusal as traffic or expose diagnostics', async (config, error) => {
    const { adapter, aiCall, fetch } = setup(config);
    await expect(adapter.complete(completion)).rejects.toThrow(error);
    expect(fetch).not.toHaveBeenCalled();
    expect(aiCall.create).not.toHaveBeenCalled();
    await expect(new StatusController(adapter, { aiCall } as never).status()).resolves.toMatchObject({
      configured: false, lastHour: { count: 0, successRate: null, avgLatencyMs: null },
    });
  });
});

it('GET /api/status returns only rolling one-hour aggregates and live breaker states, without probing', async () => {
  const { adapter, aiCall, fetch } = setup();
  fetch.mockRejectedValue(new Error('private diagnostic 127.0.0.1'));
  for (let i = 0; i < 3; i++) await expect(adapter.complete(completion)).rejects.toThrow('CPA_UNAVAILABLE');
  await expect(adapter.complete(completion)).rejects.toThrow('CPA_CIRCUIT_OPEN');
  expect(aiCall.create).toHaveBeenCalledTimes(3);
  expect(aiCall.create.mock.calls[0][0].data).toMatchObject({ status: 'failed', degradedReason: 'CPA_UNAVAILABLE' });
  expect(JSON.stringify(aiCall.create.mock.calls)).not.toMatch(/private|127\.0\.0\.1/);
  aiCall.groupBy.mockResolvedValueOnce([
    { status: 'success', _count: { _all: 9 }, _sum: { latencyMs: 450 } },
    { status: 'failed', _count: { _all: 3 }, _sum: { latencyMs: 750 } },
  ]);
  const module = await Test.createTestingModule({
    controllers: [StatusController],
    providers: [{ provide: PrismaService, useValue: { aiCall } }, { provide: CpaAdapter, useValue: adapter }],
  }).compile();
  app = module.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  const start = Date.now();
  await request(app.getHttpServer()).get('/api/status').expect('Cache-Control', 'no-store').expect(200, {
    configured: true, circuitBreaker: { responses: 'open', chat: 'closed' },
    lastHour: { count: 12, successRate: 0.75, avgLatencyMs: 100 },
  });
  const cutoff = aiCall.groupBy.mock.calls[0][0].where.createdAt.gte.getTime();
  expect(cutoff).toBeGreaterThanOrEqual(start - 3_600_000);
  expect(cutoff).toBeLessThanOrEqual(Date.now() - 3_600_000);
  aiCall.groupBy.mockRejectedValueOnce(new Error('private diagnostic 127.0.0.1'));
  const error = await request(app.getHttpServer()).get('/api/status').expect(503);
  expect(error.text).not.toMatch(/private|127\.0\.0\.1|test-only/);
  expect(fetch).toHaveBeenCalledTimes(3);
}, 10000);

it('does not interpret an optimization as a legacy adjustment during apply or undo', async () => {
  const tx = {
    trip: { findFirst: async () => ({ id: 'trip', userId: 'owner' }), updateMany: vi.fn() },
    tripChange: { findFirst: async () => ({ changes: { optimizationId: 'opt' }, resultRevision: 2 }) },
  };
  const db = { ...tx, $transaction: (run: (arg: typeof tx) => unknown) => run(tx) };
  const adjustments = new AdjustmentService(db as never, {} as never, {} as never, {} as never);
  await expect(adjustments.apply('trip', 'opt', 'owner', 1)).rejects.toMatchObject({ status: 404 });
  await expect(adjustments.undo('trip', 'opt', 'owner')).rejects.toMatchObject({ status: 404 });
  expect(tx.trip.updateMany).not.toHaveBeenCalled();
});
