import { ConfigService } from '@nestjs/config';
import type { PlanningJob } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_PROFILE } from '../src/planning/interview-policy';
import { PlanningService } from '../src/planning/planning.service';
import { PlanningWorker } from '../src/planning/planning.worker';

vi.mock('node:fs/promises', () => ({ writeFile: vi.fn() }));

const profile = { ...EMPTY_PROFILE, destination: '杭州', days: 1, mood: 'slow' };
const job = (id: number, overrides: Partial<PlanningJob> = {}) => ({
  id: String(id), userId: `user-${id}`, sessionId: `session-${id}`, kind: 'interpret',
  status: 'queued', fence: 0, attempts: 0, inputVersion: 1, input: profile,
  createdAt: new Date(Date.now() - 30_000), deadline: new Date(Date.now() + 90_000),
  ...overrides,
} as PlanningJob);

// Model only the predicates used by the queue and lease compare-and-swap writes.
function matches(row: PlanningJob, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') return filter.some((clause: any) => matches(row, clause));
    if (key === 'session') return filter.userId === row.userId && filter.version === row.inputVersion;
    const value = row[key as keyof PlanningJob];
    if (filter?.gt) return value instanceof Date && value > filter.gt;
    if (filter?.lte) return value instanceof Date && value <= filter.lte;
    return value === filter;
  });
}

function setup(rows: PlanningJob[], config: Record<string, unknown> = {}) {
  const saved = vi.fn(async (_args: any) => ({ count: 1 }));
  const tx = {
    $executeRaw: vi.fn(),
    planningSession: { updateMany: saved },
    planningJob: {
      findMany: vi.fn(async ({ where }) => rows.filter(row => matches(row, where)).map(row => ({ ...row }))),
      updateMany: vi.fn(async ({ where, data }) => {
        const matching = rows.filter(row => matches(row, where));
        for (const row of matching) Object.assign(row, data, { fence: row.fence + (data.fence?.increment ?? 0) });
        return { count: matching.length };
      }),
    },
  };
  const db = { ...tx, $transaction: async (callback: any) => callback(tx) };
  const calls: { signal: AbortSignal; finish: () => void }[] = [];
  const cpa = {
    configured: true, model: 'primary', lightModel: 'light', plan: vi.fn(),
    interpret: vi.fn((_input, signal: AbortSignal) => new Promise(resolve => {
      calls.push({ signal, finish: () => resolve({ profile, model: 'light', usage: { inputTokens: 12, outputTokens: 3 }, providerStatus: 'available' }) });
    })),
  };
  const worker = new PlanningWorker(db as never, new ConfigService(config), { search: vi.fn().mockResolvedValue([]) } as never, cpa as never, {} as never);
  const service = new PlanningService(db as never, {} as never, cpa as never);
  return { worker, calls, saved, cpa, view: (row: PlanningJob) => service['jobView'](row) };
}

describe('bounded planning dispatch', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('starts ten jobs pending for 30s and refills a free slot while nine are still running', async () => {
    const rows = Array.from({ length: 11 }, (_, index) => job(index));
    const { worker, calls, saved } = setup(rows);
    const first = worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(10);
    expect(rows[10].status).toBe('queued');
    await worker.tick();
    expect(calls).toHaveLength(10);
    calls[0].finish();
    await vi.advanceTimersByTimeAsync(0);
    const second = worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(11);
    expect(new Set(calls.map(call => call.signal)).size).toBe(11);
    calls.forEach(call => call.finish());
    await Promise.all([first, second]);
    expect(saved).toHaveBeenCalledTimes(11);
    expect(rows.every(row => row.status === 'succeeded' && row.attempts === 1 && row.model === 'light')).toBe(true);
  });

  it('skips blocked owners and sessions, obeys the configured cap and aborts every active request on shutdown', async () => {
    const rows = [job(1), job(2, { sessionId: 'session-1' }), job(3, { userId: 'user-1' }), job(4), job(5)];
    const { worker, calls, saved } = setup(rows, { PLANNING_WORKER_CONCURRENCY: '2', PLANNING_MAX_ACTIVE_PER_USER: '1' });
    const tick = worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.map(row => row.status)).toEqual(['running', 'queued', 'queued', 'running', 'queued']);
    worker.onModuleDestroy();
    expect(calls.every(call => call.signal.aborted)).toBe(true);
    calls.forEach(call => call.finish());
    await tick;
    expect(saved).not.toHaveBeenCalled();
    expect(rows[0].errorCode).toBe('WORKER_STOPPED');
  });

  it('expires only due jobs and lost leases, and gives a last-second claim its full execution time', async () => {
    const rows = [job(1, { deadline: new Date(Date.now() + 1) }), job(2, { deadline: new Date() }),
      job(3, { status: 'running', leaseUntil: new Date(), attempts: 1, fence: 1 })];
    const { worker, calls } = setup(rows);
    const tick = worker.tick();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
    expect(rows[0].deadline.getTime() - Date.now()).toBe(40_000);
    expect(rows[0].leaseUntil!.getTime() - Date.now()).toBe(20_000);
    expect(rows[1]).toMatchObject({ status: 'expired', errorCode: 'QUEUE_TIMEOUT', fence: 1 });
    expect(rows[2]).toMatchObject({ status: 'expired', errorCode: 'INTERRUPTED_NO_RETRY', fence: 2 });
    calls[0].finish();
    await tick;
    expect(rows[0].status).toBe('succeeded');
  });

  it('aborts a cancelled job on heartbeat and fences late replies even between two heartbeats', async () => {
    const rows = [job(1), job(2), job(3), job(4)];
    const { worker, calls, saved } = setup(rows);
    const tick = worker.tick();
    await vi.advanceTimersByTimeAsync(0);
    Object.assign(rows[0], { status: 'cancelled', fence: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.map(call => call.signal.aborted)).toEqual([true, false, false, false]);
    rows[1].fence++;
    rows[2].leaseUntil = new Date();
    calls.forEach(call => call.finish());
    await tick;
    expect(saved).toHaveBeenCalledOnce();
    expect(saved.mock.calls[0][0].where).toMatchObject({ id: 'session-4', userId: 'user-4', version: 1 });
    expect(rows[0].status).toBe('cancelled');
  });

  it('keeps real fallback-model provenance separate from a local degraded draft', async () => {
    const rows = [job(1, { kind: 'generate' }), job(2, { kind: 'generate' })];
    const { worker, cpa, saved, view } = setup(rows);
    cpa.plan.mockResolvedValueOnce({
      model: 'backup', providerStatus: 'fallback', aiDegradedReason: 'CPA_HTTP_503', usage: { inputTokens: 30, outputTokens: 11 },
      selection: { days: [{ items: [{ type: 'free', title: '休息', start: '09:00', end: '10:00', reason: '留白' }] }], rationale: '慢慢走' },
    }).mockRejectedValueOnce(new Error('CPA_CIRCUIT_OPEN'));
    await worker.tick();
    expect(view(rows[0])).toMatchObject({ status: 'succeeded', providerStatus: 'fallback', aiDegradedReason: 'CPA_HTTP_503', model: 'backup' });
    expect(view(rows[1])).toMatchObject({ status: 'degraded', providerStatus: 'circuit_open', aiDegradedReason: 'CPA_CIRCUIT_OPEN' });
    const drafts = saved.mock.calls.map(([value]) => value.data.draft);
    expect(drafts).toContainEqual(expect.objectContaining({ planningMethod: 'llm', model: 'backup', providerStatus: 'fallback' }));
    expect(drafts).toContainEqual(expect.objectContaining({ planningMethod: 'fallback', providerStatus: 'circuit_open', aiDegradedReason: 'CPA_CIRCUIT_OPEN' }));
  });
});
