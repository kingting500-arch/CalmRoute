import { ConflictException, Injectable } from '@nestjs/common';
import {
  applyOptimizeOps, CalmProof, CalmProofSchema, compareTripNodes, departureFloor, evaluateSchedule, groupDays,
  mealWindow, minuteOfDay, NodeType, OptimizeOp, OptimizeRequest, ScheduleFacts, shouldAcceptCandidate,
  TripNode, TripSnapshot, verifyScheduleCandidate,
} from '@huaixu/shared';
import { AnalysisService, TripWithNodes } from '../analysis/analysis.service';
import { CpaAdapter, providerFailure } from './cpa.adapter';
import { OptimizerFacts } from './optimizer-facts';
import { decodeOps, Locale, modelContext, optimizeInstructions, summary, verifiedReasons } from './optimizer-model';
import { PlanningBudget, PlanningQuotaError } from './quota-policy';
import { dayKey, isCommute, isLocked, isStop, routeBetween } from './schedule-utils';
import { solverCandidate } from './solver';
import { OptimizationStore, ReportStage } from './optimization.store';
import { demoRouteFacts } from './demo-fixtures';
import { optimizationDiff } from './optimization-diff';
import { buildPreferenceReason, evaluatePreferenceFit, ParsedPreference, parseOptimizePreference, unsafeMorningMove } from './preference-policy';

export type OptimizeOptions = OptimizeRequest;

export interface ScheduleContext {
  pref: ParsedPreference;
  demo?: boolean;
  before: TripSnapshot;
  baseline: ReturnType<typeof evaluateSchedule>;
  facts: ScheduleFacts;
}

interface ProviderInfo {
  providerStatus: string;
  aiDegradedReason?: string;
  model?: string;
  usage?: { inputTokens: number | null; outputTokens: number | null };
}

function legs(snapshot: TripSnapshot) {
  const legs = new Map<string, { from: TripNode; transfers: TripNode[] }>();
  let previous: TripNode | undefined;
  let transfers: TripNode[] = [];
  for (const node of [...snapshot.nodes].sort(compareTripNodes)) {
    if (isCommute(node)) transfers.push(node);
    if (!isStop(node)) continue;
    if (previous && (dayKey(node.startTime, snapshot.timeZone) === dayKey(previous.startTime, snapshot.timeZone)
      || (isLocked(node) && node.type === NodeType.TRANSPORT && node.metadata.anchorKind !== 'arrival'))) {
      legs.set(node.id, { from: previous, transfers });
    }
    previous = node;
    transfers = [];
  }
  return legs;
}

// Do not turn a missing edge into a zero-minute shortcut, or trade verified
// routes for estimates to obtain a better score.
function routeRegression({ before, facts, baseline }: ScheduleContext, after: TripSnapshot, proof: CalmProof) {
  const original = legs(before);
  const updated = legs(after);
  for (const node of after.nodes) {
    const leg = updated.get(node.id);
    if (!leg) continue;
    const { from, transfers } = leg;
    const { minutes, verified } = routeBetween(from, node, facts, before.metadata?.preferredTransport);
    if (original.get(node.id)?.from.id !== from.id && minutes == null) return [from.id, node.id];
    if (!verified && proof.routingCoverageRatio < baseline.routingCoverageRatio) return [from.id, node.id];
    // A large enough gap in T1 does not prove that a visible transit slot
    // describes the new edge. Don't accept a model that only moves the visit.
    if (transfers.length === 1) {
      const { startTime, endTime, metadata } = transfers[0];
      if ((metadata.fromNodeId != null && metadata.fromNodeId !== from.id)
        || (metadata.toNodeId != null && metadata.toNodeId !== node.id)) return [from.id, node.id];
      if (verified && minutes != null && minutes > 0 && ((Date.parse(endTime) - Date.parse(startTime)) !== minutes * 60_000
        || (metadata.durationMinutes != null && metadata.durationMinutes !== minutes))) return [from.id, node.id];
    }
  }
}

function preferenceScore({ before, pref, facts }: ScheduleContext, candidate: TripSnapshot) {
  return pref.lateStart || pref.afternoonRest ? evaluatePreferenceFit(before, candidate, pref, facts).score : 0;
}

// Only called after inspect has ruled out regressions and blockers.
export function meaningful(proof: CalmProof, context: ScheduleContext, candidate: TripSnapshot) {
  return proof.scoreDelta > 0 || proof.blockedCountAfter < proof.blockedCountBefore || proof.commuteMinutesSaved > 0
    || preferenceScore(context, candidate) > preferenceScore(context, context.before);
}

export type VerificationIssue = { code: 'route' | 'commute' | 'backtracking' | 'comfort' | 'day' | 'start' | 'meal' | 'missing'; nodeIds: string[] };

@Injectable()
export class OptimizerService {
  constructor(
    private readonly analysis: AnalysisService,
    private readonly collector: OptimizerFacts,
    private readonly cpa: CpaAdapter,
    private readonly budget: PlanningBudget,
    private readonly store?: OptimizationStore,
  ) {}

  async prepare(trip: TripWithNodes, pace?: OptimizeOptions['pace'], savedFacts?: ScheduleFacts,
    preference?: string): Promise<ScheduleContext> {
    const before = this.analysis.toSnapshot(trip);
    const pref = parseOptimizePreference(preference);
    if (pace === 'compact') pref.relaxedBias = false;
    const requested = pref.relaxedBias ? 'relaxed' : pace ?? before.metadata?.pace;
    const normalized = requested === 'compact' || requested === 'packed' ? 'packed' : requested === 'relaxed' ? 'relaxed' : 'balanced';
    before.metadata = { ...before.metadata, pace: normalized,
      ...(pref.lateStart && before.metadata?.lateStart === undefined ? { lateStart: true } : {}) };
    const facts = savedFacts ?? (trip.origin === 'demo' ? demoRouteFacts(before) : await this.collector.collect(before));
    const baseline = evaluateSchedule(before, facts);
    return { before, baseline, facts, pref, demo: trip.origin === 'demo' || before.metadata.planningSource === 'demo' };
  }

  inspect(context: ScheduleContext, candidate: TripSnapshot, source: CalmProof['engineSource'], local = false) {
    const { before, facts } = context;
    const verified = verifyScheduleCandidate(before, candidate, facts, source);
    const { proof } = verified;
    const issues: VerificationIssue[] = [];
    if (proof.scoreDelta < 0) issues.push({ code: 'comfort', nodeIds: [] });
    if (proof.commuteMinutesSaved < 0) issues.push({ code: 'commute', nodeIds: [] });
    if (proof.backtrackIndexAfter > proof.backtrackIndexBefore) issues.push({ code: 'backtracking', nodeIds: [] });
    const route = routeRegression(context, candidate, proof);
    if (route) issues.push({ code: 'route', nodeIds: route });
    const earlyMove = unsafeMorningMove(before, candidate, context.pref, facts);
    if (earlyMove) issues.push({ code: 'start', nodeIds: [earlyMove] });
    const existing = new Map(before.nodes.map(node => [node.id, node]));
    const floors = new Map([...groupDays(before.nodes, before.timeZone)].map(([date, day]) => [date, departureFloor(before, day)]));
    for (const node of candidate.nodes) {
      const old = existing.get(node.id);
      const date = dayKey(node.startTime, before.timeZone);
      if (!old || date !== dayKey(old.startTime, before.timeZone)
        || dayKey(node.endTime, before.timeZone) !== dayKey(old.endTime, before.timeZone)) {
        issues.push({ code: 'day', nodeIds: [node.id] });
        continue;
      }
      if (isLocked(old) || (old.startTime === node.startTime && old.endTime === node.endTime)) continue;
      const start = minuteOfDay(node.startTime, before.timeZone);
      if ((isStop(node) || isCommute(node)) && start < floors.get(date)! && Date.parse(node.startTime) < Date.parse(old.startTime)) {
        issues.push({ code: 'start', nodeIds: [node.id] });
      }
      const meal = mealWindow(old, before.timeZone);
      if (meal && (start < meal.open || start > meal.latestStart || minuteOfDay(node.endTime, before.timeZone) > meal.close)) {
        issues.push({ code: 'meal', nodeIds: [node.id] });
      }
    }
    const retained = new Set([...candidate.nodes, ...(candidate.backupNodes ?? [])].map(node => node.id));
    const missing = before.nodes.filter(node => !retained.has(node.id) && !isCommute(node));
    if (missing.length) issues.push({ code: 'missing', nodeIds: missing.map(n => n.id) });
    // Local edits may leave unrelated pre-existing conflicts in place. Matching
    // identities prevents trading a closure for a new missed train at equal count.
    const acceptable = local ? CalmProofSchema.safeParse(proof).success && proof.blockedCountAfter <= proof.blockedCountBefore
      && verified.hardViolations.every(item => item.category !== 'locked_node' && item.category !== 'invalid_schedule'
        && context.baseline.pitfalls.some(p => p.severity === 'blocking' && p.date === item.date
          && p.category === item.category && p.nodeIds.join('|') === item.nodeIds.join('|')))
      : shouldAcceptCandidate(verified);
    return { ...verified, candidate, issues, valid: acceptable && !issues.length };
  }

  verify(context: ScheduleContext, candidate: TripSnapshot, source: CalmProof['engineSource'], local = false) {
    const result = this.inspect(context, candidate, source, local);
    return result.valid ? result : null;
  }

  verifyOps(context: ScheduleContext, ops: OptimizeOp[], source: 'solver' | 'llm_verified') {
    const candidate = applyOptimizeOps(context.before, ops, context.facts);
    const result = this.verify(context, candidate, source);
    return result && { ...result, ops };
  }

  /** Standalone calls reserve the same budget as worker jobs. A rejected payload releases its slot. */
  async suggest<T>(context: ScheduleContext, tier: 'primary' | 'light', instructions: string, input: object,
    validate: (payload: Record<string, unknown>) => T | null, locale: Locale = 'zh-CN',
    task = 'optimize', userId?: string): Promise<{ value: T | null; info: ProviderInfo }> {
    if (context.demo) return { value: null, info: { providerStatus: 'demo' } };
    if (!this.cpa.configured) return { value: null, info: providerFailure(new Error('CPA_NOT_CONFIGURED')) };
    let finish: (success: boolean) => Promise<void>;
    try {
      finish = await this.budget.reserve();
    } catch (error) {
      const info = error instanceof PlanningQuotaError
        ? { providerStatus: 'budget_exhausted', aiDegradedReason: error.code }
        : { providerStatus: 'unavailable', aiDegradedReason: 'BUDGET_UNAVAILABLE' };
      return { value: null, info };
    }
    let value: T | null = null;
    let info: ProviderInfo;
    try {
      const { text, ...provider } = await this.cpa.complete({
        tier, instructions, locale, task, userId, tripId: context.before.tripId,
        input: JSON.stringify(input), maxOutputTokens: tier === 'primary' ? 4000 : 1800,
      });
      info = provider;
      try {
        const payload: unknown = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          value = validate(payload as Record<string, unknown>);
        }
      } catch {
        // Invalid JSON, unknown ids, schedule conflicts and locked moves all reject the whole proposal.
      }
      if (value == null) info.aiDegradedReason = 'MODEL_PROPOSAL_REJECTED';
    } catch (error) {
      info = providerFailure(error);
    }
    try { await finish(value != null); }
    catch {
      // The reservation expires on its own. Keep deterministic planning usable.
      return { value: null, info: { ...info, aiDegradedReason: 'BUDGET_SETTLEMENT_FAILED' } };
    }
    return { value, info };
  }

  async optimize(tripId: string, userId: string, options: OptimizeOptions = {}) {
    const trip = await this.analysis.loadOwnedTrip(tripId, userId, true);
    if (options.expectedRevision !== undefined && trip.revision !== options.expectedRevision) {
      throw new ConflictException('行程已变化，请先重新加载');
    }
    // Standalone solver callers can run without a database. Nest injects the store.
    if (!this.store) return this.preview(trip, options);
    return this.store.run(userId, this.analysis.toSnapshot(trip), options, report => this.preview(trip, options, report));
  }

  async preview(trip: TripWithNodes, options: OptimizeOptions, report?: ReportStage) {
    await report?.('routing');
    const context = await this.prepare(trip, options.pace, undefined, options.preference);
    const { before, baseline, facts, pref } = context;
    const locale = options.locale ?? 'zh-CN';
    await report?.('solving');
    const deterministic = this.verifyOps(context, solverCandidate(before, facts, pref), 'solver');
    const solver = deterministic && meaningful(deterministic.proof, context, deterministic.candidate) ? deterministic : null;

    await report?.('ai_refining', context.demo || !this.cpa.configured);
    const { value, info } = await this.suggest(context, 'primary', optimizeInstructions,
      { ...modelContext(before, facts, baseline.pitfalls, solver?.ops ?? [], locale), preference: pref.raw || undefined }, payload => {
        const result = this.verifyOps(context, decodeOps(before, payload.ops), 'llm_verified');
        if (!result || !meaningful(result.proof, context, result.candidate)) return null;
        return { ...result, ...verifiedReasons(payload, result.proof, locale, before.nodes.map(node => node.title)) };
      }, locale, 'optimize', trip.userId);
    await report?.('verifying');
    const addsWarning = value && solver && value.pitfalls.some(item =>
      (item.category === 'rest_window' || item.category === 'day_overload')
      && !solver.pitfalls.some(p => p.category === item.category && p.date === item.date));
    let winner = value && (!solver || (!addsWarning && value.proof.scoreAfter >= solver.proof.scoreAfter * 0.97)) ? value : solver;
    if (value && solver && (pref.lateStart || pref.afternoonRest)) {
      const threshold = Math.max(value.proof.scoreAfter, solver.proof.scoreAfter) * 0.97;
      const difference = preferenceScore(context, value.candidate) - preferenceScore(context, solver.candidate);
      if (difference !== 0) {
        const better = difference > 0 ? value : solver;
        if (better.proof.scoreAfter >= threshold) winner = better;
      }
    }
    const { ops, changes } = optimizationDiff(before, winner?.candidate ?? before, locale);
    const candidate = applyOptimizeOps(before, ops, facts);
    const proof = verifyScheduleCandidate(before, candidate, facts, winner?.proof.engineSource ?? 'no_significant_change').proof;
    const explanation = value && winner === value
      ? { reasons: value.reasons, explanationSource: value.explanationSource }
      : { reasons: [summary(proof, locale)], explanationSource: 'deterministic' };
    const reasons = pref.raw ? [buildPreferenceReason(before, candidate, pref, locale, facts), ...explanation.reasons]
      : explanation.reasons;
    return {
      tripId: trip.id, expectedRevision: before.revision, source: proof.engineSource, proof,
      before: baseline, after: winner ? evaluateSchedule(candidate, facts) : baseline,
      ops, changes, candidate, facts, reasons, verifiedReasons: reasons, explanationSource: explanation.explanationSource, ...info,
      ...(value && value !== winner ? { aiDegradedReason: 'MODEL_BELOW_SOLVER' } : {}),
    };
  }
}
