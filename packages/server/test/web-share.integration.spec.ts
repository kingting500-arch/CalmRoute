import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisService } from '../src/analysis/analysis.service';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { PrismaService } from '../src/prisma/prisma.service';
import { ShareController } from '../src/share/share.controller';
import { ShareService } from '../src/share/share.service';

const token = 'web-share-valid-token-1234';
const proof = {
  scoreBefore: 50, scoreAfter: 70, scoreDelta: 20,
  commuteMinutesBefore: 45, commuteMinutesAfter: 30, commuteMinutesSaved: 15,
  blockedCountBefore: 1, blockedCountAfter: 0, backtrackIndexBefore: 0.25, backtrackIndexAfter: 0,
  routingCoverageRatio: 1, weatherCoverage: 'not_configured', engineSource: 'solver',
};
const dates = { createdAt: new Date(), updatedAt: new Date() };
const place = { source: 'tencent_map', placeId: 'poi-1', checkedAt: '2026-06-01T03:00:00.000Z' };
const node = {
  ...dates, tripId: 'source', type: 'ATTRACTION', title: '故宫', location: '北京',
  startTime: new Date('2026-06-02T09:00:00+08:00'), endTime: new Date('2026-06-02T11:00:00+08:00'),
  latitude: 39.916345, longitude: 116.397155, notes: 'PRIVATE notes',
};
const source = {
  ...dates, id: 'source', title: '北京一日', destination: '北京', timeZone: 'Asia/Shanghai',
  startDate: new Date('2026-06-02'), endDate: new Date('2026-06-02'), revision: 5, status: 'draft', coverImage: '',
  shareToken: token, shareExpiresAt: new Date(Date.now() + 3_600_000),
  userId: 'PRIVATE owner', user: { nickname: '同行人', avatarUrl: '', recoveryHash: 'PRIVATE recovery' },
  metadata: { rawText: 'PRIVATE paste', pace: 'balanced', firstVisit: { notes: 'PRIVATE' } },
  optimizations: [{ proof: { ...proof, rawText: 'PRIVATE' }, reasons: ['PRIVATE rationale'] }],
  nodes: [
    { ...node, id: 'stop', sortOrder: 0, metadata: { ...place, isLocked: true, closedWeekdays: [1], quote: 'PRIVATE paste' } },
    { ...node, id: 'leg', sortOrder: 1, title: '前往车站', type: 'TRANSPORT',
      metadata: { kind: 'commute', fromNodeId: 'stop', toNodeId: 'station', notes: 'PRIVATE' } },
    { ...node, id: 'station', sortOrder: 2, title: '北京站', type: 'TRANSPORT', metadata: { ...place, anchorKind: 'departure' } },
    { ...node, id: 'restaurant', sortOrder: 3, title: '晚餐', type: 'DINING', metadata: JSON.stringify({ ...place, notes: 'PRIVATE' }) },
    { ...node, id: 'walk', sortOrder: 4, title: '散步', type: 'FREE_TIME', metadata: { ...place, bookingCode: 'PRIVATE' } },
    { ...node, id: 'hotel', sortOrder: 5, title: '住宿', type: 'ACCOMMODATION', latitude: 39.987654, longitude: 116.987654,
      metadata: { ...place, placeId: 'PRIVATE hotel', locked: true } },
  ],
};

describe('public share and authenticated forks', () => {
  let app: INestApplication;
  const db = { trip: {
    findUnique: vi.fn().mockResolvedValue(source),
    create: vi.fn(({ data }) => ({
      ...dates, ...data, id: 'copy', status: 'draft', revision: 1,
      nodes: data.nodes.create.map((item: object) => ({ ...dates, ...item, tripId: 'copy', notes: '' })),
    })),
  } };
  const view = () => request(app.getHttpServer()).get(`/api/shares/${token}`);
  const fork = () => request(app.getHttpServer()).post(`/api/shares/${token}/fork`);
  const cookie = () => `cr_sid=${app.get(JwtService).sign({ sub: 'recipient', kind: 'guest' })}`;

  beforeEach(async () => {
    vi.clearAllMocks();
    const secret = randomBytes(32).toString('hex');
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret })],
      controllers: [ShareController],
      providers: [
        ShareService, JwtStrategy,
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
        { provide: AnalysisService, useValue: new AnalysisService(db as never) },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterEach(async () => app.close());

  it('retains both URLs and publishes only the latest complete metrics plus public fields', async () => {
    const response = await view().expect(200);
    expect(response.body.proof).toEqual(proof);
    expect(response.body.trip.metadata).toEqual({ pace: 'balanced' });
    const { nodes } = response.body.trip;
    expect(nodes).toHaveLength(6);
    for (const i of [0, 2, 3, 4]) {
      expect(nodes[i]).toMatchObject({ latitude: node.latitude, longitude: node.longitude });
      expect(nodes[i].metadata).toEqual(place);
    }
    for (const key of ['latitude', 'longitude', 'metadata']) expect(nodes[5]).not.toHaveProperty(key);
    expect(response.text).not.toMatch(/PRIVATE|rawText|39\.987654|116\.987654|shareToken|userId|notes/);
    expect(db.trip.findUnique.mock.calls[0][0].include.optimizations).toMatchObject({
      where: { status: { in: ['pending', 'applied'] }, proof: { not: Prisma.JsonNull } },
      take: 1, orderBy: { createdAt: 'desc' },
    });
    await request(app.getHttpServer()).get(`/api/share/${token}`).expect(200, response.body);
    db.trip.findUnique.mockResolvedValueOnce({ ...source, optimizations: [] });
    expect((await view().expect(200)).body.proof).toBeNull();
  });

  it('creates independent nodes, remaps references and never copies hidden fields or owner credentials', async () => {
    await fork().expect(401);
    await fork().set('Cookie', cookie()).expect(403);
    expect(db.trip.create).not.toHaveBeenCalled();
    const response = await fork().set('Cookie', cookie()).set('X-CalmRoute', '1').expect(201);
    const { trip } = response.body;
    expect(trip).toMatchObject({ id: 'copy', userId: 'recipient', origin: 'share_fork', revision: 1, shareToken: null });
    const [stop, leg, station] = trip.nodes;
    expect(stop.id).not.toBe('stop');
    expect(stop.metadata).toEqual({ ...place, isLocked: true, closedWeekdays: [1] });
    expect(leg.metadata).toEqual({ kind: 'commute', fromNodeId: stop.id, toNodeId: station.id });
    expect(source.nodes[1].metadata.fromNodeId).toBe('stop');
    const data = db.trip.create.mock.calls[0][0].data;
    for (const i of [0, 2, 3, 4]) {
      expect(trip.nodes[i]).toMatchObject({ latitude: node.latitude, longitude: node.longitude, metadata: place });
    }
    const hotel = data.nodes.create[5];
    expect(hotel.metadata).toEqual({ locked: true });
    expect(hotel).not.toHaveProperty('latitude');
    expect(hotel).not.toHaveProperty('longitude');
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE|shareToken|39\.987654|116\.987654|notes|rawText/);
    expect(response.text).not.toMatch(/PRIVATE|39\.987654|116\.987654/);
  });

  it('denies both actions for expired or revoked links', async () => {
    for (const record of [null, { ...source, shareExpiresAt: new Date(0) }]) {
      db.trip.findUnique.mockResolvedValueOnce(record).mockResolvedValueOnce(record);
      await view().expect(404);
      await fork().set('Cookie', cookie()).set('X-CalmRoute', '1').expect(404);
    }
    expect(db.trip.create).not.toHaveBeenCalled();
  });
});
