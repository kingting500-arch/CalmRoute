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
import { CpaAdapter, ModelSelection } from './cpa.adapter';
import { assertDraft, buildDraft } from './scheduler';
import { json } from './planning.service';

@Injectable()
export class PlanningWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private controller?: AbortController;
  constructor(private readonly db: PrismaService, private readonly config: ConfigService, private readonly candidates: CandidateService, private readonly cpa: CpaAdapter, private readonly weather: QWeatherProvider) {}
  onModuleInit() {
    if (this.config.get<string>('PLANNING_WORKER') !== 'true') return;
    this.timer = setInterval(() => { this.tick().catch(() => undefined); }, 1000);
  }
  onModuleDestroy() { clearInterval(this.timer); this.controller?.abort(); }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date();
      await writeFile(join(tmpdir(), 'planning-worker-heartbeat'), String(Date.now()), { mode: 0o600 });
      // Do not replay an uncertain upstream attempt after a crash/lease loss.
      await this.db.planningJob.updateMany({ where: { status: 'running', OR: [{ leaseUntil: { lt: now } }, { deadline: { lte: now } }] }, data: { status: 'expired', stage: 'stopped', errorCode: 'INTERRUPTED_NO_RETRY', fence: { increment: 1 } } });
      await this.db.planningJob.updateMany({ where: { status: 'queued', createdAt: { lt: new Date(Date.now() - 15_000) } }, data: { status: 'expired', stage: 'queue_timeout', errorCode: 'QUEUE_TIMEOUT' } });
      const job = await this.db.planningJob.findFirst({ where: { status: 'queued', deadline: { gt: now } }, orderBy: { createdAt: 'asc' } });
      if (!job) return;
      const claimed = await this.db.planningJob.updateMany({ where: { id: job.id, status: 'queued', fence: job.fence }, data: { status: 'running', stage: job.kind === 'interpret' ? 'understanding' : 'finding_places', fence: { increment: 1 }, leaseUntil: new Date(Date.now() + 20_000) } });
      if (claimed.count) await this.run({ ...job, fence: job.fence + 1 });
    } finally { this.busy = false; }
  }
  private async run(job: PlanningJob) {
    const controller = new AbortController(); this.controller = controller;
    const timer = setTimeout(() => controller.abort(), Math.max(1, job.deadline.getTime() - Date.now()));
    const owned = { id: job.id, fence: job.fence, status: 'running' };
    const heartbeat = setInterval(() => {
      this.db.planningJob.updateMany({ where: { ...owned, deadline: { gt: new Date() } }, data: { leaseUntil: new Date(Date.now() + 20_000) } }).then(result => { if (!result.count) controller.abort(); }).catch(() => controller.abort());
    }, 5000);
    try {
      const profile = job.input as unknown as PlanningProfile;
      if (job.kind === 'interpret') {
        const attempt = await this.db.planningJob.updateMany({ where: { ...owned, attempts: 0 }, data: { attempts: 1, model: this.cpa.model, usage: json({ inputTokens: null, outputTokens: null, reservedInputTokens: 8000, reservedOutputTokens: 1800 }) } });
        if (!attempt.count || controller.signal.aborted) throw new Error('JOB_CANCELLED');
        const result = await this.cpa.interpret(profile, controller.signal);
        await this.db.$transaction(async tx => {
          const finished = await tx.planningJob.updateMany({ where: { ...owned, deadline: { gt: new Date() } }, data: { status: 'succeeded', stage: 'understood', usage: json(result.usage) } });
          if (!finished.count) throw new Error('LEASE_LOST');
          const saved = await tx.planningSession.updateMany({ where: { id: job.sessionId, version: job.inputVersion, adoptedTripId: null }, data: { profile: json(result.profile), version: { increment: 1 } } });
          if (!saved.count) throw new Error('INPUT_STALE');
        });
        return;
      }
      const candidates = await this.candidates.search(profile, controller.signal);
      let selection: ModelSelection | null = null;
      let providerError = this.cpa.configured ? 'NO_VERIFIED_CANDIDATES' : 'CPA_NOT_CONFIGURED';
      if (this.cpa.configured) {
        // Written before sending: crashes after this point remain charged/unknown, never auto-retried.
        const attempt = await this.db.planningJob.updateMany({ where: { ...owned, attempts: 0 }, data: { stage: 'arranging', attempts: { increment: 1 }, model: this.cpa.model, usage: json({ inputTokens: null, outputTokens: null, reservedInputTokens: 8000, reservedOutputTokens: 6000 }) } });
        if (!attempt.count || controller.signal.aborted) throw new Error('JOB_CANCELLED');
        try {
          const model = await this.cpa.plan(profile, candidates, controller.signal);
          if (model.selection.days.some(day => !day.items?.length)) throw new Error('MODEL_SCHEDULE_MISSING');
          selection = model.selection;
          await this.db.planningJob.updateMany({ where: owned, data: { usage: json(model.usage) } });
        } catch (error) { providerError = error instanceof Error && error.message.startsWith('MODEL_') ? error.message : 'CPA_UNAVAILABLE'; }
      }
      if (controller.signal.aborted) throw new Error('DEADLINE');
      const draft = buildDraft(profile, candidates, selection);
      draft.planningMethod = selection ? 'llm' : 'fallback';
      if (selection) draft.model = this.cpa.model;
      else draft.notices.unshift(providerError === 'CPA_NOT_CONFIGURED'
        ? '本次未连接到规划助手，先保留基础安排；你的回答已保存，可以稍后重试。'
        : providerError === 'NO_VERIFIED_CANDIDATES'
          ? '本次没有取得足够的地点资料，先保留基础安排；你的偏好没有丢失。'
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
        const finished = await tx.planningJob.updateMany({ where: { ...owned, deadline: { gt: new Date() } }, data: { status: selection ? 'succeeded' : 'degraded', stage: 'done', errorCode: selection ? null : providerError } });
        if (!finished.count) throw new Error('LEASE_LOST');
        const saved = await tx.planningSession.updateMany({ where: { id: job.sessionId, userId: job.userId, version: job.inputVersion, adoptedTripId: null }, data: { draft: json(draft), draftVersion: { increment: 1 } } });
        if (!saved.count) throw new Error('INPUT_STALE');
      });
    } catch (error) {
      const errorCode = error instanceof Error && error.message.startsWith('MODEL_') ? error.message : 'PLANNING_FAILED';
      await this.db.planningJob.updateMany({ where: owned, data: { status: controller.signal.aborted ? 'expired' : 'failed', stage: 'stopped', errorCode: controller.signal.aborted ? 'DEADLINE' : errorCode } }).catch(() => undefined);
    } finally { clearInterval(heartbeat); clearTimeout(timer); this.controller = undefined; }
  }
}
