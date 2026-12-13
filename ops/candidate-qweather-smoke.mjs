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

const TEST_OPEN_ID_PREFIX = '__candidate_qweather__:';
const TIME_ZONE = 'Asia/Shanghai';
const TRIP_REVISION = 1;
const QWEATHER_REQUEST_TYPE = 'weather_daily_v1';

function integerSetting(name, fallback, minimum, maximum) {
  const raw = process.env[name] || String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(name + ' must be an integer between ' + minimum + ' and ' + maximum);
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

function providerCacheKey(latitude, longitude, startDate, endDate) {
  const input = {
    latitude: latitude.toFixed(4),
    longitude: longitude.toFixed(4),
    startDate,
    endDate,
  };
  return crypto.createHash('sha256')
    .update('qweather:' + QWEATHER_REQUEST_TYPE + ':' + JSON.stringify(input))
    .digest('hex');
}

function readMountedSecret(envName, minimumLength) {
  const path = process.env[envName];
  if (!path) throw new Error('Candidate API ' + envName + ' is unavailable');
  const value = fs.readFileSync(path, 'utf8').trim();
  if (value.length < minimumLength) throw new Error('Candidate API ' + envName + ' is invalid');
  return value;
}

function redactError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/gi, '[redacted private key]')
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[redacted]@')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [redacted]')
    .replace(/(JWT_SECRET|POSTGRES_PASSWORD|QWEATHER_PRIVATE_KEY)=\S+/gi, '$1=[redacted]');
}

function localDate(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type)?.value || '';
  const value = part('year') + '-' + part('month') + '-' + part('day');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Could not resolve the runtime local date');
  return value;
}

function utcDateOnly(isoDate) {
  const value = new Date(isoDate + 'T00:00:00.000Z');
  if (!Number.isFinite(value.getTime())) throw new Error('Fixture date is invalid');
  return value;
}

function nodeWindow(isoDate) {
  const start = new Date(isoDate + 'T02:00:00.000Z');
  const end = new Date(isoDate + 'T03:00:00.000Z');
  return { start, end };
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertAttribution(value, context) {
  if (!isObject(value) || value.provider !== 'qweather') {
    throw new Error(context + ' did not contain QWeather attribution');
  }
  if (typeof value.displayName !== 'string' || value.displayName.trim().length === 0) {
    throw new Error(context + ' QWeather attribution did not contain a display name');
  }
}

function assertCompleteCoverage(value, context) {
  if (!isObject(value) || value.status !== 'complete') {
    throw new Error(context + ' expected coverage.weather.status=complete');
  }
  assertAttribution(value.attribution, context + ' coverage');
  if (typeof value.checkedAt !== 'string' || !Number.isFinite(Date.parse(value.checkedAt))) {
    throw new Error(context + ' coverage did not contain a valid checkedAt timestamp');
  }
}

function normalizeWeatherFacts(value, expectedDate, context) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(context + ' did not contain weather facts');
  }
  const dates = new Set();
  const facts = value.map((fact, index) => {
    if (!isObject(fact)) throw new Error(context + ' weather fact ' + index + ' was invalid');
    if (fact.date !== expectedDate) {
      throw new Error(context + ' weather facts did not exclusively cover the requested runtime date');
    }
    dates.add(fact.date);
    if (typeof fact.summary !== 'string'
      || fact.summary.trim().length === 0
      || /unknown|unavailable|pending|n\/a|待确认/i.test(fact.summary)) {
      throw new Error(context + ' weather fact ' + index + ' did not contain a real summary');
    }
    if (!Number.isFinite(fact.minC) || !Number.isFinite(fact.maxC)
      || fact.minC < -100 || fact.maxC > 70 || fact.minC > fact.maxC) {
      throw new Error(context + ' weather fact ' + index + ' had invalid Celsius bounds');
    }
    if (fact.precipitationMm !== undefined
      && (!Number.isFinite(fact.precipitationMm) || fact.precipitationMm < 0 || fact.precipitationMm > 5_000)) {
      throw new Error(context + ' weather fact ' + index + ' had invalid precipitation');
    }
    if (typeof fact.adverse !== 'boolean') {
      throw new Error(context + ' weather fact ' + index + ' did not contain an adverse-weather flag');
    }
    return {
      date: fact.date,
      summary: fact.summary,
      minC: fact.minC,
      maxC: fact.maxC,
      precipitationMm: fact.precipitationMm,
      adverse: fact.adverse,
    };
  });
  if (facts.length !== 1 || dates.size !== 1 || !dates.has(expectedDate)) {
    throw new Error(context + ' did not cover the requested runtime date exactly once');
  }
  return facts;
}

const requestTimeoutMs = integerSetting('QWEATHER_SMOKE_REQUEST_TIMEOUT_MS', 9_000, 1_000, 15_000);
const originHost = process.env.QWEATHER_SMOKE_ORIGIN_HOST || 'example.com';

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
if (!jwtSecret || jwtSecret.length < 32) throw new Error('Candidate API JWT secret is unavailable');
if (!databaseUrl || !/^postgresql:\/\//.test(databaseUrl)) {
  throw new Error('Candidate API database URL is unavailable');
}

for (const name of ['QWEATHER_API_HOST', 'QWEATHER_PROJECT_ID', 'QWEATHER_KEY_ID']) {
  if (!(process.env[name] || '').trim()) throw new Error('Candidate API ' + name + ' is not configured');
}
const qweatherPrivateKey = process.env.QWEATHER_PRIVATE_KEY
  || readMountedSecret('QWEATHER_PRIVATE_KEY_FILE', 64);
try {
  const key = crypto.createPrivateKey(qweatherPrivateKey.replace(/\\n/g, '\n'));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('wrong key type');
} catch {
  throw new Error('Candidate API QWeather private key is not a valid Ed25519 private key');
}

const runId = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
const userId = 'candidate-qweather-user-' + runId;
const openId = TEST_OPEN_ID_PREFIX + runId;
const tripId = 'candidate-qweather-trip-' + runId;
const nodeId = 'candidate-qweather-node-' + runId;
const requestedDate = localDate(TIME_ZONE);
const dateOnly = utcDateOnly(requestedDate);
const window = nodeWindow(requestedDate);
const prisma = new PrismaClient({
  log: [],
  datasources: { db: { url: databaseUrl } },
});
const agent = new https.Agent({ keepAlive: false, maxSockets: 1, rejectUnauthorized: false });
let latitude;
let longitude;
let expectedCacheKey;
let createdCacheRecord;
let cleanupPromise;

async function findCreatedCacheRecord() {
  if (!expectedCacheKey) return null;
  return prisma.providerCache.findUnique({
    where: { cacheKey: expectedCacheKey },
    select: {
      id: true,
      provider: true,
      requestType: true,
      cacheKey: true,
      payload: true,
      expiresAt: true,
    },
  });
}

async function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    if (!createdCacheRecord) {
      createdCacheRecord = await findCreatedCacheRecord();
    }

    if (createdCacheRecord) {
      if (createdCacheRecord.provider !== 'qweather'
        || createdCacheRecord.requestType !== QWEATHER_REQUEST_TYPE
        || createdCacheRecord.cacheKey !== expectedCacheKey) {
        throw new Error('Expected QWeather cache identity did not match; refusing cache cleanup');
      }
      const removed = await prisma.providerCache.deleteMany({
        where: {
          id: createdCacheRecord.id,
          provider: 'qweather',
          requestType: QWEATHER_REQUEST_TYPE,
          cacheKey: expectedCacheKey,
        },
      });
      if (removed.count !== 1) throw new Error('The exact QWeather provider cache key could not be removed');
    }

    await prisma.user.deleteMany({ where: { id: userId, openId } });
    const [users, trips, nodes, snapshots, cacheRows] = await Promise.all([
      prisma.user.count({ where: { id: userId } }),
      prisma.trip.count({ where: { id: tripId } }),
      prisma.tripNode.count({ where: { id: nodeId } }),
      prisma.tripInsightSnapshot.count({ where: { tripId } }),
      createdCacheRecord
        ? prisma.providerCache.count({ where: { id: createdCacheRecord.id, cacheKey: createdCacheRecord.cacheKey } })
        : Promise.resolve(0),
    ]);
    if (users !== 0 || trips !== 0 || nodes !== 0 || snapshots !== 0 || cacheRows !== 0) {
      throw new Error('Candidate QWeather fixture cleanup could not be verified');
    }
  })();
  return cleanupPromise;
}

function requestRefresh(token) {
  return new Promise((resolveRequest, rejectRequest) => {
    const startedAt = performance.now();
    const request = https.request({
      hostname: 'edge',
      port: 8443,
      path: '/api/trips/' + encodeURIComponent(tripId) + '/insights/refresh',
      method: 'POST',
      servername: originHost,
      rejectUnauthorized: false,
      agent,
      headers: {
        Host: originHost,
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'Content-Length': '0',
      },
      timeout: requestTimeoutMs,
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) {
          request.destroy(new Error('QWeather refresh response exceeded 2 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const durationMs = performance.now() - startedAt;
        if (response.statusCode !== 201) {
          rejectRequest(new Error('QWeather refresh returned HTTP ' + response.statusCode + ' (' + bytes + ' bytes)'));
          return;
        }
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          rejectRequest(new Error('QWeather refresh returned invalid JSON (' + bytes + ' bytes)'));
          return;
        }
        resolveRequest({ payload, durationMs });
      });
    });
    request.on('timeout', () => request.destroy(new Error('QWeather refresh request timed out')));
    request.on('error', rejectRequest);
    request.end();
  });
}

async function seedFixture() {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const jitter = crypto.randomInt(-3_000, 3_001) / 10_000;
    const candidateLatitude = Number((31.2304 + jitter).toFixed(4));
    const candidateLongitude = Number((121.4737 - jitter).toFixed(4));
    const candidateCacheKey = providerCacheKey(
      candidateLatitude,
      candidateLongitude,
      requestedDate,
      requestedDate,
    );
    const existing = await prisma.providerCache.findUnique({
      where: { cacheKey: candidateCacheKey },
      select: { id: true },
    });
    if (!existing) {
      latitude = candidateLatitude;
      longitude = candidateLongitude;
      expectedCacheKey = candidateCacheKey;
      break;
    }
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !expectedCacheKey) {
    throw new Error('Could not allocate an unused isolated QWeather provider cache key');
  }

  await prisma.$transaction(async transaction => {
    await transaction.user.create({
      data: {
        id: userId,
        openId,
        nickname: 'Candidate QWeather fixture',
      },
    });
    await transaction.trip.create({
      data: {
        id: tripId,
        title: 'Candidate QWeather trip',
        destination: 'Shanghai',
        startDate: dateOnly,
        endDate: dateOnly,
        timeZone: TIME_ZONE,
        revision: TRIP_REVISION,
        metadata: { candidateQWeatherRun: runId },
        status: 'active',
        userId,
      },
    });
    await transaction.tripNode.create({
      data: {
        id: nodeId,
        tripId,
        type: 'activity',
        title: 'Candidate QWeather location',
        location: 'Shanghai',
        latitude,
        longitude,
        startTime: window.start,
        endTime: window.end,
        sortOrder: 0,
        metadata: { candidateQWeatherRun: runId },
      },
    });
  });

  const [users, trips, nodes] = await Promise.all([
    prisma.user.count({ where: { id: userId, openId } }),
    prisma.trip.count({ where: { id: tripId, userId } }),
    prisma.tripNode.count({ where: { id: nodeId, tripId } }),
  ]);
  if (users !== 1 || trips !== 1 || nodes !== 1) {
    throw new Error('Candidate QWeather fixture counts did not match the requested shape');
  }
}

async function run() {
  await seedFixture();
  console.log('[qweather] seeded isolated candidate fixture: 1 trip / 1 located node / current local date');

  const nowSeconds = Math.floor(Date.now() / 1_000);
  const token = signJwt(jwtSecret, {
    sub: userId,
    openId,
    iat: nowSeconds,
    exp: nowSeconds + 15 * 60,
  });
  const { payload, durationMs } = await requestRefresh(token);
  if (!isObject(payload) || payload.tripId !== tripId || payload.tripRevision !== TRIP_REVISION) {
    throw new Error('QWeather refresh identity did not match the isolated fixture');
  }
  if (typeof payload.snapshotId !== 'string' || payload.snapshotId.length === 0) {
    throw new Error('QWeather refresh did not return a snapshotId');
  }
  assertCompleteCoverage(payload.coverage?.weather, 'Refresh response');
  const responseAttribution = Array.isArray(payload.attributions)
    ? payload.attributions.find(item => item?.provider === 'qweather')
    : undefined;
  assertAttribution(responseAttribution, 'Refresh response');

  const snapshot = await prisma.tripInsightSnapshot.findFirst({
    where: {
      id: payload.snapshotId,
      tripId,
      tripRevision: TRIP_REVISION,
    },
  });
  if (!snapshot) {
    throw new Error('Persisted enrichment snapshot was not found by snapshotId, tripId, and revision');
  }
  if (!isObject(snapshot.enrichments)) throw new Error('Persisted snapshot enrichments were invalid');
  assertCompleteCoverage(snapshot.enrichments.coverage?.weather, 'Persisted enrichment');
  if (typeof snapshot.enrichments.refreshedAt !== 'string'
    || !Number.isFinite(Date.parse(snapshot.enrichments.refreshedAt))) {
    throw new Error('Persisted enrichment did not contain a valid refreshedAt timestamp');
  }
  const weatherFacts = normalizeWeatherFacts(
    snapshot.enrichments.weather,
    requestedDate,
    'Persisted enrichment',
  );

  createdCacheRecord = await findCreatedCacheRecord();
  if (!createdCacheRecord) {
    throw new Error('Expected the exact new QWeather provider cache key to be persisted');
  }
  if (createdCacheRecord.provider !== 'qweather'
    || createdCacheRecord.requestType !== QWEATHER_REQUEST_TYPE
    || createdCacheRecord.cacheKey !== expectedCacheKey) {
    throw new Error('New QWeather cache record used an unexpected request type');
  }
  if (createdCacheRecord.expiresAt.getTime() <= Date.now()) {
    throw new Error('New QWeather provider cache key was already expired');
  }
  const cachedFacts = normalizeWeatherFacts(
    createdCacheRecord.payload,
    requestedDate,
    'Provider cache',
  );
  if (JSON.stringify(cachedFacts) !== JSON.stringify(weatherFacts)) {
    throw new Error('Provider cache weather facts did not match persisted enrichments');
  }

  console.log(
    '[qweather] real refresh verified: coverage=complete, attribution=qweather, date=' + requestedDate
      + ', facts=' + weatherFacts.length + ', duration=' + durationMs.toFixed(0) + 'ms',
  );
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
    console.log('[qweather] fixture and exact provider cache key cleanup verified');
  } catch (cleanupError) {
    failure = failure
      ? new Error(redactError(failure) + '; cleanup also failed: ' + redactError(cleanupError))
      : cleanupError;
  } finally {
    agent.destroy();
    await prisma.$disconnect();
  }

  if (failure) {
    console.error('[qweather] FAIL: ' + redactError(failure));
    process.exitCode = 1;
  }
})();
`;

function fail(message) {
  console.error(`[candidate-qweather] ${message}`);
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
    const detail = result.error?.message || result.stderr?.trim() || 'no diagnostic output';
    fail(`${label} failed: ${detail}`);
  }
}

function validateInnerScript() {
  const result = run(process.execPath, ['--check', '-'], { input: INNER_SCRIPT });
  assertSuccessful('embedded QWeather smoke syntax validation', result);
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

  const environment = api.environment || {};
  for (const name of ['QWEATHER_API_HOST', 'QWEATHER_PROJECT_ID', 'QWEATHER_KEY_ID']) {
    if (!String(environment[name] || '').trim()) {
      fail(`candidate API ${name} is not configured`);
    }
  }
  if (!String(environment.QWEATHER_PRIVATE_KEY_FILE || '').trim()) {
    fail('candidate API QWEATHER_PRIVATE_KEY_FILE is not configured');
  }
}

function printHelp() {
  console.log(`Usage: node ops/candidate-qweather-smoke.mjs

Runs inside the existing candidate API container, creates one isolated user,
one current-date trip, and one located node, then calls POST insights/refresh
through the candidate edge. It requires complete QWeather coverage, attribution,
real persisted weather facts, and exactly one new provider cache key. The fixture
and that exact cache key are removed and counted back to zero in a finally block.

Environment:
  CANDIDATE_ENV_FILE                    Candidate env file (default deploy/.env.candidate)
  QWEATHER_SMOKE_ORIGIN_HOST            TLS/Host value (default example.com)
  QWEATHER_SMOKE_REQUEST_TIMEOUT_MS      Request timeout, 1000-15000 (default 9000)
  QWEATHER_SMOKE_STATIC_CHECK_ONLY=1     Validate both script layers without Docker

The script refuses production-like Compose models, port 443, non-loopback edge
bindings, public API/database ports, and PostgreSQL volumes without "candidate"
in their name. It never prints JWTs, private keys, database credentials, or full
HTTP responses.`);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelp();
  process.exit(0);
}

validateInnerScript();
if (process.env.QWEATHER_SMOKE_STATIC_CHECK_ONLY === '1') {
  console.log('[candidate-qweather] outer and embedded smoke syntax passed');
  process.exit(0);
}

if (!existsSync(composeFile)) fail(`missing Compose file: ${composeFile}`);
if (!existsSync(candidateEnvFile)) fail(`missing candidate env file: ${candidateEnvFile}`);
const candidateEnvRelative = relative(root, candidateEnvFile);
if (candidateEnvRelative === '..'
  || candidateEnvRelative.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  || isAbsolute(candidateEnvRelative)) {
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
const runningServices = new Set(
  running.stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
);
for (const service of ['db', 'api', 'edge']) {
  if (!runningServices.has(service)) fail(`candidate service is not running: ${service}`);
}

const execArgs = composeArgs('exec', '-T');
for (const [name, value] of [
  ['QWEATHER_SMOKE_ORIGIN_HOST', process.env.QWEATHER_SMOKE_ORIGIN_HOST || 'example.com'],
  ['QWEATHER_SMOKE_REQUEST_TIMEOUT_MS', process.env.QWEATHER_SMOKE_REQUEST_TIMEOUT_MS || '9000'],
]) {
  execArgs.push('-e', `${name}=${value}`);
}
execArgs.push('api', 'node', '-');

const smoke = spawnSync('docker', execArgs, {
  cwd: root,
  input: INNER_SCRIPT,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (smoke.error) fail(`could not start candidate QWeather smoke: ${smoke.error.message}`);
process.exit(smoke.status ?? 1);
