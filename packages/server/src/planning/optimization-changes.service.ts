import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TripChange } from '@prisma/client';
import {
  ApplyOptimizationRequest, OptimizationChangeResponse, OptimizeOp, ScheduleConflictError,
  TripNode, TripOptimization, TripSnapshot,
} from '@huaixu/shared';
import { AnalysisService } from '../analysis/analysis.service';
import { PrismaService } from '../prisma/prisma.service';
import { OptimizerService } from './optimizer.service';
import { OptimizationStore, optimizationView } from './optimization.store';
import { json } from './planning.service';
import { summary } from './optimizer-model';

function selection(ops: OptimizeOp[], indices?: number[]) {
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

  private async recheck(record: TripOptimization, userId: string, request: ApplyOptimizationRequest) {
    if (!record.proof || record.status !== 'pending' || record.expectedRevision !== request.expectedRevision) {
      throw new ConflictException('优化方案未就绪、已使用或版本已过期');
    }
    const ops = selection(record.appliedOps, request.selectedOpIndices);
    if (!ops.length || record.engineSource === 'no_significant_change') throw new ConflictException('没有可应用的优化');
    const trip = await this.analysis.loadOwnedTrip(record.tripId, userId);
    if (trip.revision !== request.expectedRevision) throw new ConflictException('行程已变化，请重新优化');
    // Refresh external facts before opening the write transaction. Replay the
    // original order even if checkboxes were selected in a different order.
    const context = await this.optimizer.prepare(trip, record.pace);
    const source = record.engineSource === 'llm_verified' ? 'llm_verified' : 'solver';
    try {
      const result = this.optimizer.verifyOps(context, ops, source);
      if (result && (result.proof.scoreDelta > 0 || result.proof.commuteMinutesSaved > 0
        || result.proof.blockedCountBefore > 0)) return { ...result, comfortScore: trip.comfortScore };
    } catch (error) {
      if (!(error instanceof ScheduleConflictError)) throw error;
    }
    throw new ConflictException('所选操作未通过行程核验，请重新选择');
  }

  async apply(tripId: string, id: string, userId: string, request: ApplyOptimizationRequest): Promise<OptimizationChangeResponse> {
    const record = await this.store.get(tripId, id, userId);
    const { candidate, ops, proof, comfortScore } = await this.recheck(record, userId, request);
    const reasons = ops.length === record.appliedOps.length && isDeepStrictEqual(proof, record.proof)
      ? record.verifiedReasons : [summary(proof, record.locale)];
    const sourceRevision = request.expectedRevision;
    const revision = sourceRevision + 1;
    return this.db.$transaction(async tx => {
      await writeSnapshot(tx, userId, sourceRevision, record.beforeSnapshot, candidate, proof.scoreAfter);
      const change = await tx.tripChange.create({ data: {
        tripId, sourceRevision, resultRevision: revision, idempotencyKey: journalKey(id),
        before: json(record.beforeSnapshot), changes: json({ optimizationId: id, ops, comfortScore }),
      } });
      const saved = await tx.tripOptimization.update({
        where: { id, tripId, userId, status: 'pending' },
        data: { status: 'applied', acceptedAt: new Date(), appliedOps: json(ops), proof: json(proof),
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
