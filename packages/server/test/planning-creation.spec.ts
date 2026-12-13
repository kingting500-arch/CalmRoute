import { describe, expect, it, vi } from 'vitest';
import { PlanningService } from '../src/planning/planning.service';

function setup() {
  const rows: any[] = [];
  const jobs: any[] = [];
  const tx = {
    $executeRaw: vi.fn(),
    planningJob: {
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => []),
      findUnique: vi.fn(async ({ where }: any) => jobs.find(row => row.userId === where.userId_kind_idempotencyKey.userId && row.kind === where.userId_kind_idempotencyKey.kind && row.idempotencyKey === where.userId_kind_idempotencyKey.idempotencyKey)),
      upsert: vi.fn(async ({ create }: any) => { const row = { ...create, id: `job-${jobs.length}` }; jobs.push(row); return row; }),
    },
    planningSession: {
      findUnique: vi.fn(async ({ where }: any) => rows.find(row => row.userId === where.userId_creationKey.userId && row.creationKey === where.userId_creationKey.creationKey)),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: any) => {
        const row = { ...data, id: `session-${rows.length}`, version: 1, draft: null, draftVersion: 0, acceptedAt: null, adoptedTripId: null, updatedAt: new Date(), jobs: [] };
        rows.push(row); return row;
      }),
      findFirst: vi.fn(async ({ where }: any) => { const row = rows.find(row => row.id === where.id && row.userId === where.userId); return row ? { ...row, jobs: jobs.filter(job => job.sessionId === row.id).slice(-1) } : null; }),
    },
  };
  const prisma = { ...tx, $transaction: async (callback: any) => callback(tx) };
  const service = new PlanningService(prisma as any, {} as any, { configured: false } as any);
  return { service, tx };
}

describe('draft creation request identity', () => {
  it('replays a lost response without creating another draft', async () => {
    const { service, tx } = setup();
    const dto = { prompt: '杭州两天', idempotencyKey: 'create-retry-1' };
    const first = await service.create('owner', dto);
    expect((await service.create('owner', dto)).id).toBe(first.id);
    expect(tx.planningSession.create).toHaveBeenCalledTimes(1);
  });
  it('rejects reusing a key for a different prompt', async () => {
    const { service } = setup();
    await service.create('owner', { prompt: '杭州两天', idempotencyKey: 'create-retry-2' });
    await expect(service.create('owner', { prompt: '成都一天', idempotencyKey: 'create-retry-2' })).rejects.toThrow('请求标识已用于不同');
  });
  it('scopes request keys to the authenticated owner', async () => {
    const { service } = setup();
    const dto = { prompt: '杭州两天', idempotencyKey: 'create-same-key' };
    expect((await service.create('owner-a', dto)).id).not.toBe((await service.create('owner-b', dto)).id);
  });
  it('allows replay at the draft limit but refuses a new operation', async () => {
    const { service, tx } = setup();
    const dto = { prompt: '', idempotencyKey: 'create-limit-1' };
    const first = await service.create('owner', dto);
    tx.planningSession.count.mockResolvedValue(50);
    expect((await service.create('owner', dto)).id).toBe(first.id);
    await expect(service.create('owner', { ...dto, idempotencyKey: 'create-limit-2' })).rejects.toThrow('草案较多');
  });
});
