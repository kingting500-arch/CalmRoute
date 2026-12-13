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

const TEST_OPEN_ID_PREFIX = '__candidate_map__:';
const TIME_ZONE = 'Asia/Shanghai';
const TRIP_REVISION = 1;
const MAP_PROVIDER = 'tencent_map';
const MAP_REQUEST_TYPE = 'route_matrix';
const ROUTE_MODE = 'driving';
const AVAILABLE_GAP_MINUTES = 1;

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

function providerCacheKey(provider, requestType, input) {
  return crypto.createHash('sha256')
    .update(provider + ':' + requestType + ':' + JSON.stringify(input))
    .digest('hex');
}

function routeCacheKey(from, to) {
  return providerCacheKey(MAP_PROVIDER, MAP_REQUEST_TYPE, {
    from: [from.latitude.toFixed(5), from.longitude.toFixed(5)],
    to: [to.latitude.toFixed(5), to.longitude.toFixed(5)],
    mode: ROUTE_MODE,
  });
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
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[redacted]@')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [redacted]')
    .replace(/(JWT_SECRET|POSTGRES_PASSWORD|TENCENT_MAP_KEY)=\S+/gi, '$1=[redacted]');
}

function localDateAt(value, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = type => parts.find(item => item.type === type)?.value || '';
  const result = part('year') + '-' + part('month') + '-' + part('day');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new Error('Could not resolve a fixture local date');
  return result;
}

function utcDateOnly(isoDate) {
  const value = new Date(isoDate + 'T00:00:00.000Z');
  if (!Number.isFinite(value.getTime())) throw new Error('Fixture date is invalid');
  return value;
}

function nodeWindows(isoDate) {
  return {
    firstStart: new Date(isoDate + 'T02:00:00.000Z'),
    firstEnd: new Date(isoDate + 'T03:00:00.000Z'),
    secondStart: new Date(isoDate + 'T03:01:00.000Z'),
    secondEnd: new Date(isoDate + 'T04:01:00.000Z'),
  };
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertAttribution(value, context) {
  if (!isObject(value) || value.provider !== MAP_PROVIDER) {
    throw new Error(context + ' did not contain Tencent Map attribution');
  }
  if (typeof value.displayName !== 'string' || value.displayName.trim().length === 0) {
    throw new Error(context + ' Tencent Map attribution did not contain a display name');
  }
}

function assertCompleteCoverage(value, context) {
  if (!isObject(value) || value.status !== 'complete') {
    throw new Error(context + ' expected coverage.map.status=complete');
  }
  assertAttribution(value.attribution, context + ' coverage');
  if (typeof value.checkedAt !== 'string' || !Number.isFinite(Date.parse(value.checkedAt))) {
    throw new Error(context + ' coverage did not contain a valid checkedAt timestamp');
  }
}

function normalizeRoute(value, fromNodeId, toNodeId, context) {
  if (!isObject(value)
    || value.fromNodeId !== fromNodeId
    || value.toNodeId !== toNodeId
    || value.source !== MAP_PROVIDER
    || !Number.isInteger(value.durationMinutes)
    || value.durationMinutes <= AVAILABLE_GAP_MINUTES
    || !Number.isFinite(value.distanceMeters)
    || value.distanceMeters <= 0
    || !['high', 'medium', 'low'].includes(value.confidence)) {
    throw new Error(context + ' did not contain the exact Tencent Map route fact');
  }
  return {
    fromNodeId: value.fromNodeId,
    toNodeId: value.toNodeId,
    durationMinutes: value.durationMinutes,
    distanceMeters: value.distanceMeters,
    source: value.source,
    confidence: value.confidence,
  };
}

function normalizeCachedRoute(value, context) {
  if (!isObject(value)
    || value.source !== MAP_PROVIDER
    || !Number.isInteger(value.durationMinutes)
    || value.durationMinutes <= AVAILABLE_GAP_MINUTES
    || !Number.isFinite(value.distanceMeters)
    || value.distanceMeters <= 0
    || !['high', 'medium', 'low'].includes(value.confidence)) {
    throw new Error(context + ' did not contain a valid cached Tencent Map route fact');
  }
  return {
    durationMinutes: value.durationMinutes,
    distanceMeters: value.distanceMeters,
    source: value.source,
    confidence: value.confidence,
  };
}

function assertMapRecommendation(result, route, fromNodeId, toNodeId, context) {
  if (!isObject(result) || !Array.isArray(result.recommendations)) {
    throw new Error(context + ' did not contain recommendations');
  }
  const matches = result.recommendations.filter(item =>
    item?.kind === 'add_commute'
      && Array.isArray(item.affectedNodeIds)
      && item.affectedNodeIds.length === 2
      && item.affectedNodeIds[0] === fromNodeId
      && item.affectedNodeIds[1] === toNodeId,
  );
  if (matches.length !== 1) {
    throw new Error(context + ' expected exactly one map-backed commute recommendation');
  }
  const recommendation = matches[0];
  if (!Array.isArray(recommendation.sources)
    || recommendation.sources.length !== 1
    || recommendation.sources[0] !== 'map') {
    throw new Error(context + ' commute recommendation was not exclusively map-backed');
  }
  if (!Array.isArray(recommendation.evidence)) {
    throw new Error(context + ' commute recommendation did not contain evidence');
  }
  const availableGap = recommendation.evidence.find(item => item?.code === 'available_gap');
  const mapCommute = recommendation.evidence.find(item => item?.code === 'map_commute');
  const estimatedCommute = recommendation.evidence.find(item => item?.code === 'estimated_commute');
  if (availableGap?.value !== AVAILABLE_GAP_MINUTES
    || availableGap?.unit !== '分钟'
    || mapCommute?.value !== route.durationMinutes
    || mapCommute?.unit !== '分钟'
    || estimatedCommute) {
    throw new Error(context + ' commute recommendation evidence was not derived from the exact map route');
  }
  if (recommendation.action?.operation !== 'insert_commute_and_shift'
    || recommendation.action?.params?.fromNodeId !== fromNodeId
    || recommendation.action?.params?.toNodeId !== toNodeId
    || recommendation.action?.params?.durationMinutes !== route.durationMinutes) {
    throw new Error(context + ' commute recommendation action did not match the exact map route');
  }
}

function cacheInventoryDigest(records) {
  const normalized = records.map(record => ({
    id: record.id,
    provider: record.provider,
    requestType: record.requestType,
    cacheKey: record.cacheKey,
    payload: record.payload,
    attribution: record.attribution,
    expiresAt: record.expiresAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

const requestTimeoutMs = integerSetting('MAP_SMOKE_REQUEST_TIMEOUT_MS', 9_000, 1_000, 15_000);
const originHost = process.env.MAP_SMOKE_ORIGIN_HOST || 'example.com';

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
const mapKey = process.env.TENCENT_MAP_KEY || readMountedSecret('TENCENT_MAP_KEY_FILE', 8);
if (!jwtSecret || jwtSecret.length < 32) throw new Error('Candidate API JWT secret is unavailable');
if (!databaseUrl || !/^postgresql:\/\//.test(databaseUrl)) {
  throw new Error('Candidate API database URL is unavailable');
}
if (!mapKey || mapKey.length < 8) throw new Error('Candidate API Tencent Map key is unavailable');

const runId = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
const userId = 'candidate-map-user-' + runId;
const openId = TEST_OPEN_ID_PREFIX + runId;
const tripId = 'candidate-map-trip-' + runId;
const fromNodeId = 'candidate-map-from-' + runId;
const toNodeId = 'candidate-map-to-' + runId;
// Keep weather outside the ten-day forecast window so this map-only smoke can
// prove that the route cache is its sole provider-cache mutation.
const tripDate = localDateAt(new Date(Date.now() + 30 * 86_400_000), TIME_ZONE);
const dateOnly = utcDateOnly(tripDate);
const windows = nodeWindows(tripDate);
const prisma = new PrismaClient({
  log: [],
  datasources: { db: { url: databaseUrl } },
});
const agent = new https.Agent({ keepAlive: false, maxSockets: 1, rejectUnauthorized: false });
let fromCoordinate;
let toCoordinate;
let expectedCacheKey;
let allocatedAt;
let createdCacheRecord;
let cleanupPromise;

async function cacheInventory() {
  return prisma.providerCache.findMany({
    orderBy: { id: 'asc' },
    select: {
      id: true,
      provider: true,
      requestType: true,
      cacheKey: true,
      payload: true,
      attribution: true,
      expiresAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

async function assertCacheInventoryUnchanged(before, context) {
  const after = await cacheInventory();
  if (cacheInventoryDigest(before) !== cacheInventoryDigest(after)) {
    throw new Error(context + ' unexpectedly changed provider cache state');
  }
  return after;
}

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
      attribution: true,
      expiresAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

async function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    if (!createdCacheRecord) createdCacheRecord = await findCreatedCacheRecord();
    if (createdCacheRecord) {
      if (createdCacheRecord.provider !== MAP_PROVIDER
        || createdCacheRecord.requestType !== MAP_REQUEST_TYPE
        || createdCacheRecord.cacheKey !== expectedCacheKey
        || !allocatedAt
        || createdCacheRecord.createdAt < allocatedAt) {
        throw new Error('Expected Tencent Map cache identity did not match; refusing cache cleanup');
      }
      const removed = await prisma.providerCache.deleteMany({
        where: {
          id: createdCacheRecord.id,
          provider: MAP_PROVIDER,
          requestType: MAP_REQUEST_TYPE,
          cacheKey: expectedCacheKey,
          updatedAt: createdCacheRecord.updatedAt,
        },
      });
      if (removed.count !== 1) throw new Error('The exact Tencent Map provider cache key could not be removed');
    }

    await prisma.user.deleteMany({ where: { id: userId, openId } });
    const [users, trips, nodes, snapshots, applications, cacheRows] = await Promise.all([
      prisma.user.count({ where: { id: userId } }),
      prisma.trip.count({ where: { id: tripId } }),
      prisma.tripNode.count({ where: { id: { in: [fromNodeId, toNodeId] } } }),
      prisma.tripInsightSnapshot.count({ where: { tripId } }),
      prisma.insightApplication.count({ where: { tripId } }),
      expectedCacheKey
        ? prisma.providerCache.count({ where: { cacheKey: expectedCacheKey } })
        : Promise.resolve(0),
    ]);
    if (users !== 0 || trips !== 0 || nodes !== 0 || snapshots !== 0
      || applications !== 0 || cacheRows !== 0) {
      throw new Error('Candidate Tencent Map fixture cleanup could not be verified');
    }
  })();
  return cleanupPromise;
}

function requestJson(token, method, path, expectedStatus) {
  return new Promise((resolveRequest, rejectRequest) => {
    const startedAt = performance.now();
    const request = https.request({
      hostname: 'edge',
      port: 8443,
      path,
      method,
      servername: originHost,
      rejectUnauthorized: false,
      agent,
      headers: {
        Host: originHost,
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Length': '0' } : {}),
      },
      timeout: requestTimeoutMs,
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 5 * 1024 * 1024) {
          request.destroy(new Error('Candidate API response exceeded 5 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const durationMs = performance.now() - startedAt;
        if (response.statusCode !== expectedStatus) {
          rejectRequest(new Error(
            method + ' ' + path + ' returned HTTP ' + response.statusCode + ' (' + bytes + ' bytes)',
          ));
          return;
        }
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          rejectRequest(new Error(method + ' ' + path + ' returned invalid JSON (' + bytes + ' bytes)'));
          return;
        }
        resolveRequest({ payload, durationMs });
      });
    });
    request.on('timeout', () => request.destroy(new Error(method + ' ' + path + ' timed out')));
    request.on('error', rejectRequest);
    request.end();
  });
}

async function allocateCoordinates() {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const latitudeJitter = crypto.randomInt(-200, 201) / 100_000;
    const longitudeJitter = crypto.randomInt(-200, 201) / 100_000;
    const from = {
      latitude: Number((31.23042 + latitudeJitter).toFixed(5)),
      longitude: Number((121.47370 + longitudeJitter).toFixed(5)),
    };
    const to = {
      latitude: Number((31.23967 + latitudeJitter).toFixed(5)),
      longitude: Number((121.49981 + longitudeJitter).toFixed(5)),
    };
    const cacheKey = routeCacheKey(from, to);
    const existing = await prisma.providerCache.findUnique({
      where: { cacheKey },
      select: { provider: true, requestType: true },
    });
    // Never delete or reuse a pre-existing row, even when its provider/type
    // happen to match. Pick another randomized Shanghai input instead.
    if (existing) continue;

    fromCoordinate = from;
    toCoordinate = to;
    expectedCacheKey = cacheKey;
    allocatedAt = new Date();
    return;
  }
  throw new Error('Could not allocate an isolated Tencent Map route cache key');
}

async function seedFixture() {
  await allocateCoordinates();
  await prisma.$transaction(async transaction => {
    await transaction.user.create({
      data: {
        id: userId,
        openId,
        nickname: 'Candidate Tencent Map fixture',
      },
    });
    await transaction.trip.create({
      data: {
        id: tripId,
        title: 'Candidate Tencent Map trip',
        destination: '上海',
        startDate: dateOnly,
        endDate: dateOnly,
        timeZone: TIME_ZONE,
        revision: TRIP_REVISION,
        metadata: { candidateMapRun: runId, preferredTransport: 'drive' },
        status: 'active',
        userId,
      },
    });
    await transaction.tripNode.createMany({
      data: [
        {
          id: fromNodeId,
          tripId,
          type: 'ATTRACTION',
          title: 'Candidate Shanghai start',
          location: '上海市人民广场附近',
          latitude: fromCoordinate.latitude,
          longitude: fromCoordinate.longitude,
          startTime: windows.firstStart,
          endTime: windows.firstEnd,
          sortOrder: 0,
          metadata: { candidateMapRun: runId },
        },
        {
          id: toNodeId,
          tripId,
          type: 'ATTRACTION',
          title: 'Candidate Shanghai destination',
          location: '上海市陆家嘴附近',
          latitude: toCoordinate.latitude,
          longitude: toCoordinate.longitude,
          startTime: windows.secondStart,
          endTime: windows.secondEnd,
          sortOrder: 1,
          metadata: { candidateMapRun: runId },
        },
      ],
    });
  });

  const [users, trips, nodes, cacheRows] = await Promise.all([
    prisma.user.count({ where: { id: userId, openId } }),
    prisma.trip.count({ where: { id: tripId, userId } }),
    prisma.tripNode.count({ where: { id: { in: [fromNodeId, toNodeId] }, tripId } }),
    prisma.providerCache.count({ where: { cacheKey: expectedCacheKey } }),
  ]);
  if (users !== 1 || trips !== 1 || nodes !== 2 || cacheRows !== 0) {
    throw new Error('Candidate Tencent Map fixture or exact-cache precondition was invalid');
  }
}

async function assertReadQueriesDoNotTouchCache(token, phase) {
  const before = await cacheInventory();
  const list = await requestJson(token, 'GET', '/api/trips', 200);
  if (!Array.isArray(list.payload)
    || list.payload.length !== 1
    || list.payload[0]?.id !== tripId) {
    throw new Error(phase + ' trip list did not contain exactly the isolated fixture');
  }
  const detail = await requestJson(token, 'GET', '/api/trips/' + encodeURIComponent(tripId), 200);
  if (!isObject(detail.payload)
    || detail.payload.trip?.id !== tripId
    || !Array.isArray(detail.payload.trip?.nodes)
    || detail.payload.trip.nodes.length !== 2) {
    throw new Error(phase + ' trip detail did not contain the isolated two-node fixture');
  }
  await assertCacheInventoryUnchanged(before, phase + ' list/detail queries');
}

async function run() {
  await seedFixture();
  console.log('[map] seeded isolated candidate fixture: 1 trip / 2 located Shanghai nodes');

  const nowSeconds = Math.floor(Date.now() / 1_000);
  const token = signJwt(jwtSecret, {
    sub: userId,
    openId,
    iat: nowSeconds,
    exp: nowSeconds + 15 * 60,
  });

  await assertReadQueriesDoNotTouchCache(token, 'Before refresh');
  const cacheBeforeRefresh = await cacheInventory();
  const refresh = await requestJson(
    token,
    'POST',
    '/api/trips/' + encodeURIComponent(tripId) + '/insights/refresh',
    201,
  );
  if (refresh.durationMs > 7_000) {
    throw new Error('Tencent Map refresh exceeded the seven-second endpoint budget');
  }
  const payload = refresh.payload;
  if (!isObject(payload) || payload.tripId !== tripId || payload.tripRevision !== TRIP_REVISION) {
    throw new Error('Tencent Map refresh identity did not match the isolated fixture');
  }
  if (typeof payload.snapshotId !== 'string' || payload.snapshotId.length === 0) {
    throw new Error('Tencent Map refresh did not return a snapshotId');
  }
  assertCompleteCoverage(payload.coverage?.map, 'Refresh response');
  const responseAttribution = Array.isArray(payload.attributions)
    ? payload.attributions.find(item => item?.provider === MAP_PROVIDER)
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
    throw new Error('Persisted map snapshot was not found by snapshotId, tripId, and revision');
  }
  if (!isObject(snapshot.enrichments)) throw new Error('Persisted map enrichments were invalid');
  assertCompleteCoverage(snapshot.enrichments.coverage?.map, 'Persisted enrichment');
  if (!Array.isArray(snapshot.enrichments.routes) || snapshot.enrichments.routes.length !== 1) {
    throw new Error('Persisted enrichment expected exactly one route fact');
  }
  const route = normalizeRoute(
    snapshot.enrichments.routes[0],
    fromNodeId,
    toNodeId,
    'Persisted enrichment',
  );
  if (Array.isArray(snapshot.enrichments.places) && snapshot.enrichments.places.length !== 0) {
    throw new Error('Coordinate-backed map fixture unexpectedly persisted geocoded places');
  }
  assertMapRecommendation(payload, route, fromNodeId, toNodeId, 'Refresh response');
  assertMapRecommendation(snapshot.result, route, fromNodeId, toNodeId, 'Persisted snapshot result');

  createdCacheRecord = await findCreatedCacheRecord();
  if (!createdCacheRecord
    || createdCacheRecord.provider !== MAP_PROVIDER
    || createdCacheRecord.requestType !== MAP_REQUEST_TYPE
    || createdCacheRecord.cacheKey !== expectedCacheKey) {
    throw new Error('Expected the exact Tencent Map route cache key to be persisted');
  }
  assertAttribution(createdCacheRecord.attribution, 'Provider cache');
  if (createdCacheRecord.expiresAt.getTime() <= Date.now()) {
    throw new Error('New Tencent Map provider cache key was already expired');
  }
  const cachedRoute = normalizeCachedRoute(createdCacheRecord.payload, 'Provider cache');
  if (cachedRoute.durationMinutes !== route.durationMinutes
    || cachedRoute.distanceMeters !== route.distanceMeters
    || cachedRoute.source !== route.source
    || cachedRoute.confidence !== route.confidence) {
    throw new Error('Provider cache route did not match persisted map enrichments');
  }

  const cacheAfterRefresh = await cacheInventory();
  const beforeIds = new Set(cacheBeforeRefresh.map(record => record.id));
  const added = cacheAfterRefresh.filter(record => !beforeIds.has(record.id));
  if (cacheAfterRefresh.length !== cacheBeforeRefresh.length + 1
    || added.length !== 1
    || added[0].id !== createdCacheRecord.id) {
    throw new Error('Map refresh changed provider cache state beyond the exact route key');
  }
  const unchangedBefore = cacheBeforeRefresh.filter(record => record.cacheKey !== expectedCacheKey);
  const unchangedAfter = cacheAfterRefresh.filter(record => record.cacheKey !== expectedCacheKey);
  if (cacheInventoryDigest(unchangedBefore) !== cacheInventoryDigest(unchangedAfter)) {
    throw new Error('Map refresh modified pre-existing provider cache rows');
  }

  await assertReadQueriesDoNotTouchCache(token, 'After refresh');
  console.log(
    '[map] real refresh verified: coverage=complete, attribution=tencent_map, route='
      + route.distanceMeters + 'm/' + route.durationMinutes + 'min, duration='
      + refresh.durationMs.toFixed(0) + 'ms; list/detail cache-neutral',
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
    console.log('[map] fixture and exact provider cache key cleanup verified');
  } catch (cleanupError) {
    failure = failure
      ? new Error(redactError(failure) + '; cleanup also failed: ' + redactError(cleanupError))
      : cleanupError;
  } finally {
    agent.destroy();
    await prisma.$disconnect();
  }

  if (failure) {
    console.error('[map] FAIL: ' + redactError(failure));
    process.exitCode = 1;
  }
})();
`;

function fail(message) {
  console.error(`[candidate-map] ${message}`);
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
  assertSuccessful('embedded Tencent Map smoke syntax validation', result);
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
  if (!String(environment.TENCENT_MAP_KEY_FILE || '').trim()) {
    fail('candidate API TENCENT_MAP_KEY_FILE is not configured');
  }
}

function printHelp() {
  console.log(`Usage: node ops/candidate-map-smoke.mjs

Runs inside the existing candidate API container, creates one isolated user,
one future-date trip, and two located Shanghai nodes, then calls POST
insights/refresh through the candidate edge. It requires fresh complete Tencent
Map coverage, attribution, one exact route/cache fact, and a matching map-backed
commute recommendation. Before and after refresh it proves that trip list/detail
queries do not mutate any provider cache row. The fixture and exact route cache
key are removed and counted back to zero in a finally block.

Environment:
  CANDIDATE_ENV_FILE              Candidate env file (default deploy/.env.candidate)
  MAP_SMOKE_ORIGIN_HOST           TLS/Host value (default example.com)
  MAP_SMOKE_REQUEST_TIMEOUT_MS    Request timeout, 1000-15000 (default 9000)
  MAP_SMOKE_STATIC_CHECK_ONLY=1   Validate both script layers without Docker

The script refuses production-like Compose models, port 443, non-loopback edge
bindings, public API/database ports, and PostgreSQL volumes without "candidate"
in their name. It never prints JWTs, map keys, database credentials, or full
HTTP responses.`);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelp();
  process.exit(0);
}

validateInnerScript();
if (process.env.MAP_SMOKE_STATIC_CHECK_ONLY === '1') {
  console.log('[candidate-map] outer and embedded smoke syntax passed');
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
  ['MAP_SMOKE_ORIGIN_HOST', process.env.MAP_SMOKE_ORIGIN_HOST || 'example.com'],
  ['MAP_SMOKE_REQUEST_TIMEOUT_MS', process.env.MAP_SMOKE_REQUEST_TIMEOUT_MS || '9000'],
]) {
  execArgs.push('-e', `${name}=${value}`);
}
execArgs.push('api', 'node', '-');

const smoke = spawnSync('docker', execArgs, {
  cwd: root,
  input: INNER_SCRIPT,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (smoke.error) fail(`could not start candidate Tencent Map smoke: ${smoke.error.message}`);
process.exit(smoke.status ?? 1);
