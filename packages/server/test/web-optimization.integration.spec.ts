import { randomBytes } from 'node:crypto';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { CalmProofSchema, DemoCloneResponse, OptStreamEvent, TripOptimization } from '@huaixu/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolvePostgresBinaries } from '../eval/database';
import { AnalysisService } from '../src/analysis/analysis.service';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { DemoController, DemoService } from '../src/planning/demo.controller';
import { AdjustmentService } from '../src/planning/adjustment.service';
import { OptimizationHistoryController, OptimizeController } from '../src/planning/planning.controller';
import { OptimizationChanges } from '../src/planning/optimization-changes.service';
import { OptimizationStore } from '../src/planning/optimization.store';
import { OptimizerService } from '../src/planning/optimizer.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { tripNodeOrderBy } from '../src/prisma/mappers';
import { TripService } from '../src/trip/trip.service';

// Use a fresh cluster, never the developer's DATABASE_URL. Postgres initdb refuses root.
describe.skipIf(process.getuid?.() === 0)('web optimization on migrated PostgreSQL', () => {
  let directory: string;
  let server: ChildProcess;
  let control: string;
  let db: PrismaService;
  let app: INestApplication;
  let owner: string;
  let stranger: string;
  const budget = { reserve: vi.fn() };
  const cpa = { configured: true, complete: vi.fn() };
  const collector = { collect: vi.fn() };
  const api = () => request(app.getHttpServer());
  const post = (path: string, body: object, cookie = owner) =>
    api().post('/api/' + path).set('Cookie', cookie).set('X-CalmRoute', '1').send(body);
  const get = (path: string, cookie = owner) => api().get('/api/' + path).set('Cookie', cookie);
  const clone = async (slug = 'hangzhou-2d-messy'): Promise<DemoCloneResponse> =>
    (await post('trips/from-demo/' + slug, { locale: 'en' }).expect(201)).body;
  const trip = (id: string) => db.trip.findUniqueOrThrow({ where: { id }, include: { nodes: { orderBy: tripNodeOrderBy() } } });
  const stages = ['reading', 'routing', 'solving', 'ai_refining', 'verifying', 'done'];
  const path = (record: TripOptimization) => 'trips/' + record.tripId + '/optimize/' + record.id;

  beforeAll(async () => {
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
    const port = (socket.address() as { port: number }).port;
    await new Promise<void>(resolve => socket.close(() => resolve()));
    directory = await mkdtemp(join(await realpath(tmpdir()), 'calmroute-web-db-'));
    const dataDir = join(directory, 'data');
    const passwordFile = join(directory, 'init-password');
    const password = randomBytes(20).toString('hex');
    const binaries = resolvePostgresBinaries();
    control = binaries.pg_ctl;
    const pgEnv: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LC_MESSAGES: 'C' };
    await writeFile(passwordFile, password + '\n', { mode: 0o600, flag: 'wx' });
    execFileSync(binaries.initdb, ['-D', dataDir, '-U', 'postgres', '--auth=scram-sha-256',
      '--pwfile=' + passwordFile, '--encoding=UTF8', '--locale=C'], {
      windowsHide: true, env: pgEnv, stdio: 'ignore', timeout: 30_000,
    });
    await unlink(passwordFile);
    // Keep the child handle and shut down with pg_ctl. The library's Windows
    // stop() relies on taskkill, which can hang under a restricted test runner.
    const require = createRequire(import.meta.url);
    server = spawn(binaries.postgres, ['-D', dataDir, '-h', '127.0.0.1', '-p', String(port), '-c', 'unix_socket_directories='], {
      windowsHide: true, env: pgEnv, stdio: ['ignore', 'ignore', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.once('exit', () => reject(new Error('Test database stopped before startup')));
      server.stderr!.on('data', chunk => {
        if (String(chunk).includes('ready to accept connections')) resolve();
      });
    });
    const url = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/postgres';
    const cli = require.resolve('prisma/build/index.js');
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], {
      windowsHide: true, env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe',
    });
    db = new PrismaService({ datasources: { db: { url } } });
    const analysis = new AnalysisService(db);
    const store = new OptimizationStore(db);
    const optimizer = new OptimizerService(analysis, collector as never, cpa as never, budget as never, store);
    const secret = randomBytes(32).toString('hex');
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret })],
      controllers: [AuthController, DemoController, OptimizeController, OptimizationHistoryController],
      providers: [
        AuthService, JwtStrategy,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => (key === 'JWT_SECRET' ? secret : undefined),
            getOrThrow: (key: string) => {
              if (key === 'JWT_SECRET') return secret;
              throw new Error(`Missing test config: ${key}`);
            },
          },
        },
        { provide: PrismaService, useValue: db },
        { provide: DemoService, useValue: new DemoService(db, analysis, optimizer, store) },
        { provide: OptimizerService, useValue: optimizer },
        { provide: OptimizationStore, useValue: store },
        { provide: OptimizationChanges, useValue: new OptimizationChanges(db, analysis, optimizer, store) },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    const guest = async () => (await api().post('/api/auth/guest').set('X-CalmRoute', '1').expect(201))
      .headers['set-cookie'][0].split(';')[0];
    owner = await guest();
    stranger = await guest();
  }, 45_000);

  afterAll(async () => {
    await app?.close();
    if (server?.pid && server.exitCode === null) {
      const exited = once(server, 'exit');
      try {
        execFileSync(control, ['-D', join(directory, 'data'), '-m', 'fast', '-w', 'stop'], { windowsHide: true, timeout: 6000 });
      } catch {
        server.kill();
      }
      await exited;
    }
    if (directory && await realpath(directory) === directory &&
      directory.startsWith(join(await realpath(tmpdir()), 'calmroute-web-db-'))) {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 15_000);

  it('lists three localized demos and clones fresh IDs with independently verified proofs at zero quota cost', async () => {
    const titles = new Set();
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      const list = (await api().get('/api/demos?locale=' + locale).expect(200)).body;
      expect(list).toHaveLength(3);
      titles.add(list[0].title);
    }
    expect(titles.size).toBe(3);
    await api().get('/api/demos?locale=fr').expect(400);
    await api().post('/api/trips/from-demo/hangzhou-2d-messy').expect(401);
    await post('trips/from-demo/unknown', {}).expect(404);
    const seen = new Set<string>();
    for (const slug of ['hangzhou-2d-messy', 'chengdu-1d-foodie', 'beijing-2d-family', 'hangzhou-2d-messy']) {
      const { trip, optimization } = await clone(slug);
      expect(trip.origin).toBe('demo');
      expect(optimization.progress.map(item => item.stage)).toEqual(stages);
      expect(optimization.progress[3].skipped).toBe(true);
      expect(optimization.beforeSnapshot.nodes).toEqual(trip.nodes);
      expect(optimization.verifiedReasons[0]).toContain('Comfort score');
      expect(CalmProofSchema.parse(optimization.proof)).toMatchObject({
        engineSource: 'solver', blockedCountAfter: 0, routingCoverageRatio: 1,
      });
      expect(optimization.proof!.scoreDelta).toBeGreaterThan(0);
      for (const node of trip.nodes) {
        expect(node.tripId).toBe(trip.id);
        expect(node.latitude && node.longitude).toBeTruthy();
        expect(seen.has(node.id)).toBe(false);
        seen.add(node.id);
      }
      if (slug.startsWith('hangzhou')) {
        const train = trip.nodes.find(node => node.metadata.locked);
        expect(train?.startTime).toBe('2026-12-15T09:10:00.000Z');
        expect(optimization.afterSnapshot!.nodes).toContainEqual(train);
      }
    }
    expect(budget.reserve).not.toHaveBeenCalled();
    expect(collector.collect).not.toHaveBeenCalled();
    expect(cpa.complete).not.toHaveBeenCalled();
    expect(await db.aiCall.count()).toBe(0);
  });

  it('persists the synchronous preview, scopes reads to owners and replays real SSE history on reconnect', async () => {
    const { trip } = await clone();
    const url = 'trips/' + trip.id + '/optimize';
    const options = { expectedRevision: 1, locale: 'zh-TW', idempotencyKey: 'replay-01' };
    const { body } = await post(url, options).expect(201);
    expect(body.proof).toBeTruthy();
    expect(body.reasons[0]).toContain('舒適度');
    expect(body.appliedOps).toEqual(body.ops);
    expect(body.afterSnapshot).toEqual(body.candidate);
    expect((await post(url, options).expect(201)).body.id).toBe(body.id);
    await post(url, { ...options, locale: 'en' }).expect(409);
    expect((await get(path(body)).expect(200)).body.proof).toEqual(body.proof);
    await get(path(body), stranger).expect(404);
    await get(path(body) + '/stream', stranger).expect(404);
    const stream = await get(path(body) + '/stream').set('Last-Event-ID', '2').expect(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    const events: OptStreamEvent[] = stream.text.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
    expect(events).toEqual(body.progress.slice(2));
  });

  it('streams in-flight routing before the provider completes and returns a terminal result', async () => {
    const { trip: source } = await clone('chengdu-1d-foodie');
    await db.trip.update({ where: { id: source.id }, data: { origin: 'custom', metadata: {} } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const [a, b] = source.nodes;
    const route = { fromNodeId: a.id, toNodeId: b.id, durationMinutes: 49, source: 'tencent_map',
      confidence: 'high', polyline: [[a.latitude, a.longitude], [b.latitude, b.longitude]] };
    const travelMinutes = { [a.id]: { [b.id]: 49 } };
    collector.collect.mockImplementationOnce(async () => { await gate; return { travelMinutes, routes: [route] }; });
    budget.reserve.mockRejectedValueOnce(new Error('offline'));
    const { body } = await post('trips/' + source.id + '/optimize', { stream: true }).expect(201);
    expect(body.proof).toBeNull();
    await post(path(body) + '/apply', { expectedRevision: 1 }).expect(409);
    const received: string[] = [];
    const stream = get(path(body) + '/stream').buffer(true).parse((res, done) => {
      let text = '';
      res.on('data', chunk => {
        text += chunk;
        if (text.includes('"stage":"routing"')) release();
      });
      res.on('end', () => {
        for (const line of text.split('\n')) if (line.startsWith('data:')) received.push(JSON.parse(line.slice(5)).stage);
        done(null, {});
      });
    });
    try { await stream.timeout(5000).expect(200); } finally { release(); }
    expect(received).toEqual(stages);
    const saved = (await get(path(body)).expect(200)).body;
    expect(saved.proof).toBeTruthy();
    expect(saved.proof).not.toHaveProperty('verificationFacts');
    expect(saved.facts).toEqual({ routes: [route] });
    const preview = await new OptimizationStore(db).forPreview(source.id, body.id, source.userId);
    expect(preview.facts).toMatchObject({ travelMinutes, routes: [route] });
  }, 10_000);

  it('recomputes preference evidence for an equal-score subset through preview, apply and reload', async () => {
    const { trip: source } = await clone();
    const tripId = source.id;
    await db.tripNode.deleteMany({ where: { tripId } });
    await db.tripNode.createMany({ data: ['2026-12-14', '2026-12-15'].map(date => ({
      tripId, type: 'ATTRACTION', title: 'Lake walk', startTime: new Date(date + 'T09:00:00+08:00'),
      endTime: new Date(date + 'T10:00:00+08:00'),
    })) });
    const { body } = await post('trips/' + tripId + '/optimize', { locale: 'en', preference: 'sleep in' }).expect(201);
    expect(body.proof).toMatchObject({ scoreDelta: 0, blockedCountAfter: 0, engineSource: 'solver' });
    expect(body.verifiedReasons[0]).toMatch(/Preference applied.*10:00/);
    expect(body.changes).toHaveLength(2);
    const changeIds = [body.changes[0].id];
    const preview = (await post(path(body) + '/preview', { changeIds }).expect(201)).body;
    expect(preview.valid).toBe(true);
    expect(preview.verifiedReasons[0]).toMatch(/Preference noted.*09:00/);
    const applied = (await post(path(body) + '/apply', { expectedRevision: 1, changeIds }).expect(201)).body.optimization;
    expect(applied.verifiedReasons[0]).toBe(preview.verifiedReasons[0]);
    expect(applied.reasons).toEqual(applied.verifiedReasons);
    expect((await get(path(body)).expect(200)).body.verifiedReasons).toEqual(applied.verifiedReasons);
  });

  it('rechecks checkbox subsets in canonical order and rejects invalid or unsafe selections without a write', async () => {
    const { optimization } = await clone('chengdu-1d-foodie');
    const url = path(optimization) + '/apply';
    const apply = (selectedOpIndices: number[]) => post(url, { expectedRevision: 1, selectedOpIndices });
    await post(url, { expectedRevision: 1 }, stranger).expect(404);
    for (const invalid of [[], [-1], [0, 0], [99]]) await apply(invalid).expect(400);
    await apply([1]).expect(409);
    expect((await trip(optimization.tripId)).revision).toBe(1);
    // All three reordered visits must move together. Leave dinner unchecked.
    const changeIds = optimization.changes!.filter(c => c.type === 'reorder').map(c => c.id);
    const preview = (await post(path(optimization) + '/preview', { changeIds, locale: 'en' }).expect(201)).body;
    expect(preview).toMatchObject({ valid: true, blockers: [] });
    const { body } = await apply([2, 1, 0]).expect(201);
    expect(body.optimization.appliedOps).toEqual(optimization.appliedOps.slice(0, 3));
    expect(body.optimization.proof).toEqual(preview.proof);
    expect(body.optimization.proof.blockedCountAfter).toBe(0);
    expect(body.optimization.afterSnapshot).not.toEqual(optimization.afterSnapshot);
    expect(body.optimization.verifiedReasons[0]).toContain(String(body.optimization.proof.scoreAfter));
    expect((await trip(optimization.tripId)).revision).toBe(2);
  });

  it('previews with the original routing facts, protects ownership and explains closure conflicts on both apply APIs', async () => {
    const { optimization } = await clone();
    const url = path(optimization);
    const original = await trip(optimization.tripId);
    const saved = (await get(url).expect(200)).body;
    const museum = original.nodes.find(n => n.title.includes('博物馆'))!;
    const ids = optimization.changes!.map(c => c.id);
    const changeIds = ids.filter(id => id !== museum.id);
    const request = { changeIds, locale: 'zh-CN' };
    await post(url + '/preview', request, stranger).expect(404);
    for (const invalid of [{}, { changeIds: ['unknown'] }, { changeIds: [ids[0], ids[0]] }, { ...request, locale: 'xx' }]) {
      await post(url + '/preview', invalid).expect(400);
    }
    const preview = (await post(url + '/preview', request).expect(201)).body;
    expect(preview.valid).toBe(false);
    expect(preview.blockers[0]).toContain('保留「' + museum.title + '」会重新触发周一闭馆冲突');
    expect(preview.proof.blockedCountAfter).toBeGreaterThan(0);
    const selectedOpIndices = ids.flatMap((id, index) => id === museum.id ? [] : [index]);
    for (const selection of [{ changeIds }, { selectedOpIndices }]) {
      const rejected = await post(url + '/apply', { ...selection, locale: 'zh-CN', expectedRevision: 1 }).expect(409);
      expect(rejected.body).toEqual({ ...preview, message: preview.blockers[0] });
    }
    expect(await trip(optimization.tripId)).toEqual(original);
    expect(await db.tripChange.count({ where: { tripId: original.id } })).toBe(0);
    expect((await get(url)).body).toEqual(saved);
    const applied = await post(url + '/apply', { expectedRevision: 1, changeIds: ids }).expect(201);
    expect(applied.body.optimization.proof).toEqual(optimization.proof);
    await post(url + '/preview', request).expect(409);
  });

  it.each(['下午轻松点', '第二天下午留白喝茶，17:10 高铁别动', '轻松一点', '少走路', '晚点出门'])(
    'applies the local adjustment %s on a fresh clone, preserving the exact lock', async text => {
      const { optimization } = await clone();
      const original = await trip(optimization.tripId);
      const train = original.nodes.find(n => n.title.includes('高铁'))!;
      const service = new AdjustmentService(db, {} as never, {} as never, app.get(OptimizerService));
      const preview = await service.propose(original.id, original.userId, 1, 'text', 'try-demo', '2026-12-15', undefined, text);
      expect(preview.proof!.blockedCountAfter).toBeLessThanOrEqual(preview.proof!.blockedCountBefore);
      const result = await service.apply(original.id, preview.id, original.userId, 1);
      expect(result.resultRevision).toBe(2);
      const updated = await trip(original.id);
      expect(updated.nodes).toContainEqual(train);
      expect(updated.nodes.slice(0, 6)).toEqual(original.nodes.slice(0, 6));
      if (text.includes('喝茶')) expect(updated.nodes.some(node => node.title === '留白喝茶')).toBe(true);
    });

  it('allows a single concurrent apply and restores the exact original nodes, including a backed-up visit', async () => {
    const { optimization } = await clone();
    const original = await trip(optimization.tripId);
    const url = path(optimization);
    const apply = () => post(url + '/apply', { expectedRevision: 1 });
    const responses = await Promise.all([apply(), apply()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    const change = await db.tripChange.findFirstOrThrow({ where: { tripId: original.id } });
    expect(change.before).toEqual(optimization.beforeSnapshot);
    expect(change.resultRevision).toBe(2);
    expect((await trip(original.id)).nodes.length).toBeLessThan(original.nodes.length);
    await post(url + '/undo', { expectedRevision: 1 }).expect(409);
    await post(url + '/undo', { expectedRevision: 2 }, stranger).expect(404);
    const undone = (await post(url + '/undo', { expectedRevision: 2 }).expect(201)).body;
    expect(undone).toMatchObject({ changeId: change.id, revision: 3, optimization: { status: 'undone' } });
    expect(await trip(original.id)).toEqual({ ...original, revision: 3, updatedAt: expect.any(Date) });
    expect((await db.tripChange.findUniqueOrThrow({ where: { id: change.id } })).undoneAt).toBeInstanceOf(Date);
    await post(url + '/undo', {}).expect(409);
  });

  it('carries earlier backups into the next optimization and undoes only the second move', async () => {
    const { trip: source } = await clone();
    const { id, userId } = source;
    // Leave a single Monday closure, without the demo's competing detour.
    await db.tripNode.deleteMany({ where: { tripId: id, sortOrder: { gte: 3 } } });
    const optimize = async (expectedRevision: number): Promise<TripOptimization> =>
      (await post('trips/' + id + '/optimize', { expectedRevision, locale: 'en' }).expect(201)).body;
    const first = await optimize(1);
    const trips = new TripService(db, new AnalysisService(db));
    const read = async () => (await trips.findOne(id, userId)).trip;
    await post(path(first) + '/apply', { expectedRevision: 1 }).expect(201);
    const museum = first.beforeSnapshot.nodes.find(node => node.title.includes('博物馆'))!;
    expect((await read()).backupNodes).toEqual([museum]);

    // A new closure makes the second run independently worthwhile.
    const bridge = first.beforeSnapshot.nodes.find(node => node.title === '断桥残雪')!;
    await db.trip.update({ where: { id }, data: {
      revision: { increment: 1 },
      nodes: { update: { where: { id: bridge.id }, data: { metadata: { closedWeekdays: [1] } } } },
    } });
    const before = await read();
    const second = await optimize(3);
    expect(second.beforeSnapshot.backupNodes).toEqual([museum]);
    const moved = before.nodes!.find(node => node.id === bridge.id)!;
    expect(second.afterSnapshot!.backupNodes).toEqual([museum, moved]);
    const changeIds = second.changes!.map(change => change.id);
    await post(path(second) + '/apply', { expectedRevision: 3, changeIds }).expect(201);
    expect((await read()).backupNodes).toEqual([museum, moved]);
    await post(path(second) + '/undo', { expectedRevision: 4 }).expect(201);
    expect(await read()).toMatchObject({ revision: 5, nodes: before.nodes, backupNodes: [museum] });
  });

  it('never overwrites intervening edits even when undo supplies the latest revision', async () => {
    const { optimization } = await clone('beijing-2d-family');
    const url = path(optimization);
    await post(url + '/apply', { expectedRevision: 1 }).expect(201);
    await db.trip.update({ where: { id: optimization.tripId }, data: { revision: { increment: 1 }, title: 'edited' } });
    await post(url + '/undo', { expectedRevision: 3 }).expect(409);
    await post(url + '/undo', {}).expect(409);
    expect((await get(url)).body.status).toBe('applied');
    expect((await trip(optimization.tripId)).revision).toBe(3);
  });

  it('restores backup nodes through the existing TripChange undo path too', async () => {
    const { optimization } = await clone('beijing-2d-family');
    const original = await trip(optimization.tripId);
    const { body } = await post(path(optimization) + '/apply', { expectedRevision: 1 }).expect(201);
    const changes = new AdjustmentService(db, {} as never, {} as never, app.get(OptimizerService));
    expect(await changes.undo(original.id, body.changeId, original.userId)).toEqual({ undone: true });
    expect((await get(path(optimization))).body.status).toBe('undone');
    expect((await trip(original.id)).nodes).toEqual(original.nodes);
  });

  it('rolls back the revision and node edits if the journal insert fails', async () => {
    const { optimization } = await clone();
    const original = await trip(optimization.tripId);
    await db.tripChange.create({ data: {
      tripId: original.id, idempotencyKey: 'optimization:' + optimization.id, sourceRevision: 1,
      changes: [], before: {},
    } });
    await expect(app.get(OptimizationChanges).apply(original.id, optimization.id, original.userId, {
      expectedRevision: 1,
    })).rejects.toMatchObject({ code: 'P2002' });
    expect(await trip(original.id)).toEqual(original);
    expect((await get(path(optimization))).body.status).toBe('pending');
  });
});
