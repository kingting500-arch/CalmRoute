import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { CalmProof, NodeType, TripSnapshot } from '@huaixu/shared';
import { AnalysisService, TripWithNodes } from '../src/analysis/analysis.service';
import { ProviderCacheService } from '../src/insights/provider-cache.service';
import { QWeatherProvider } from '../src/insights/providers/qweather.provider';
import { TencentMapProvider } from '../src/insights/providers/tencent-map.provider';
import { AdjustmentService } from '../src/planning/adjustment.service';
import { CandidateService } from '../src/planning/candidate.service';
import { ImportService } from '../src/planning/import.service';
import { OptimizerFacts } from '../src/planning/optimizer-facts';
import { OptimizerService, OptimizeOptions, ScheduleContext } from '../src/planning/optimizer.service';
import { PlanningBudget } from '../src/planning/quota-policy';
import { dayKey, groupDays, isLocked, isStop } from '../src/planning/schedule-utils';
import { jsonObject } from '../src/prisma/mappers';
import { PrismaService } from '../src/prisma/prisma.service';
import { audit } from './audit';
import { withEvalDatabase } from './database';
import { adjustments, GoldenScenario, goldenSet, pastes } from './golden-set';
import { checkDraft, configuration, ObservedAdapter } from './inputs';
import { checkMap } from './map-check';
import { renderReport, Row, Run, totals, validCalls } from './report';

// Serial runner. Capture precisely the facts used by the production verifier,
// including time-dependent forecasts and partially missing route matrices.
class ObservedOptimizer extends OptimizerService {
  context?: ScheduleContext;
  override async prepare(trip: TripWithNodes, pace?: OptimizeOptions['pace']) {
    const context = await super.prepare(trip, pace);
    this.context = structuredClone(context);
    return context;
  }
}

function verify(row: Row, ctx: ScheduleContext, after: TripSnapshot, proof: CalmProof, reasons: string[],
  weatherRequested: boolean, scenario?: GoldenScenario) {
  const { before, facts, baseline } = ctx;
  row.audit = audit(before, after, facts, proof, reasons);
  row.pitfalls = [...new Set(baseline.pitfalls.map(p => p.category))];
  const days = [...groupDays(before.nodes.filter(isStop), before.timeZone).values()];
  const pairs = days.reduce((n, day) => n + day.length * (day.length - 1), 0);
  const edges = Object.values(facts.travelMinutes ?? {}).reduce((n, tos) => n + Object.keys(tos).length, 0);
  const mixed = before.metadata?.preferredTransport === 'mixed';
  row.routes = mixed ? '估算' : edges + '/' + pairs;
  if (mixed) {
    if (edges || facts.routes?.filter(r => r.source === 'haversine').length !== pairs || proof.routingCoverageRatio) {
      row.issues.push('MIXED_COVERAGE');
    }
  } else if (!pairs || edges !== pairs || baseline.routingCoverageRatio !== 1 || proof.routingCoverageRatio !== 1) {
    row.issues.push('MAP_INCOMPLETE');
  }
  row.weather = facts.coverage?.weather?.status ?? 'not_requested';
  if (weatherRequested && !['complete', 'cached'].includes(row.weather)) row.issues.push('WEATHER_INCOMPLETE');
  if (scenario?.weather) {
    const adverse = !!facts.weather?.some(d => d.adverse);
    if (facts.weather?.length) row.weather += adverse ? ' / 不利' : ' / 正常';
    if (adverse !== row.pitfalls.includes('weather_exposure')) row.issues.push('WEATHER_MISMATCH');
  }
  if (scenario?.expected.some(category => !row.pitfalls!.includes(category))) row.issues.push('BASELINE_MISMATCH');
  if (scenario?.comparePace) {
    row.gaps = [...groupDays(after.nodes.filter(isStop), after.timeZone).values()].map(day =>
      (Date.parse(day[1].startTime) - Date.parse(day[0].endTime)) / 60_000);
  }
  if (row.audit.regressed || row.audit.numericDiscrepancies) row.issues.push('AUDIT_FAILED');
}

export async function execute(db: PrismaService, run: Run, progress?: (id: string, status: string) => void) {
  const { config, weatherRequested } = run.setup;
  const cache = new ProviderCacheService(db);
  const map = new TencentMapProvider(config, cache);
  const weather = new QWeatherProvider(config, cache);
  const cpa = new ObservedAdapter(config, db);
  const budget = new PlanningBudget(db, config);
  const analysis = new AnalysisService(db);
  const optimizer = new ObservedOptimizer(analysis, new OptimizerFacts(map, weather), cpa, budget);
  const adjust = new AdjustmentService(db, new CandidateService(config, cache), map, optimizer);
  const importer = new ImportService(db, cpa, budget, map, analysis);
  const scenarios = goldenSet(run.date);
  const userId = 'eval';
  await db.user.create({ data: { id: userId } });
  run.probe = await checkMap(map, db);

  const seen = new Set<string>();
  async function measure(kind: Row['kind'], id: string, title: string, work: (row: Row) => Promise<void>) {
    const row: Row = { kind, id, title, issues: [], calls: [] };
    run.rows.push(row);
    optimizer.context = undefined;
    cpa.invalidPayload = false;
    cpa.rawImport = undefined;
    try { await work(row); }
    catch { row.issues.push('CASE_FAILED'); }
    // Read back the adapter's real persisted records. A circuit-open rejection,
    // local rule fallback or missing metrics must never count as a live success.
    row.calls = await db.aiCall.findMany({ where: { id: { notIn: [...seen] } }, orderBy: { createdAt: 'asc' } });
    for (const call of row.calls) seen.add(call.id);
    if (!validCalls(row)) row.issues.push('AI_UNVERIFIED');
    if (cpa.invalidPayload) row.issues.push('INVALID_PAYLOAD');
    progress?.(id, row.issues.join(' ') || 'verified');
    return row;
  }

  async function optimize(row: Row, id: string, scenario?: GoldenScenario, pace = scenario?.pace) {
    const result = await optimizer.preview(await analysis.loadOwnedTrip(id, userId), { pace, locale: 'zh-CN' });
    row.source = result.source;
    row.reason = result.aiDegradedReason;
    const ctx = optimizer.context!;
    verify(row, ctx, result.candidate, result.proof, result.reasons, weatherRequested, scenario);
    if (scenario?.calm) {
      row.calmEdit = result.source !== 'no_significant_change' || result.ops.length > 0
        || !isDeepStrictEqual(ctx.before, result.candidate);
      if (row.calmEdit || row.pitfalls?.length) row.issues.push('CALM_FAILED');
    }
  }

  for (const s of scenarios) {
    const { nodes, metadata, ...trip } = s.trip;
    await db.trip.create({ data: { ...trip, metadata: metadata as Prisma.InputJsonObject,
      nodes: { createMany: { data: nodes.map(({ tripId: _, metadata: meta, ...node }) =>
        ({ ...node, metadata: meta as Prisma.InputJsonObject })) } } } });
    const title = trip.destination + ' · ' + s.name;
    const row = await measure('golden', s.id, title + (s.comparePace ? ' / relaxed' : ''), r => optimize(r, s.id, s));
    if (s.comparePace) {
      const balanced = await measure('pace', s.id + 'B', title + ' / balanced', r => optimize(r, s.id, s, 'balanced'));
      if (!row.gaps || !balanced.gaps || !row.gaps.some((gap, i) => gap > balanced.gaps![i])
        || row.gaps.some((gap, i) => gap < balanced.gaps![i])) balanced.issues.push('PACE_NOT_DISTINCT');
    }
  }

  const calm = scenarios.find(s => s.calm)!.trip;
  for (const { locale, text } of adjustments) {
    await measure('adjustment', locale, '调整 · ' + text, async row => {
      const result = await adjust.propose(calm.id, userId, calm.revision, 'text', 'adjust-' + locale,
        run.date, undefined, text, locale);
      row.source = result.source;
      row.reason = result.aiDegradedReason;
      if (result.source !== 'llm_verified') row.issues.push('ADJUSTMENT_FALLBACK');
      const ctx = optimizer.context!;
      const { before } = ctx;
      const nodes = before.nodes.map(node => {
        const next = result.changes.find(c => c.nodeId === node.id)?.after;
        return next ? { ...node, ...next, type: next.type as NodeType, metadata: jsonObject(next.metadata) } : node;
      });
      verify(row, ctx, { ...before, nodes }, result.proof!, result.reasons ?? [], weatherRequested);
      const flexible = before.nodes.filter(n => !isLocked(n));
      const correct = locale === 'en'
        ? result.changes.length === flexible.length && flexible.every(n => result.changes.some(c => c.nodeId === n.id
          && Date.parse(c.after.startTime) - Date.parse(n.startTime) === 3600_000
          && Date.parse(c.after.endTime) - Date.parse(n.endTime) === 3600_000))
        : result.changes.length === 1 && result.changes[0].nodeId === flexible[flexible.length - 1].id
          && result.changes[0].after.type === NodeType.FREE_TIME;
      if (!correct) row.issues.push('INTENT_MISMATCH');
    });
  }

  for (const paste of pastes) {
    await measure('paste', paste.id, paste.destination + ' · 粘贴再优化', async row => {
      const draft = await importer.extractDraft(userId, { text: paste.text, locale: 'zh-CN' });
      row.draft = checkDraft(paste, draft, cpa.rawImport);
      if (!row.draft.ok) row.issues.push('IMPORT_UNVERIFIED');
      const { trip } = await importer.commit(userId, {
        draftId: draft.draftId, startDate: run.date, destination: paste.destination, rows: draft.rows,
      });
      await optimize(row, trip.id);
      if (!row.audit?.improved) row.issues.push('PASTE_NOT_IMPROVED');
    });
  }
}

async function main() {
  const run: Run = { date: dayKey(new Date().toISOString(), 'Asia/Shanghai'), setup: configuration(), rows: [] };
  try { await withEvalDatabase(db => execute(db, run, console.log)); }
  catch { run.failed = true; }
  await writeFile(join(__dirname, 'report.md'), renderReport(run), 'utf8');
  const { passed, improved } = totals(run);
  console.log('T8', passed ? 'PASS' : 'FAIL', improved + '/12', 'eval/report.md');
  if (!passed) process.exitCode = 1;
}

if (require.main === module) void main().catch(() => {
  console.error('T8 initialization or report write failed');
  process.exitCode = 1;
});
