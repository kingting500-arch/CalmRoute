// Execute only after approved deployment, through the image's protected entrypoint.
// One synthetic user; at most 1 interpretation + 2 generation jobs. No paid POST
// is retried, even after an uncertain transport result. No tokens, identifiers,
// prompts, model text, credentials or raw errors are printed or persisted.
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { writeFile } = require('node:fs/promises');
const requireApp = createRequire('/app/package.json');
const { PrismaClient } = requireApp('@prisma/client');
const { JwtService } = requireApp('@nestjs/jwt');

const EXPECTED_VERSION = 'v2-20261011-ai';
const EXPECTED_MODEL = 'gpt-6-luna';
const base = 'http://127.0.0.1:3000/api';
const runId = `qa-ai-experience-${randomUUID()}`;
const db = new PrismaClient();
const report = {
  passed: false, mode: 'real Nest HTTP, independent worker and live configured providers; one synthetic QA user',
  boundaries: ['Not real WeChat login or device validation', 'Controller separately verifies current symlink and container scope', 'Five continuous successes were verified locally; this run does not spend five live generations', 'No automatic retry of any uncertain paid request'],
  maximumPaidJobs: { interpretation: 1, generation: 2, total: 3 },
  requestedJobs: { interpretation: 0, generation: 0 }, checks: [], stages: [], metrics: {},
  cleanup: { ownUserCreated: false, ownUserRemoved: false, ownActiveJobsCancelled: 0 },
};
let user, token, stage = 'configuration', uncertainPaidResponse = false;
const active = new Set(['queued', 'running']);

class LiveQaError extends Error {
  constructor(code, details = {}) { super(code); this.code = code; this.details = details; }
}
function ensure(value, code) { if (!value) throw new LiveQaError(code); }
const safeCode = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : 'WITHHELD';
const mark = name => report.checks.push(name);

async function request(path, method = 'GET', data, expected = 200, paidKind) {
  if (paidKind) {
    ensure(report.requestedJobs[paidKind] < report.maximumPaidJobs[paidKind], 'PAID_JOB_BOUNDARY');
    report.requestedJobs[paidKind]++;
  }
  let response;
  try {
    response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }), signal: AbortSignal.timeout(15000),
    });
  } catch {
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_TRANSPORT_UNCERTAIN', { requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
  if (response.status !== expected) {
    // A failed response can arrive after enqueueing. Record uncertainty and
    // inspect only this invocation's jobs during cleanup; never replay the POST.
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_STATUS', { status: response.status, expected, requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
  try { return await response.json(); }
  catch {
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_PAYLOAD_INVALID', { requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
}

async function finished(id, kind) {
  const started = Date.now(), until = started + (kind === 'interpret' ? 60000 : 90000);
  let last;
  while (Date.now() < until) {
    const job = await request(`/planning/jobs/${id}`);
    last = job;
    if (!active.has(job.status)) {
      report.stages.push({ step: stage, kind, status: safeCode(job.status), workerStage: safeCode(job.stage), errorCode: job.errorCode ? safeCode(job.errorCode) : null, seconds: Number(((Date.now() - started) / 1000).toFixed(2)) });
      if (job.status !== 'succeeded') throw new LiveQaError('JOB_NOT_SUCCEEDED', { kind, status: safeCode(job.status), workerStage: safeCode(job.stage), jobErrorCode: job.errorCode ? safeCode(job.errorCode) : null });
      ensure(job.session, 'TERMINAL_SESSION_MISSING');
      return job.session;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new LiveQaError('JOB_WAIT_BOUNDARY', { kind, workerStage: safeCode(last?.stage), status: safeCode(last?.status) });
}

function draftChecks(session) {
  const draft = session.draft;
  ensure(draft && draft.planningMethod === 'llm', 'DRAFT_NOT_LLM');
  ensure(draft.model === EXPECTED_MODEL, 'DRAFT_MODEL_MISMATCH');
  ensure(draft.days === 1 && draft.destination === '杭州', 'DRAFT_PROFILE_MISMATCH');
  ensure(typeof draft.rationale === 'string' && draft.rationale.trim().length > 0, 'RATIONALE_MISSING');
  ensure(Array.isArray(draft.preferenceSummary) && draft.preferenceSummary.length >= 4, 'PREFERENCE_SUMMARY_MISSING');
  ensure(draft.preferenceSummary.some(value => value.includes('西湖')), 'AVOIDANCE_SUMMARY_MISSING');
  const verified = draft.items.filter(item => item.place);
  ensure(verified.length > 0, 'VERIFIED_PLACES_MISSING');
  ensure(verified.every(item => item.place.source === 'tencent_map' && item.place.city === '杭州' && Number.isFinite(item.place.latitude) && Number.isFinite(item.place.longitude)), 'PLACE_PROVENANCE_INVALID');
  ensure(verified.every(item => !item.place.title.includes('西湖')), 'AVOIDED_PLACE_SELECTED');
  ensure(verified.every(item => typeof item.reason === 'string' && item.reason.trim()), 'PLACE_REASON_MISSING');
  ensure(draft.sources.includes('CPA 规划助手'), 'MODEL_SOURCE_MISSING');
  return { quality: safeCode(draft.quality), items: draft.items.length, verifiedPlaces: verified.length, placeReasons: verified.filter(item => item.reason.trim()).length, preferenceSummaryItems: draft.preferenceSummary.length, rationaleCharacters: draft.rationale.length };
}

async function generate(session, suffix) {
  const started = Date.now();
  const queued = await request(`/planning/sessions/${session.id}/generate`, 'POST', { expectedVersion: session.version, idempotencyKey: `${runId}-${suffix}` }, 201, 'generation');
  ensure(queued.inputVersion === session.version, 'GENERATION_INPUT_VERSION_MISMATCH');
  ensure(queued.quota?.mode === 'testing' && queued.quota.dailyLimit === null && queued.quota.remaining === null, 'REAL_GENERATION_QUOTA_MISMATCH');
  const completed = await finished(queued.id, 'generate');
  const metrics = draftChecks(completed);
  metrics.seconds = Number(((Date.now() - started) / 1000).toFixed(2));
  metrics.inputVersion = queued.inputVersion;
  return { session: completed, metrics };
}

async function cleanup() {
  if (!user) return;
  // Identity proof precedes every cleanup mutation. Only the user created by
  // this invocation is eligible; unknown transport responses are not replayed.
  const found = await db.user.findUnique({ where: { id: user.id }, select: { openId: true } });
  if (!found) { report.cleanup.ownUserRemoved = true; return; }
  ensure(found.openId === runId, 'CLEANUP_OWNERSHIP_MISMATCH');
  const ownJobs = await db.planningJob.findMany({ where: { userId: user.id }, select: { id: true, kind: true, status: true, stage: true, errorCode: true, attempts: true, model: true, usage: true } });
  report.jobs = ownJobs.map(job => ({ kind: safeCode(job.kind), status: safeCode(job.status), workerStage: safeCode(job.stage), errorCode: job.errorCode ? safeCode(job.errorCode) : null, attempts: job.attempts, modelMatchesExpected: job.model === EXPECTED_MODEL, usage: { inputTokens: Number.isFinite(job.usage?.inputTokens) ? job.usage.inputTokens : null, outputTokens: Number.isFinite(job.usage?.outputTokens) ? job.usage.outputTokens : null } }));
  const cancelled = await db.planningJob.updateMany({ where: { userId: user.id, status: { in: [...active] } }, data: { status: 'cancelled', stage: 'qa_cleanup', fence: { increment: 1 } } });
  report.cleanup.ownActiveJobsCancelled = cancelled.count;
  // Cancellation fences the independent worker before deleting its own QA rows.
  // Provider requests already sent can remain uncertain; they are never retried.
  ensure(await db.planningJob.count({ where: { userId: user.id, status: { in: [...active] } } }) === 0, 'CLEANUP_ACTIVE_JOB_REMAINS');
  const removed = await db.user.deleteMany({ where: { id: user.id, openId: runId } });
  ensure(removed.count === 1, 'CLEANUP_OWN_USER_NOT_REMOVED');
  report.cleanup.ownUserRemoved = true;
}

(async () => {
  try {
    ensure(process.env.APP_VERSION === EXPECTED_VERSION, 'RUNNING_RELEASE_VERSION_MISMATCH');
    ensure(process.env.CPA_MODEL === EXPECTED_MODEL, 'CONFIGURED_MODEL_MISMATCH');
    ensure(process.env.PLANNING_QUOTA_MODE === 'testing' && process.env.PLANNING_PROVIDER_DAILY_LIMIT === '0', 'CONFIGURED_TEST_MODE_MISMATCH');
    ensure(process.env.PLANNING_MAX_ACTIVE_PER_USER === '2' && process.env.PLANNING_MAX_ACTIVE_GLOBAL === '20', 'CONFIGURED_CONCURRENCY_MISMATCH');
    ensure(process.env.JWT_SECRET && process.env.DATABASE_URL, 'PROTECTED_ENTRYPOINT_REQUIRED');
    report.configuration = { appVersion: EXPECTED_VERSION, model: EXPECTED_MODEL, quotaMode: 'testing', dailyProviderBudget: 0, userActiveLimit: 2, globalActiveLimit: 20 };
    await request('/health/ready'); mark('running API release configuration and database ready');

    stage = 'synthetic_user';
    user = await db.user.create({ data: { openId: runId, nickname: 'AI 发布验收（临时）' } });
    report.cleanup.ownUserCreated = true;
    token = new JwtService({ secret: process.env.JWT_SECRET }).sign({ sub: user.id, openId: runId }, { expiresIn: '10m' });
    const home = await request('/planning/home');
    ensure(home.quota?.mode === 'testing' && home.quota.dailyLimit === null && home.quota.remaining === null, 'REAL_HOME_QUOTA_MISMATCH');
    mark('protected synthetic identity and actual unlimited test quota');

    stage = 'interpretation';
    let session = await request('/planning/sessions', 'POST', { prompt: '杭州1天，和朋友一起想好好吃一顿，不早起，不去西湖', idempotencyKey: `${runId}-create` }, 201, 'interpretation');
    ensure(session.job?.kind === 'interpret' && session.job.inputVersion === session.version, 'INTERPRETATION_INPUT_VERSION_MISMATCH');
    const interpretedVersion = session.job.inputVersion;
    session = await finished(session.job.id, 'interpret');
    ensure(session.version === interpretedVersion + 1, 'INTERPRETATION_PROFILE_NOT_SAVED');
    ensure(session.profile.destination === '杭州' && session.profile.days === 1 && session.profile.mood === 'food' && session.profile.companions === 'friends' && session.profile.lateStart === true, 'INTERPRETED_PROFILE_MISMATCH');
    ensure(session.profile.avoidPlaces?.includes('西湖'), 'INTERPRETED_AVOIDANCE_MISSING');
    mark('one real interpretation saved the current profile and named avoidance');

    stage = 'necessary_answers';
    const answers = { destination: '杭州', duration: '1', dates: 'undecided', mood: 'food', constraints: '[]' };
    for (let index = 0; session.question && index < 6; index++) {
      ensure(Object.hasOwn(answers, session.question.id), 'UNEXPECTED_INTERVIEW_QUESTION');
      session = await request(`/planning/sessions/${session.id}/answers`, 'PATCH', { expectedVersion: session.version, questionId: session.question.id, value: answers[session.question.id] });
    }
    ensure(session.ready === true, 'INTERVIEW_NOT_READY');
    mark('necessary questions complete without another model job');

    stage = 'first_generation';
    const first = await generate(session, 'generate-first'); session = first.session;
    ensure(session.draft.preferenceSummary.some(value => value.includes('朋友')), 'FRIENDS_SUMMARY_MISSING');
    ensure(session.draft.preferenceSummary.some(value => value.includes('10 点')), 'LATE_START_SUMMARY_MISSING');
    ensure(session.draft.preferenceSummary.some(value => value.includes('味道')), 'FOOD_SUMMARY_MISSING');
    report.metrics.firstPlan = first.metrics;
    mark('real GPT-6 Luna plan exposes reasons, preferences and verified non-avoided places');

    stage = 'feedback_and_preference';
    session = await request(`/planning/sessions/${session.id}/feedback`, 'POST', { draftVersion: session.draftVersion, fit: 'no', reason: 'too_busy' }, 201);
    ensure(session.feedback?.fit === 'no' && session.feedback.reason === 'too_busy', 'FEEDBACK_NOT_SAVED');
    const firstDraftVersion = session.draftVersion;
    const beforeLocalAnswers = await db.planningJob.count({ where: { userId: user.id } });
    session = await request(`/planning/sessions/${session.id}/answers`, 'PATCH', { expectedVersion: session.version, questionId: 'lateStart', value: 'false' });
    ensure(session.profile.lateStart === false && session.draft === null, 'PREFERENCE_CHANGE_NOT_APPLIED');
    ensure(await db.planningJob.count({ where: { userId: user.id } }) === beforeLocalAnswers, 'STRUCTURED_ANSWER_TRIGGERED_EXTRA_MODEL');
    mark('draft feedback persists; structured preference updates without another interpretation');

    stage = 'second_generation';
    const second = await generate(session, 'generate-second'); session = second.session;
    ensure(session.draftVersion > firstDraftVersion, 'REGENERATION_DRAFT_VERSION_NOT_ADVANCED');
    ensure(session.draft.preferenceSummary.some(value => value.includes('9 点')) && !session.draft.preferenceSummary.some(value => value.includes('10 点')), 'REGENERATION_PREFERENCE_NOT_REFLECTED');
    report.metrics.secondPlan = second.metrics;
    mark('one bounded regeneration reflects the changed preference and preserves avoidance');

    stage = 'adopt_and_read';
    const startDate = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10);
    const adopted = await request(`/planning/sessions/${session.id}/adopt`, 'POST', { draftVersion: session.draftVersion, startDate }, 201);
    ensure(adopted.tripId, 'ADOPTION_TRIP_MISSING');
    const detail = await request(`/trips/${adopted.tripId}`);
    ensure(detail.trip?.destination === '杭州' && detail.trip.nodes.length === session.draft.items.length, 'SAVED_TRIP_NODE_COUNT_MISMATCH');
    const metadata = detail.trip.metadata;
    ensure(metadata?.planningSource === 'planner-v2' && metadata.planningQuality === session.draft.quality && metadata.travelerProfile === 'friends', 'SAVED_TRIP_METADATA_MISMATCH');
    ensure(metadata.planningSources?.includes('CPA 规划助手'), 'SAVED_MODEL_SOURCE_MISSING');
    const placedItems = session.draft.items.filter(item => item.place);
    ensure(placedItems.every(item => detail.trip.nodes.some(node => node.title === item.title && node.notes === item.reason && node.metadata?.source === 'tencent_map' && node.metadata.placeId === item.place.id)), 'SAVED_PLACE_REASON_OR_PROVENANCE_MISMATCH');
    report.metrics.savedNodes = detail.trip.nodes.length;
    report.metrics.savedVerifiedPlaces = placedItems.length;
    mark('adopted trip retains reasons, source metadata and complete nodes on real HTTP read');

    stage = 'readonly_and_boundaries';
    const countBeforeRead = await db.planningJob.count({ where: { userId: user.id } });
    await request('/planning/home'); await request(`/planning/sessions/${session.id}`); await request(`/trips/${adopted.tripId}`);
    ensure(await db.planningJob.count({ where: { userId: user.id } }) === countBeforeRead, 'READ_CREATED_MODEL_JOB');
    const records = await db.planningJob.findMany({ where: { userId: user.id }, select: { kind: true, status: true, attempts: true, model: true } });
    ensure(records.filter(job => job.kind === 'interpret').length === 1 && records.filter(job => job.kind === 'generate').length === 2, 'LIVE_JOB_COUNT_BOUNDARY');
    ensure(records.every(job => job.status === 'succeeded' && job.attempts === 1 && job.model === EXPECTED_MODEL), 'LIVE_JOB_MODEL_OR_ATTEMPT_MISMATCH');
    mark('read-only does not generate; exactly one interpretation and two generation attempts');
    report.passed = true; stage = 'complete';
  } catch (error) {
    report.failure = { stage, code: error instanceof LiveQaError ? error.code : 'RAW_ERROR_WITHHELD', ...(error instanceof LiveQaError ? error.details : {}) };
    process.exitCode = 1;
  } finally {
    report.uncertainPaidResponse = uncertainPaidResponse;
    try { await cleanup(); }
    catch (error) { report.cleanup.failed = true; report.cleanup.errorCode = error instanceof LiveQaError ? error.code : 'RAW_ERROR_WITHHELD'; report.passed = false; process.exitCode = 1; }
    try { await db.$disconnect(); }
    catch { report.cleanup.disconnectFailed = true; report.passed = false; process.exitCode = 1; }
    // The optional artifact is restricted to this container's writable tmpfs.
    const output = process.env.AI_EXPERIENCE_REPORT_FILE;
    if (output) {
      try {
        ensure(/^\/tmp\/[A-Za-z0-9_.-]+\.json$/.test(output), 'REPORT_PATH_OUTSIDE_TMPFS');
        await writeFile(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      } catch { report.artifactWriteFailed = true; report.passed = false; process.exitCode = 1; }
    }
    console.log(JSON.stringify(report));
  }
})();
