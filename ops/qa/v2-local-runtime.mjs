// Isolated local PostgreSQL + real business services; external providers are explicit QA fixtures.
// Never points at production, never logs or imports user credentials.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'packages/server/package.json'));
const embedded = createRequire(require.resolve('embedded-postgres'));
const binaries = await import(pathToFileURL(embedded.resolve('@embedded-postgres/windows-x64')));
const databaseDir = await mkdtemp(join(tmpdir(), 'huaixu-v2-qa-'));
const port = 15432;
const env = { ...process.env, DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/postgres?schema=public`, LC_MESSAGES: 'C' };
const run = (bin, args, cwd = root) => new Promise((resolveRun, reject) => {
  const process = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; process.stdout.on('data', chunk => { output += chunk; }); process.stderr.on('data', chunk => { output += chunk; });
  process.on('error', reject); process.on('exit', code => code === 0 ? resolveRun(output) : reject(new Error(`${bin} failed (${code}): ${output.slice(-2000)}`)));
});
await run(binaries.initdb, ['-D', databaseDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C']);
await run(binaries.pg_ctl, ['-D', databaseDir, '-l', join(databaseDir, 'server.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
const { PrismaClient } = require('@prisma/client');
const db = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
let server;
let interval;
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true; clearInterval(interval); server?.close();
  await db.$disconnect(); await run(binaries.pg_ctl, ['-D', databaseDir, '-m', 'fast', '-w', 'stop']);
  console.log('QA runtime stopped; isolated fixture database retained at', databaseDir);
}
process.on('SIGINT', () => { void stop().finally(() => process.exit()); });
process.on('SIGTERM', () => { void stop().finally(() => process.exit()); });

try {
  const prismaCli = require.resolve('prisma/build/index.js');
  await run(process.execPath, [prismaCli, 'migrate', 'deploy'], join(root, 'packages/server'));
  const secondMigration = await run(process.execPath, [prismaCli, 'migrate', 'deploy'], join(root, 'packages/server'));
  assert.match(secondMigration, /No pending migrations/);
  const from = path => require(join(root, 'packages/server/dist', path));
  const { AnalysisService } = from('analysis/analysis.service.js');
  const { TripService } = from('trip/trip.service.js');
  const { ShareService } = from('share/share.service.js');
  const { PlanningService } = from('planning/planning.service.js');
  const { PlanningWorker } = from('planning/planning.worker.js');
  const { AdjustmentService } = from('planning/adjustment.service.js');
  const { NodeService } = from('node/node.service.js');
  const { InsightsService } = from('insights/insights.service.js');
  const analysis = new AnalysisService(db), trips = new TripService(db, analysis), share = new ShareService(db, analysis), nodes = new NodeService(db, analysis);
  let providerCalls = 0;
  const candidates = ['西湖', '中国茶叶博物馆', '杭州植物园', '浙江省博物馆', '河坊街', '京杭大运河'].map((title, i) => ({ id: `qa-place-${i}`, title, address: `杭州 QA 地点 ${i + 1}`, city: '杭州', latitude: 30.24 + i * .01, longitude: 120.14 + i * .01, category: '景点', source: 'tencent_map', checkedAt: new Date().toISOString() }));
  const cpa = { configured: true, model: 'qa-fixture-not-live-cpa', interpret: async profile => ({ profile, usage: { inputTokens: 1, outputTokens: 1 } }), plan: async profile => { providerCalls++; return { selection: { days: Array.from({ length: profile.days }, (_, index) => ({ candidateIds: candidates.slice(index * 2, index * 2 + 2).map(p => p.id) })), rationale: 'QA 夹具：一份有休息的安排' }, usage: { inputTokens: 1, outputTokens: 1 } }; } };
  const planning = new PlanningService(db, trips, cpa);
  const places = { search: async () => { providerCalls++; return candidates; } };
  const maps = { getRoutes: async pairs => { providerCalls++; return { facts: pairs.map(p => ({ fromNodeId: p.fromNodeId, toNodeId: p.toNodeId, durationMinutes: 20, distanceMeters: 1000 })) }; } };
  const weather = { getForecast: async () => { providerCalls++; return { facts: [] }; } };
  const adjustments = new AdjustmentService(db, places, maps), insights = new InsightsService(db, analysis, maps, weather);
  const worker = new PlanningWorker(db, { get: () => 'false' }, places, cpa, maps, weather);
  const owner = await db.user.create({ data: { openId: 'v2-local-qa-owner', nickname: '旅行者' } });
  const stranger = await db.user.create({ data: { openId: 'v2-local-qa-other' } });
  const sameCreate = { prompt: '杭州两天，想轻松一点', idempotencyKey: 'qa-create-same' };
  const [created, replay] = await Promise.all([planning.create(owner.id, sameCreate), planning.create(owner.id, sameCreate)]);
  assert.equal(created.id, replay.id);
  assert.equal(await db.planningJob.count({ where: { sessionId: created.id, kind: 'interpret' } }), 1);
  await worker.tick();
  let session = await planning.get(created.id, owner.id);
  session = await planning.answer(session.id, owner.id, { questionId: 'dates', value: '2026-10-01', expectedVersion: session.version });
  session = await planning.answer(session.id, owner.id, { questionId: 'constraints', value: '[]', expectedVersion: session.version });
  const generated = await planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-generate-same' });
  assert.equal((await planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-generate-same' })).id, generated.id);
  await worker.tick();
  session = await planning.get(session.id, owner.id);
  assert.equal(session.job.status, 'succeeded'); assert.ok(session.draft.items.length > 5);
  session = await planning.feedback(session.id, owner.id, { draftVersion: session.draftVersion, fit: 'no', reason: 'too_busy' });
  assert.equal(session.feedback.reason, 'too_busy');
  const adopted = await Promise.all([planning.adopt(session.id, owner.id, { draftVersion: session.draftVersion }), planning.adopt(session.id, owner.id, { draftVersion: session.draftVersion })]);
  assert.equal(adopted[0].tripId, adopted[1].tripId);
  const tripId = adopted[0].tripId;
  const initial = await db.trip.findUniqueOrThrow({ where: { id: tripId }, include: { nodes: { orderBy: { startTime: 'asc' } } } });
  const preview = await adjustments.propose(tripId, owner.id, initial.revision, 'later', 'qa-adjust-1', '2026-10-01');
  assert.equal((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).revision, initial.revision);
  await adjustments.apply(tripId, preview.id, owner.id, preview.expectedRevision);
  await adjustments.undo(tripId, preview.id, owner.id);
  assert.equal((await db.tripNode.findUniqueOrThrow({ where: { id: initial.nodes[0].id } })).startTime.toISOString(), initial.nodes[0].startTime.toISOString());
  const revision = (await db.trip.findUniqueOrThrow({ where: { id: tripId } })).revision;
  const stale = await adjustments.propose(tripId, owner.id, revision, 'later', 'qa-adjust-stale', '2026-10-01');
  await nodes.update(initial.nodes[0].id, owner.id, { metadata: { locked: true }, notes: 'private fixture note' });
  await assert.rejects(adjustments.apply(tripId, stale.id, owner.id, revision), error => error.getStatus?.() === 409);
  await assert.rejects(planning.get(session.id, stranger.id), error => error.getStatus?.() === 404);
  const contract = await trips.ensureShareToken(tripId, owner.id);
  const publicTrip = await share.findByToken(contract.shareToken);
  assert.ok(!JSON.stringify(publicTrip).includes('private fixture note'));
  const beforeReads = providerCalls;
  await planning.home(owner.id); await planning.get(session.id, owner.id); await share.findByToken(contract.shareToken);
  assert.equal(providerCalls, beforeReads);
  const report = { mode: 'isolated PostgreSQL 15; provider fixtures, not live paid generation', migrations: 'deploy twice, second no-op', checks: ['parallel creation deduplicated', 'single interpretation job', 'generation idempotency', 'worker to draft', 'feedback persists on the draft version', 'parallel adoption deduplicated', 'preview nonmutating', 'apply and undo', 'stale revision 409', 'owner isolation', 'public share strips private fields', 'reads trigger zero providers'], passed: true };
  const output = join(root, 'docs/design/qa/v2'); await mkdir(output, { recursive: true }); await writeFile(join(output, 'local-postgresql-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  interval = setInterval(() => worker.tick().catch(error => console.error('QA worker:', error.message)), 500);
  server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1:3339');
      let body = ''; for await (const chunk of req) body += chunk;
      const input = body ? JSON.parse(body) : {};
      const path = url.pathname.replace(/^\/api/, ''); let result; let m;
      if (path === '/qa/context') result = { tripId, shareToken: contract.shareToken, userId: owner.id, sessionId: session.id };
      else if (path === '/qa/stop' && req.method === 'POST') { res.end('{"stopped":true}'); setTimeout(() => { void stop().finally(() => process.exit()); }, 50); return; }
      else if (path === '/planning/home') result = await planning.home(owner.id);
      else if (path === '/planning/sessions' && req.method === 'POST') result = await planning.create(owner.id, input);
      else if ((m = path.match(/^\/planning\/sessions\/([^/]+)(?:\/(answers|generate|adopt|feedback))?$/))) result = m[2] === 'answers' ? await planning.answer(m[1], owner.id, input) : m[2] === 'generate' ? await planning.generate(m[1], owner.id, input) : m[2] === 'adopt' ? await planning.adopt(m[1], owner.id, input) : m[2] === 'feedback' ? await planning.feedback(m[1], owner.id, input) : await planning.get(m[1], owner.id);
      else if ((m = path.match(/^\/planning\/jobs\/([^/]+)(?:\/(cancel))?$/))) result = m[2] ? await planning.cancel(m[1], owner.id) : await planning.getJob(m[1], owner.id);
      else if ((m = path.match(/^\/share\/([^/]+)$/))) result = await share.findByToken(m[1]);
      else if ((m = path.match(/^\/trips\/([^/]+)\/share$/))) result = await trips.ensureShareToken(m[1], owner.id);
      else if ((m = path.match(/^\/trips\/([^/]+)\/adjustments$/))) result = await adjustments.propose(m[1], owner.id, input.expectedRevision, input.action, input.idempotencyKey, input.selectedDate, input.nodeId, input.text);
      else if ((m = path.match(/^\/trips\/([^/]+)\/adjustments\/([^/]+)\/apply$/))) result = await adjustments.apply(m[1], m[2], owner.id, input.expectedRevision);
      else if ((m = path.match(/^\/trips\/([^/]+)\/changes\/([^/]+)\/undo$/))) result = await adjustments.undo(m[1], m[2], owner.id);
      else if ((m = path.match(/^\/trips\/([^/]+)$/))) result = await trips.findOne(m[1], owner.id);
      else if ((m = path.match(/^\/trips\/([^/]+)\/insights$/))) result = await insights.getInsights(m[1], owner.id);
      else { res.statusCode = 404; result = { message: 'QA route not provided' }; }
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
    } catch (error) { res.statusCode = error.getStatus?.() || 500; res.end(JSON.stringify({ message: error.message })); }
  }).listen(3339, '127.0.0.1', () => console.log('QA API ready on loopback 3339; no production connections'));
} catch (error) { console.error(error); await stop(); process.exitCode = 1; }
