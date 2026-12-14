import { ExecutionContext, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type ImportDraft, type ImportRow, NodeType } from '@huaixu/shared';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { AnalysisService } from '../src/analysis/analysis.service';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { ImportController } from '../src/planning/import.controller';
import { ImportService } from '../src/planning/import.service';
import { parseImportRules } from '../src/planning/import-parser';

function fixture(configured = true) {
  const cpa = { configured, complete: vi.fn() };
  const finish = vi.fn(async () => {});
  const budget = { reserve: vi.fn(async () => finish) };
  const map = { getPlaces: vi.fn().mockResolvedValue({ coverage: { status: 'not_configured' }, facts: [] }) };
  const draft = {
    deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    create: vi.fn().mockResolvedValue({ id: 'draft' }),
  };
  const now = new Date();
  const trip = {
    create: vi.fn(({ data }) => ({
      metadata: {}, ...data, id: 'trip', revision: 1, createdAt: now, updatedAt: now,
      nodes: data.nodes.createMany.data.map((node: ImportRow, i: number) => ({
        ...node, id: String(i), tripId: 'trip', createdAt: now, updatedAt: now, notes: '', location: '',
      })),
    })),
  };
  const db = {
    importDraft: draft,
    $transaction: vi.fn(async fn => fn({ importDraft: draft, trip })),
  };
  const service = new ImportService(db as never, cpa as never, budget as never, map as never, new AnalysisService(db as never));
  return { service, cpa, finish, budget, map, draft, trip };
}

it('checks both place and quote, trusts only map coordinates and preserves the cited time', async () => {
  const { service, cpa, finish, map, draft } = fixture();
  const text = '08:00-10:00 西湖\n10:20 灵隐寺';
  cpa.complete.mockResolvedValue({ text: JSON.stringify({ stops: [
    { title: '西湖', quote: '08:00-10:00 西湖', latitude: -80, start: '18:00' },
    { title: '灵隐寺', quote: '灵隐寺', longitude: 1 },
    { title: '外滩', quote: '10:20 灵隐寺' },
    { title: '西湖', quote: '09:00 西湖' },
    { title: '断桥' },
  ] }) });
  map.getPlaces.mockResolvedValue({
    coverage: { status: 'partial' }, facts: [{ nodeId: '0', latitude: 30.2, longitude: 120.2, confidence: 'high' }],
  });
  const result = await service.extract('u', { text, locale: 'zh-TW' });
  expect(cpa.complete).toHaveBeenCalledWith(expect.objectContaining({ tier: 'light', task: 'import', locale: 'zh-TW', userId: 'u' }));
  expect(finish).toHaveBeenCalledWith(true);
  expect(result).toMatchObject({
    draftId: 'draft', source: 'ai', locale: 'zh-TW',
    rows: [
      { title: '西湖', start: '08:00', end: '10:00', timeEstimated: false, confidence: 'high', latitude: 30.2, longitude: 120.2 },
      { title: '灵隐寺', start: '10:20', end: '11:20', timeEstimated: false, confidence: 'low' },
    ],
  });
  expect(result.rows[1]).not.toHaveProperty('longitude');
  expect(result).not.toHaveProperty('rawText');
  expect(result).not.toHaveProperty('suggestedStartDate');
  expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now());
  expect(draft.create.mock.calls[0][0].data).toMatchObject({ userId: 'u', rawText: text, extracted: result.rows });
});

it.each([false, true])('suggests tomorrow and carries a booked return train through confirmation (AI configured: %s)', async configured => {
  const { service, cpa } = fixture(configured);
  const text = '明天杭州一日游\n上午09:00西湖\n晚上18:00杭州东站高铁返程（已买票不能改）';
  cpa.complete.mockResolvedValue({ text: JSON.stringify({ stops: [
    { title: '西湖', quote: '西湖' },
    { title: '杭州东站', quote: '杭州东站', type: 'TRANSPORT', isLocked: true },
  ] }) });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-13T16:30:00Z'));
    const result = await service.extract('owner', { text });
    expect(result).toMatchObject({
      source: configured ? 'ai' : 'rules', suggestedStartDate: '2026-12-15',
      rows: [
        { title: '西湖', isLocked: false, timeEstimated: false },
        { type: 'TRANSPORT', start: '18:00', isLocked: true, timeEstimated: false },
      ],
    });
    const confirmed = await service.commit('owner', { draftId: result.draftId, rows: result.rows, startDate: result.suggestedStartDate! });
    expect(confirmed.trip.nodes![1]).toMatchObject({ startTime: '2026-12-15T10:00:00.000Z', metadata: { locked: true } });
    expect(JSON.stringify(confirmed)).not.toContain('已买票不能改');
  } finally {
    vi.useRealTimers();
  }
});

it('scopes every stop to the pasted city even when the model omits the heading', async () => {
  const { service, cpa, map } = fixture();
  const text = '杭州两日游\r\n09:00 灵隐寺\r\n12:00 西湖断桥残雪';
  cpa.complete.mockResolvedValue({ text: JSON.stringify({ stops: [
    { title: '灵隐寺', quote: '09:00 灵隐寺' },
    { title: '西湖断桥残雪', quote: '12:00 西湖断桥残雪' },
  ] }) });
  const draft = await service.extractDraft('u', { text });
  expect(draft.source).toBe('ai');
  expect(map.getPlaces).toHaveBeenCalledWith([
    { nodeId: '0', endpoint: { title: '灵隐寺' }, region: '杭州' },
    { nodeId: '1', endpoint: { title: '西湖断桥残雪' }, region: '杭州' },
  ], expect.any(AbortSignal));
});

it.each([
  { text: '第一天\n09:00 成都大熊猫繁育研究基地\n12:00 宽窄巷子', region: '成都' },
  { text: '上海路线\n09:00 南京东路\n12:00 东方明珠', region: '上海' },
  { text: '09:00 灵隐寺\n12:00 西溪国家湿地公园', region: undefined },
  { text: '杭州 → 上海\n12:00 人民广场', region: undefined },
])('uses only an unambiguous city for rule-based imports of $text', async ({ text, region }) => {
  const { service, map } = fixture(false);
  const draft = await service.extract('u', { text });
  expect(map.getPlaces.mock.calls[0][0]).toEqual(draft.rows.map((row, i) => ({
    nodeId: String(i), endpoint: { title: row.title }, region,
  })));
});

it.each(['missing', 'down', 'invalid', 'fake', 'quota'])('falls back to rules when AI is %s', async state => {
  const { service, cpa, budget, finish, map } = fixture(state !== 'missing');
  if (state === 'down') cpa.complete.mockRejectedValue(new Error('offline'));
  if (state === 'invalid') cpa.complete.mockResolvedValue({ text: '{' });
  if (state === 'fake') cpa.complete.mockResolvedValue({ text: '{"stops":[{"title":"灵隐寺","quote":"灵隐寺"}]}' });
  if (state === 'quota') budget.reserve.mockRejectedValue(new Error('quota'));
  map.getPlaces.mockRejectedValue(new Error('map offline'));
  const text = 'Day 1: 9:00-11:00 西湖 10:00-11:30 断桥\n第二天\n12：30 午餐';
  const result = await service.extract('u', { text });
  expect(result).toMatchObject({
    source: 'rules', locale: 'zh-CN',
    rows: [
      { dayIndex: 1, start: '09:00', end: '11:00', title: '西湖', confidence: 'low' },
      { dayIndex: 1, start: '10:00', end: '11:30', title: '断桥' },
      { dayIndex: 2, start: '12:30', type: NodeType.DINING, title: '午餐' },
    ],
  });
  expect(result.rows.every(row => text.includes(row.quote))).toBe(true);
  if (state === 'missing' || state === 'quota') expect(cpa.complete).not.toHaveBeenCalled();
  else expect(finish).toHaveBeenCalledWith(false);
});

it('checks draft ownership and expiry before creating a trip', async () => {
  const { service, draft, trip } = fixture(false);
  draft.deleteMany.mockResolvedValueOnce({ count: 0 });
  await expect(service.commit('wrong-user', {
    draftId: 'draft', startDate: '2026-12-12', rows: parseImportRules('09:00 西湖'),
  })).rejects.toThrow('Import draft not found');
  expect(draft.deleteMany).toHaveBeenCalledWith({
    where: { id: 'draft', userId: 'wrong-user', expiresAt: { gt: expect.any(Date) } },
  });
  expect(trip.create).not.toHaveBeenCalled();
});

it('persists driving as the default transport for a pasted trip', async () => {
  const { service, trip } = fixture(false);
  const { draftId, rows } = await service.extract('u', { text: '09:00-10:30 灵隐寺\n10:00-11:00 杭州东站' });
  const result = await service.commit('u', { draftId, rows, startDate: '2026-12-10', destination: '杭州' });
  expect(trip.create.mock.calls[0][0].data.metadata).toMatchObject({ preferredTransport: 'drive' });
  expect(result.trip.metadata?.preferredTransport).toBe('drive');
});

it('validates HTTP payloads and commits confirmed locks and overlaps for diagnosis without leaking paste text', async () => {
  const { service, draft, trip, map } = fixture(false);
  const module = await Test.createTestingModule({
    controllers: [ImportController], providers: [{ provide: ImportService, useValue: service }],
  }).overrideGuard(JwtAuthGuard).useValue({
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = { userId: 'owner' };
      return true;
    },
  }).compile();
  const app = module.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  try {
    const post = (path: string) => request(app.getHttpServer()).post('/api/import/' + path);
    for (const bad of [{ text: 'a'.repeat(6001) }, { text: '   ' }, { text: '西湖', locale: 'fr' }, { text: '西湖', destination: 1 }]) {
      await post('extract').send(bad).expect(400);
    }
    expect(draft.create).not.toHaveBeenCalled();
    await post('extract').send({ text: '上海出发\n09:00 灵隐寺', destination: ' 杭州 ' }).expect(201);
    expect(map.getPlaces.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({ region: '杭州', endpoint: { title: '灵隐寺' } }),
    );
    const text = '2026-12-10\n09:00-11:00 西湖\n10:00-12:00 断桥\nD2 23:10-24:00 酒店';
    const { rows, draftId, suggestedStartDate }: ImportDraft = (await post('extract').send({ text }).expect(201)).body;
    expect(suggestedStartDate).toBe('2026-12-10');
    const commit = { draftId, startDate: '2026-12-10', destination: '杭州', rows };
    for (const change of [{ start: '25:00' }, { dayIndex: 0 }, { end: '08:00' }, { isLocked: 'true' }, { latitude: 23 }, { notes: 'private' }]) {
      await post('commit').send({ ...commit, rows: [{ ...rows[0], ...change }] }).expect(400);
    }
    expect(trip.create).not.toHaveBeenCalled();
    rows[0].isLocked = true;
    const result = (await post('commit').send(commit).expect(201)).body;
    expect(result.trip).toMatchObject({
      origin: 'import', userId: 'owner', startDate: '2026-12-10', endDate: '2026-12-11',
      nodes: [
        { title: '西湖', startTime: '2026-12-10T01:00:00.000Z', metadata: { locked: true } },
        { title: '断桥', startTime: '2026-12-10T02:00:00.000Z', metadata: { locked: false } },
        { title: '酒店', startTime: '2026-12-11T15:10:00.000Z', endTime: '2026-12-11T16:00:00.000Z' },
      ],
    });
    expect(result.analysis.risks).toContainEqual(expect.objectContaining({ type: 'time_overlap' }));
    expect(JSON.stringify(result)).not.toContain(rows[0].quote);
  } finally {
    await app.close();
  }
});
