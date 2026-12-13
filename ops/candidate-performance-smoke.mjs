import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import process from 'node:process';

const root = process.cwd();
const composeFile = resolve(root, 'docker-compose.yml');
const candidateEnvFile = resolve(
  root,
  process.env.CANDIDATE_ENV_FILE || 'deploy/.env.candidate',
);

const INNER_SCRIPT = String.raw`
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const { performance } = require('node:perf_hooks');
const { PrismaClient } = require('@prisma/client');

const TRIP_COUNT = 50;
const NODES_PER_TRIP = 3;
const TEST_OPEN_ID_PREFIX = '__candidate_perf__:';

function integerSetting(name, fallback, minimum, maximum) {
  const raw = process.env[name] || String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(name + ' must be an integer between ' + minimum + ' and ' + maximum);
  }
  return value;
}

function numberSetting(name, fallback, minimum, maximum) {
  const raw = process.env[name] || String(fallback);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(name + ' must be a number between ' + minimum + ' and ' + maximum);
  }
  return value;
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signJwt(secret, payload) {
  const header = base64urlJson({ alg: 'HS256', typ: 'JWT' });
  const body = base64urlJson(payload);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(header + '.' + body)
    .digest('base64url');
  return header + '.' + body + '.' + signature;
}

function percentile(sorted, fraction) {
  const index = Math.max(0, Math.ceil(sorted.length * fraction) - 1);
  return sorted[index];
}

function sleep(milliseconds) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, milliseconds));
}

function redactError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[redacted]@')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [redacted]')
    .replace(/(JWT_SECRET|DATABASE_URL)=\S+/gi, '$1=[redacted]');
}

const samples = integerSetting('PERF_SAMPLES', 100, 20, 500);
const warmupSamples = integerSetting('PERF_WARMUP_SAMPLES', 10, 0, 50);
const paceMs = integerSetting('PERF_PACE_MS', 75, 50, 1_000);
const requestTimeoutMs = integerSetting('PERF_REQUEST_TIMEOUT_MS', 5_000, 500, 30_000);
const staleRunHours = integerSetting('PERF_STALE_RUN_HOURS', 6, 1, 168);
const p95ThresholdMs = numberSetting('PERF_P95_THRESHOLD_MS', 300, 1, 60_000);
const originHost = process.env.PERF_ORIGIN_HOST || 'example.com';
const cleanOnly = process.env.PERF_CLEAN_ONLY === '1';

function readMountedSecret(envName, minimumLength) {
  const path = process.env[envName];
  if (!path) throw new Error('Candidate API ' + envName + ' is unavailable');
  const value = fs.readFileSync(path, 'utf8').trim();
  if (value.length < minimumLength) throw new Error('Candidate API ' + envName + ' is invalid');
  return value;
}

const jwtSecret = process.env.JWT_SECRET || readMountedSecret('JWT_SECRET_FILE', 32);
const databasePassword = process.env.DATABASE_URL
  ? undefined
  : readMountedSecret('POSTGRES_PASSWORD_FILE', 16);
const databaseUrl = process.env.DATABASE_URL || (
  'postgresql://'
    + encodeURIComponent(process.env.POSTGRES_USER || '')
    + ':' + encodeURIComponent(databasePassword)
    + '@' + (process.env.POSTGRES_HOST || '')
    + ':' + (process.env.POSTGRES_PORT || '')
    + '/' + encodeURIComponent(process.env.POSTGRES_DB || '')
    + '?schema=public'
);
if (!jwtSecret || jwtSecret.length < 32) throw new Error('Candidate API JWT_SECRET is unavailable');
if (!databaseUrl || !/^postgresql:\/\//.test(databaseUrl)) {
  throw new Error('Candidate API DATABASE_URL is unavailable');
}

const runId = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
const userId = 'candidate-perf-user-' + runId;
const openId = TEST_OPEN_ID_PREFIX + runId;
const tripIdPrefix = 'candidate-perf-trip-' + runId + '-';
const nodeIdPrefix = 'candidate-perf-node-' + runId + '-';
const prisma = new PrismaClient({
  log: [],
  datasources: { db: { url: databaseUrl } },
});
const agent = new https.Agent({ keepAlive: true, maxSockets: 1, rejectUnauthorized: false });
let cleanupPromise;
let stopRequested = false;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopRequested = true;
  });
}

async function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    await prisma.user.deleteMany({ where: { id: userId, openId } });
    const [users, trips, nodes] = await Promise.all([
      prisma.user.count({ where: { id: userId } }),
      prisma.trip.count({ where: { id: { startsWith: tripIdPrefix } } }),
      prisma.tripNode.count({ where: { id: { startsWith: nodeIdPrefix } } }),
    ]);
    if (users !== 0 || trips !== 0 || nodes !== 0) {
      throw new Error('Candidate performance fixture cleanup could not be verified');
    }
  })();
  return cleanupPromise;
}

function requestTripList(token) {
  return new Promise((resolveRequest, rejectRequest) => {
    const startedAt = performance.now();
    const request = https.request({
      hostname: 'edge',
      port: 8443,
      path: '/api/trips',
      method: 'GET',
      servername: originHost,
      rejectUnauthorized: false,
      agent,
      headers: {
        Host: originHost,
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
      },
      timeout: requestTimeoutMs,
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 5 * 1024 * 1024) {
          request.destroy(new Error('Trip list response exceeded 5 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const durationMs = performance.now() - startedAt;
        if (response.statusCode !== 200) {
          rejectRequest(new Error('Trip list returned HTTP ' + response.statusCode + ' (' + bytes + ' bytes)'));
          return;
        }
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          rejectRequest(new Error('Trip list returned invalid JSON (' + bytes + ' bytes)'));
          return;
        }
        if (!Array.isArray(payload) || payload.length !== TRIP_COUNT) {
          rejectRequest(new Error('Trip list expected exactly ' + TRIP_COUNT + ' rows'));
          return;
        }
        if (!payload.every(trip => typeof trip?.id === 'string' && trip.id.startsWith(tripIdPrefix))) {
          rejectRequest(new Error('Trip list contained rows outside the isolated fixture namespace'));
          return;
        }
        resolveRequest(durationMs);
      });
    });
    request.on('timeout', () => request.destroy(new Error('Trip list request timed out')));
    request.on('error', rejectRequest);
    request.end();
  });
}

async function seedFixture() {
  const staleBefore = new Date(Date.now() - staleRunHours * 60 * 60 * 1_000);
  const stale = await prisma.user.deleteMany({
    where: {
      openId: { startsWith: TEST_OPEN_ID_PREFIX },
      createdAt: { lt: staleBefore },
    },
  });
  if (stale.count > 0) {
    console.log('[perf] removed ' + stale.count + ' stale candidate-only fixture user(s)');
  }

  const trips = [];
  const nodes = [];
  for (let tripIndex = 0; tripIndex < TRIP_COUNT; tripIndex += 1) {
    const tripId = tripIdPrefix + String(tripIndex).padStart(2, '0');
    const day = 1 + (tripIndex % 20);
    const startDate = new Date(Date.UTC(2026, 8, day));
    const endDate = new Date(Date.UTC(2026, 8, day + 1));
    trips.push({
      id: tripId,
      title: 'Candidate performance trip ' + (tripIndex + 1),
      destination: 'Shanghai',
      startDate,
      endDate,
      timeZone: 'Asia/Shanghai',
      metadata: { candidatePerformanceRun: runId },
      status: 'active',
      userId,
    });
    for (let nodeIndex = 0; nodeIndex < NODES_PER_TRIP; nodeIndex += 1) {
      const startHour = 1 + nodeIndex * 3;
      nodes.push({
        id: nodeIdPrefix + String(tripIndex).padStart(2, '0') + '-' + nodeIndex,
        tripId,
        type: nodeIndex === 0 ? 'transport' : 'activity',
        title: 'Performance node ' + (nodeIndex + 1),
        location: 'Candidate fixture location ' + (nodeIndex + 1),
        startTime: new Date(Date.UTC(2026, 8, day, startHour, 0, 0)),
        endTime: new Date(Date.UTC(2026, 8, day, startHour + 1, 0, 0)),
        sortOrder: nodeIndex,
        metadata: { candidatePerformanceRun: runId },
      });
    }
  }

  await prisma.$transaction(async transaction => {
    await transaction.user.create({
      data: {
        id: userId,
        openId,
        nickname: 'Candidate performance fixture',
      },
    });
    await transaction.trip.createMany({ data: trips });
    await transaction.tripNode.createMany({ data: nodes });
  });

  const [tripCount, nodeCount] = await Promise.all([
    prisma.trip.count({ where: { userId } }),
    prisma.tripNode.count({ where: { trip: { userId } } }),
  ]);
  if (tripCount !== TRIP_COUNT || nodeCount !== TRIP_COUNT * NODES_PER_TRIP) {
    throw new Error('Candidate performance fixture counts did not match the requested shape');
  }
}

async function run() {
  if (cleanOnly) {
    const removed = await prisma.user.deleteMany({
      where: { openId: { startsWith: TEST_OPEN_ID_PREFIX } },
    });
    const remaining = await prisma.user.count({
      where: { openId: { startsWith: TEST_OPEN_ID_PREFIX } },
    });
    if (remaining !== 0) throw new Error('Candidate fixture cleanup-only mode could not be verified');
    console.log('[perf] cleanup-only removed ' + removed.count + ' candidate fixture user(s)');
    return;
  }

  const nowSeconds = Math.floor(Date.now() / 1_000);
  const token = signJwt(jwtSecret, {
    sub: userId,
    openId,
    iat: nowSeconds,
    exp: nowSeconds + 15 * 60,
  });

  await seedFixture();
  console.log('[perf] seeded isolated candidate fixture: 50 trips / 150 nodes');

  for (let index = 0; index < warmupSamples; index += 1) {
    if (stopRequested) throw new Error('Candidate performance run interrupted');
    await requestTripList(token);
    await sleep(paceMs);
  }

  const durations = [];
  for (let index = 0; index < samples; index += 1) {
    if (stopRequested) throw new Error('Candidate performance run interrupted');
    durations.push(await requestTripList(token));
    if (index + 1 < samples) await sleep(paceMs);
  }

  const sorted = [...durations].sort((left, right) => left - right);
  const result = {
    samples,
    p50: percentile(sorted, 0.50),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[sorted.length - 1],
  };
  const format = value => value.toFixed(1) + 'ms';
  console.log(
    '[perf] list metrics: samples=' + result.samples
      + ' p50=' + format(result.p50)
      + ' p95=' + format(result.p95)
      + ' p99=' + format(result.p99)
      + ' max=' + format(result.max),
  );
  if (result.p95 >= p95ThresholdMs) {
    throw new Error(
      'Candidate list p95 ' + format(result.p95)
        + ' did not satisfy the strict < ' + p95ThresholdMs + 'ms threshold',
    );
  }
  console.log('[perf] PASS: 50-trip list p95 is below ' + p95ThresholdMs + 'ms');
}

(async () => {
  let failure;
  try {
    await run();
  } catch (error) {
    failure = error;
  }

  try {
    await cleanup();
    console.log('[perf] cleanup verified');
  } catch (cleanupError) {
    failure = failure
      ? new Error(redactError(failure) + '; cleanup also failed: ' + redactError(cleanupError))
      : cleanupError;
  } finally {
    agent.destroy();
    await prisma.$disconnect();
  }

  if (failure) {
    console.error('[perf] FAIL: ' + redactError(failure));
    process.exitCode = 1;
  }
})();
`;

function fail(message) {
  console.error(`[candidate-perf] ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    ...options,
  });
}

function assertSuccessful(label, result) {
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || result.stdout?.trim() || 'unknown error';
    fail(`${label} failed: ${detail}`);
  }
}

function validateInnerScript() {
  const result = run(process.execPath, ['--check', '-'], { input: INNER_SCRIPT });
  assertSuccessful('embedded benchmark syntax validation', result);
}

function composeArgs(...args) {
  return [
    'compose',
    '--env-file', candidateEnvFile,
    '-f', composeFile,
    ...args,
  ];
}

function assertCandidateModel(model) {
  if (!model || typeof model !== 'object') fail('Compose model was not valid JSON');
  if (!/candidate/i.test(model.name || '')) {
    fail('refusing to run because COMPOSE_PROJECT_NAME is not candidate-scoped');
  }

  const { api, db, edge } = model.services || {};
  if (!api || !db || !edge) fail('candidate Compose model must contain api, db, and edge services');
  if (api.ports?.length || db.ports?.length) {
    fail('refusing to run because candidate API or database publishes a host port');
  }
  if (edge.build?.target !== 'candidate') {
    fail('refusing to run because edge build target is not candidate');
  }

  const edgePorts = edge.ports || [];
  if (edgePorts.length !== 1 || typeof edgePorts[0] !== 'object') {
    fail('candidate edge must publish exactly one normalized port');
  }
  const edgePort = edgePorts[0];
  const hostIp = String(edgePort.host_ip || '');
  const published = Number(edgePort.published);
  const target = Number(edgePort.target);
  if (!['127.0.0.1', '::1'].includes(hostIp) || published === 443 || target !== 8443) {
    fail('refusing to run unless candidate edge is loopback-only, non-443, and targets 8443');
  }

  const dbVolume = (db.volumes || []).find(volume => volume?.target === '/var/lib/postgresql/data');
  const dbVolumeName = dbVolume
    ? model.volumes?.[dbVolume.source]?.name || dbVolume.source
    : '';
  if (!dbVolume || !/candidate/i.test(String(dbVolumeName))) {
    fail('refusing to run because the PostgreSQL volume is not candidate-scoped');
  }
}

function printHelp() {
  console.log(`Usage: node ops/candidate-performance-smoke.mjs

Runs inside the existing candidate API container, creates one isolated fixture
user with exactly 50 trips and 150 nodes, measures GET /api/trips through the
candidate edge, and removes the fixture in a finally block.

Environment:
  CANDIDATE_ENV_FILE          Candidate env file (default deploy/.env.candidate)
  PERF_SAMPLES               Measured samples, 20-500 (default 100)
  PERF_WARMUP_SAMPLES        Warmups, 0-50 (default 10)
  PERF_PACE_MS               Delay outside timing, 50-1000ms (default 75)
  PERF_P95_THRESHOLD_MS      Strict threshold (default 300)
  PERF_REQUEST_TIMEOUT_MS    Per-request timeout (default 5000)
  PERF_STALE_RUN_HOURS       Prune abandoned fixtures older than this (default 6)
  PERF_CLEAN_ONLY=1          Remove all fixture users and exit; use only when no run is active
  PERF_STATIC_CHECK_ONLY=1   Validate both script layers without Docker

The script refuses production-like Compose models, port 443, non-loopback edge
bindings, public API/database ports, and PostgreSQL volumes without "candidate"
in their name. It reads the API container's mounted JWT/PostgreSQL secret files
when the expanded variables are unavailable and never prints secret values.`);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelp();
  process.exit(0);
}

validateInnerScript();
if (process.env.PERF_STATIC_CHECK_ONLY === '1') {
  console.log('[candidate-perf] outer and embedded benchmark syntax passed');
  process.exit(0);
}

if (!existsSync(composeFile)) fail(`missing Compose file: ${composeFile}`);
if (!existsSync(candidateEnvFile)) {
  fail(`missing candidate env file: ${candidateEnvFile}`);
}
const candidateEnvRelative = relative(root, candidateEnvFile);
if (candidateEnvRelative === '..' || candidateEnvRelative.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(candidateEnvRelative)) {
  fail('refusing candidate env files outside the current checkout');
}

const config = run('docker', composeArgs('config', '--format', 'json'));
assertSuccessful('candidate Compose model resolution', config);
let model;
try {
  model = JSON.parse(config.stdout);
} catch {
  fail('candidate Compose model did not return parseable JSON');
}
assertCandidateModel(model);

const running = run('docker', composeArgs('ps', '--status', 'running', '--services'));
assertSuccessful('candidate service inventory', running);
const runningServices = new Set(running.stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean));
for (const service of ['db', 'api', 'edge']) {
  if (!runningServices.has(service)) fail(`candidate service is not running: ${service}`);
}

const forwarded = [
  ['PERF_SAMPLES', process.env.PERF_SAMPLES || '100'],
  ['PERF_WARMUP_SAMPLES', process.env.PERF_WARMUP_SAMPLES || '10'],
  ['PERF_PACE_MS', process.env.PERF_PACE_MS || '75'],
  ['PERF_P95_THRESHOLD_MS', process.env.PERF_P95_THRESHOLD_MS || '300'],
  ['PERF_REQUEST_TIMEOUT_MS', process.env.PERF_REQUEST_TIMEOUT_MS || '5000'],
  ['PERF_STALE_RUN_HOURS', process.env.PERF_STALE_RUN_HOURS || '6'],
  ['PERF_ORIGIN_HOST', process.env.PERF_ORIGIN_HOST || 'example.com'],
  ['PERF_CLEAN_ONLY', process.env.PERF_CLEAN_ONLY || '0'],
];
const execArgs = composeArgs('exec', '-T');
for (const [name, value] of forwarded) execArgs.push('-e', `${name}=${value}`);
execArgs.push('api', 'node', '-');

const benchmark = spawnSync('docker', execArgs, {
  cwd: root,
  input: INNER_SCRIPT,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (benchmark.error) fail(`could not start candidate benchmark: ${benchmark.error.message}`);
process.exit(benchmark.status ?? 1);
