import { randomBytes } from 'node:crypto';
import { Controller, Delete, INestApplication, Patch, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { SESSION_SECONDS } from '../src/auth/browser-session';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { CurrentUser } from '../src/auth/user.decorator';
import { PrismaService } from '../src/prisma/prisma.service';

@Controller('probe')
@UseGuards(JwtAuthGuard)
class MutationController {
  @Post() create(@CurrentUser('userId') id: string) { return { id }; }
  @Patch() update(@CurrentUser('userId') id: string) { return { id }; }
  @Delete() remove(@CurrentUser('userId') id: string) { return { id }; }
}

describe('web guest sessions (real JWT and Passport guard)', () => {
  let app: INestApplication;
  const guest = () => request(app.getHttpServer()).post('/api/auth/guest').set('Host', 'trip.test');
  const account = { id: 'guest-id', kind: 'guest', locale: 'zh-TW', nickname: '', avatarUrl: '' };
  const db = {
    $transaction: vi.fn(fn => fn(db)),
    $executeRaw: vi.fn(),
    user: {
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(({ data }) => ({ ...account, ...data })),
      findUnique: vi.fn().mockResolvedValue(account),
      update: vi.fn(({ data }) => ({ ...account, locale: data.locale ?? account.locale })),
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const secret = randomBytes(32).toString('hex');
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret, signOptions: { expiresIn: SESSION_SECONDS } })],
      controllers: [AuthController, MutationController],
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
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });

  it('sets an HttpOnly cookie, hides the hash and reuses the verified account without consuming a creation', async () => {
    const first = await guest().set('X-CalmRoute', '1').set('Origin', 'http://trip.test')
      .send({ locale: 'zh-TW' }).expect(201);
    expect(first.body).toEqual({ user: account, csrfHint: 'X-CalmRoute: 1' });
    const cookie = first.headers['set-cookie'][0];
    expect(cookie).toMatch(/^cr_sid=[^;]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax$/);
    const { createdIpHash } = db.user.create.mock.calls[0][0].data;
    expect(createdIpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(db.user.count.mock.invocationCallOrder[0]);
    expect(db.user.count).toHaveBeenCalledWith({ where: { createdIpHash, createdAt: { gte: expect.any(Date) } } });
    const header = `ignored=%xx; ${cookie.split(';')[0]}; lang=en`;
    await request(app.getHttpServer()).get('/api/auth/me').set('Cookie', header).expect(200, account);
    const again = await guest().set('Cookie', header).set('X-CalmRoute', '1').send({ locale: 'en' }).expect(201);
    expect(again.body.user).toEqual({ ...account, locale: 'en' });
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: account.id, kind: 'guest' }, data: { lastSeenAt: expect.any(Date), locale: 'en' },
    }));
    expect(db.user.count).toHaveBeenCalledTimes(1);
    expect(db.user.create).toHaveBeenCalledTimes(1);
  });

  it('requires the guest header, rejects unsupported locales and cross-origin or malformed sources', async () => {
    await guest().expect(403);
    await guest().set('X-CalmRoute', '1').send({ locale: 'de' }).expect(400);
    await guest().set('X-CalmRoute', '1').send({ kind: 'admin' }).expect(400);
    for (const value of ['https://trip.test', 'http://trip.test:9000', 'http://trip.test.invalid', 'null']) {
      await guest().set('X-CalmRoute', '1').set('Origin', value).expect(403);
    }
    await guest().set('X-CalmRoute', '1').set('Referer', 'https://other.test/form').expect(403);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it('partitions guest cookies on forwarded HTTPS or production, including replacement of an invalid cookie', async () => {
    const secure = /^cr_sid=[^;]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=None; Secure; Partitioned$/;
    const first = await guest().set('X-CalmRoute', '1').set('X-Forwarded-Proto', 'https')
      .set('Origin', 'https://trip.test').set('Cookie', 'cr_sid=invalid').expect(201);
    expect(first.body.user.locale).toBe('zh-CN');
    expect(first.headers['set-cookie'][0]).toMatch(secure);
    vi.stubEnv('NODE_ENV', 'production');
    const second = await guest().set('X-CalmRoute', '1').expect(201);
    expect(second.headers['set-cookie'][0]).toMatch(secure);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('admits the 20th creation per hashed IP and rejects the next one', async () => {
    db.user.count.mockResolvedValueOnce(19).mockResolvedValueOnce(20);
    await guest().set('X-CalmRoute', '1').expect(201);
    await guest().set('X-CalmRoute', '1').set('X-Forwarded-For', '203.0.113.4').expect(429);
    expect(db.user.count.mock.calls[0][0].where.createdIpHash).toBe(db.user.count.mock.calls[1][0].where.createdIpHash);
    expect(db.user.create).toHaveBeenCalledTimes(1);
  });

  it('checks cookie mutations and lets a valid legacy Bearer take precedence over the cookie', async () => {
    const first = await guest().set('X-CalmRoute', '1').expect(201);
    const cookie = first.headers['set-cookie'][0].split(';')[0];
    const bearer = app.get(JwtService).sign({ sub: 'mini-program', openId: 'wx-id' });
    const api = request(app.getHttpServer());
    await api.post('/api/probe').expect(401);
    for (const method of ['post', 'patch', 'delete'] as const) {
      const mutate = () => api[method]('/api/probe').set('Host', 'trip.test').set('Cookie', cookie);
      const ok = method === 'post' ? 201 : 200;
      await mutate().expect(403);
      await mutate().set('Authorization', 'Basic xyz').expect(403);
      await mutate().set('Authorization', 'Bearer invalid').expect(401);
      await mutate().set('X-CalmRoute', '1').set('Origin', 'http://attacker.test').expect(403);
      await mutate().set('X-CalmRoute', '1').set('Referer', 'http://trip.test/path').expect(ok, { id: account.id });
      await mutate().set('Authorization', `Bearer ${bearer}`).expect(ok, { id: 'mini-program' });
    }
  });
});
