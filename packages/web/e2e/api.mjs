import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  applyOptimizeOps, buildCoreInsight, insightToDerived, shouldAcceptCandidate, verifyScheduleCandidate,
} from '@huaixu/shared';

// Reuse the checked-in solver recording, with server-like IDs so no recorded-only UI can pass.
const recordings = JSON.parse(await readFile(new URL('../src/lib/demo-recordings.json', import.meta.url), 'utf8'));
const raw = recordings['hangzhou-2d-messy'];
const demo = JSON.parse(JSON.stringify(raw).replaceAll(raw.trip.id, 'sample'));
const { beforeSnapshot, afterSnapshot, appliedOps, progress, facts } = demo;
// The home page plays back the stored figures. The online fixture uses today's verifier.
export const recordedProof = raw.proof;
const { proof } = verifyScheduleCandidate(beforeSnapshot, afterSnapshot, facts);
export const date = demo.trip.startDate;
const at = demo.trip.createdAt;
const user = { id: 'guest-1', nickname: 'Guest', avatarUrl: '', kind: 'guest' };
const token = 'public-hangzhou-example';
const hour = time => new Date(date + 'T' + time + ':00+08:00').toISOString();
const shift = (node, minutes) => {
  const later = iso => new Date(Date.parse(iso) + minutes * 60000).toISOString();
  return { ...node, startTime: later(node.startTime), endTime: later(node.endTime) };
};
const rows = [
  { ...beforeSnapshot.nodes[0], start: '09:00', end: '10:00' },
  { ...beforeSnapshot.nodes[1], start: '11:30', end: '12:30' },
  { ...beforeSnapshot.nodes.at(-1), start: '17:10', end: '18:10' },
].map(({ type, title, latitude, longitude, start, end }) => ({
  type, title, latitude, longitude, start, end, dayIndex: 1, isLocked: type === 'TRANSPORT',
}));
export const source = [date, ...rows.map(row => row.start + '–' + row.end + ' ' + row.title)].join('\n');
export const prompts = { 'zh-CN': '晚一小时出发', 'zh-TW': '晚一小時出發', en: 'Leave an hour later' };

// The historical log can both move and retime a single stop. Its checkbox
// selects all of that stop's operations without changing their replay order.
function hangzhouChanges(locale) {
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone: beforeSnapshot.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const window = node => [node.startTime, node.endTime].map(iso => clock.format(Date.parse(iso))).join('–');
  return [...new Set(appliedOps.map(op => op.nodeId))].map(nodeId => {
    const from = beforeSnapshot.nodes.find(node => node.id === nodeId);
    const to = afterSnapshot.nodes.find(node => node.id === nodeId);
    const moved = appliedOps.some(op => op.nodeId === nodeId && op.type === 'move');
    const type = !to ? 'to_backup' : moved ? 'reorder' : 'retime';
    const target = to && window(from) !== window(to) ? ' → ' + window(to) : '';
    return { id: 'change-' + nodeId, nodeId, type, description: from.title + ' · ' + window(from) + target };
  });
}

function oneDayTrip(origin, items, title) {
  const nodes = items.map(({ type, title, latitude, longitude, start, end, isLocked }, sortOrder) => ({
    id: origin + '-' + sortOrder, tripId: origin, sortOrder, type, title, location: title, latitude, longitude,
    startTime: hour(start), endTime: hour(end), notes: 'PRIVATE_NOTE', createdAt: at, updatedAt: at,
    metadata: isLocked ? { locked: true, anchorKind: 'departure', bufferMinutes: 30 } : {},
  }));
  return { ...demo.trip, id: origin, origin, title, userId: user.id, endDate: date, metadata: { pace: 'balanced' }, nodes };
}

function insight(trip) {
  const result = buildCoreInsight({ ...trip, tripId: trip.id }, {
    snapshotId: trip.id + '-snapshot-' + trip.revision, generatedAt: at, engineVersion: 'v2', inputHash: 'fixture',
  });
  return trip.origin === 'demo' ? { ...result, facts } : result;
}

function publicView(trip) {
  const { id, title, destination, startDate, endDate, timeZone, coverImage, status, comfortScore } = trip;
  const nodes = trip.nodes.map(({ id, tripId, type, title, location, startTime, endTime, sortOrder }) =>
    ({ id, tripId, type, title, location, startTime, endTime, sortOrder }));
  return {
    trip: { id, title, destination, startDate, endDate, timeZone, coverImage, status, comfortScore, nodes, metadata: {} },
    proof, user: { nickname: user.nickname, avatarUrl: '' }, ...insightToDerived(insight(trip)),
  };
}

// Isolated, stateful API per browser context. Revision and locale checks deliberately
// happen on the receiving side, including the actual EventSource HTTP connection.
export function createApi(locale, errors) {
  const { summary, reasons: recordedReasons } = demo.localized[locale];
  const reasons = recordedReasons.map(line => line.replace(recordedProof.scoreBefore + ' → ' + recordedProof.scoreAfter,
    proof.scoreBefore + ' → ' + proof.scoreAfter));
  const changes = hangzhouChanges(locale);
  const trips = {};
  const calls = [];
  let resolveStream;
  let change;
  let preview;
  function replay(changeIds) {
    const selected = changes.filter(item => changeIds.includes(item.id));
    assert.deepEqual(changeIds, selected.map(item => item.id));
    const ops = appliedOps.filter(op => selected.some(item => item.nodeId === op.nodeId));
    const candidate = applyOptimizeOps(beforeSnapshot, ops, facts);
    const check = verifyScheduleCandidate(beforeSnapshot, candidate, facts);
    const blockers = check.hardViolations.map(({ category, nodeIds, message }) => {
      const names = nodeIds.map(id => {
        if (id === 'sample-5' && locale === 'en') return 'Xixi National Wetland Park';
        if (id === 'sample-5' && locale === 'zh-TW') return '西溪國家濕地公園';
        return beforeSnapshot.nodes.find(node => node.id === id).title;
      });
      const closed = { 'zh-CN': '超出开放时间', 'zh-TW': '超出開放時間', en: 'Outside opening hours' };
      return names.join(' → ') + ' · ' + (category === 'attraction_closed' ? closed[locale] : message);
    });
    return { candidate, ops, selected, result: { proof: check.proof, valid: shouldAcceptCandidate(check), blockers } };
  }
  const proposal = {
    id: 'opt', tripId: 'sample', locale, pace: 'balanced', idempotencyKey: 'preview-1',
    status: 'pending', expectedRevision: beforeSnapshot.revision, beforeSnapshot, afterSnapshot, proof, progress, appliedOps, changes,
    engineSource: proof.engineSource, reasons, verifiedReasons: reasons, createdAt: at, updatedAt: at,
    acceptedAt: null, undoneAt: null,
  };
  const session = {
    id: 'session', version: 1, updatedAt: at, ready: false, draft: null, draftVersion: 0,
    question: { id: 'dates', title: '', hint: '', options: [{ value: 'undecided', label: '' }] },
    profile: { destination: '杭州', days: 1, startDate: null, datesDecided: false, mood: 'slow',
      transport: 'public', companions: 'family', lateStart: false, notes: '', locale },
    job: null, acceptedAt: null, adoptedTripId: null,
  };
  const job = { id: 'job', sessionId: session.id, kind: 'generate', status: 'queued', stage: 'queued', deadline: at, errorCode: null };

  function handle(key, body, query, res) {
    const [, tripId, route] = key.match(/^(?:GET|PATCH|POST) \/trips\/([^/]+)(.*)$/) ?? [];
    const trip = trips[tripId];
    calls.push(key);
    if (key === 'POST /auth/guest') return { user: { ...user, locale: body.locale }, csrfHint: 'X-CalmRoute: 1' };
    if (key === 'GET /demos') return Object.values(recordings).map(item => item.localized[query.get('locale')].summary);
    if (key === 'GET /trips') return Object.values(trips).map(({ nodes, ...summary }) => summary);
    if (key === 'GET /status') {
      const first = calls.filter(path => path === key).length === 1;
      return { configured: first, circuitBreaker: { responses: 'closed', chat: 'half-open' },
        lastHour: first ? { count: 40, successRate: 0.95, avgLatencyMs: 325 }
          : { count: 0, successRate: null, avgLatencyMs: null } };
    }
    if (key === 'POST /trips/from-demo/' + summary.slug) {
      assert.equal(body.locale, locale);
      trips.sample = { ...demo.trip, title: summary.title, userId: user.id, nodes: structuredClone(beforeSnapshot.nodes) };
      trips.sample.nodes[0].notes = 'PRIVATE_NOTE';
      return { trip: trips.sample, optimization: { ...proposal, id: 'ready' } };
    }
    if (trip && key.startsWith('GET ') && !route) return { trip, ...insightToDerived(insight(trip)) };
    if (trip && key.startsWith('GET ') && route === '/insights') return insight(trip);
    if (trip && key.startsWith('POST ') && route === '/insights/refresh') return insight(trip);
    if (trip && body.expectedRevision !== undefined) assert.equal(body.expectedRevision, trip.revision, key);
    if (key === 'POST /trips/sample/optimize') {
      assert.equal(body.locale, locale);
      assert.equal(body.stream, true);
      assert.ok(body.idempotencyKey);
      assert.equal(body.pace, 'balanced');
      assert.equal(body.preference, 'Keep the train fixed');
      return { ...proposal, proof: null, progress: [], appliedOps: [], changes: [], afterSnapshot: null, engineSource: null };
    }
    if (key === 'GET /trips/sample/optimize/opt/stream') {
      assert.equal(query.get('locale'), locale);
      const send = (event, i) => res.write('id: ' + (i + 1) + '\ndata: ' + JSON.stringify(event) + '\n\n');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      progress.slice(0, -1).forEach(send);
      resolveStream = () => { send(progress.at(-1), progress.length - 1); res.end(); };
      return;
    }
    if (key === 'GET /trips/sample/optimize/opt') return proposal;
    if (key === 'POST /trips/sample/optimize/opt/preview') {
      assert.deepEqual(body, { changeIds: body.changeIds, locale });
      preview = replay(body.changeIds);
      return preview.result;
    }
    if (key === 'POST /trips/sample/optimize/opt/apply') {
      assert.equal(query.get('locale'), locale);
      const changeIds = changes.filter(item => item.nodeId !== 'sample-6').map(item => item.id);
      assert.deepEqual(body, { expectedRevision: trip.revision, locale, changeIds });
      const accepted = replay(body.changeIds);
      assert.deepEqual(accepted, preview, 'Apply must match the latest preview');
      const { candidate, ops, selected, result } = accepted;
      assert.ok(result.valid, 'Selected subset failed shared verification');
      assert.notDeepEqual(candidate, afterSnapshot, 'The unchecked time must not be applied');
      trip.nodes = candidate.nodes;
      trip.backupNodes = candidate.backupNodes;
      Object.assign(proposal, { status: 'applied', acceptedAt: at, afterSnapshot: candidate, proof: result.proof,
        appliedOps: ops, changes: selected });
      return { optimization: proposal, changeId: 'opt-change', revision: ++trip.revision };
    }
    if (key === 'POST /trips/sample/optimize/opt/undo') {
      assert.deepEqual(body, { expectedRevision: trip.revision });
      trip.nodes = structuredClone(beforeSnapshot.nodes);
      trip.backupNodes = beforeSnapshot.backupNodes;
      trip.nodes[0].notes = 'PRIVATE_NOTE';
      proposal.status = 'undone';
      return { optimization: proposal, changeId: 'opt-change', revision: ++trip.revision };
    }
    if (key === 'POST /trips/import/nodes') {
      const { title, type, startTime, endTime, metadata = {}, location = '' } = body;
      assert.equal(type, 'FREE_TIME');
      assert.equal(Date.parse(endTime) - Date.parse(startTime), 30 * 60000);
      const node = { id: 'break', tripId, title, type, startTime, endTime, metadata, location,
        notes: '', createdAt: at, updatedAt: at, sortOrder: trip.nodes.length };
      trip.nodes.push(node);
      trip.revision++;
      return { node, tripId, ...insightToDerived(insight(trip)) };
    }
    if (trip && key.startsWith('PATCH ') && route.startsWith('/nodes/')) {
      const node = trip.nodes.find(n => n.id === route.split('/').at(-1));
      if (tripId === 'plan') {
        assert.equal(body.metadata.executionStatus, node.id === 'plan-0' ? 'done' : 'skipped');
        node.metadata = body.metadata;
      } else {
        assert.equal(typeof body.isLocked, 'boolean');
        node.metadata.isLocked = node.metadata.locked = body.isLocked;
      }
      trip.revision++;
      return { node, tripId, ...insightToDerived(insight(trip)) };
    }
    if (key === 'POST /trips/sample/insights/apply') {
      const latest = insight(trip);
      assert.equal(body.expectedTripRevision, trip.revision);
      assert.equal(body.snapshotId, latest.snapshotId);
      assert.ok(body.idempotencyKey);
      const rec = latest.recommendations.find(r => r.id === body.recommendationId);
      assert.equal(rec.action.operation, 'shift_node');
      const { nodeId, shiftMinutes } = rec.action.params;
      trip.nodes = trip.nodes.map(n => n.id === nodeId ? shift(n, shiftMinutes) : n);
      return { applicationId: 'fix', recommendationId: rec.id, tripRevision: ++trip.revision, appliedAt: at,
        idempotent: false, insight: insight(trip) };
    }
    if (key === 'POST /import/extract') {
      assert.deepEqual(body, { locale, text: source });
      return { draftId: 'extract', locale, expiresAt: hour('23:59'), source: 'rules', suggestedStartDate: date,
        rows: rows.map(row => ({ ...row, quote: row.title, timeEstimated: false, confidence: 'high' })) };
    }
    if (key === 'POST /import/commit') {
      assert.deepEqual(body, { draftId: 'extract', startDate: date, rows });
      trips.import = oneDayTrip('import', body.rows, '杭州 · 西湖');
      return { trip: trips.import, ...insightToDerived(insight(trips.import)) };
    }
    if (key === 'POST /planning/sessions') {
      assert.ok(body.prompt && body.idempotencyKey);
      assert.equal(body.locale, locale);
      return session;
    }
    if (key === 'PATCH /planning/sessions/session/answers') {
      assert.deepEqual(body, { expectedVersion: 1, questionId: 'dates', value: 'undecided' });
      session.profile.datesDecided = true;
      return Object.assign(session, { question: null, ready: true, version: 2 });
    }
    if (key === 'POST /planning/sessions/session/generate') {
      assert.equal(body.locale, locale);
      assert.equal(body.expectedVersion, session.version);
      return job;
    }
    if (key === 'GET /planning/jobs/job') {
      const draft = { title: '西湖一日', destination: '杭州', days: 1, timeZone: 'Asia/Shanghai', quality: 'validated',
        rationale: '', notices: [], sources: [], items: rows.map(({ start, end, title, type, isLocked }, i) =>
          ({ start, end, title, dayIndex: 1, reason: '', type: type.toLowerCase(), id: 'item-' + i, locked: isLocked })) };
      return { ...job, status: 'succeeded', stage: 'done', session: Object.assign(session, { draft, draftVersion: 1, version: 3 }) };
    }
    if (key === 'POST /planning/sessions/session/adopt') {
      assert.deepEqual(body, { draftVersion: 1, startDate: date });
      trips.plan = oneDayTrip('plan', rows, session.draft.title);
      return { session: { ...session, adoptedTripId: 'plan' }, tripId: 'plan' };
    }
    if (key === 'POST /trips/plan/adjustments/propose') {
      assert.equal(body.locale, locale);
      assert.ok(body.idempotencyKey);
      const delay = body.action === 'delay30';
      if (delay) assert.equal(body.nodeId, trip.nodes[0].id);
      else assert.equal(body.text, prompts[locale]);
      const changes = trip.nodes.filter(n => !n.metadata.locked).map(({ id, tripId, createdAt, updatedAt, ...before }) =>
        ({ nodeId: id, before, after: shift(before, delay ? 30 : 60) }));
      change = { id: delay ? 'late' : 'later', expectedRevision: trip.revision, resultRevision: null, changes, source: 'rules' };
      return change;
    }
    if (key === 'POST /trips/plan/adjustments/' + change?.id + '/apply' || key === 'POST /trips/plan/changes/later/undo') {
      const undo = route.endsWith('/undo');
      for (const { nodeId, before, after } of change.changes) {
        Object.assign(trip.nodes.find(n => n.id === nodeId), undo ? before : after);
      }
      trip.revision++;
      return undo ? { undone: true } : { ...change, resultRevision: trip.revision };
    }
    if (key === 'POST /trips/sample/share') return { shareToken: token, path: '/pages/share/view/index?token=' + token, expiresAt: hour('23:59') };
    if (key === 'GET /shares/' + token) {
      const view = publicView(trips.sample);
      // Even if an upstream response gains extra fields, do not display them.
      view.trip.nodes[0].notes = 'PRIVATE_NOTE';
      view.trip.rawText = 'PRIVATE_RAW';
      return view;
    }
    if (key === 'POST /shares/' + token + '/fork') {
      const copy = publicView(trips.sample).trip;
      trips.fork = { ...demo.trip, ...copy, id: 'fork', origin: 'share_fork', userId: user.id,
        nodes: copy.nodes.map((n, i) => ({ ...n, id: 'fork-' + i, tripId: 'fork', metadata: trips.sample.nodes[i].metadata,
          notes: '', createdAt: at, updatedAt: at })) };
      return { trip: trips.fork };
    }
    assert.fail('Unexpected request ' + key);
  }

  return {
    calls, token, proof, changes, get preview() { return preview?.result; }, finishStream: () => resolveStream(),
    async serve(req, res, url) {
      const key = req.method + ' ' + url.pathname.slice('/api'.length);
      try {
        if (req.method !== 'GET') assert.equal(req.headers['x-calmroute'], '1', key);
        let data = '';
        req.setEncoding('utf8');
        for await (const chunk of req) data += chunk;
        const result = handle(key, data ? JSON.parse(data) : {}, url.searchParams, res);
        if (res.headersSent) return;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(result));
      } catch (error) {
        errors.push(key + ': ' + error.message);
        res.writeHead(500).end();
      }
    },
  };
}
