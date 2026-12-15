import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TripOptimization as Row } from '@prisma/client';
import { CalmProof, CalmProofSchema, OptimizeRequest, OptStreamEvent, ScheduleFacts, TripOptimization, TripSnapshot } from '@huaixu/shared';
import { catchError, concat, exhaustMap, from, map, mergeMap, of, takeWhile, timer } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import type { OptimizerService } from './optimizer.service';
import { json } from './planning.service';
import { optimizationDiff } from './optimization-diff';
import { itineraryRoutes } from './optimizer-facts';
import { parseOptimizePreference } from './preference-policy';

type Preview = Awaited<ReturnType<OptimizerService['preview']>>;
type Stage = OptStreamEvent['stage'];
export type ReportStage = (stage: Stage, skipped?: boolean) => Promise<void>;
const event = (stage: Stage, skipped = false): OptStreamEvent =>
  ({ stage, at: new Date().toISOString(), ...(skipped ? { skipped } : {}) });
const terminal = ({ stage }: OptStreamEvent) => stage === 'done' || stage === 'error';

function events(row: Pick<Row, 'progress' | 'updatedAt'>) {
  const history = row.progress as unknown as OptStreamEvent[];
  // A process restart must not leave EventSource connections waiting forever.
  if (!history.some(terminal) && Date.now() - row.updatedAt.getTime() > 120_000) return [...history, event('error')];
  return history;
}

// Persist the input matrix alongside the pending proof. Checkbox previews must
// not re-bill providers, update provider caches, or depend on process affinity.
function proofData(row: Row) {
  if (!row.proof) return { proof: null, verificationFacts: undefined };
  const { verificationFacts, preference, ...proof } = row.proof as unknown as CalmProof & {
    verificationFacts?: ScheduleFacts; preference?: string;
  };
  return { proof: CalmProofSchema.parse(proof), verificationFacts, preference };
}

export function optimizationView(row: Row): TripOptimization {
  const beforeSnapshot = row.beforeSnapshot as unknown as TripSnapshot;
  const afterSnapshot = row.afterSnapshot as unknown as TripSnapshot | null;
  const { proof, verificationFacts } = proofData(row);
  const routes = verificationFacts?.routes?.length && afterSnapshot
    ? itineraryRoutes(verificationFacts.routes, beforeSnapshot, afterSnapshot) : [];
  const locale = row.locale as TripOptimization['locale'];
  const changes = afterSnapshot ? optimizationDiff(beforeSnapshot, afterSnapshot, locale).changes : [];
  return {
    id: row.id, tripId: row.tripId, idempotencyKey: row.idempotencyKey,
    pace: row.pace as TripOptimization['pace'], locale, changes,
    status: row.status as TripOptimization['status'], expectedRevision: beforeSnapshot.revision,
    beforeSnapshot, afterSnapshot,
    ...(routes.length ? { facts: { routes } } : {}),
    engineSource: proof?.engineSource ?? null, proof, progress: events(row),
    appliedOps: row.appliedOps as unknown as TripOptimization['appliedOps'],
    reasons: row.reasons as string[], verifiedReasons: row.verifiedReasons as string[],
    acceptedAt: row.acceptedAt?.toISOString() ?? null, undoneAt: row.undoneAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class OptimizationStore {
  constructor(private readonly db: PrismaService) {}

  async forPreview(tripId: string, id: string, userId: string) {
    const row = await this.db.tripOptimization.findFirst({ where: { id, tripId, userId } });
    if (!row) throw new NotFoundException('找不到这份优化方案');
    const { verificationFacts, preference } = proofData(row);
    return { record: optimizationView(row), facts: verificationFacts, preference };
  }

  async get(tripId: string, id: string, userId: string) {
    return (await this.forPreview(tripId, id, userId)).record;
  }

  // Keep the short event log in Postgres: an EventSource reconnect can land on
  // another API instance. Poll only the progress column while a job is active.
  async stream(tripId: string, id: string, userId: string, lastId?: string) {
    const where = { id, tripId, userId };
    const read = () => this.db.tripOptimization.findFirst({ where, select: { progress: true, updatedAt: true } });
    const first = await read();
    if (!first) throw new NotFoundException('找不到这份优化方案');
    let sent = /^\d+$/.test(lastId ?? '') ? Math.min(Number(lastId), events(first).length) : 0;
    return concat(of(first), timer(250, 250).pipe(exhaustMap(read))).pipe(
      map(row => row ? events(row) : null),
      catchError(() => of(null)),
      takeWhile(history => history !== null && !history.some(terminal), true),
      mergeMap(history => from(history?.slice(sent) ?? [event('error')])),
      map(data => ({ id: String(++sent), data })),
    );
  }

  async run(userId: string, before: TripSnapshot, options: OptimizeRequest, preview: (report: ReportStage) => Promise<Preview>,
    client: Prisma.TransactionClient = this.db) {
    const tripId = before.tripId;
    const idempotencyKey = options.idempotencyKey ?? randomUUID();
    const pref = parseOptimizePreference(options.preference);
    const requested = pref.relaxedBias && options.pace !== 'compact' ? 'relaxed' : options.pace ?? before.metadata?.pace;
    const pace = requested === 'packed' || requested === 'compact' ? 'compact' : requested === 'relaxed' ? 'relaxed' : 'balanced';
    const locale = options.locale ?? 'zh-CN';
    const history = [event('reading')];
    let row: Row;
    try {
      // Claim before routing or billing. Concurrent duplicate requests reuse the winner.
      row = await client.tripOptimization.create({ data: {
        tripId, userId, idempotencyKey, pace, locale, beforeSnapshot: json(before),
        engineSource: 'pending', afterSnapshot: Prisma.JsonNull, proof: Prisma.JsonNull,
        appliedOps: [], reasons: [], verifiedReasons: [], progress: json(history),
      } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      const existing = await client.tripOptimization.findFirst({ where: { tripId, userId, idempotencyKey } });
      if (!existing || existing.pace !== pace || existing.locale !== locale
        || optimizationView(existing).expectedRevision !== before.revision) throw new ConflictException('此请求已用于另一份优化方案');
      return optimizationView(existing);
    }

    const where = { id: row.id };
    const report: ReportStage = async (stage, skipped) => {
      history.push(event(stage, skipped));
      await client.tripOptimization.update({ where, data: { progress: json(history) }, select: { id: true } });
    };
    const compute = async () => {
      try {
        const { facts, ...result } = await preview(report);
        const routes = facts.routes ?? [];
        const verificationFacts = {
          ...facts,
          routes: [
            ...routes.filter(route => route.source !== 'tencent_map'),
            ...itineraryRoutes(routes.filter(route => route.source === 'tencent_map'), before, result.candidate),
          ],
        };
        const saved = await client.tripOptimization.update({ where, data: {
          afterSnapshot: json(result.candidate), engineSource: result.source,
          proof: json({ ...result.proof, verificationFacts, ...(pref.raw ? { preference: pref.raw } : {}) }),
          appliedOps: json(result.ops), reasons: result.reasons, verifiedReasons: result.reasons,
          progress: json([...history, event('done')]),
        } });
        return { ...result, ...optimizationView(saved) };
      } catch (error) {
        await report('error').catch(() => undefined);
        throw error;
      }
    };
    if (!options.stream) return compute();
    // The detached task owns its failure event. Do not tie its lifetime to the POST connection.
    void compute().catch(() => undefined);
    return optimizationView(row);
  }
}
