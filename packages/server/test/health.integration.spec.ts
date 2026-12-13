import { INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service';
import { HealthController } from '../src/health/health.controller';

const HEALTH_INTEGRATION_TIMEOUT_MS = 10_000;

describe('health endpoints (Nest integration)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => app?.close());

  async function createApp(databaseCheck: () => Promise<unknown>) {
    const module = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: PrismaService, useValue: { $queryRaw: databaseCheck } }],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    return app;
  }

  it('keeps liveness independent of the database and reports readiness', async () => {
    await createApp(vi.fn().mockResolvedValue([{ '?column?': 1 }]));
    await request(app!.getHttpServer()).get('/api/health/live').expect(200, { status: 'ok' });
    await request(app!.getHttpServer()).get('/api/health/ready').expect(200, { status: 'ready', database: 'ok' });
  }, HEALTH_INTEGRATION_TIMEOUT_MS);

  it('returns 503 when the database is unavailable', async () => {
    await createApp(vi.fn().mockRejectedValue(new ServiceUnavailableException()));
    await request(app!.getHttpServer()).get('/api/health/ready').expect(503);
  }, HEALTH_INTEGRATION_TIMEOUT_MS);
});
