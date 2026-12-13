import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ConfigService } from '@nestjs/config';
import type { PlanningJob } from '@prisma/client';
import type { PlanningProfile } from '@huaixu/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QWeatherProvider } from '../insights/providers/qweather.provider';
import { CandidateService } from './candidate.service';
import { CpaAdapter, ModelResult, providerFailure } from './cpa.adapter';
import { assertDraft, buildDraft } from './scheduler';
import { json } from './planning.service';
import { quotaSettings, workerConcurrency } from './quota-policy';

const LEASE_MS = 20_000;
type ProviderInfo = { providerStatus: string; aiDegradedReason?: string };
const providerInfo = ({ providerStatus, aiDegradedReason }: ProviderInfo) => ({ providerStatus, aiDegradedReason });

@Injectable()
export class PlanningWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private readonly controllers = new Map<string, AbortController>();
  private stopping = false;
  constructor(private readonly db: PrismaService, private readonly config: ConfigService, private readonly candidates: CandidateService, private readonly cpa: CpaAdapter, private readonly weather: QWeatherProvider) {}
  onModuleInit() {
    if (this.config.get<string>('PLANNING_WORKER') !== 'true') return;
    this.timer = setInterval(() => { this.tick().catch(() => undefined); }, 1000);
  }
  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    for (const controller of this.controllers.values()) controller.abort('WORKER_STOPPED');
  }

  async tick() {
    if (this.stopping) return;
    await writeFile(join(tmpdir(), 'planning-worker-heartbeat'), String(Date.now()), { mode: 0o600 });
    const concurrency = workerConcurrency(this.config);
    const { maxActivePerUser, maxActiveGlobal } = quotaSettings(this.config);
    const claimed = await this.db.$transaction(async tx => {
      // Only serialize the short claim transaction. Other ticks can fill free
      // slots while provider calls are still in flight, even across processes.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846132)`;
      const now = new Date();
      // Do not replay an uncertain upstream attempt after a crash/lease loss.
      await tx.planningJob.updateMany({ where: { status: 'running', OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }, { deadline: { lte: now } }] }, data: { status: 'expired', stage: 'stopped', errorCode: 'INTERRUPTED_NO_RETRY', fence: { increment: 1 } } });
      await tx.planningJob.updateMany({ where: { status: 'queued', deadline: { lte: now } }, data: { status: 'expired', stage: 'queue_timeout', errorCode: 'QUEUE_TIMEOUT', fence: { increment: 1 } } });
      const running = await tx.planningJob.findMany({ where: { status: 'running' }, select: { userId: true, sessionId: true } });
      const slots = concurrency - Math.max(running.length, this.controllers.size);
      if (slots <= 0 || this.stopping) return [];
      const queue = await tx.planningJob.findMany({ where: { status: 'queued', deadline: { gt: now } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: maxActiveGlobal });
      const jobs: PlanningJob[] = [];
      for (const job of queue) {
        if (jobs.length >= slots || this.stopping) break;
        if (running.some(item => item.sessionId === job.sessionId) || running.filter(item => item.userId === job.userId).length >= maxActivePerUser) continue;
        const deadline = new Date(Date.now() + (job.kind === 'interpret' ? 45_000 : 75_000));
        const leaseUntil = new Date(Date.now() + LEASE_MS);
        const claimed = await tx.planningJob.updateMany({
          where: { id: job.id, status: 'queued', fence: job.fence, deadline: { gt: new Date() } },
          data: { status: 'running', stage: job.kind === 'interpret' ? 'understanding' : 'finding_places', fence: { increment: 1 }, leaseUntil, deadline },
        });
        if (claimed.count) {
          running.push({ userId: job.userId, sessionId: job.sessionId });
          jobs.push({ ...job, status: 'running', fence: job.fence + 1, deadline, leaseUntil });
        }
      }
      return jobs;
    });
    await Promise.all(claimed.map(job => this.run(job)));
  }

  private async run(job: PlanningJob) {
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    if (this.stopping) controller.abort('WORKER_STOPPED');
    const timer = setTimeout(() => controller.abort('DEADLINE'), Math.max(1, job.deadline.getTime() - Date.now()));
    const owned = { id: job.id, fence: job.fence, status: 'running' };
    const live = () => ({ ...owned, deadline: { gt: new Date() }, leaseUntil: { gt: new Date() } });
    const heartbeat = setInterval(() => {
      this.db.planningJob.updateMany({ where: live(), data: { leaseUntil: new Date(Date.now() + LEASE_MS) } })
        .then(result => { if (!result.count) controller.abort('LEASE_LOST'); }).catch(() => controller.abort('LEASE_LOST'));
    }, 5000);
    const startAttempt = async (model: string, reservedOutputTokens: number) => {
      controller.signal.throwIfAborted();
      const attempt = await this.db.planningJob.updateMany({
        where: { ...live(), attempts: 0, session: { userId: job.userId, version: job.inputVersion, adoptedTripId: null } },
        data: { attempts: 1, model, ...(job.kind === 'generate' ? { stage: 'arranging' } : {}),
          usage: json({ inputTokens: null, outputTokens: null, reservedInputTokens: 8000, reservedOutputTokens }) },
      });
      if (!attempt.count) throw new Error('LEASE_LOST');
      controller.signal.throwIfAborted();
    };
    let provider: ProviderInfo | undefined;
    try {
      controller.signal.throwIfAborted();
      const profile = job.input as unknown as PlanningProfile;
      if (job.kind === 'interpret') {
        await startAttempt(this.cpa.lightModel, 1800);
        const result = await this.cpa.interpret(profile, controller.signal, job.userId).catch(error => { provider = providerFailure(error); throw error; });
        await this.db.$transaction(async tx => {
          controller.signal.throwIfAborted();
          const finished = await tx.planningJob.updateMany({ where: live(), data: { status: 'succeeded', stage: 'understood', model: result.model, usage: json({ ...result.usage, ...providerInfo(result) }) } });
          if (!finished.count) throw new Error('LEASE_LOST');
          const saved = await tx.planningSession.updateMany({ where: { id: job.sessionId, userId: job.userId, version: job.inputVersion, adoptedTripId: null }, data: { profile: json(result.profile), version: { increment: 1 } } });
          if (!saved.count) throw new Error('INPUT_STALE');
        });
        return;
      }
      const candidates = await this.candidates.search(profile, controller.signal);
      let model: ModelResult | undefined;
      if (this.cpa.configured) {
        await startAttempt(this.cpa.model, 6000);
        try {
          const result = await this.cpa.plan(profile, candidates, controller.signal, job.userId);
          if (result.selection.days.some(day => !day.items?.length)) throw new Error('MODEL_SCHEDULE_MISSING');
          provider = providerInfo(result);
          model = result;
        } catch (error) { provider = providerFailure(error); }
      } else provider = { providerStatus: 'unconfigured', aiDegradedReason: 'CPA_NOT_CONFIGURED' };
      controller.signal.throwIfAborted();
      const draft = buildDraft(profile, candidates, model?.selection ?? null);
      draft.planningMethod = model ? 'llm' : 'fallback';
      if (model) draft.model = model.model;
      else draft.notices.unshift(provider.aiDegradedReason === 'CPA_NOT_CONFIGURED'
        ? '本次未连接到规划助手，先保留基础安排；你的回答已保存，可以稍后重试。'
        : '本次规划助手没有返回可用方案，先保留基础安排；这不是完整的 AI 个性化结果。');
      if (profile.startDate && draft.items.some(item => item.place)) {
        const first = draft.items.find(item => item.place)!.place!;
        const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
        const forecastEnd = new Date(Date.now() + 8 * 3600_000 + 9 * 86400_000).toISOString().slice(0, 10);
        if (profile.startDate >= today && profile.startDate <= forecastEnd) {
          const endDate = new Date(Date.parse(profile.startDate) + (profile.days! - 1) * 86400_000).toISOString().slice(0, 10);
          const forecast = await this.weather.getForecast({ latitude: first.latitude, longitude: first.longitude, startDate: profile.startDate, endDate }, controller.signal);
          if (forecast.facts.length) {
            draft.notices = draft.notices.filter(text => !text.startsWith('尚未查询出行天气'));
            draft.notices.push(...forecast.facts.map(fact => `${fact.date}：${fact.summary}${fact.adverse ? '，出门前再确认雨具和室内备选。' : '；出发前请再次确认。'}`));
            draft.sources.push('天气服务由和风天气驱动 https://www.qweather.com/');
          }
        }
      }
      assertDraft(draft);
      await this.db.$transaction(async tx => {
        controller.signal.throwIfAborted();
        const finished = await tx.planningJob.updateMany({ where: live(), data: {
          status: model ? 'succeeded' : 'degraded', stage: 'done', model: model?.model,
          errorCode: model ? null : provider?.aiDegradedReason, usage: json({ ...model?.usage, ...provider }),
        } });
        if (!finished.count) throw new Error('LEASE_LOST');
        const saved = await tx.planningSession.updateMany({ where: { id: job.sessionId, userId: job.userId, version: job.inputVersion, adoptedTripId: null }, data: { draft: json({ ...draft, ...provider }), draftVersion: { increment: 1 } } });
        if (!saved.count) throw new Error('INPUT_STALE');
      });
    } catch (error) {
      const errorCode = error instanceof Error && /^MODEL_[A-Z_]+$/.test(error.message) ? error.message : 'PLANNING_FAILED';
      const aborted = controller.signal.aborted;
      await this.db.planningJob.updateMany({ where: { ...owned, leaseUntil: { gt: new Date() } }, data: {
        status: aborted ? 'expired' : 'failed', stage: 'stopped',
        errorCode: aborted ? controller.signal.reason : provider?.aiDegradedReason ?? errorCode,
        ...(provider ? { usage: json(provider) } : {}),
      } }).catch(() => undefined);
    } finally { clearInterval(heartbeat); clearTimeout(timer); this.controllers.delete(job.id); }
  }
}
