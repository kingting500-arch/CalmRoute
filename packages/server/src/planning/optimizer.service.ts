import { ConflictException, Injectable } from '@nestjs/common';
import {
  applyOptimizeOps, CalmProof, compareTripNodes, computeComfortScoreV2, evaluateSchedule, NodeType, OptimizeOp,
  ScheduleFacts, shouldAcceptCandidate, TripNode, TripSnapshot, verifyScheduleCandidate,
} from '@huaixu/shared';
import { AnalysisService, TripWithNodes } from '../analysis/analysis.service';
import { CpaAdapter, providerFailure } from './cpa.adapter';
import { OptimizerFacts } from './optimizer-facts';
import { decodeOps, Locale, modelContext, optimizeInstructions, summary, verifiedReasons } from './optimizer-model';
import { PlanningBudget, PlanningQuotaError } from './quota-policy';
import { dayKey, isCommute, isLocked, isStop, routeBetween } from './schedule-utils';
import { solverCandidate } from './solver';

export interface OptimizeOptions {
  locale?: Locale;
  pace?: 'relaxed' | 'balanced' | 'compact';
  expectedRevision?: number;
}

export interface ScheduleContext {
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
function hasRouteRegression({ before, facts, baseline }: ScheduleContext, after: TripSnapshot, proof: CalmProof) {
  const original = legs(before);
  const updated = legs(after);
  if (updated.size && proof.routingCoverageRatio < baseline.routingCoverageRatio) return true;
  for (const node of after.nodes) {
    const leg = updated.get(node.id);
    if (!leg) continue;
    const { from, transfers } = leg;
    const { minutes, verified } = routeBetween(from, node, facts, before.metadata?.preferredTransport);
    if (original.get(node.id)?.from.id !== from.id && minutes == null) return true;
    // A large enough gap in T1 does not prove that a visible transit slot
    // describes the new edge. Don't accept a model that only moves the visit.
    if (transfers.length === 1) {
      const { startTime, endTime, metadata } = transfers[0];
      if ((metadata.fromNodeId != null && metadata.fromNodeId !== from.id)
        || (metadata.toNodeId != null && metadata.toNodeId !== node.id)) return true;
      if (verified && minutes != null && minutes > 0 && ((Date.parse(endTime) - Date.parse(startTime)) !== minutes * 60_000
        || (metadata.durationMinutes != null && metadata.durationMinutes !== minutes))) return true;
    }
  }
  return false;
}

function meaningful(proof: CalmProof) {
  return proof.scoreDelta > 0 || proof.blockedCountBefore > 0 || proof.commuteMinutesSaved > 0;
}

@Injectable()
export class OptimizerService {
  constructor(
    private readonly analysis: AnalysisService,
    private readonly collector: OptimizerFacts,
    private readonly cpa: CpaAdapter,
    private readonly budget: PlanningBudget,
  ) {}

  async prepare(trip: TripWithNodes, pace?: OptimizeOptions['pace']): Promise<ScheduleContext> {
    const before = this.analysis.toSnapshot(trip);
    const requested = pace ?? before.metadata?.pace;
    const normalized = requested === 'compact' || requested === 'packed' ? 'packed' : requested === 'relaxed' ? 'relaxed' : 'balanced';
    before.metadata = { ...before.metadata, pace: normalized };
    const facts = await this.collector.collect(before);
    const baseline = evaluateSchedule(before, facts);
    baseline.score = computeComfortScoreV2(before, facts);
    return { before, baseline, facts };
  }

  verify(context: ScheduleContext, candidate: TripSnapshot, source: CalmProof['engineSource']) {
    const { before, facts } = context;
    const verified = verifyScheduleCandidate(before, candidate, facts, source);
    const { proof } = verified;
    if (!shouldAcceptCandidate(verified) || proof.commuteMinutesSaved < 0
      || proof.backtrackIndexAfter > proof.backtrackIndexBefore || hasRouteRegression(context, candidate, proof)) return null;
    const existing = new Map(before.nodes.map(node => [node.id, node]));
    for (const node of candidate.nodes) {
      const old = existing.get(node.id);
      if (!old || dayKey(node.startTime, before.timeZone) !== dayKey(old.startTime, before.timeZone)
        || dayKey(node.endTime, before.timeZone) !== dayKey(old.endTime, before.timeZone)) return null;
    }
    const retained = new Set([...candidate.nodes, ...(candidate.backupNodes ?? [])].map(node => node.id));
    if (before.nodes.some(node => !retained.has(node.id) && !isCommute(node))) return null;
    return { candidate, proof, pitfalls: verified.pitfalls };
  }

  verifyOps(context: ScheduleContext, ops: OptimizeOp[], source: 'solver' | 'llm_verified') {
    const candidate = applyOptimizeOps(context.before, ops, context.facts);
    const result = this.verify(context, candidate, source);
    return result && { ...result, ops };
  }

  /** Standalone calls reserve the same budget as worker jobs. A rejected payload releases its slot. */
  async suggest<T>(context: ScheduleContext, tier: 'primary' | 'light', instructions: string, input: object,
    validate: (payload: Record<string, unknown>) => T | null): Promise<{ value: T | null; info: ProviderInfo }> {
    if (context.before.metadata?.planningSource === 'demo') return { value: null, info: { providerStatus: 'demo' } };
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
        tier, instructions, input: JSON.stringify(input), maxOutputTokens: tier === 'primary' ? 4000 : 1800,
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
    const trip = await this.analysis.loadOwnedTrip(tripId, userId);
    if (options.expectedRevision !== undefined && trip.revision !== options.expectedRevision) {
      throw new ConflictException('行程已变化，请先重新加载');
    }
    const context = await this.prepare(trip, options.pace);
    const { before, baseline, facts } = context;
    const locale = options.locale ?? 'zh-CN';
    const deterministic = this.verifyOps(context, solverCandidate(before, facts), 'solver');
    const solver = deterministic && meaningful(deterministic.proof) ? deterministic : null;

    const { value, info } = await this.suggest(context, 'primary', optimizeInstructions,
      modelContext(before, facts, baseline.pitfalls, solver?.ops ?? [], locale), payload => {
        const result = this.verifyOps(context, decodeOps(before, payload.ops), 'llm_verified');
        if (!result || !meaningful(result.proof)) return null;
        return { ...result, ...verifiedReasons(payload, result.proof, locale) };
      });
    const winner = value && (!solver || value.proof.scoreAfter >= solver.proof.scoreAfter * 0.97) ? value : solver;
    const proof = winner?.proof ?? verifyScheduleCandidate(before, before, facts, 'no_significant_change').proof;
    const candidate = winner?.candidate ?? before;
    const explanation = value && winner === value
      ? { reasons: value.reasons, explanationSource: value.explanationSource }
      : { reasons: [summary(proof, locale)], explanationSource: 'deterministic' };
    return {
      tripId, expectedRevision: before.revision, source: proof.engineSource, proof,
      before: baseline, after: winner ? evaluateSchedule(candidate, facts) : baseline,
      ops: winner?.ops ?? [], candidate, ...explanation, ...info,
      ...(value && value !== winner ? { aiDegradedReason: 'MODEL_BELOW_SOLVER' } : {}),
    };
  }
}
