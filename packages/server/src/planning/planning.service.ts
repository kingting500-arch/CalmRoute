import { createHash } from 'crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PlanningJob, PlanningSession } from '@prisma/client';
import type { PlanDraft, PlanningJobView, PlanningProfile, PlanningQuotaView, PlanningSessionView } from '@huaixu/shared';
import { PrismaService } from '../prisma/prisma.service';
import { TripService } from '../trip/trip.service';
import { parseIsoDate } from '../common/date-contract';
import { answerProfile, hasUnresolvedPlaceAvoidance, initialProfile, nextQuestion } from './interview-policy';
import { AdoptDto, AnswerDto, CreateSessionDto, GenerateDto, FeedbackDto } from './planning.dto';
import { assertDraft } from './scheduler';
import { materializeDraft } from './materialize';
import { CpaAdapter } from './cpa.adapter';
import { assertQuotaAvailable, PlanningQuotaError, queueDeadline, quotaSettings, quotaView } from './quota-policy';

export const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const active = ['queued', 'running'];

@Injectable()
export class PlanningService {
  constructor(private readonly prisma: PrismaService, private readonly trips: TripService, private readonly cpa: CpaAdapter, private readonly config: ConfigService = new ConfigService()) {}

  private quota(userId: string) { return quotaView(this.prisma, userId, quotaSettings(this.config)); }

  private jobView(job: PlanningJob) {
    const view: PlanningJobView = { id: job.id, sessionId: job.sessionId, kind: job.kind, inputVersion: job.inputVersion, status: job.status as PlanningJobView['status'], stage: job.stage, errorCode: job.errorCode, deadline: job.deadline.toISOString() };
    if (active.includes(job.status)) return view;
    const usage = job.usage as { providerStatus?: string; aiDegradedReason?: string } | null;
    const aborted = job.status === 'expired' || job.status === 'cancelled';
    const providerStatus = aborted ? 'aborted' : usage?.providerStatus ?? (job.status === 'succeeded' ? 'available'
      : job.errorCode === 'CPA_NOT_CONFIGURED' ? 'unconfigured' : 'unavailable');
    const aiDegradedReason = job.errorCode || usage?.aiDegradedReason || (aborted ? 'CANCELLED' : undefined);
    return { ...view, providerStatus, ...(aiDegradedReason ? { aiDegradedReason } : {}), ...(job.model ? { model: job.model } : {}) };
  }
  view(session: PlanningSession & { jobs?: PlanningJob[] }, quota?: PlanningQuotaView): PlanningSessionView {
    const profile = session.profile as unknown as PlanningProfile;
    const question = nextQuestion(profile);
    const feedback = [...(Array.isArray(session.answers) ? session.answers : [])].reverse().find(value => value && typeof value === 'object' && !Array.isArray(value) && value.questionId === 'feedback' && value.draftVersion === session.draftVersion) as { value?: PlanningSessionView['feedback'] } | undefined;
    return { id: session.id, version: session.version, profile, question, ready: !question, draft: session.draft as unknown as PlanDraft | null, draftVersion: session.draftVersion, acceptedAt: session.acceptedAt?.toISOString() || null, adoptedTripId: session.adoptedTripId, updatedAt: session.updatedAt.toISOString(), job: session.jobs?.[0] ? this.jobView(session.jobs[0]) : null, feedback: feedback?.value || null, ...(quota ? { quota } : {}) };
  }
  async owned(id: string, userId: string) {
    const session = await this.prisma.planningSession.findFirst({ where: { id, userId }, include: { jobs: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!session) throw new NotFoundException('找不到这份旅行草案');
    return session;
  }
  async home(userId: string) {
    const [trips, sessions, quota] = await Promise.all([
      this.trips.findAll(userId),
      this.prisma.planningSession.findMany({ where: { userId, adoptedTripId: null }, orderBy: { updatedAt: 'desc' }, take: 20, include: { jobs: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
      this.quota(userId),
    ]);
    return { trips, sessions: sessions.map(session => this.view(session, quota)), quota };
  }
  async create(userId: string, dto: CreateSessionDto) {
    const prompt = (dto.prompt || '').trim();
    const locale = dto.locale ?? 'zh-CN';
    const creationHash = createHash('sha256').update(prompt).digest('hex');
    const session = await this.prisma.$transaction(async tx => {
      // Lost HTTP responses must not create a second draft or paid interpretation.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846130, hashtext(${userId}))`;
      const existing = await tx.planningSession.findUnique({ where: { userId_creationKey: { userId, creationKey: dto.idempotencyKey } } });
      if (existing) {
        const existingProfile = existing.profile as unknown as PlanningProfile;
        if (existing.creationHash !== creationHash || (existingProfile.locale ?? 'zh-CN') !== locale) {
          throw new ConflictException('请求标识已用于不同旅行想法或语言');
        }
        return existing;
      }
      if (await tx.planningSession.count({ where: { userId, adoptedTripId: null } }) >= 50) throw new BadRequestException('草案较多，请先清理不再需要的草案');
      return tx.planningSession.create({ data: {
        userId, creationKey: dto.idempotencyKey, creationHash, profile: json({ ...initialProfile(prompt), locale }),
        answers: json([{ questionId: 'prompt', value: prompt, origin: 'user' }]),
      } });
    });
    if (session.version === 1 && prompt) await this.queueInterpretation(session);
    return this.get(session.id, userId);
  }

  private async queueInterpretation(session: PlanningSession) {
    await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846129)`;
      const current = await tx.planningSession.findFirst({ where: { id: session.id, userId: session.userId, version: session.version, adoptedTripId: null } });
      if (!current) return;
      const idempotencyKey = `${session.id}-${session.version}`;
      const existing = await tx.planningJob.findUnique({ where: { userId_kind_idempotencyKey: { userId: session.userId, kind: 'interpret', idempotencyKey } } });
      if (existing) return;
      // Keep saving preferences available, but expose why AI understanding did
      // not run. These local failed records make no provider call or reservation.
      let unavailable: string | null = this.cpa.configured ? null : 'CPA_NOT_CONFIGURED';
      if (!unavailable) {
        try { await assertQuotaAvailable(tx, session.userId, 'interpret', quotaSettings(this.config), true); }
        catch (error) {
          if (!(error instanceof PlanningQuotaError)) throw error;
          unavailable = error.code === 'PLANNING_PROVIDER_BUDGET' ? 'INTERPRET_BUDGET' : 'INTERPRET_CAPACITY';
        }
      }
      const inputHash = createHash('sha256').update(JSON.stringify(session.profile)).digest('hex');
      await tx.planningJob.upsert({ where: { userId_kind_idempotencyKey: { userId: session.userId, kind: 'interpret', idempotencyKey } }, update: {}, create: { sessionId: session.id, userId: session.userId, kind: 'interpret', idempotencyKey, inputHash, inputVersion: session.version, input: session.profile as Prisma.InputJsonValue, stage: unavailable ? 'understanding_unavailable' : 'understanding', status: unavailable ? 'failed' : 'queued', errorCode: unavailable, deadline: queueDeadline(this.config) } });
    });
  }
  async get(id: string, userId: string) {
    const [session, quota] = await Promise.all([this.owned(id, userId), this.quota(userId)]);
    return this.view(session, quota);
  }
  async feedback(id: string, userId: string, dto: FeedbackDto) {
    await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846131, hashtext(${id}))`;
      const session = await tx.planningSession.findFirst({ where: { id, userId } });
      if (!session) throw new NotFoundException('找不到这份旅行草案');
      if (!session.draft || session.draftVersion !== dto.draftVersion) throw new ConflictException('方案已更新，请先查看最新版本');
      const answers = (Array.isArray(session.answers) ? session.answers : []).filter(value => !(value && typeof value === 'object' && !Array.isArray(value) && value.questionId === 'feedback'));
      const saved = await tx.planningSession.updateMany({ where: { id, userId, version: session.version, draftVersion: dto.draftVersion }, data: { answers: json([...answers, { questionId: 'feedback', draftVersion: dto.draftVersion, value: { fit: dto.fit, reason: dto.fit === 'yes' ? null : dto.reason || null } }]) } });
      if (!saved.count) throw new ConflictException('方案已更新，请重新提交反馈');
    });
    return this.get(id, userId);
  }
  async answer(id: string, userId: string, dto: AnswerDto) {
    const current = await this.owned(id, userId);
    if (current.adoptedTripId) throw new ConflictException('已采用的方案请在行程中调整');
    const profile = answerProfile(current.profile as unknown as PlanningProfile, dto.questionId, dto.value);
    await this.prisma.$transaction(async tx => {
      const result = await tx.planningSession.updateMany({ where: { id, userId, version: dto.expectedVersion }, data: { version: { increment: 1 }, profile: json(profile), answers: json([...(Array.isArray(current.answers) ? current.answers : []), { questionId: dto.questionId, value: dto.value, origin: 'user' }].slice(-30)), draft: Prisma.DbNull, acceptedAt: null } });
      if (result.count !== 1) throw new ConflictException('回答已在另一处更新，请重新加载');
      await tx.planningJob.updateMany({ where: { sessionId: id, status: { in: active } }, data: { status: 'cancelled', stage: 'answers_changed', fence: { increment: 1 } } });
    });
    if (dto.questionId === 'notes' && dto.value.trim()) await this.queueInterpretation(await this.owned(id, userId));
    return this.get(id, userId);
  }
  async generate(id: string, userId: string, dto: GenerateDto) {
    if (!/^[A-Za-z0-9_-]{8,96}$/.test(dto.idempotencyKey)) throw new BadRequestException('请求标识无效');
    const session = await this.owned(id, userId);
    const profile = { ...session.profile as unknown as PlanningProfile };
    if (dto.locale) profile.locale = dto.locale;
    if (session.version !== dto.expectedVersion || session.adoptedTripId) throw new ConflictException('草案已变化，请重新加载');
    if (session.jobs.some(job => job.kind === 'interpret' && active.includes(job.status) && job.deadline > new Date())) throw new ConflictException('正在理解刚才的回答，请稍等片刻');
    if (nextQuestion(profile)) throw new BadRequestException('先补充必要的旅行信息');
    // Every negative place clause must be explicitly represented and filtered;
    // unsupported accessibility/diet restrictions still need manual planning.
    if (/轮椅|无障碍|不能吃|过敏/.test(profile.notes) || hasUnresolvedPlaceAvoidance(profile)) {
      throw new BadRequestException('这段话含有需要逐项确认的避开地点、饮食或无障碍限制。当前不能保证自动方案满足这些条件，请使用手动创建。');
    }
    const inputHash = createHash('sha256').update(JSON.stringify({ profile, version: session.version })).digest('hex');
    const job = await this.prisma.$transaction(async tx => {
      // Serialize quota reservations across API processes; no paid attempt can race the cap.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(846129)`;
      const current = await tx.planningSession.findFirst({ where: { id, userId, version: session.version, adoptedTripId: null } });
      if (!current) throw new ConflictException('回答已更新，请重新生成');
      const existing = await tx.planningJob.findUnique({ where: { userId_kind_idempotencyKey: { userId, kind: 'generate', idempotencyKey: dto.idempotencyKey } } });
      if (existing) { if (existing.inputHash !== inputHash) throw new ConflictException('请求标识已用于不同回答'); return existing; }
      const duplicate = await tx.planningJob.findFirst({ where: { userId, sessionId: id, inputHash, status: { in: active }, deadline: { gt: new Date() } } });
      if (duplicate) return duplicate;
      await assertQuotaAvailable(tx, userId, 'generate', quotaSettings(this.config), this.cpa.configured);
      return tx.planningJob.create({ data: { userId, sessionId: id, kind: 'generate', idempotencyKey: dto.idempotencyKey, inputHash, inputVersion: session.version, input: json(profile), deadline: queueDeadline(this.config) } });
    });
    return { ...this.jobView(job), quota: await this.quota(userId) };
  }
  async getJob(id: string, userId: string) {
    // Status queries remain local, even if the worker is unavailable.
    const expired = { id, userId, deadline: { lte: new Date() } };
    await this.prisma.planningJob.updateMany({ where: { ...expired, status: 'queued' }, data: { status: 'expired', errorCode: 'QUEUE_TIMEOUT', stage: 'queue_timeout', fence: { increment: 1 } } });
    await this.prisma.planningJob.updateMany({ where: { ...expired, status: 'running' }, data: { status: 'expired', errorCode: 'DEADLINE', stage: 'stopped', fence: { increment: 1 } } });
    const job = await this.prisma.planningJob.findFirst({ where: { id, userId } });
    if (!job) throw new NotFoundException('找不到这次规划');
    const quota = await this.quota(userId);
    return { ...this.jobView(job), quota, ...(!active.includes(job.status) ? { session: this.view(await this.owned(job.sessionId, userId), quota) } : {}) };
  }
  async cancel(id: string, userId: string) {
    await this.prisma.planningJob.updateMany({ where: { id, userId, status: { in: active } }, data: { status: 'cancelled', stage: 'cancelled', fence: { increment: 1 } } });
    return this.getJob(id, userId);
  }
  async remove(id: string, userId: string) { await this.owned(id, userId); await this.prisma.planningSession.deleteMany({ where: { id, userId } }); return { deleted: true }; }

  async adopt(id: string, userId: string, dto: AdoptDto) {
    const session = await this.owned(id, userId);
    if (session.adoptedTripId) return { session: this.view(session), tripId: session.adoptedTripId };
    if (!session.draft || session.draftVersion !== dto.draftVersion) throw new ConflictException('方案已更新，请先查看最新版本');
    const draft = session.draft as unknown as PlanDraft;
    assertDraft(draft);
    const profile = session.profile as unknown as PlanningProfile;
    const startDate = dto.startDate || profile.startDate;
    const result = await this.prisma.$transaction(async tx => {
      const claim = await tx.planningSession.updateMany({ where: { id, userId, version: session.version, draftVersion: dto.draftVersion, adoptedTripId: null }, data: { version: { increment: 1 }, acceptedAt: new Date() } });
      if (claim.count !== 1) {
        const adopted = await tx.planningSession.findFirst({ where: { id, userId } });
        if (adopted?.adoptedTripId) return adopted.adoptedTripId;
        if (!startDate && adopted?.acceptedAt && adopted.draftVersion === dto.draftVersion) return null;
        throw new ConflictException('方案已被采用或更新，请重新打开');
      }
      if (!startDate) return null;
      const start = parseIsoDate(startDate, '出发日期');
      const end = new Date(start.getTime() + (draft.days - 1) * 86400_000);
      const notices = profile.startDate === startDate ? draft.notices : [...draft.notices.filter(text => !text.includes('日期未定') && !text.includes('天气') && !/^\d{4}-\d{2}-\d{2}：/.test(text)), '日期已确定，营业与天气仍需在出发前确认；可主动刷新建议。'];
      const trip = await tx.trip.create({ data: { userId, origin: 'plan', title: draft.title, destination: draft.destination, startDate: start, endDate: end, timeZone: draft.timeZone, status: 'active', metadata: json({ pace: 'relaxed', travelerProfile: profile.companions, preferredTransport: profile.transport, lateStart: profile.lateStart, planningSource: 'planner-v2', planningQuality: draft.quality, planningNotices: notices, planningSources: draft.sources }), nodes: { create: materializeDraft(draft, startDate, profile.anchors) } } });
      await tx.planningSession.update({ where: { id }, data: { adoptedTripId: trip.id, profile: json({ ...profile, startDate }) } });
      return trip.id;
    });
    return { session: await this.get(id, userId), tripId: result };
  }
}
