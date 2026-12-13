// One-shot isolated PostgreSQL integration. All external facts/model replies are
// explicit fixtures; outbound fetch is prohibited. No API or background worker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const output = resolve(process.argv[2] || './tmp/ai-experience-20261011-postgresql-validation.json');
const port = 15433;
const require = createRequire(join(root, 'packages/server/package.json'));
const embedded = createRequire(require.resolve('embedded-postgres'));
const binaries = await import(pathToFileURL(embedded.resolve('@embedded-postgres/windows-x64')));
const report = {
  generatedAt: new Date().toISOString(), passed: false,
  mode: 'isolated PostgreSQL 15; real Prisma/PlanningService/PlanningWorker/CandidateService/scheduler; explicit provider fixtures',
  boundaries: ['No production database or provider connection', 'No live or paid GPT generation; fixture model replies validate wiring only', 'No HTTP API or persistent worker', 'No WeChat device or deployed-environment validation', 'Existing deleted-session ledger limitation is outside this fixture run'],
  port, checks: [], fixtureCalls: { interpretation: 0, generation: 0, candidateCache: 0, routes: 0, weather: 0 },
};
let databaseDir, db, worker, started = false;
const previousFetch = globalThis.fetch;
const previousTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP };
let childEnv;
const run = (bin, args, cwd = root) => new Promise((resolveRun, reject) => {
  const child = spawn(bin, args, { cwd, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', chunk => { text += chunk; });
  child.stderr.on('data', chunk => { text += chunk; });
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolveRun(text) : reject(new Error(`${bin} failed (${code}): ${text.slice(-2000)}`)));
});
const check = (name, details = {}) => report.checks.push({ name, passed: true, ...details });

try {
  // Bind-check the new loopback port before initializing a database; fail safely
  // instead of stopping, reusing or changing any existing QA instance.
  await new Promise((resolveFree, reject) => {
    const probe = createServer();
    probe.once('error', error => reject(new Error(`QA port ${port} is unavailable: ${error.code}`)));
    probe.listen(port, '127.0.0.1', () => probe.close(error => error ? reject(error) : resolveFree()));
  });
  check('new loopback PostgreSQL port was free');
  databaseDir = await mkdtemp(join(tmpdir(), 'huaixu-ai-20261011-'));
  report.databaseDir = databaseDir;
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres?schema=public`;
  childEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, USERPROFILE: process.env.USERPROFILE, TEMP: databaseDir, TMP: databaseDir, DATABASE_URL: url, LC_MESSAGES: 'C' };
  await run(binaries.initdb, ['-D', databaseDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C']);
  await run(binaries.pg_ctl, ['-D', databaseDir, '-l', join(databaseDir, 'server.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  started = true;
  const prismaCli = require.resolve('prisma/build/index.js');
  await run(process.execPath, [prismaCli, 'migrate', 'deploy'], join(root, 'packages/server'));
  assert.match(await run(process.execPath, [prismaCli, 'migrate', 'deploy'], join(root, 'packages/server')), /No pending migrations/);
  check('real migrations deployed; second deploy was a no-op');

  // These are process-local changes. The real worker writes its heartbeat into
  // this isolated temp directory and cannot overwrite an older runtime's file.
  process.env.TEMP = databaseDir; process.env.TMP = databaseDir;
  globalThis.fetch = async () => { throw new Error('EXTERNAL_NETWORK_PROHIBITED_IN_QA'); };
  const from = file => require(join(root, 'packages/server/dist', file));
  const { PrismaClient } = require('@prisma/client');
  const { ConfigService } = require('@nestjs/config');
  const { AnalysisService } = from('analysis/analysis.service.js');
  const { TripService } = from('trip/trip.service.js');
  const { PlanningService } = from('planning/planning.service.js');
  const { PlanningWorker } = from('planning/planning.worker.js');
  const { CandidateService } = from('planning/candidate.service.js');
  const { initialProfile, mergeInterpretation } = from('planning/interview-policy.js');
  const { parseSelection } = from('planning/cpa.adapter.js');
  db = new PrismaClient({ datasources: { db: { url } } });
  report.compiledSourceHashes = {};
  for (const file of ['planning/planning.service.js', 'planning/planning.worker.js', 'planning/quota-policy.js', 'planning/interview-policy.js', 'planning/candidate.service.js', 'planning/scheduler.js']) {
    report.compiledSourceHashes[file] = createHash('sha256').update(await readFile(join(root, 'packages/server/dist', file))).digest('hex');
  }
  const testConfig = new ConfigService({ PLANNING_QUOTA_MODE: 'testing', PLANNING_PROVIDER_DAILY_LIMIT: '0', PLANNING_WORKER: 'false', TENCENT_MAP_KEY: 'QA_FIXTURE_NOT_A_REAL_KEY' });
  const standardConfig = new ConfigService({ PLANNING_QUOTA_MODE: 'standard', PLANNING_PROVIDER_DAILY_LIMIT: '0' });
  const names = [
    ['西湖', '自然'], ['浙江省博物馆', '人文'], ['中国茶叶博物馆', '人文'],
    ['河坊街', '美食'], ['吴山夜市', '美食'], ['杭州植物园', '自然'], ['灵隐寺', '人文'], ['京杭大运河', '自然'],
  ];
  const pool = names.map(([title, category], index) => ({ id: `qa-place-${index}`, title, category, address: `杭州 QA 夹具地址 ${index + 1}`, city: '杭州', latitude: 30.24 + index * .001, longitude: 120.14 + index * .001, source: 'tencent_map', checkedAt: new Date().toISOString() }));
  let candidateFailure = false, modelFailure = false;
  const cache = {
    key: (_provider, _type, value) => JSON.stringify(value),
    get: async () => { report.fixtureCalls.candidateCache++; if (candidateFailure) throw new Error('QA_CANDIDATE_FAILURE'); return pool; },
    put: async () => { throw new Error('QA_CACHE_WRITE_UNEXPECTED'); },
  };
  const actualCandidates = new CandidateService(testConfig, cache);
  const candidates = { search: async (...args) => { if (candidateFailure) throw new Error('QA_CANDIDATE_FAILURE'); return actualCandidates.search(...args); } };
  const cpa = {
    configured: true, model: 'qa-fixture-gpt-6-luna-not-live',
    interpret: async profile => {
      report.fixtureCalls.interpretation++;
      const parsed = initialProfile(profile.notes);
      const fields = {};
      for (const [field, property] of [['destination', 'destination'], ['duration', 'days'], ['mood', 'mood'], ['companions', 'companions'], ['transport', 'transport'], ['lateStart', 'lateStart']]) {
        if (parsed.origins?.[field]?.quote) fields[field] = { value: parsed[property], quote: profile.notes };
      }
      if (parsed.avoidPlaces?.length) fields.avoidPlaces = { value: parsed.avoidPlaces, quote: profile.notes };
      return { profile: mergeInterpretation(profile, JSON.stringify({ fields })), usage: { inputTokens: 101, outputTokens: 41 } };
    },
    plan: async (profile, eligible) => {
      report.fixtureCalls.generation++;
      if (modelFailure) throw new Error('QA_MODEL_FAILURE');
      const category = profile.mood === 'food' ? '美食' : profile.mood === 'culture' ? '人文' : '自然';
      const ordered = [...eligible].sort((a, b) => Number(b.category === category) - Number(a.category === category));
      const days = Array.from({ length: profile.days }, (_, index) => {
        const chosen = ordered.slice(index * 2, index * 2 + 2);
        return { candidateIds: chosen.map(place => place.id), rationale: `QA 第 ${index + 1} 天：围绕${category}留出休息。`, reasons: Object.fromEntries(chosen.map(place => [place.id, `QA 夹具理由：${place.title}对应本次${category}想法，配合${profile.companions}同行节奏。`])) };
      });
      const rationale = `QA 夹具：根据${category}偏好、${profile.companions}同行、${profile.lateStart ? '晚出发' : '早出发'}做选择${profile.avoidPlaces?.length ? `，点名排除${profile.avoidPlaces.join('、')}` : ''}。`;
      return { selection: parseSelection(JSON.stringify({ days, rationale }), eligible, profile.days, profile), usage: { inputTokens: 201, outputTokens: 81 }, model: cpa.model };
    },
  };
  const map = { getRoutes: async pairs => { report.fixtureCalls.routes++; return { facts: pairs.map(pair => ({ fromNodeId: pair.fromNodeId, toNodeId: pair.toNodeId, durationMinutes: 15, distanceMeters: 500 })) }; } };
  const weather = { getForecast: async () => { report.fixtureCalls.weather++; return { facts: [] }; } };
  const trips = new TripService(db, new AnalysisService(db));
  const planning = new PlanningService(db, trips, cpa, testConfig);
  const standard = new PlanningService(db, trips, cpa, standardConfig);
  worker = new PlanningWorker(db, testConfig, candidates, cpa, map, weather);
  const owner = await db.user.create({ data: { openId: 'ai-20261011-testing-fixture' } });
  const standardOwner = await db.user.create({ data: { openId: 'ai-20261011-standard-fixture' } });

  async function complete(jobId) {
    for (let step = 0; step < 10; step++) {
      const job = await db.planningJob.findUniqueOrThrow({ where: { id: jobId } });
      if (!['queued', 'running'].includes(job.status)) return job;
      await worker.tick();
    }
    throw new Error(`QA job did not finish: ${jobId}`);
  }
  async function ready(service, user, prompt, key) {
    let session = await service.create(user.id, { prompt, idempotencyKey: key });
    assert.equal(session.job.kind, 'interpret');
    assert.equal(session.job.inputVersion, session.version);
    await complete(session.job.id);
    session = await service.get(session.id, user.id);
    session = await service.answer(session.id, user.id, { expectedVersion: session.version, questionId: 'dates', value: 'undecided' });
    session = await service.answer(session.id, user.id, { expectedVersion: session.version, questionId: 'constraints', value: '[]' });
    assert.equal(session.ready, true);
    return session;
  }
  async function generate(service, user, session, key) {
    const job = await service.generate(session.id, user.id, { expectedVersion: session.version, idempotencyKey: key });
    assert.equal(job.quota.reserved, 1);
    await complete(job.id);
    return service.get(session.id, user.id);
  }

  let session = await ready(planning, owner, '杭州一天，感受人文，不早起，朋友同行', 'qa-testing-create-1');
  const continuous = [];
  for (let index = 1; index <= 5; index++) {
    session = await generate(planning, owner, session, `qa-testing-generate-${index}`);
    assert.equal(session.job.status, 'succeeded');
    assert.equal(session.quota.used, index);
    assert.equal(session.quota.dailyLimit, null); assert.equal(session.quota.remaining, null); assert.equal(session.quota.reserved, 0);
    assert.equal(session.draft.planningMethod, 'llm'); assert.equal(session.draft.model, cpa.model);
    assert.ok(session.draft.preferenceSummary.length > 0);
    assert.ok(session.draft.items.some(item => item.type === 'attraction' && item.reason.includes('QA 夹具理由')));
    continuous.push({ draftVersion: session.draftVersion, used: session.quota.used, method: session.draft.planningMethod });
  }
  check('testing permits five consecutive successful plans; model reason and preferences reach the draft', { continuous });

  const usedBeforeParallel = session.quota.used;
  const beforeGenerationCalls = report.fixtureCalls.generation;
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-parallel-generate' })));
  assert.equal(new Set(concurrent.map(job => job.id)).size, 1);
  assert.equal(await db.planningJob.count({ where: { userId: owner.id, kind: 'generate', idempotencyKey: 'qa-parallel-generate' } }), 1);
  assert.equal(concurrent[0].quota.used, usedBeforeParallel); assert.equal(concurrent[0].quota.reserved, 1);
  await complete(concurrent[0].id);
  const terminalReplay = await planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-parallel-generate' });
  assert.equal(terminalReplay.id, concurrent[0].id); assert.equal(terminalReplay.quota.used, usedBeforeParallel + 1);
  assert.equal(report.fixtureCalls.generation, beforeGenerationCalls + 1);
  session = await planning.get(session.id, owner.id);
  check('six parallel requests and a terminal replay create one job and one model attempt', { parallelRequests: 6, userQuotaIncrease: 1, fixtureModelAttempts: 1 });

  const initialInterpretations = await db.planningJob.count({ where: { userId: owner.id, kind: 'interpret' } });
  for (let index = 1; index <= 7; index++) {
    session = await planning.answer(session.id, owner.id, { expectedVersion: session.version, questionId: 'notes', value: `杭州一天，感受人文，不早起，朋友同行，第 ${index} 次文字补充` });
    const inputVersion = session.version;
    assert.equal(session.job.inputVersion, inputVersion);
    assert.equal(session.job.status, 'queued');
    await complete(session.job.id);
    session = await planning.get(session.id, owner.id);
    assert.equal(session.job.status, 'succeeded'); assert.equal(session.version, inputVersion + 1);
    assert.equal(session.quota.used, usedBeforeParallel + 1);
  }
  const interpretationCount = await db.planningJob.count({ where: { userId: owner.id, kind: 'interpret' } });
  assert.equal(interpretationCount, initialInterpretations + 7); assert.ok(interpretationCount > 6);
  check('more than six interpretations and more than two in one session remain available without spending plan quota', { interpretations: interpretationCount, generationQuotaUsed: session.quota.used });

  session = await planning.answer(session.id, owner.id, { expectedVersion: session.version, questionId: 'mood', value: 'culture' });
  session = await planning.answer(session.id, owner.id, { expectedVersion: session.version, questionId: 'notes', value: '改成杭州一天，改成美食为主，朋友同行，不早起，不去西湖' });
  assert.equal(session.profile.mood, 'food');
  assert.deepEqual(session.profile.avoidPlaces, ['西湖']);
  await assert.rejects(planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-before-understanding' }), error => error.getStatus?.() === 409);
  const correctedInputVersion = session.job.inputVersion;
  await complete(session.job.id);
  session = await planning.get(session.id, owner.id);
  assert.equal(session.profile.mood, 'food'); assert.equal(session.version, correctedInputVersion + 1);
  session = await planning.answer(session.id, owner.id, { expectedVersion: session.version, questionId: 'constraints', value: '[]' });
  session = await generate(planning, owner, session, 'qa-corrected-food-plan');
  assert.equal(session.job.status, 'succeeded'); assert.equal(session.draft.planningMethod, 'llm');
  assert.ok(session.draft.items.some(item => item.title === '河坊街'));
  assert.ok(!session.draft.items.some(item => item.title.includes('西湖')));
  assert.ok(session.draft.preferenceSummary.some(value => value.includes('西湖')));
  assert.ok(session.draft.rationale.includes('美食'));
  const filtered = await actualCandidates.search(session.profile, AbortSignal.timeout(1000));
  assert.ok(!filtered.some(place => place.title.includes('西湖')));
  const filteredAgain = await actualCandidates.search(session.profile, AbortSignal.timeout(1000));
  assert.ok(!filteredAgain.some(place => place.title.includes('西湖')), 'avoidance must survive another cached candidate response');
  check('correcting explicit culture to food re-interprets, blocks premature generation, changes selected places and excludes the named avoidance', { inputVersion: correctedInputVersion, profileMood: session.profile.mood, avoidPlaces: session.profile.avoidPlaces, selectedPlaces: session.draft.items.filter(item => item.place).map(item => item.title), preferenceSummary: session.draft.preferenceSummary });

  const beforeFailureUsed = session.quota.used;
  candidateFailure = true;
  session = await generate(planning, owner, session, 'qa-candidate-failure');
  candidateFailure = false;
  assert.equal(session.job.status, 'failed'); assert.equal(session.quota.used, beforeFailureUsed); assert.equal(session.quota.reserved, 0);
  const failedState = { status: session.job.status, used: session.quota.used, reserved: session.quota.reserved };
  modelFailure = true;
  session = await generate(planning, owner, session, 'qa-model-degraded');
  modelFailure = false;
  assert.equal(session.job.status, 'degraded'); assert.equal(session.draft.planningMethod, 'fallback');
  assert.equal(session.quota.used, beforeFailureUsed); assert.equal(session.quota.reserved, 0);
  assert.ok(session.draft.notices.some(value => value.includes('不是完整的 AI')));
  const degradedState = { status: session.job.status, method: session.draft.planningMethod, used: session.quota.used, reserved: session.quota.reserved };
  const cancelled = await planning.generate(session.id, owner.id, { expectedVersion: session.version, idempotencyKey: 'qa-cancel-before-model' });
  const beforeCancelledCalls = report.fixtureCalls.generation;
  const cancellation = await planning.cancel(cancelled.id, owner.id);
  assert.equal(cancellation.status, 'cancelled'); assert.equal(cancellation.quota.reserved, 0); assert.equal(cancellation.quota.used, beforeFailureUsed);
  await worker.tick(); assert.equal(report.fixtureCalls.generation, beforeCancelledCalls);
  check('failed/degraded/cancelled jobs release the reservation and do not consume successful-plan quota', { failedState, degradedState, cancelled: cancellation.status });

  let standardSession = await ready(standard, standardOwner, '杭州一天，感受人文，不早起，朋友同行', 'qa-standard-create-1');
  for (let index = 1; index <= 3; index++) {
    standardSession = await generate(standard, standardOwner, standardSession, `qa-standard-plan-${index}`);
    assert.equal(standardSession.job.status, 'succeeded'); assert.equal(standardSession.quota.used, index);
    assert.equal(standardSession.quota.remaining, 3 - index);
  }
  const standardCount = await db.planningJob.count({ where: { userId: standardOwner.id, kind: 'generate' } });
  await assert.rejects(standard.generate(standardSession.id, standardOwner.id, { expectedVersion: standardSession.version, idempotencyKey: 'qa-standard-fourth' }), error => error.getStatus?.() === 429 && error.message.includes('3 份 AI'));
  assert.equal(await db.planningJob.count({ where: { userId: standardOwner.id, kind: 'generate' } }), standardCount);
  const standardReplay = await standard.generate(standardSession.id, standardOwner.id, { expectedVersion: standardSession.version, idempotencyKey: 'qa-standard-plan-3' });
  assert.equal(standardReplay.quota.used, 3); assert.equal(standardReplay.quota.remaining, 0);
  check('standard mode still permits three successes, rejects a fourth and replays a completed request at the limit', { quota: standardSession.quota });

  const readCalls = { ...report.fixtureCalls };
  const home = await planning.home(owner.id);
  await planning.get(session.id, owner.id); await planning.getJob(session.job.id, owner.id);
  assert.deepEqual(report.fixtureCalls, readCalls);
  assert.deepEqual(home.quota, session.quota);
  check('home/session/job expose actual database quota; reads make zero provider calls', { testingQuota: home.quota });
  report.databaseCounts = { sessions: await db.planningSession.count(), jobs: await db.planningJob.count(), succeededGenerate: await db.planningJob.count({ where: { kind: 'generate', status: 'succeeded' } }), interpretations: await db.planningJob.count({ where: { kind: 'interpret' } }) };
  report.passed = true;
} catch (error) {
  report.error = { name: error.name, message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  worker?.onModuleDestroy();
  try { await db?.$disconnect(); } catch (error) { report.cleanupError = error.message; process.exitCode = 1; report.passed = false; }
  try { if (started) await run(binaries.pg_ctl, ['-D', databaseDir, '-m', 'fast', '-w', 'stop']); report.databaseStopped = true; }
  catch (error) { report.cleanupError = error.message; process.exitCode = 1; report.passed = false; }
  globalThis.fetch = previousFetch;
  for (const [name, value] of Object.entries(previousTemp)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, databaseStopped: report.databaseStopped, output, ...(report.error ? { error: report.error.message } : {}) }));
}
