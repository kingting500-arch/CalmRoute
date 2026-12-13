import { randomUUID } from 'node:crypto';
import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { PlanningQuotaView } from '@huaixu/shared';
import { PrismaService } from '../prisma/prisma.service';

export interface PlanningQuotaSettings {
  mode: 'testing' | 'standard';
  dailyGenerationLimit: number | null;
  providerDailyLimit: number | null;
  maxActivePerUser: number;
  maxActiveGlobal: number;
}
type JobStore = Pick<Prisma.TransactionClient, 'planningJob'>;
type BudgetStore = Pick<Prisma.TransactionClient, 'planningJob' | 'providerCache'>;
const active = ['queued', 'running'];
export class PlanningQuotaError extends HttpException {
  constructor(message: string, readonly code: 'DAILY_PLAN_QUOTA' | 'PLANNING_CAPACITY' | 'PLANNING_PROVIDER_BUDGET') { super(message, 429); }
}
const integer = (value: unknown, fallback: number, minimum: number) => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback;
};

export function quotaSettings(config: Pick<ConfigService, 'get'>): PlanningQuotaSettings {
  const mode = config.get('PLANNING_QUOTA_MODE') === 'testing' ? 'testing' : 'standard';
  const legacyLimit = integer(config.get('PLANNING_PROVIDER_DAILY_LIMIT'), mode === 'testing' ? 0 : 1500, 0);
  const providerLimit = integer(config.get('AI_DAILY_CALL_BUDGET'), legacyLimit, 0);
  return {
    mode,
    dailyGenerationLimit: mode === 'testing' ? null : integer(config.get('PLANNING_DAILY_GENERATION_LIMIT'), 8, 1),
    providerDailyLimit: providerLimit === 0 ? null : providerLimit,
    maxActivePerUser: integer(config.get('PLANNING_MAX_ACTIVE_PER_USER'), 2, 1),
    maxActiveGlobal: integer(config.get('PLANNING_MAX_ACTIVE_GLOBAL'), 20, 1),
  };
}

export function workerConcurrency(config: Pick<ConfigService, 'get'>) {
  return integer(config.get('PLANNING_WORKER_CONCURRENCY'), 10, 1);
}

/** While queued, deadline is the latest claim time. Claiming starts the execution clock. */
export function queueDeadline(config: Pick<ConfigService, 'get'>) {
  const timeout = Math.max(60_000, integer(config.get('PLANNING_QUEUE_TIMEOUT_MS'), 120_000, 0));
  return new Date(Date.now() + timeout);
}

/** Quotas reset at midnight in the product's Asia/Shanghai calendar. */
export function quotaDay(now = new Date()) {
  const start = new Date(new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10) + 'T00:00:00+08:00');
  return { start, reset: new Date(start.getTime() + 86400_000) };
}

export async function quotaView(db: JobStore, userId: string, settings: PlanningQuotaSettings, now = new Date()): Promise<PlanningQuotaView> {
  const day = quotaDay(now);
  // A single aggregate snapshot prevents a worker's queued -> succeeded update
  // from disappearing between separate used/reserved queries at the daily cap.
  const groups = await db.planningJob.groupBy({ by: ['status'], where: { userId, kind: 'generate', OR: [{ status: 'succeeded', attempts: { gt: 0 }, createdAt: { gte: day.start } }, { status: { in: active }, deadline: { gt: now } }] }, _count: { _all: true } });
  const used = groups.find(group => group.status === 'succeeded')?._count._all || 0;
  const reserved = groups.filter(group => active.includes(group.status)).reduce((total, group) => total + group._count._all, 0);
  return { mode: settings.mode, dailyLimit: settings.dailyGenerationLimit, used, reserved, remaining: settings.dailyGenerationLimit === null ? null : Math.max(0, settings.dailyGenerationLimit - used - reserved), resetsAt: day.reset.toISOString() };
}

/** Call inside the shared advisory-lock transaction, after idempotency checks. */
export async function assertQuotaAvailable(db: BudgetStore, userId: string, kind: 'interpret' | 'generate', settings: PlanningQuotaSettings, providerConfigured: boolean, now = new Date()) {
  const [userActive, globalActive, generation] = await Promise.all([
    db.planningJob.count({ where: { userId, status: { in: active }, deadline: { gt: now } } }),
    db.planningJob.count({ where: { status: { in: active }, deadline: { gt: now } } }),
    providerConfigured && kind === 'generate' ? quotaView(db, userId, settings, now) : Promise.resolve(null),
  ]);
  if (generation?.remaining === 0) {
    if (generation.reserved > 0 && settings.dailyGenerationLimit !== null && generation.used < settings.dailyGenerationLimit) throw new PlanningQuotaError('剩余方案额度已为正在进行的规划预留，请等待完成或取消后再试；失败和取消不扣额度', 'PLANNING_CAPACITY');
    throw new PlanningQuotaError(`今天的 ${settings.dailyGenerationLimit} 份 AI 方案额度已用完；失败和取消不扣额度，现有方案仍可查看和编辑`, 'DAILY_PLAN_QUOTA');
  }
  if (userActive >= settings.maxActivePerUser) throw new PlanningQuotaError('已有规划正在进行，请等待完成或取消后再试', 'PLANNING_CAPACITY');
  if (globalActive >= settings.maxActiveGlobal) throw new PlanningQuotaError('智能规划正在处理较多请求，请稍后再试', 'PLANNING_CAPACITY');
  if (providerConfigured && settings.providerDailyLimit !== null) await assertProviderBudget(db, settings.providerDailyLimit, now);
}

const budgetProvider = 'planning_ai_budget';

async function assertProviderBudget(db: BudgetStore, limit: number, now: Date) {
  // Jobs reserve one slot until they finish. A retry, demo or degraded local
  // draft never becomes another successful model call.
  const jobs = await db.planningJob.count({ where: {
    kind: { in: ['generate', 'interpret'] },
    OR: [
      { status: 'succeeded', attempts: { gt: 0 }, createdAt: { gte: quotaDay(now).start } },
      { status: { in: active }, deadline: { gt: now } },
    ],
  } });
  const standalone = await db.providerCache.count({ where: { provider: budgetProvider, expiresAt: { gt: now } } });
  if (jobs + standalone >= limit) throw new PlanningQuotaError('今天的服务调用预算暂时用完，请稍后重试；现有方案可继续查看和编辑', 'PLANNING_PROVIDER_BUDGET');
}

/** Optimizations and adjustments have no PlanningSession. Store only expiring,
 * anonymous slots and serialize their admission with the planning queue. */
@Injectable()
export class PlanningBudget {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  async reserve(): Promise<(success: boolean) => Promise<void>> {
    const limit = quotaSettings(this.config).providerDailyLimit;
    if (limit === null) return async () => {};
    const cacheKey = `${budgetProvider}:${randomUUID()}`;
    await this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846129)`;
      const now = new Date();
      await tx.providerCache.deleteMany({ where: { provider: budgetProvider, expiresAt: { lte: now } } });
      await assertProviderBudget(tx, limit, now);
      await tx.providerCache.create({ data: {
        provider: budgetProvider, requestType: 'reserved', cacheKey, payload: {},
        expiresAt: new Date(now.getTime() + 300_000),
      } });
    });
    return async success => {
      const where = { cacheKey, requestType: 'reserved' };
      if (success) await this.db.providerCache.updateMany({ where, data: { requestType: 'succeeded', expiresAt: quotaDay().reset } });
      else await this.db.providerCache.deleteMany({ where });
    };
  }
}
