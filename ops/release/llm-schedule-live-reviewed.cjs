// Execute only after approved deployment through run-with-secrets.mjs in the API
// container. Real Nest HTTP + independent worker + live configured providers.
// The actual notes PATCH automatically queues interpretation: this run therefore
// permits at most 2 interpretations + 2 generations, each POST/PATCH sent once.
// Unknown outcomes are never replayed. Only this invocation's synthetic QA data
// may be removed. Evidence excludes tokens, identifiers, prompts and raw errors.
// REVIEWED QA predicate: provider restaurant categories outrank trade-name words.
// The original script and its original failure evidence remain unchanged.
// Local pure check: node llm-schedule-live-reviewed.cjs --nightlife-predicate-self-check
function nightlife(place) {
  const category = typeof place?.category === 'string' ? place.category : '';
  const title = typeof place?.title === 'string' ? place.title : '';
  // A real provider bar category is still nightlife even if the model selects
  // type=dining. Never infer nightlife solely from the model's item type.
  if (/酒吧|\b(?:bar|pub)\b/i.test(category)) return true;
  if (/餐厅|餐馆|中餐|西餐|\brestaurant\b/i.test(category)) return false;
  // Preserve the former name/category fallback only when the provider has not
  // explicitly identified this place as a restaurant.
  return /酒馆|酒吧|清吧|小酒馆/i.test(`${title} ${category}`)
    || /\b(?:bar|pub)\b/i.test(`${title} ${category}`);
}

function nightlifePredicateChecks() {
  const cases = [
    { name: 'actual_chinese_restaurant_trade_name', place: { title: '养鱼小酒馆', category: '美食:特色中餐' }, expected: false },
    { name: 'actual_provider_bar_category', place: { title: '曼哈顿·MANNHATTAN', category: '娱乐休闲:酒吧' }, expected: true },
    { name: 'dining_item_real_bar', itemType: 'dining', place: { title: '不含酒馆字样', category: '餐饮服务:酒吧' }, expected: true },
    { name: 'restaurant_named_bar', place: { title: '某某酒吧', category: '美食:中餐' }, expected: false },
    { name: 'restaurant_named_tavern', place: { title: '某某酒馆', category: '美食:特色餐厅' }, expected: false },
    { name: 'western_restaurant_named_lounge', place: { title: '某某清吧', category: '美食:西餐' }, expected: false },
    { name: 'restaurant_category_with_bar', place: { title: '某某餐厅', category: '餐饮服务:餐厅:酒吧' }, expected: true },
    { name: 'english_restaurant_name_fallback_blocked', place: { title: 'Some Pub', category: 'Western Restaurant' }, expected: false },
    { name: 'empty_category_name_fallback', place: { title: '小酒馆', category: '' }, expected: true },
    { name: 'nonspecific_category_name_fallback', place: { title: 'Some Pub', category: '娱乐休闲' }, expected: true },
    { name: 'nonspecific_dining_name_fallback', place: { title: '小酒馆', category: '餐饮服务' }, expected: true },
    { name: 'barbecue_not_english_bar', place: { title: 'Barbecue', category: '娱乐休闲' }, expected: false },
  ];
  for (const entry of cases) {
    if (nightlife(entry.place) !== entry.expected) throw new Error(`QA_NIGHTLIFE_PREDICATE_${entry.name}`);
  }
  return { passed: true, cases: cases.length, priority: 'explicit provider bar category, restaurant category exclusion, then original name fallback' };
}

// This branch exits before app dependencies, protected secrets, Prisma, HTTP or
// provider calls are initialized. It is the only local executable verification.
const predicateValidation = nightlifePredicateChecks();
if (process.argv[2] === '--nightlife-predicate-self-check') {
  console.log(JSON.stringify({ predicateValidation, noDatabaseOrProviderAccess: true }));
  process.exit(0);
}
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { writeFile } = require('node:fs/promises');
const requireApp = createRequire('/app/package.json');
const { PrismaClient } = requireApp('@prisma/client');
const { JwtService } = requireApp('@nestjs/jwt');

const EXPECTED_VERSION = 'v2-20261011-llm-schedule';
const EXPECTED_MODEL = 'gpt-6-luna';
const base = 'http://127.0.0.1:3000/api';
const runId = `qa-llm-schedule-${randomUUID()}`;
const originalIdea = '杭州1天，和朋友一起，希望晚点逛酒馆，白天轻松逛逛';
const supplement = '酒馆请改到21点以后';
const active = new Set(['queued', 'running']);
const nodeTypes = { attraction: 'ATTRACTION', dining: 'DINING', transport: 'TRANSPORT', free: 'FREE_TIME' };
const db = new PrismaClient();
const report = {
  passed: false,
  mode: 'real Nest HTTP, independent worker and live configured providers; synthetic QA user',
  boundaries: [
    'Not real WeChat login or device validation',
    'Controller separately verifies release symlink, image and API/worker scope',
    'Nightlife time thresholds are QA expectations only, never scheduling rules',
    'Map proves place identity; opening hours, reservations and routes remain unverified',
    'No automatic retry of any uncertain paid request',
    'Titles and times below belong only to this synthetic QA scenario; raw reasons are withheld',
  ],
  maximumPaidJobs: { interpretation: 2, generation: 2, total: 4 },
  predicateValidation,
  requestedJobs: { interpretation: 0, generation: 0 },
  checks: [], stages: [], metrics: {},
  cleanup: { ownUserCreated: false, ownUserRemoved: false, ownActiveJobsCancelled: 0 },
};
let user, token, stage = 'configuration', uncertainPaidResponse = false, ownUserCreationAttempted = false;

class LiveQaError extends Error {
  constructor(code, details = {}) { super(code); this.code = code; this.details = details; }
}
function ensure(value, code, details) { if (!value) throw new LiveQaError(code, details); }
const safeCode = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : 'WITHHELD';
const mark = name => report.checks.push(name);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

async function request(path, method = 'GET', data, expected = 200, paidKind) {
  if (paidKind) {
    ensure(report.requestedJobs[paidKind] < report.maximumPaidJobs[paidKind], 'PAID_JOB_BOUNDARY');
    report.requestedJobs[paidKind]++;
  }
  let response;
  try {
    response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_TRANSPORT_UNCERTAIN', { requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
  if (response.status !== expected) {
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_STATUS', { status: response.status, expected, requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
  try { return await response.json(); }
  catch {
    if (paidKind) uncertainPaidResponse = true;
    throw new LiveQaError('HTTP_PAYLOAD_INVALID', { requestMayHaveBeenAccepted: Boolean(paidKind) });
  }
}

async function finished(queued, kind) {
  ensure(queued?.kind === kind && Number.isInteger(queued.inputVersion), 'JOB_CONTRACT_INVALID');
  const started = Date.now(), until = started + (kind === 'interpret' ? 60000 : 90000);
  let last;
  while (Date.now() < until) {
    const job = await request(`/planning/jobs/${queued.id}`);
    last = job;
    ensure(job.inputVersion === queued.inputVersion && job.kind === kind, 'JOB_INPUT_VERSION_CHANGED');
    if (!active.has(job.status)) {
      report.stages.push({ step: stage, kind, status: safeCode(job.status), workerStage: safeCode(job.stage), errorCode: job.errorCode ? safeCode(job.errorCode) : null, seconds: Number(((Date.now() - started) / 1000).toFixed(2)) });
      ensure(job.status === 'succeeded', 'JOB_NOT_SUCCEEDED', { kind, status: safeCode(job.status), workerStage: safeCode(job.stage), jobErrorCode: job.errorCode ? safeCode(job.errorCode) : null });
      ensure(job.session, 'TERMINAL_SESSION_MISSING');
      ensure(job.session.version === queued.inputVersion + (kind === 'interpret' ? 1 : 0), 'TERMINAL_SESSION_VERSION_MISMATCH');
      return job.session;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new LiveQaError('JOB_WAIT_BOUNDARY', { kind, workerStage: safeCode(last?.stage), status: safeCode(last?.status) });
}

async function necessaryAnswers(session) {
  const answers = { destination: '杭州', duration: '1', dates: 'undecided', mood: 'slow', constraints: '[]' };
  const before = await db.planningJob.count({ where: { userId: user.id } });
  for (let index = 0; session.question && index < 6; index++) {
    ensure(Object.hasOwn(answers, session.question.id), 'UNEXPECTED_INTERVIEW_QUESTION');
    session = await request(`/planning/sessions/${session.id}/answers`, 'PATCH', { expectedVersion: session.version, questionId: session.question.id, value: answers[session.question.id] });
  }
  ensure(session.ready === true, 'INTERVIEW_NOT_READY');
  ensure(await db.planningJob.count({ where: { userId: user.id } }) === before, 'STRUCTURED_ANSWER_CREATED_MODEL_JOB');
  ensure(session.profile.destination === '杭州' && session.profile.days === 1 && session.profile.companions === 'friends', 'READY_PROFILE_MISMATCH');
  return session;
}

function draftChecks(session, earliestHour) {
  const draft = session.draft;
  ensure(draft?.planningMethod === 'llm', 'DRAFT_NOT_LLM');
  ensure(draft.model === EXPECTED_MODEL, 'DRAFT_MODEL_MISMATCH');
  ensure(draft.days === 1 && draft.destination === '杭州' && draft.timeZone === 'Asia/Shanghai', 'DRAFT_PROFILE_MISMATCH');
  ensure(nonempty(draft.rationale), 'RATIONALE_MISSING');
  ensure(Array.isArray(draft.preferenceSummary) && draft.preferenceSummary.length > 0 && draft.preferenceSummary.every(nonempty), 'PREFERENCE_SUMMARY_MISSING');
  ensure(Array.isArray(draft.sources) && draft.sources.includes('CPA 规划助手') && draft.sources.includes('腾讯位置服务'), 'MODEL_OR_MAP_SOURCE_MISSING');
  ensure(Array.isArray(draft.items) && draft.items.length > 0 && draft.items.length <= 40, 'DRAFT_ITEMS_INVALID');
  let previousEnd = '00:00';
  for (const item of draft.items) {
    ensure(item.dayIndex === 1 && Object.hasOwn(nodeTypes, item.type), 'DRAFT_ITEM_TYPE_OR_DAY_INVALID');
    ensure(validTime(item.start) && validTime(item.end) && item.start < item.end && item.start >= previousEnd, 'DRAFT_TIME_OR_ORDER_INVALID');
    ensure(nonempty(item.title) && nonempty(item.reason), 'DRAFT_ITEM_TITLE_OR_REASON_MISSING');
    previousEnd = item.end;
  }
  const verified = draft.items.filter(item => item.place);
  ensure(verified.length > 0, 'VERIFIED_PLACES_MISSING');
  ensure(verified.every(item => item.place.source === 'tencent_map' && item.place.city === '杭州'
    && item.title === item.place.title && nonempty(item.place.category)
    && Number.isFinite(item.place.latitude) && Math.abs(item.place.latitude) <= 90
    && Number.isFinite(item.place.longitude) && Math.abs(item.place.longitude) <= 180
    && Number.isFinite(Date.parse(item.place.checkedAt))), 'PLACE_PROVENANCE_INVALID');
  const bars = verified.filter(item => nightlife(item.place));
  ensure(bars.length > 0, 'REAL_MAP_NIGHTLIFE_MISSING');
  // These assertions evaluate LLM output. They never move or repair a schedule.
  ensure(bars.every(item => minutes(item.start) >= earliestHour * 60), 'MODEL_NIGHTLIFE_TIME_NOT_MET', { earliestExpectedHour: earliestHour, nightlifeItems: bars.length });
  return {
    quality: safeCode(draft.quality), planningMethod: 'llm', model: EXPECTED_MODEL,
    items: draft.items.length, verifiedPlaces: verified.length, nightlifeItems: bars.length,
    expectedNightlifeNotBefore: `${String(earliestHour).padStart(2, '0')}:00`,
    preferenceSummaryItems: draft.preferenceSummary.length, rationaleCharacters: draft.rationale.length,
    timeline: draft.items.map((item, index) => ({ index, dayIndex: item.dayIndex, type: safeCode(item.type), title: item.title.slice(0, 80), start: item.start, end: item.end, reasonPresent: true, verifiedMapPlace: Boolean(item.place), nightlife: Boolean(item.place && nightlife(item.place)) })),
  };
}

async function generate(session, suffix, earliestHour) {
  ensure(session.ready && !active.has(session.job?.status), 'GENERATION_BEFORE_READY');
  const queued = await request(`/planning/sessions/${session.id}/generate`, 'POST', { expectedVersion: session.version, idempotencyKey: `${runId}-${suffix}` }, 201, 'generation');
  ensure(queued.inputVersion === session.version, 'GENERATION_INPUT_VERSION_MISMATCH');
  ensure(queued.quota?.mode === 'testing' && queued.quota.dailyLimit === null && queued.quota.remaining === null, 'REAL_GENERATION_QUOTA_MISMATCH');
  const completed = await finished(queued, 'generate');
  return { session: completed, metrics: draftChecks(completed, earliestHour) };
}

function savedTripChecks(detail, draft, startDate) {
  const trip = detail.trip;
  ensure(trip?.destination === '杭州' && trip.timeZone === 'Asia/Shanghai' && trip.startDate === startDate, 'SAVED_TRIP_PROFILE_MISMATCH');
  ensure(Array.isArray(trip.nodes) && trip.nodes.length === draft.items.length, 'SAVED_TRIP_NODE_COUNT_MISMATCH');
  ensure(trip.metadata?.planningSource === 'planner-v2' && trip.metadata.planningQuality === draft.quality
    && trip.metadata.travelerProfile === 'friends' && trip.metadata.planningSources?.includes('CPA 规划助手'), 'SAVED_TRIP_METADATA_MISMATCH');
  // API timestamps serialize as UTC ISO. Compare their instants to the exact
  // draft clock times materialized with an explicit +08:00 offset, in order.
  draft.items.forEach((item, index) => {
    const node = trip.nodes[index];
    const date = new Date(Date.parse(`${startDate}T00:00:00Z`) + (item.dayIndex - 1) * 86400_000).toISOString().slice(0, 10);
    const expectedStart = new Date(`${date}T${item.start}:00+08:00`).toISOString();
    const expectedEnd = new Date(`${date}T${item.end}:00+08:00`).toISOString();
    ensure(node.sortOrder === index && node.type === nodeTypes[item.type] && node.title === item.title
      && node.startTime === expectedStart && node.endTime === expectedEnd && node.notes === item.reason,
    'SAVED_ITEM_ORDER_TIME_TYPE_OR_REASON_MISMATCH', { itemIndex: index });
    ensure(node.location === (item.place?.address || item.location || '') && node.metadata?.locked === Boolean(item.locked), 'SAVED_ITEM_LOCATION_OR_LOCK_MISMATCH', { itemIndex: index });
    if (item.place) ensure(node.metadata?.source === 'tencent_map' && node.metadata.placeId === item.place.id
      && node.metadata.checkedAt === item.place.checkedAt && node.latitude === item.place.latitude && node.longitude === item.place.longitude,
    'SAVED_PLACE_PROVENANCE_MISMATCH', { itemIndex: index });
  });
  return { nodes: trip.nodes.length, everyItemMatchesInOrder: true, reasonsMatchExactly: true, timesMatchExactly: true, dateMaterializationOffset: '+08:00', apiTimestampFormat: 'UTC ISO', verifiedPlaceMetadataMatches: true };
}

async function cleanup() {
  // A database transport error during create can still leave the unique QA row.
  // Recover only this run's own identity; never widen cleanup to another user.
  if (!user && ownUserCreationAttempted) user = await db.user.findUnique({ where: { openId: runId }, select: { id: true } });
  if (!user) return;
  const found = await db.user.findUnique({ where: { id: user.id }, select: { openId: true } });
  if (!found) { report.cleanup.ownUserRemoved = true; return; }
  ensure(found.openId === runId, 'CLEANUP_OWNERSHIP_MISMATCH');
  const ownJobs = await db.planningJob.findMany({ where: { userId: user.id }, select: { kind: true, status: true, stage: true, errorCode: true, attempts: true, model: true, usage: true } });
  report.jobs = ownJobs.map(job => ({ kind: safeCode(job.kind), status: safeCode(job.status), workerStage: safeCode(job.stage), errorCode: job.errorCode ? safeCode(job.errorCode) : null, attempts: job.attempts, modelMatchesExpected: job.model === EXPECTED_MODEL, usage: { inputTokens: Number.isFinite(job.usage?.inputTokens) ? job.usage.inputTokens : null, outputTokens: Number.isFinite(job.usage?.outputTokens) ? job.usage.outputTokens : null } }));
  const cancelled = await db.planningJob.updateMany({ where: { userId: user.id, status: { in: [...active] } }, data: { status: 'cancelled', stage: 'qa_cleanup', fence: { increment: 1 } } });
  report.cleanup.ownActiveJobsCancelled = cancelled.count;
  ensure(await db.planningJob.count({ where: { userId: user.id, status: { in: [...active] } } }) === 0, 'CLEANUP_ACTIVE_JOB_REMAINS');
  const removed = await db.user.deleteMany({ where: { id: user.id, openId: runId } });
  ensure(removed.count === 1, 'CLEANUP_OWN_USER_NOT_REMOVED');
  report.cleanup.ownUserRemoved = true;
  // Deletes cascade only from the unique user whose ownership was proved above.
  // Already-sent provider calls can remain uncertain; no POST/PATCH is replayed.
}

(async () => {
  try {
    ensure(process.env.APP_VERSION === EXPECTED_VERSION, 'RUNNING_RELEASE_VERSION_MISMATCH');
    ensure(process.env.CPA_MODEL === EXPECTED_MODEL, 'CONFIGURED_MODEL_MISMATCH');
    ensure(process.env.PLANNING_QUOTA_MODE === 'testing' && process.env.PLANNING_PROVIDER_DAILY_LIMIT === '0', 'CONFIGURED_TEST_MODE_MISMATCH');
    ensure(process.env.PLANNING_MAX_ACTIVE_PER_USER === '2' && process.env.PLANNING_MAX_ACTIVE_GLOBAL === '20', 'CONFIGURED_CONCURRENCY_MISMATCH');
    ensure(process.env.JWT_SECRET && process.env.DATABASE_URL, 'PROTECTED_ENTRYPOINT_REQUIRED');
    report.configuration = { appVersion: EXPECTED_VERSION, model: EXPECTED_MODEL, quotaMode: 'testing', dailyProviderBudget: 0, userActiveLimit: 2, globalActiveLimit: 20 };
    await request('/health/ready'); mark('running release configuration and database ready');

    stage = 'synthetic_user';
    ownUserCreationAttempted = true;
    user = await db.user.create({ data: { openId: runId, nickname: '模型日程验收（临时）' } });
    report.cleanup.ownUserCreated = true;
    token = new JwtService({ secret: process.env.JWT_SECRET }).sign({ sub: user.id, openId: runId }, { expiresIn: '10m' });
    const home = await request('/planning/home');
    ensure(home.quota?.mode === 'testing' && home.quota.dailyLimit === null && home.quota.remaining === null, 'REAL_HOME_QUOTA_MISMATCH');
    mark('protected synthetic identity and actual unlimited testing quota');

    stage = 'first_interpretation';
    let session = await request('/planning/sessions', 'POST', { prompt: originalIdea, idempotencyKey: `${runId}-create` }, 201, 'interpretation');
    // The independent worker may finish between enqueue and the HTTP response.
    ensure(session.job?.kind === 'interpret' && session.job.inputVersion === 1
      && [1, 2].includes(session.version), 'FIRST_INTERPRETATION_INPUT_VERSION_MISMATCH');
    session = await finished(session.job, 'interpret');
    ensure(session.profile.notes === originalIdea, 'ORIGINAL_NOTES_NOT_RETAINED');
    session = await necessaryAnswers(session);
    mark('original late-nightlife request understood and interview ready');

    stage = 'first_generation';
    const first = await generate(session, 'first', 18); session = first.session;
    report.metrics.firstPlan = first.metrics;
    const firstDraftVersion = session.draftVersion;
    mark('first real model schedule contains verified nightlife starting in the evening');

    stage = 'latest_notes';
    const latestNotes = `${session.profile.notes}\n补充：${supplement}`;
    const beforeNotesVersion = session.version;
    session = await request(`/planning/sessions/${session.id}/answers`, 'PATCH', { expectedVersion: session.version, questionId: 'notes', value: latestNotes }, 200, 'interpretation');
    ensure([beforeNotesVersion + 1, beforeNotesVersion + 2].includes(session.version)
      && session.draft === null && session.profile.notes === latestNotes, 'LATEST_NOTES_NOT_SAVED');
    ensure(session.job?.kind === 'interpret' && session.job.inputVersion === beforeNotesVersion + 1, 'SECOND_INTERPRETATION_INPUT_VERSION_MISMATCH');
    session = await finished(session.job, 'interpret');
    ensure(session.profile.notes === latestNotes, 'LATEST_NOTES_NOT_RETAINED');
    session = await necessaryAnswers(session);
    mark('latest supplement saved via real notes API and re-understood once');

    stage = 'second_generation';
    const second = await generate(session, 'second', 21); session = second.session;
    ensure(session.draftVersion > firstDraftVersion, 'REGENERATION_DRAFT_VERSION_NOT_ADVANCED');
    report.metrics.secondPlan = second.metrics;
    mark('second real model schedule puts verified nightlife at or after 21:00');

    stage = 'adopt_and_read';
    const draftSnapshot = JSON.parse(JSON.stringify(session.draft));
    const startDate = new Date(Date.now() + 8 * 3600_000 + 86400_000).toISOString().slice(0, 10);
    const adopted = await request(`/planning/sessions/${session.id}/adopt`, 'POST', { draftVersion: session.draftVersion, startDate }, 201);
    ensure(adopted.tripId, 'ADOPTION_TRIP_MISSING');
    ensure(JSON.stringify(adopted.session?.draft?.items) === JSON.stringify(draftSnapshot.items), 'ADOPTION_CHANGED_DRAFT_ITEMS');
    const detail = await request(`/trips/${adopted.tripId}`);
    report.metrics.savedTrip = savedTripChecks(detail, draftSnapshot, startDate);
    mark('every adopted item retains original order, type, exact times, reason and place metadata');

    stage = 'readonly_and_boundaries';
    const beforeRead = await db.planningJob.count({ where: { userId: user.id } });
    await request('/planning/home'); await request(`/planning/sessions/${session.id}`); await request(`/trips/${adopted.tripId}`);
    ensure(await db.planningJob.count({ where: { userId: user.id } }) === beforeRead, 'READ_CREATED_MODEL_JOB');
    const records = await db.planningJob.findMany({ where: { userId: user.id }, select: { kind: true, status: true, attempts: true, model: true } });
    ensure(records.length === 4 && records.filter(job => job.kind === 'interpret').length === 2 && records.filter(job => job.kind === 'generate').length === 2, 'LIVE_JOB_COUNT_BOUNDARY');
    ensure(records.every(job => job.status === 'succeeded' && job.attempts === 1 && job.model === EXPECTED_MODEL), 'LIVE_JOB_MODEL_OR_ATTEMPT_MISMATCH');
    mark('read-only creates no work; exactly two interpretation and two generation attempts');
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
    const output = process.env.LLM_SCHEDULE_REPORT_FILE;
    if (output) {
      try {
        ensure(/^\/tmp\/[A-Za-z0-9_.-]+\.json$/.test(output), 'REPORT_PATH_OUTSIDE_TMPFS');
        await writeFile(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      } catch { report.artifactWriteFailed = true; report.passed = false; process.exitCode = 1; }
    }
    console.log(JSON.stringify(report));
  }
})();
