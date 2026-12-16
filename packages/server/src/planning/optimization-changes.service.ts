import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TripChange } from '@prisma/client';
import {
  applyOptimizeOps, ApplyOptimizationRequest, OptimizationChangeResponse, OptimizationPreview,
  PreviewOptimizationRequest, ScheduleConflictError, ScheduleFacts, TripNode, TripOptimization, TripSnapshot,
} from '@huaixu/shared';
import { AnalysisService } from '../analysis/analysis.service';
import { PrismaService } from '../prisma/prisma.service';
import { meaningful, OptimizerService } from './optimizer.service';
import { itineraryRoutes } from './optimizer-facts';
import { optimizationDiff } from './optimization-diff';
import { describeConflicts } from './optimization-conflicts';
import { OptimizationStore, optimizationView } from './optimization.store';
import { json } from './planning.service';
import { summary } from './optimizer-model';
import { buildPreferenceReason } from './preference-policy';

function selection(record: TripOptimization, { changeIds, selectedOpIndices: indices }: ApplyOptimizationRequest) {
  const ops = record.appliedOps;
  if (changeIds !== undefined) {
    if (indices !== undefined) throw new BadRequestException('请只使用一种勾选方式');
    const selected = new Set(changeIds);
    const diff = optimizationDiff(record.beforeSnapshot, record.afterSnapshot!, record.locale);
    const subset = diff.ops.filter((_, index) => selected.has(diff.changes[index].id));
    if (selected.size !== changeIds.length || subset.length !== selected.size) throw new BadRequestException('无效或重复的变更');
    return subset;
  }
  if (indices === undefined) return ops;
  const selected = new Set(indices);
  if (!selected.size || selected.size !== indices.length
    || indices.some(i => !Number.isInteger(i) || i < 0 || i >= ops.length)) {
    throw new BadRequestException('请勾选有效且不重复的操作');
  }
  return ops.filter((_, index) => selected.has(index));
}

function nodeData(node: TripNode) {
  return {
    type: node.type, title: node.title, location: node.location, latitude: node.latitude ?? null,
    longitude: node.longitude ?? null, startTime: new Date(node.startTime), endTime: new Date(node.endTime),
    sortOrder: node.sortOrder, notes: node.notes, metadata: json(node.metadata),
  };
}

// A backup operation removes an active row, and rerouting may remove a transit
// slot. Keep the exact IDs and timestamps in the journal so undo can restore both.
async function writeSnapshot(tx: Prisma.TransactionClient, userId: string, revision: number,
  from: TripSnapshot, to: TripSnapshot, comfortScore: number | null, restoring = false) {
  const tripId = from.tripId;
  const claimed = await tx.trip.updateMany({
    where: { id: tripId, userId, revision },
    data: { revision: { increment: 1 }, metadata: json(to.metadata ?? {}), comfortScore },
  });
  if (claimed.count !== 1) throw new ConflictException('行程已变化，请刷新后重试');

  const old = new Map(from.nodes.map(node => [node.id, node]));
  for (const node of to.nodes) {
    const previous = old.get(node.id);
    old.delete(node.id);
    if (isDeepStrictEqual(previous, node)) continue;
    const updatedAt = restoring ? new Date(node.updatedAt) : new Date();
    const data = { ...nodeData(node), updatedAt };
    if (!restoring) node.updatedAt = updatedAt.toISOString();
    if (previous) {
      await tx.tripNode.update({ where: { id: node.id, tripId }, data });
    } else {
      await tx.tripNode.create({ data: { ...data, tripId, id: node.id, createdAt: new Date(node.createdAt) } });
    }
  }
  if (old.size) await tx.tripNode.deleteMany({ where: { tripId, id: { in: [...old.keys()] } } });
}

const journalKey = (id: string) => 'optimization:' + id;

// Both undo URLs use the same journal and the revision originally claimed by apply.
export async function undoOptimizationChange(tx: Prisma.TransactionClient, change: TripChange, userId: string,
  expectedRevision?: number): Promise<OptimizationChangeResponse> {
  const { tripId, resultRevision } = change;
  const journal = change.changes as { optimizationId?: string; comfortScore: number | null } | null;
  const id = journal?.optimizationId;
  if (!id || change.idempotencyKey !== journalKey(id)) throw new NotFoundException('找不到可撤销的优化');
  const row = await tx.tripOptimization.findFirst({ where: { id, tripId, userId } });
  if (!row) throw new NotFoundException('找不到这份优化方案');
  if (row.status !== 'applied' || !row.afterSnapshot || !resultRevision || change.undoneAt
    || (expectedRevision !== undefined && expectedRevision !== resultRevision)) {
    throw new ConflictException('此版本无法撤销');
  }
  const before = change.before as unknown as TripSnapshot;
  const after = row.afterSnapshot as unknown as TripSnapshot;
  await writeSnapshot(tx, userId, resultRevision, after, before, journal.comfortScore, true);
  const undoneAt = new Date();
  await tx.tripChange.update({ where: { id: change.id }, data: { undoneAt } });
  const saved = await tx.tripOptimization.update({
    where: { id, tripId, userId, status: 'applied' }, data: { status: 'undone', undoneAt },
  });
  return { optimization: optimizationView(saved), changeId: change.id, revision: resultRevision + 1 };
}

@Injectable()
export class OptimizationChanges {
  constructor(private readonly db: PrismaService, private readonly analysis: AnalysisService,
    private readonly optimizer: OptimizerService, private readonly store: OptimizationStore) {}

  private async recheck(record: TripOptimization, userId: string, request: ApplyOptimizationRequest,
    preference?: string, preview?: { facts?: ScheduleFacts }) {
    if (!record.proof || !record.afterSnapshot || record.status !== 'pending' || record.expectedRevision !== request.expectedRevision) {
      throw new ConflictException('优化方案未就绪、已使用或版本已过期');
    }
    const ops = selection(record, request);
    const trip = await this.analysis.loadOwnedTrip(record.tripId, userId, true);
    if (trip.revision !== request.expectedRevision) throw new ConflictException('行程已变化，请重新优化');
    if (preview && !preview.facts && trip.origin !== 'demo') throw new ConflictException('旧方案缺少核验数据，请重新优化');
    // Preview reuses the exact proposal matrix. Only apply refreshes external
    // facts, and does so before acquiring the revision-fenced write transaction.
    const context = await this.optimizer.prepare(trip, record.pace, preview?.facts, preference);
    const source = record.engineSource === 'llm_verified' ? 'llm_verified' : 'solver';
    const locale = request.locale ?? record.locale;
    const ids = ops.flatMap(op => 'nodeId' in op ? [op.nodeId] : []);
    let candidate: TripSnapshot;
    try {
      candidate = applyOptimizeOps(context.before, ops, context.facts);
    } catch (error) {
      if (!(error instanceof ScheduleConflictError)) throw error;
      const blockers = describeConflicts(context.before, [error], locale, ids);
      throw new ConflictException({ message: blockers[0], blockers, valid: false });
    }
    const result = this.optimizer.inspect(context, candidate, source);
    const { proof, hardViolations, issues } = result;
    const valid = result.valid && ops.length > 0 && meaningful(proof, context, candidate) && record.engineSource !== 'no_significant_change';
    const conflicts = hardViolations.map(({ category: code, nodeIds, date }) => ({ code, nodeIds, date }))
      .sort((a, b) => Number(b.code === 'attraction_closed') - Number(a.code === 'attraction_closed'));
    const blockers = valid ? [] : describeConflicts(context.before, conflicts.length ? conflicts
      : issues.length ? issues : [{ code: 'unchanged', nodeIds: [] }], locale, ids);
    const preferenceReason = valid && preference
      ? buildPreferenceReason(context.before, candidate, context.pref, preview ? locale : record.locale, context.facts) : undefined;
    return { candidate, ops, proof, valid, blockers, comfortScore: trip.comfortScore, facts: context.facts, preferenceReason };
  }

  async preview(tripId: string, id: string, userId: string, request: PreviewOptimizationRequest): Promise<OptimizationPreview> {
    const { record, facts, preference } = await this.store.forPreview(tripId, id, userId);
    const { proof, valid, blockers, preferenceReason } = await this.recheck(record, userId, {
      ...request, expectedRevision: record.expectedRevision,
    }, preference, { facts });
    return { proof, valid, blockers, ...(preferenceReason ? { verifiedReasons: [preferenceReason] } : {}) };
  }

  async apply(tripId: string, id: string, userId: string, request: ApplyOptimizationRequest): Promise<OptimizationChangeResponse> {
    const { record, preference } = await this.store.forPreview(tripId, id, userId);
    const { candidate, ops, proof, comfortScore, valid, blockers, facts, preferenceReason } =
      await this.recheck(record, userId, request, preference);
    if (!valid) throw new ConflictException({ message: blockers[0], valid, blockers, proof });
    const same = ops.length === record.appliedOps.length && isDeepStrictEqual(proof, record.proof);
    const details = same ? record.verifiedReasons.slice(preference ? 1 : 0) : [summary(proof, record.locale)];
    const reasons = preferenceReason ? [preferenceReason, ...details] : details;
    const sourceRevision = request.expectedRevision;
    const routes = itineraryRoutes(facts.routes ?? [], record.beforeSnapshot, candidate);
    const revision = sourceRevision + 1;
    return this.db.$transaction(async tx => {
      await writeSnapshot(tx, userId, sourceRevision, record.beforeSnapshot, candidate, proof.scoreAfter);
      const change = await tx.tripChange.create({ data: {
        tripId, sourceRevision, resultRevision: revision, idempotencyKey: journalKey(id),
        before: json(record.beforeSnapshot), changes: json({ optimizationId: id, ops, comfortScore }),
      } });
      const saved = await tx.tripOptimization.update({
        where: { id, tripId, userId, status: 'pending' },
        data: { status: 'applied', acceptedAt: new Date(), appliedOps: json(ops),
          proof: json(routes.length ? { ...proof, verificationFacts: { routes } } : proof),
          afterSnapshot: json(candidate), verifiedReasons: reasons, reasons },
      });
      return { optimization: optimizationView(saved), changeId: change.id, revision };
    });
  }

  async undo(tripId: string, id: string, userId: string, expectedRevision?: number): Promise<OptimizationChangeResponse> {
    return this.db.$transaction(async tx => {
      const change = await tx.tripChange.findUnique({ where: { tripId_idempotencyKey: { tripId, idempotencyKey: journalKey(id) } } });
      if (!change) throw new NotFoundException('找不到可撤销的优化');
      return undoOptimizationChange(tx, change, userId, expectedRevision);
    });
  }
}
