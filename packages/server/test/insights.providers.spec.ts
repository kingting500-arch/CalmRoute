import { ConfigService } from '@nestjs/config';
import {
  evaluateSchedule, InsightEnrichments, NodeType, PitfallItemSchema, TripNode, TripSnapshot, verifyScheduleCandidate,
} from '@huaixu/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisService, INSIGHT_ENGINE_VERSION } from '../src/analysis/analysis.service';
import { InsightsService } from '../src/insights/insights.service';
import { QWeatherProvider } from '../src/insights/providers/qweather.provider';
import { TencentMapProvider } from '../src/insights/providers/tencent-map.provider';

const date = '2026-08-13';

function stop(id: string, start: string, end: string, overrides: Partial<TripNode> = {}): TripNode {
  return {
    id, tripId: 'trip', type: NodeType.ATTRACTION, title: id, location: id,
    latitude: 0, longitude: 0, sortOrder: 0, notes: '', metadata: {},
    startTime: `${date}T${start}:00+08:00`, endTime: `${date}T${end}:00+08:00`,
    createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z',
    ...overrides,
  };
}

function fixture(nodes: TripNode[], withWeather = true) {
  const snapshot: TripSnapshot = {
    tripId: 'trip', revision: 1, timeZone: 'Asia/Shanghai', startDate: date, endDate: date,
    metadata: { preferredTransport: 'mixed' }, nodes,
  };
  const snapshots = {
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn(async ({ data }) => ({ ...data, enrichments: {} })),
    update: vi.fn().mockResolvedValue({}),
  };
  const prisma = { trip: { findUnique: vi.fn().mockResolvedValue({ revision: 1 }) }, tripInsightSnapshot: snapshots };
  const analysis = new AnalysisService(prisma as never);
  vi.spyOn(analysis, 'loadOwnedTrip').mockResolvedValue({} as never);
  vi.spyOn(analysis, 'toSnapshot').mockReturnValue(snapshot);
  const cache = { key: () => 'key', get: vi.fn().mockResolvedValue(null), put: vi.fn() };
  const config = new ConfigService({
    TENCENT_MAP_KEY: 'test', QWEATHER_API_HOST: withWeather ? 'weather.example.test' : '',
    QWEATHER_PROJECT_ID: 'project', QWEATHER_KEY_ID: 'key', QWEATHER_PRIVATE_KEY: 'private',
  });
  const maps = new TencentMapProvider(config, cache as never);
  const routes = vi.spyOn(maps, 'getRoutes');
  const weather = new QWeatherProvider(config, cache as never);
  vi.spyOn(weather as never, 'createJwt').mockReturnValue('test-jwt');
  const service = new InsightsService(prisma as never, analysis, maps, weather);
  const facts = (): InsightEnrichments => snapshots.update.mock.calls[0][0].data.enrichments;
  return { service, snapshot, snapshots, routes, facts, analysis };
}

afterEach(() => vi.restoreAllMocks());

describe('provider facts in shared schedule diagnostics', () => {
  it('preserves mixed city minutes without turning a long hotel stay into a leg or activity load', async () => {
    const { service, routes, snapshot, facts } = fixture([
      stop('hotel', '00:00', '10:00', { type: NodeType.ACCOMMODATION }),
      stop('a', '11:00', '12:00'),
      stop('b', '12:10', '13:00', { longitude: 0.09 }),
    ], false);
    const fetch = vi.spyOn(globalThis, 'fetch');
    const result = await service.refresh('trip', 'owner');
    expect(routes.mock.calls[0][0]).toEqual([expect.objectContaining({
      fromNodeId: 'a', toNodeId: 'b', mode: 'mixed', transportPreference: 'mixed',
    })]);
    expect(fetch).not.toHaveBeenCalled();
    expect(facts().routes).toEqual([expect.objectContaining({ durationMinutes: 51, source: 'haversine' })]);
    expect(result.pitfalls).toEqual([expect.objectContaining({
      category: 'insufficient_commute', severity: 'warning', source: 'rules', nodeIds: ['a', 'b'],
    })]);
    expect(result.recommendations.some(item => item.kind === 'reduce_day_load')).toBe(false);
    expect(result.coverage.weather.status).toBe('unavailable');
    expect(verifyScheduleCandidate(snapshot, snapshot, facts()).proof.weatherCoverage).toBe('unavailable');
  });

  it('turns daily JSON into one local outdoor warning, indoor backup and a matching proof', async () => {
    const { service, snapshot, facts } = fixture([
      stop('park', '07:00', '08:00', { metadata: { outdoor: true } }),
      stop('museum', '10:00', '11:00', { metadata: { isOutdoor: false } }),
    ]);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      daily: [{ fxDate: date, textDay: '晴', tempMax: '35', tempMin: '27' }],
    }));
    const result = await service.refresh('trip', 'owner');
    expect(fetch).toHaveBeenCalledTimes(1);
    const warnings = result.pitfalls?.filter(item => item.category === 'weather_exposure');
    expect(warnings).toEqual([expect.objectContaining({
      source: 'weather', date, severity: 'warning', nodeIds: ['park'],
    })]);
    expect(PitfallItemSchema.safeParse(warnings?.[0]).success).toBe(true);
    expect(result.recommendations.filter(item => item.kind === 'weather_swap')).toEqual([expect.objectContaining({
      affectedNodeIds: ['park'], title: expect.stringContaining('室内备选'), reason: expect.stringContaining('35℃'),
    })]);
    expect(result.comfort.score).toBe(evaluateSchedule(snapshot, facts()).score);
    expect(result.coverage.weather.status).toBe('complete');
    expect(verifyScheduleCandidate(snapshot, snapshot, facts()).proof.weatherCoverage).toBe('complete');
  });

  it('keeps valid forecasts when another city fails and only warns for the covered date', async () => {
    const { service, snapshot, facts } = fixture([
      stop('park', '10:00', '11:00', { metadata: { isOutdoor: true } }),
      stop('beach', '10:00', '11:00', {
        startTime: '2026-08-14T10:00:00+08:00', endTime: '2026-08-14T11:00:00+08:00',
        longitude: 2, metadata: { outdoor: true },
      }),
    ]);
    snapshot.endDate = '2026-08-14';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url).includes('/0.00/2.00')
      ? new Response(null, { status: 503 })
      : Response.json({ days: [{
        forecastStartTime: date + 'T00:00+08:00', daytime: { condition: { text: '雷阵雨' } },
      }] }));
    const result = await service.refresh('trip', 'owner');
    expect(result.coverage.weather.status).toBe('partial');
    expect(verifyScheduleCandidate(snapshot, snapshot, facts()).proof.weatherCoverage).toBe('partial');
    expect(result.pitfalls?.filter(item => item.category === 'weather_exposure')).toEqual([
      expect.objectContaining({ date, nodeIds: ['park'] }),
    ]);
  });

  it('bypasses pre-v2 snapshots even during the five-minute refresh merge window', async () => {
    const { service, snapshot, snapshots, analysis } = fixture([stop('park', '10:00', '11:00')], false);
    const old = analysis.buildCore(snapshot, { snapshotId: 'old' });
    snapshots.findUnique.mockImplementation(async ({ where }) =>
      where.tripId_tripRevision_inputHash_engineVersion.engineVersion === INSIGHT_ENGINE_VERSION
        ? { core: old, result: old, enrichments: { refreshedAt: new Date().toISOString() } }
        : null);
    const result = await service.refresh('trip', 'owner');
    expect(result.snapshotId).not.toBe('old');
    expect(result.engineVersion).toBe(snapshots.create.mock.calls[0][0].data.engineVersion);
    expect(snapshots.update).toHaveBeenCalledTimes(1);
  });
});
