import { afterEach, describe, expect, it, vi } from 'vitest';
import { TripInsight, TripSnapshot } from '@huaixu/shared';
import { InsightsService } from '../src/insights/insights.service';
import { QWEATHER_ATTRIBUTION } from '../src/insights/providers/qweather.provider';
import { TENCENT_MAP_ATTRIBUTION } from '../src/insights/providers/tencent-map.provider';

const generatedAt = '2026-08-13T00:00:00.000Z';

function coreInsight(): TripInsight {
  return {
    schemaVersion: 1,
    engineVersion: 'test',
    snapshotId: 'snapshot-1',
    inputHash: 'hash-1',
    tripId: 'trip-1',
    tripRevision: 1,
    generatedAt,
    status: 'complete',
    readiness: { score: 100, missingKeys: [] },
    comfort: { score: null, confidence: 'low' },
    analysis: { comfortScore: null, risks: [] },
    overview: {
      completionPercent: 100,
      pendingCount: 0,
      riskCount: 0,
      unresolvedCount: 0,
      nodeCount: 0,
      checklist: [],
    },
    recommendations: [],
    coverage: {
      rules: { status: 'complete', checkedAt: generatedAt },
      map: { status: 'not_requested' },
      weather: { status: 'not_requested' },
      ai: { status: 'not_configured' },
    },
    attributions: [],
  };
}

function serviceFixture(
  enrichments: Record<string, unknown> = {},
  snapshotMetadata: TripSnapshot['metadata'] = {},
) {
  const core = coreInsight();
  const snapshot: TripSnapshot = {
    tripId: 'trip-1',
    revision: 1,
    startDate: '2026-08-13',
    endDate: '2026-08-13',
    timeZone: 'Asia/Shanghai',
    metadata: snapshotMetadata,
    nodes: [],
  };
  const resolution = {
    record: {
      id: 'snapshot-1',
      tripId: 'trip-1',
      tripRevision: 1,
      inputHash: 'hash-1',
      engineVersion: 'test',
      status: 'complete',
      core,
      enrichments,
      result: core,
      expiresAt: null,
      createdAt: new Date(generatedAt),
      updatedAt: new Date(generatedAt),
    },
    snapshot,
    core,
    result: core,
  };
  const prisma = {
    trip: { findUnique: vi.fn().mockResolvedValue({ revision: 1 }) },
    tripInsightSnapshot: { update: vi.fn().mockResolvedValue({}) },
  };
  const maps = {
    getPlaces: vi.fn().mockResolvedValue({
      facts: [],
      coverage: { status: 'not_requested', errorCode: 'NO_PLACE_LOOKUPS' },
      attribution: TENCENT_MAP_ATTRIBUTION,
    }),
    getRoutes: vi.fn(),
  };
  const weather = { getForecast: vi.fn() };
  const service = new InsightsService(prisma as never, {} as never, maps as never, weather as never);
  (service as unknown as { resolveSnapshot: ReturnType<typeof vi.fn> }).resolveSnapshot = vi.fn().mockResolvedValue(resolution);
  return { service, prisma, maps, weather, core };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('insight refresh boundaries', () => {
  it('keeps a completed provider result when the other provider reaches the seven-second budget', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(generatedAt));
    const { service, prisma, maps, weather } = serviceFixture();
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: 'A', location: 'A', latitude: 31, longitude: 121, startTime: '2026-08-13T01:00:00Z', endTime: '2026-08-13T02:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getRoutes.mockResolvedValue({
      facts: [],
      coverage: { status: 'complete', checkedAt: generatedAt, attribution: TENCENT_MAP_ATTRIBUTION },
      attribution: TENCENT_MAP_ATTRIBUTION,
    });
    weather.getForecast.mockImplementation((_request: unknown, signal?: AbortSignal) => new Promise(resolve => {
      signal?.addEventListener('abort', () => resolve({
        facts: [],
        coverage: {
          status: 'timeout',
          checkedAt: new Date().toISOString(),
          attribution: QWEATHER_ATTRIBUTION,
          errorCode: 'FORECAST_LOOKUP_FAILED',
        },
        attribution: QWEATHER_ATTRIBUTION,
      }), { once: true });
    }));

    const pending = service.refresh('trip-1', 'user-1');
    await vi.advanceTimersByTimeAsync(7_000);
    const result = await pending;

    expect(result.status).toBe('partial');
    expect(result.coverage.map.status).toBe('complete');
    expect(result.coverage.weather.status).toBe('timeout');
    expect(result.attributions.map(item => item.provider)).toEqual(['tencent_map', 'qweather']);
    expect(prisma.tripInsightSnapshot.update).toHaveBeenCalledTimes(1);
  });

  it('keeps GET side-effect-free and merges refreshes completed in the last five minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(generatedAt));
    const { service, maps, weather, core } = serviceFixture({
      refreshedAt: new Date(Date.now() - 60_000).toISOString(),
    });

    await expect(service.getInsights('trip-1', 'user-1')).resolves.toBe(core);
    await expect(service.refresh('trip-1', 'user-1')).resolves.toBe(core);
    expect(maps.getRoutes).not.toHaveBeenCalled();
    expect(weather.getForecast).not.toHaveBeenCalled();
  });

  it('uses walking matrix estimates for public transport preferences', async () => {
    const { service, maps, weather } = serviceFixture({}, { preferredTransport: 'public' });
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: 'A', location: 'A', latitude: 31, longitude: 121, startTime: '2026-08-13T01:00:00Z', endTime: '2026-08-13T02:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
      { id: 'b', tripId: 'trip-1', type: 'ATTRACTION', title: 'B', location: 'B', latitude: 31.1, longitude: 121.1, startTime: '2026-08-13T03:00:00Z', endTime: '2026-08-13T04:00:00Z', sortOrder: 1, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getRoutes.mockResolvedValue({ facts: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });
    weather.getForecast.mockResolvedValue({ facts: [], coverage: { status: 'not_requested' }, attribution: QWEATHER_ATTRIBUTION });

    await service.refresh('trip-1', 'user-1');

    expect(maps.getRoutes.mock.calls[0][0][0]).toMatchObject({
      mode: 'walking',
      transportPreference: 'public',
    });
  });

  it('passes location text and a region hint to Tencent when coordinates are absent', async () => {
    const { service, maps, weather } = serviceFixture();
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.destination = '上海';
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: 'A', location: '外滩', startTime: '2026-08-13T01:00:00Z', endTime: '2026-08-13T02:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
      { id: 'b', tripId: 'trip-1', type: 'ATTRACTION', title: 'B', location: '豫园', startTime: '2026-08-13T03:00:00Z', endTime: '2026-08-13T04:00:00Z', sortOrder: 1, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getRoutes.mockResolvedValue({ facts: [], places: [], optimizations: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });
    weather.getForecast.mockResolvedValue({ facts: [], coverage: { status: 'not_requested' }, attribution: QWEATHER_ATTRIBUTION });

    await service.refresh('trip-1', 'user-1');

    expect(maps.getRoutes.mock.calls[0][0][0]).toMatchObject({
      from: { location: '外滩', title: 'A' },
      to: { location: '豫园', title: 'B' },
      region: '上海',
      optimizationGroup: '2026-08-13:0',
    });
  });

  it('requests real routes to fixed transport stations without including them in reorder optimization groups', async () => {
    const { service, maps, weather } = serviceFixture();
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.destination = '杭州';
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: '河坊街', location: '河坊街', latitude: 30.2405, longitude: 120.1683, startTime: '2026-08-13T07:00:00Z', endTime: '2026-08-13T08:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
      { id: 'b', tripId: 'trip-1', type: 'TRANSPORT', title: '杭州东站高铁', location: '杭州东站', latitude: 30.2974, longitude: 120.2054, isLocked: true, startTime: '2026-08-13T10:00:00Z', endTime: '2026-08-13T11:00:00Z', sortOrder: 1, notes: '', metadata: { anchorKind: 'departure' }, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getRoutes.mockResolvedValue({ facts: [], places: [], optimizations: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });
    weather.getForecast.mockResolvedValue({ facts: [], coverage: { status: 'not_requested' }, attribution: QWEATHER_ATTRIBUTION });

    await service.refresh('trip-1', 'user-1');

    expect(maps.getRoutes.mock.calls[0][0]).toHaveLength(1);
    expect(maps.getRoutes.mock.calls[0][0][0]).toMatchObject({
      fromNodeId: 'a',
      toNodeId: 'b',
      region: '杭州',
    });
    expect(maps.getRoutes.mock.calls[0][0][0].optimizationGroup).toBeUndefined();
  });

  it('reuses this refresh geocoding result for text-only place weather', async () => {
    const { service, maps, weather } = serviceFixture();
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: '外滩', location: '上海外滩', startTime: '2026-08-13T01:00:00Z', endTime: '2026-08-13T02:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
      { id: 'b', tripId: 'trip-1', type: 'ATTRACTION', title: '豫园', location: '上海豫园', startTime: '2026-08-13T03:00:00Z', endTime: '2026-08-13T04:00:00Z', sortOrder: 1, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getPlaces.mockResolvedValue({
      facts: [
        { nodeId: 'a', query: '上海外滩', normalizedAddress: '上海外滩', latitude: 31.24, longitude: 121.49, source: 'tencent_map', confidence: 'high' },
        { nodeId: 'b', query: '上海豫园', normalizedAddress: '上海豫园', latitude: 31.23, longitude: 121.49, source: 'tencent_map', confidence: 'high' },
      ],
      coverage: { status: 'complete', attribution: TENCENT_MAP_ATTRIBUTION },
      attribution: TENCENT_MAP_ATTRIBUTION,
    });
    maps.getRoutes.mockResolvedValue({ facts: [], places: [], optimizations: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });
    weather.getForecast.mockResolvedValue({
      facts: [{ date: '2026-08-13', summary: '晴', adverse: false }],
      coverage: { status: 'complete', attribution: QWEATHER_ATTRIBUTION },
      attribution: QWEATHER_ATTRIBUTION,
    });

    const result = await service.refresh('trip-1', 'user-1');

    expect(weather.getForecast).toHaveBeenCalledWith(expect.objectContaining({
      latitude: 31.24,
      longitude: 121.49,
      startDate: '2026-08-13',
      endDate: '2026-08-13',
    }), expect.any(AbortSignal));
    expect(result.coverage.weather.status).toBe('complete');
  });

  it('does not apply one location forecast to a same-day cross-region itinerary', async () => {
    const { service, maps, weather } = serviceFixture();
    const resolveSnapshot = (service as unknown as {
      resolveSnapshot: ReturnType<typeof vi.fn>;
    }).resolveSnapshot;
    const resolution = await resolveSnapshot('trip-1', 'user-1');
    resolution.snapshot.nodes = [
      { id: 'a', tripId: 'trip-1', type: 'ATTRACTION', title: '上海', location: '上海', latitude: 31.23, longitude: 121.47, startTime: '2026-08-13T01:00:00Z', endTime: '2026-08-13T02:00:00Z', sortOrder: 0, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
      { id: 'b', tripId: 'trip-1', type: 'ATTRACTION', title: '杭州', location: '杭州', latitude: 30.27, longitude: 120.15, startTime: '2026-08-13T04:00:00Z', endTime: '2026-08-13T05:00:00Z', sortOrder: 1, notes: '', metadata: {}, createdAt: generatedAt, updatedAt: generatedAt },
    ];
    maps.getRoutes.mockResolvedValue({ facts: [], places: [], optimizations: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });

    const result = await service.refresh('trip-1', 'user-1');

    expect(weather.getForecast).not.toHaveBeenCalled();
    expect(result.coverage.weather.status).toBe('partial');
    expect(result.coverage.weather.errorCode).toContain('MULTI_LOCATION_DAY_OMITTED:2026-08-13');
  });

  it('returns a partial timeout result by seven seconds even when persistence stalls', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(generatedAt));
    const { service, prisma, maps, weather } = serviceFixture();
    maps.getRoutes.mockResolvedValue({ facts: [], places: [], optimizations: [], coverage: { status: 'complete' }, attribution: TENCENT_MAP_ATTRIBUTION });
    weather.getForecast.mockResolvedValue({ facts: [], coverage: { status: 'complete' }, attribution: QWEATHER_ATTRIBUTION });
    prisma.trip.findUnique.mockImplementation(() => new Promise(() => undefined));

    const pending = service.refresh('trip-1', 'user-1');
    await vi.advanceTimersByTimeAsync(6_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.status).toBe('partial');
    expect(result.coverage.map.status).toBe('timeout');
    expect(result.coverage.weather.status).toBe('timeout');
    expect(prisma.tripInsightSnapshot.update).not.toHaveBeenCalled();
  });
});
