import { ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { OptimizerService } from '../src/planning/optimizer.service';
import { OptimizeController } from '../src/planning/planning.controller';

it('exposes the authenticated optimize route, validates locale, pace and revision, and rejects client metrics', async () => {
  const optimize = vi.fn(async () => ({ source: 'solver' }));
  const module = await Test.createTestingModule({
    controllers: [OptimizeController], providers: [{ provide: OptimizerService, useValue: { optimize } }],
  }).overrideGuard(JwtAuthGuard).useValue({
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = { userId: 'owner' };
      return true;
    },
  }).compile();
  const app = module.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  try {
    const post = () => request(app.getHttpServer()).post('/api/trips/city/optimize');
    for (const bad of [{ locale: 'fr' }, { pace: 'faster' }, { expectedRevision: 0 }, { proof: {} }, { preference: {} }]) {
      await post().send(bad).expect(400);
    }
    expect(optimize).not.toHaveBeenCalled();
    const options = { locale: 'zh-TW', pace: 'compact', preference: '下午休息', stream: true, expectedRevision: 4 };
    await post().send(options).expect(201, { source: 'solver' });
    expect(optimize).toHaveBeenCalledWith('city', 'owner', options);
    await post().send({}).expect(201);
  } finally {
    await app.close();
  }
});
