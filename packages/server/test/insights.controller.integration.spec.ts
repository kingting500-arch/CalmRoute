import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { InsightsController } from '../src/insights/insights.controller';
import { InsightsService } from '../src/insights/insights.service';

class TestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().user = { userId: 'user-1' };
    return true;
  }
}

describe('insights controller (Nest integration)', () => {
  let app: INestApplication;
  const service = {
    getInsights: vi.fn().mockResolvedValue({ schemaVersion: 1, tripId: 'trip-1' }),
    refresh: vi.fn().mockResolvedValue({ schemaVersion: 1, tripId: 'trip-1', status: 'partial' }),
    apply: vi.fn().mockResolvedValue({ tripRevision: 2, idempotent: false }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InsightsController],
      providers: [{ provide: InsightsService, useValue: service }],
    }).overrideGuard(JwtAuthGuard).useClass(TestGuard).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(() => app.close());

  it('passes the authenticated owner to GET and refresh', async () => {
    await request(app.getHttpServer()).get('/api/trips/trip-1/insights').expect(200);
    await request(app.getHttpServer()).post('/api/trips/trip-1/insights/refresh').expect(201);
    expect(service.getInsights).toHaveBeenCalledWith('trip-1', 'user-1');
    expect(service.refresh).toHaveBeenCalledWith('trip-1', 'user-1');
  });

  it('validates apply revision and idempotency contract', async () => {
    const path = '/api/trips/trip-1/insights/snap-1/recommendations/rec-1/apply';
    await request(app.getHttpServer()).post(path).send({ expectedTripRevision: 0, idempotencyKey: 'short' }).expect(400);
    await request(app.getHttpServer()).post(path).send({ expectedTripRevision: 1, idempotencyKey: 'request-0001' }).expect(201);
    expect(service.apply).toHaveBeenCalledWith('trip-1', 'snap-1', 'rec-1', 'user-1', {
      expectedTripRevision: 1,
      idempotencyKey: 'request-0001',
    });
  });

  it('accepts the workbench alias with the same revision and owner safeguards', async () => {
    const path = '/api/trips/trip-1/insights/apply';
    const body = { expectedTripRevision: 1, idempotencyKey: 'request-0002', snapshotId: 'snap-1', recommendationId: 'rec-1' };
    await request(app.getHttpServer()).post(path).send({ ...body, expectedTripRevision: 0 }).expect(400);
    await request(app.getHttpServer()).post(path).send({ ...body, userId: 'other' }).expect(400);
    await request(app.getHttpServer()).post(path).send(body).expect(201);
    expect(service.apply).toHaveBeenCalledWith('trip-1', 'snap-1', 'rec-1', 'user-1', body);
  });
});
