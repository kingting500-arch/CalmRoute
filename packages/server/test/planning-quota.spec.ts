import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { assertQuotaAvailable, PlanningBudget, queueDeadline, quotaDay, quotaSettings, quotaView } from '../src/planning/quota-policy';
import { PlanningService } from '../src/planning/planning.service';
import { EMPTY_PROFILE, initialProfile } from '../src/planning/interview-policy';

const now = new Date('2026-10-11T03:00:00Z');
function job(overrides: Record<string, unknown> = {}) {
  return { id: 'job', userId: 'owner', sessionId: 'session', idempotencyKey: 'plan-key', kind: 'generate', status: 'succeeded', attempts: 1, createdAt: now, deadline: new Date(now.getTime() + 75000), ...overrides };
}
function store(rows: ReturnType<typeof job>[] = []) {
  let slots: Record<string, unknown>[] = [];
  const matches = (row: Record<string, unknown>, where: Record<string, any>) => Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') return filter.some((clause: any) => matches(row, clause));
    const value = row[key] as any;
    if (filter && typeof filter === 'object' && !(filter instanceof Date)) {
      if (filter.in) return filter.in.includes(value);
      if (filter.gte !== undefined) return value >= filter.gte;
      if (filter.gt !== undefined) return value > filter.gt;
      if (filter.lte !== undefined) return value <= filter.lte;
    }
    return value === filter;
  });
  return { planningJob: {
    count: vi.fn(async ({ where }: any) => rows.filter(row => matches(row, where)).length),
    groupBy: vi.fn(async ({ where }: any) => {
      const matching = rows.filter(row => matches(row, where));
      return [...new Set(matching.map(row => row.status))].map(status => ({ status, _count: { _all: matching.filter(row => row.status === status).length } }));
    }),
  }, providerCache: {
    count: vi.fn(async ({ where }: any) => slots.filter(slot => matches(slot, where)).length),
    create: vi.fn(async ({ data }: any) => slots.push(data)),
    updateMany: vi.fn(async ({ where, data }: any) => slots.filter(slot => matches(slot, where)).forEach(slot => Object.assign(slot, data))),
    deleteMany: vi.fn(async ({ where }: any) => { slots = slots.filter(slot => !matches(slot, where)); }),
  } } as any;
}

describe('planning quota configuration and accounting', () => {
  it('requires explicit testing mode and ignores malformed limits', () => {
    expect(quotaSettings(new ConfigService({}))).toMatchObject({ mode: 'standard', dailyGenerationLimit: 8, providerDailyLimit: 1500, maxActivePerUser: 2, maxActiveGlobal: 20 });
    expect(quotaSettings(new ConfigService({ PLANNING_QUOTA_MODE: 'test', PLANNING_DAILY_GENERATION_LIMIT: '-5', PLANNING_MAX_ACTIVE_PER_USER: 0 }))).toMatchObject({ mode: 'standard', dailyGenerationLimit: 8, maxActivePerUser: 2 });
    expect(quotaSettings(new ConfigService({ PLANNING_QUOTA_MODE: 'testing' }))).toMatchObject({ mode: 'testing', dailyGenerationLimit: null, providerDailyLimit: null });
    expect(quotaSettings(new ConfigService({ AI_DAILY_CALL_BUDGET: '1200', PLANNING_PROVIDER_DAILY_LIMIT: '10' })).providerDailyLimit).toBe(1200);
    expect(quotaSettings(new ConfigService({ AI_DAILY_CALL_BUDGET: '', PLANNING_PROVIDER_DAILY_LIMIT: '10' })).providerDailyLimit).toBe(10);
  });
  it('stores the queue deadline independently of the execution timeout', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now.getTime());
    try {
      expect(queueDeadline(new ConfigService()).getTime() - Date.now()).toBe(120_000);
      expect(queueDeadline(new ConfigService({ PLANNING_QUEUE_TIMEOUT_MS: '15000' })).getTime() - Date.now()).toBe(60_000);
      expect(queueDeadline(new ConfigService({ PLANNING_QUEUE_TIMEOUT_MS: '180000' })).getTime() - Date.now()).toBe(180_000);
    } finally { clock.mockRestore(); }
  });
  it('uses China midnight instead of the host timezone or UTC midnight', () => {
    expect(quotaDay(new Date('2026-10-10T16:00:00Z'))).toEqual({ start: new Date('2026-10-10T16:00:00Z'), reset: new Date('2026-10-11T16:00:00Z') });
    expect(quotaDay(new Date('2026-10-10T15:59:59Z')).reset).toEqual(new Date('2026-10-10T16:00:00Z'));
  });
  it('only spends successful generated plans and temporarily reserves live jobs', async () => {
    const rows = [job(), ...['failed', 'cancelled', 'expired', 'degraded'].map(status => job({ status })), job({ kind: 'interpret' }), job({ status: 'queued', attempts: 0 }), job({ status: 'running', deadline: new Date(now.getTime() - 1) }), job({ createdAt: new Date('2026-10-09T00:00:00Z') }), job({ userId: 'someone-else' })];
    const view = await quotaView(store(rows), 'owner', quotaSettings(new ConfigService({})), now);
    expect(view).toEqual({ mode: 'standard', dailyLimit: 8, used: 1, reserved: 1, remaining: 6, resetsAt: '2026-10-11T16:00:00.000Z' });
  });
  it('permits extensive testing without an invisible daily interpretation or global 50-job cap', async () => {
    const rows = Array.from({ length: 300 }, (_, index) => job({ kind: index % 2 ? 'interpret' : 'generate' }));
    const settings = quotaSettings(new ConfigService({ PLANNING_QUOTA_MODE: 'testing' }));
    expect(await quotaView(store(rows), 'owner', settings, now)).toMatchObject({ used: 150, dailyLimit: null, remaining: null });
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).resolves.toBeUndefined();
    await expect(assertQuotaAvailable(store(rows), 'owner', 'interpret', settings, true, now)).resolves.toBeUndefined();
  });
  it('keeps concurrency limits while test daily limits are disabled and frees expired slots', async () => {
    const settings = quotaSettings(new ConfigService({ PLANNING_QUOTA_MODE: 'testing' }));
    const rows = [job({ status: 'queued', attempts: 0 }), job({ kind: 'interpret', status: 'running' })];
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).rejects.toThrow('已有规划正在进行');
    rows[1].deadline = new Date(now.getTime() - 1);
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).resolves.toBeUndefined();
    const globalRows = Array.from({ length: 20 }, (_, index) => job({ userId: `other-${index}`, status: 'running' }));
    await expect(assertQuotaAvailable(store(globalRows), 'owner', 'interpret', settings, true, now)).rejects.toThrow('较多请求');
  });
  it('does not charge interview questions against successful-plan quota', async () => {
    const settings = quotaSettings(new ConfigService({}));
    const rows = Array.from({ length: 8 }, () => job());
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).rejects.toThrow('8 份 AI 方案');
    await expect(assertQuotaAvailable(store(rows), 'owner', 'interpret', settings, true, now)).resolves.toBeUndefined();
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, false, now)).resolves.toBeUndefined();
  });
  it('explains a temporary reservation instead of claiming the day quota is permanently spent', async () => {
    const settings = quotaSettings(new ConfigService({ PLANNING_DAILY_GENERATION_LIMIT: '3' }));
    const rows = [job(), job(), job({ status: 'running' })];
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).rejects.toThrow('正在进行的规划预留');
    rows[2].status = 'cancelled';
    expect(await quotaView(store(rows), 'owner', settings, now)).toMatchObject({ used: 2, reserved: 0, remaining: 1 });
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).resolves.toBeUndefined();
  });
  it('reserves live attempts and releases failed, cancelled, expired and demo slots', async () => {
    const settings = quotaSettings(new ConfigService({ PLANNING_QUOTA_MODE: 'testing', PLANNING_PROVIDER_DAILY_LIMIT: '2' }));
    const rows = [job(), job({ kind: 'interpret', status: 'cancelled' }), job({ userId: 'other', status: 'queued', attempts: 0 }),
      job({ kind: 'demo' }), job({ attempts: 0 }), ...['failed', 'expired', 'degraded'].map(status => job({ status }))];
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).rejects.toThrow('服务调用预算');
    rows[2].status = 'running';
    rows[2].attempts = 1;
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).rejects.toThrow('服务调用预算');
    rows[2].status = 'failed';
    await expect(assertQuotaAvailable(store(rows), 'owner', 'generate', settings, true, now)).resolves.toBeUndefined();
    expect(await quotaView(store(rows), 'owner', settings, now)).toMatchObject({ used: 1, reserved: 0 });
  });
});

describe('shared AI call budget', () => {
  const config = new ConfigService({ AI_DAILY_CALL_BUDGET: '1' });
  function setup(rows: ReturnType<typeof job>[] = []) {
    const tx = { ...store(rows), $executeRaw: vi.fn() };
    const db = { ...tx, $transaction: vi.fn(async (callback: any) => callback(tx)) };
    return { db, budget: new PlanningBudget(db, config) };
  }
  it('serializes standalone reservations with queued jobs and releases only uncommitted slots', async () => {
    const { db, budget } = setup();
    const reserveJob = () => assertQuotaAvailable(db, 'owner', 'interpret', quotaSettings(config), true);
    const finish = await budget.reserve();
    expect(db.$executeRaw).toHaveBeenCalledOnce();
    await expect(reserveJob()).rejects.toThrow('服务调用预算');
    await finish(false);
    await expect(reserveJob()).resolves.toBeUndefined();
    const finishAgain = await budget.reserve();
    await finishAgain(true);
    await finishAgain(false);
    await expect(reserveJob()).rejects.toThrow('服务调用预算');
    expect(db.providerCache.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { requestType: 'succeeded', expiresAt: quotaDay().reset } }));
  });
  it('rejects standalone calls at the job budget without reserving or storing prompts', async () => {
    const { db, budget } = setup([job({ createdAt: new Date() })]);
    await expect(budget.reserve()).rejects.toMatchObject({ code: 'PLANNING_PROVIDER_BUDGET' });
    expect(db.providerCache.create).not.toHaveBeenCalled();
  });
  it('recovers abandoned standalone reservations and resets successful calls at China midnight', async () => {
    vi.useFakeTimers({ now });
    try {
      const { budget } = setup();
      await budget.reserve();
      await expect(budget.reserve()).rejects.toThrow('服务调用预算');
      vi.advanceTimersByTime(300_001);
      await (await budget.reserve())(true);
      await expect(budget.reserve()).rejects.toThrow('服务调用预算');
      vi.setSystemTime(quotaDay(now).reset);
      await expect(budget.reserve()).resolves.toBeTypeOf('function');
    } finally { vi.useRealTimers(); }
  });
});

describe('generation quota reservations and retry identity', () => {
  function setup(mode = 'standard', consumed = 8, profileOverrides: Record<string, unknown> = {}) {
    const profile = { ...EMPTY_PROFILE, destination: '杭州', days: 1, datesDecided: true, mood: 'slow', constraintsReviewed: true, ...profileOverrides };
    const session = { id: 'session', userId: 'owner', version: 1, profile, adoptedTripId: null, jobs: [] };
    const rows = Array.from({ length: consumed }, () => job({ createdAt: new Date() }));
    const tx = { ...store(rows), $executeRaw: vi.fn(), planningSession: { findFirst: vi.fn().mockResolvedValue(session) } };
    tx.planningJob.findUnique = vi.fn().mockResolvedValue(null);
    tx.planningJob.findFirst = vi.fn().mockResolvedValue(null);
    tx.planningJob.create = vi.fn(async ({ data }: any) => { const created = job({ ...data, id: 'new-job', status: 'queued', attempts: 0, createdAt: new Date() }); rows.push(created); return created; });
    const db = { ...tx, $transaction: vi.fn(async (callback: any) => callback(tx)) };
    const service = new PlanningService(db as any, {} as any, { configured: true } as any, new ConfigService({ PLANNING_QUOTA_MODE: mode }));
    const request = { expectedVersion: 1, idempotencyKey: 'generate-retry-1' };
    return { service, tx, request };
  }
  it('reserves under the shared transaction lock and returns current server quota', async () => {
    const { service, tx, request } = setup('testing', 100);
    expect(await service.generate('session', 'owner', request)).toMatchObject({ id: 'new-job', quota: { mode: 'testing', used: 100, reserved: 1, remaining: null } });
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.planningJob.create).toHaveBeenCalledOnce();
  });
  it('returns an in-progress duplicate before enforcing the exhausted daily quota', async () => {
    const { service, tx, request } = setup();
    tx.planningJob.findFirst.mockResolvedValue(job({ id: 'same-in-progress', status: 'running' }));
    expect(await service.generate('session', 'owner', request)).toMatchObject({ id: 'same-in-progress' });
    expect(tx.planningJob.create).not.toHaveBeenCalled();
  });
  it('rejects a new operation at the standard limit without creating another reservation', async () => {
    const { service, tx, request } = setup();
    await expect(service.generate('session', 'owner', request)).rejects.toThrow('8 份 AI 方案');
    expect(tx.planningJob.create).not.toHaveBeenCalled();
  });
  it('replays the same idempotency key after a lost response, before checking quota', async () => {
    const { service, tx, request } = setup('testing', 3);
    const first = await service.generate('session', 'owner', request);
    const created = tx.planningJob.create.mock.results[0].value;
    tx.planningJob.findUnique.mockResolvedValue(await created);
    const replay = await service.generate('session', 'owner', request);
    expect(replay.id).toBe(first.id);
    expect(tx.planningJob.create).toHaveBeenCalledOnce();
  });
  it.each([
    { notes: '杭州两天，不去西湖', avoidPlaces: ['西湖'] },
    { notes: '杭州两天，不能去西湖，也不去灵隐寺', avoidPlaces: ['西湖', '灵隐寺'] },
  ])('allows each explicit place avoidance to reach planning when it is covered: $notes', async ({ notes, avoidPlaces }) => {
    const { service, tx, request } = setup('testing', 0, { notes, avoidPlaces });
    await expect(service.generate('session', 'owner', request)).resolves.toMatchObject({ id: 'new-job' });
    expect(tx.planningJob.create).toHaveBeenCalledOnce();
    expect(tx.planningJob.create.mock.calls[0][0].data.input.avoidPlaces).toEqual(avoidPlaces);
  });
  it.each(['还有', '或'])('preserves both concrete avoided names across natural joining text: %s', async joining => {
    const notes = `杭州两天，不去西湖${joining}不去灵隐寺`;
    const parsed = initialProfile(notes);
    expect(parsed.avoidPlaces).toEqual(['西湖', '灵隐寺']);
    const { service, tx, request } = setup('testing', 0, { notes, avoidPlaces: parsed.avoidPlaces });
    await expect(service.generate('session', 'owner', request)).resolves.toMatchObject({ id: 'new-job' });
    expect(tx.planningJob.create.mock.calls[0][0].data.input.avoidPlaces).toEqual(['西湖', '灵隐寺']);
  });
  it.each([
    { notes: '杭州两天，不去西湖，不去灵隐寺', avoidPlaces: ['西湖'] },
    { notes: '杭州两天，不去西湖', avoidPlaces: ['灵隐寺'] },
    { notes: '杭州两天，不去那么远的地方', avoidPlaces: ['那么远的地方'] },
    { notes: '杭州两天，不能不去西湖', avoidPlaces: ['西湖'] },
    { notes: '杭州两天，不去西湖以外的地方', avoidPlaces: ['西湖以外的地方'] },
    { notes: '杭州两天，不去西湖，轮椅同行', avoidPlaces: ['西湖'] },
    { notes: '杭州两天，需要无障碍', avoidPlaces: [] },
    { notes: '杭州两天，海鲜过敏', avoidPlaces: [] },
    { notes: '杭州两天，不能吃海鲜', avoidPlaces: [] },
  ])('refuses uncovered or unsupported constraints before starting a paid plan: $notes', async ({ notes, avoidPlaces }) => {
    const { service, tx, request } = setup('testing', 0, { notes, avoidPlaces });
    await expect(service.generate('session', 'owner', request)).rejects.toThrow('限制');
    expect(tx.planningJob.create).not.toHaveBeenCalled();
  });
});

describe('interpretation admission and transparent unavailability', () => {
  function setup(config: Record<string, unknown> = {}, configured = true, existingRows: ReturnType<typeof job>[] = []) {
    const rows = existingRows;
    const session = { id: 'session', userId: 'owner', version: 1, profile: { ...EMPTY_PROFILE, notes: '杭州轻松两天' }, adoptedTripId: null };
    const tx = { ...store(rows), $executeRaw: vi.fn(), planningSession: { findFirst: vi.fn().mockResolvedValue(session) } };
    tx.planningJob.findUnique = vi.fn(async ({ where }: any) => rows.find(row => row.userId === where.userId_kind_idempotencyKey.userId && row.kind === where.userId_kind_idempotencyKey.kind && row.idempotencyKey === where.userId_kind_idempotencyKey.idempotencyKey));
    tx.planningJob.upsert = vi.fn(async ({ create }: any) => { const created = job({ ...create, id: `interpret-${rows.length}`, attempts: 0, createdAt: new Date() }); rows.push(created); return created; });
    const db = { ...tx, $transaction: vi.fn(async (callback: any) => callback(tx)) };
    const service = new PlanningService(db as any, {} as any, { configured } as any, new ConfigService(config));
    return { rows, session, tx, queue: () => service['queueInterpretation'](session as any) };
  }
  it('continues interpreting new notes after six calls and two calls within one session', async () => {
    const { queue, rows, session, tx } = setup();
    for (let version = 1; version <= 12; version++) {
      session.version = version;
      await queue();
      rows[rows.length - 1].status = 'succeeded';
    }
    expect(tx.planningJob.upsert).toHaveBeenCalledTimes(12);
    expect(rows.every(row => row.kind === 'interpret')).toBe(true);
  });
  it('records an explicit local failure when no model is configured and does not consume generation quota', async () => {
    const { queue, rows } = setup({}, false);
    await queue();
    expect(rows[0]).toMatchObject({ kind: 'interpret', status: 'failed', errorCode: 'CPA_NOT_CONFIGURED', attempts: 0, inputVersion: 1 });
    expect(await quotaView(store(rows), 'owner', quotaSettings(new ConfigService({})))).toMatchObject({ used: 0, reserved: 0, remaining: 8 });
  });
  it('preserves text while exposing a busy worker rather than silently skipping understanding', async () => {
    const { queue, rows } = setup({ PLANNING_QUOTA_MODE: 'testing' }, true, [job({ status: 'running', deadline: new Date(Date.now() + 75000) }), job({ kind: 'interpret', status: 'running', deadline: new Date(Date.now() + 75000) })]);
    await queue();
    expect(rows[2]).toMatchObject({ kind: 'interpret', status: 'failed', errorCode: 'INTERPRET_CAPACITY', attempts: 0 });
  });
  it('replays an interpretation key before any further reservation or budget check', async () => {
    const { queue, tx, rows } = setup({ PLANNING_QUOTA_MODE: 'testing', PLANNING_PROVIDER_DAILY_LIMIT: '1' });
    await queue();
    await queue();
    expect(rows).toHaveLength(1);
    expect(tx.planningJob.upsert).toHaveBeenCalledOnce();
  });
  it('makes a cost-budget failure readable without making a paid request', async () => {
    const { queue, rows } = setup({ PLANNING_QUOTA_MODE: 'testing', PLANNING_PROVIDER_DAILY_LIMIT: '1' }, true, [job({ status: 'succeeded', createdAt: new Date() })]);
    await queue();
    expect(rows[1]).toMatchObject({ status: 'failed', errorCode: 'INTERPRET_BUDGET', attempts: 0 });
  });
});
