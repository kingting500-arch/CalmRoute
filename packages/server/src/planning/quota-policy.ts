import { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { PlanningQuotaView } from '@huaixu/shared';

export interface PlanningQuotaSettings {
  mode: 'testing' | 'standard';
  dailyGenerationLimit: number | null;
  providerDailyLimit: number | null;
  maxActivePerUser: number;
  maxActiveGlobal: number;
}
type JobStore = Pick<Prisma.TransactionClient, 'planningJob'>;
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
  const providerLimit = integer(config.get('PLANNING_PROVIDER_DAILY_LIMIT'), mode === 'testing' ? 0 : 50, 0);
  return {
    mode,
    dailyGenerationLimit: mode === 'testing' ? null : integer(config.get('PLANNING_DAILY_GENERATION_LIMIT'), 3, 1),
    providerDailyLimit: providerLimit === 0 ? null : providerLimit,
    maxActivePerUser: integer(config.get('PLANNING_MAX_ACTIVE_PER_USER'), 2, 1),
    maxActiveGlobal: integer(config.get('PLANNING_MAX_ACTIVE_GLOBAL'), 20, 1),
  };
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
  const groups = await db.planningJob.groupBy({ by: ['status'], where: { userId, kind: 'generate', OR: [{ status: 'succeeded', createdAt: { gte: day.start } }, { status: { in: active }, deadline: { gt: now } }] }, _count: { _all: true } });
  const used = groups.find(group => group.status === 'succeeded')?._count._all || 0;
  const reserved = groups.filter(group => active.includes(group.status)).reduce((total, group) => total + group._count._all, 0);
  return { mode: settings.mode, dailyLimit: settings.dailyGenerationLimit, used, reserved, remaining: settings.dailyGenerationLimit === null ? null : Math.max(0, settings.dailyGenerationLimit - used - reserved), resetsAt: day.reset.toISOString() };
}

/** Call inside the shared advisory-lock transaction, after idempotency checks. */
export async function assertQuotaAvailable(db: JobStore, userId: string, kind: 'interpret' | 'generate', settings: PlanningQuotaSettings, providerConfigured: boolean, now = new Date()) {
  const [userActive, globalActive, generation] = await Promise.all([
    db.planningJob.count({ where: { userId, status: { in: active }, deadline: { gt: now } } }),
    db.planningJob.count({ where: { status: { in: active }, deadline: { gt: now } } }),
    kind === 'generate' ? quotaView(db, userId, settings, now) : Promise.resolve(null),
  ]);
  if (generation?.remaining === 0) {
    if (generation.reserved > 0 && settings.dailyGenerationLimit !== null && generation.used < settings.dailyGenerationLimit) throw new PlanningQuotaError('剩余方案额度已为正在进行的规划预留，请等待完成或取消后再试；失败和取消不扣额度', 'PLANNING_CAPACITY');
    throw new PlanningQuotaError(`今天的 ${settings.dailyGenerationLimit} 份 AI 方案额度已用完；失败和取消不扣额度，现有方案仍可查看和编辑`, 'DAILY_PLAN_QUOTA');
  }
  if (userActive >= settings.maxActivePerUser) throw new PlanningQuotaError('已有规划正在进行，请等待完成或取消后再试', 'PLANNING_CAPACITY');
  if (globalActive >= settings.maxActiveGlobal) throw new PlanningQuotaError('智能规划正在处理较多请求，请稍后再试', 'PLANNING_CAPACITY');
  if (providerConfigured && settings.providerDailyLimit !== null) {
    // Paid failures count against the server cost budget, while never consuming
    // a successful-plan quota. Jobs cancelled before a provider attempt are free.
    const day = quotaDay(now);
    // This OR is one snapshot, so starting a reserved provider call cannot free
    // a budget slot between separate attempts / pending reads.
    const committed = await db.planningJob.count({ where: { OR: [{ attempts: { gt: 0 }, createdAt: { gte: day.start } }, { attempts: 0, status: { in: active }, deadline: { gt: now } }] } });
    if (committed >= settings.providerDailyLimit) throw new PlanningQuotaError('今天的服务调用预算暂时用完，请稍后重试；现有方案可继续查看和编辑', 'PLANNING_PROVIDER_BUDGET');
  }
}
