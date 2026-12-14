import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QWeatherProvider } from '../src/insights/providers/qweather.provider';
import { TencentMapProvider } from '../src/insights/providers/tencent-map.provider';

describe('external provider degradation', () => {
  const cache = { get: vi.fn(), put: vi.fn(), key: vi.fn().mockReturnValue('cache-key') };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('does not call Tencent Maps without a server-side key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new TencentMapProvider(new ConfigService({}), cache as never);
    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b',
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    }]);
    expect(result.coverage.status).toBe('not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not call QWeather without the complete JWT environment', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new QWeatherProvider(new ConfigService({ QWEATHER_API_HOST: 'example.test' }), cache as never);
    const result = await provider.getForecast({ latitude: 31, longitude: 121, startDate: '2026-08-12', endDate: '2026-08-13' });
    expect(result.coverage).toMatchObject({ status: 'unavailable', errorCode: 'QWEATHER_NOT_CONFIGURED' });
    expect(result.coverage.attribution?.provider).toBe('qweather');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('caps route refreshes at 20 pairs and at most 3 concurrent requests', async () => {
    let active = 0;
    let maxActive = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active -= 1;
      return new Response(JSON.stringify({
        status: 0,
        result: { routes: [{ distance: 1200, duration: 10 }] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const result = await provider.getRoutes(Array.from({ length: 25 }, (_, index) => ({
      fromNodeId: `from-${index}`, toNodeId: `to-${index}`,
      from: { latitude: 31 + index / 1000, longitude: 121 },
      to: { latitude: 31.1 + index / 1000, longitude: 121.1 },
    })));
    expect(result.facts).toHaveLength(20);
    expect(fetchSpy).toHaveBeenCalledTimes(20);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it.each([
    { mode: 'driving', transportPreference: 'drive' },
    { mode: 'transit', transportPreference: 'public' },
    { mode: 'walking', transportPreference: undefined },
  ] as const)('keeps 45 minutes and metres from raw Tencent $mode directions', async ({ mode, transportPreference }) => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      status: 0,
      result: { routes: [{ distance: 9000, duration: 45 }] },
    }));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const request = {
      fromNodeId: 'a', toNodeId: 'b', mode: mode === 'transit' ? 'walking' as const : mode, transportPreference,
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    };
    const result = await provider.getRoutes([request]);

    const expected = { durationMinutes: 45, distanceMeters: 9000, source: 'tencent_map', confidence: 'high' };
    expect(result.facts).toEqual([{ ...expected, fromNodeId: 'a', toNodeId: 'b' }]);
    expect(fetchSpy.mock.calls[0][0]).toContain(`/ws/direction/v1/${mode}?`);
    expect(cache.key).toHaveBeenCalledWith('tencent_map', `${mode}_direction`, expect.objectContaining({ mode }));
    expect(cache.put).toHaveBeenCalledWith(expect.objectContaining({ payload: expected, ttlMs: 86_400_000 }));

    cache.get.mockResolvedValueOnce(cache.put.mock.calls[0][0].payload);
    const reused = await provider.getRoutes([{ ...request, fromNodeId: 'c', toNodeId: 'd' }]);
    expect(reused.facts).toEqual([{ ...expected, fromNodeId: 'c', toNodeId: 'd' }]);
    expect(reused.coverage.status).toBe('cached');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    { distance: 0, duration: 0, minutes: 0 },
    { distance: 10, duration: 0.1, minutes: 1 },
    { distance: 800, duration: 10.4, minutes: 10 },
    { distance: 800, duration: 10.5, minutes: 11 },
  ])('rounds $duration minutes for $distance metres', async ({ distance, duration, minutes }) => {
    cache.get.mockResolvedValue(null);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 0, result: { routes: [{ distance, duration }] } }));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b', mode: 'walking',
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    }]);
    expect(result.facts[0].durationMinutes).toBe(minutes);
  });

  it('retries direction requests when Tencent Map returns status 120 (QPS limit)', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json({ status: 120, message: '此key每秒请求量已达到上限' });
      }
      return Response.json({ status: 0, result: { routes: [{ distance: 3200, duration: 12 }] } });
    });
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b', mode: 'driving',
      from: { latitude: 30.25, longitude: 120.15 }, to: { latitude: 30.24, longitude: 120.1 },
    }]);
    expect(calls).toBe(2);
    expect(result.coverage.status).toBe('complete');
    expect(result.facts[0].durationMinutes).toBe(12);
  });

  it('uses the mixed 12 km/h estimate only after transit and driving both fail', async () => {
    cache.get.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b', mode: 'walking', transportPreference: 'mixed',
      from: { latitude: 0, longitude: 0 }, to: { latitude: 0, longitude: 0.09 },
    }]);
    expect(result.facts).toEqual([{
      fromNodeId: 'a', toNodeId: 'b', durationMinutes: 51, distanceMeters: 10008, source: 'haversine', confidence: 'low',
    }]);
    expect(result.coverage.status).toBe('partial');
    expect(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/ws/direction/v1/transit', '/ws/direction/v1/driving',
    ]);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('geocodes and normalizes locations without coordinates before routing', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    cache.key.mockImplementation((_provider: string, requestType: string, value: unknown) => `${requestType}:${JSON.stringify(value)}`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/ws/geocoder/v1/')) {
        const query = decodeURIComponent(new URL(url).searchParams.get('address') ?? '');
        const first = query === '外滩';
        return new Response(JSON.stringify({
          status: 0,
          result: {
            title: first ? '上海市黄浦区外滩' : '上海市黄浦区豫园',
            reliability: 8,
            location: first ? { lat: 31.24, lng: 121.49 } : { lat: 31.23, lng: 121.5 },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        status: 0,
        result: { routes: [{ distance: 1800, duration: 15 }] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);

    const result = await provider.getRoutes([{
      fromNodeId: 'a',
      toNodeId: 'b',
      from: { location: '外滩', title: '看江景' },
      to: { location: '豫园', title: '逛园林' },
      region: '上海',
    }]);

    expect(result.facts[0]).toMatchObject({ fromNodeId: 'a', toNodeId: 'b', durationMinutes: 15 });
    expect(result.places).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeId: 'a', normalizedAddress: '上海市黄浦区外滩', latitude: 31.24, confidence: 'high' }),
      expect.objectContaining({ nodeId: 'b', normalizedAddress: '上海市黄浦区豫园', longitude: 121.5, confidence: 'high' }),
    ]));
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls.filter(call => String(call[0]).includes('/ws/geocoder/v1/'))).toHaveLength(2);
    expect(fetchSpy.mock.calls.some(call => String(call[0]).includes('/ws/direction/v1/walking'))).toBe(true);
  });

  it.each([
    {
      geocoder: { status: 348 }, region: undefined, title: '灵隐寺', address: '法云弄1号',
      normalizedAddress: '杭州市西湖区法云弄1号', confidence: 'high',
    },
    {
      geocoder: { status: 0, result: { location: { lat: 30.24 } } }, region: '杭州', title: '灵隐寺景区', address: '',
      normalizedAddress: '杭州市西湖区灵隐寺景区', confidence: 'medium',
    },
  ])('falls back to Tencent suggestions and caches the first POI for geocoder $geocoder', async ({
    geocoder, region, title, address, normalizedAddress, confidence,
  }) => {
    cache.get.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected lookup'))
      .mockResolvedValueOnce(Response.json(geocoder))
      .mockResolvedValueOnce(Response.json({ status: 0, data: [
        { title, city: '杭州市', district: '西湖区', address, location: { lat: 30.24, lng: 120.1 } },
        { title: '灵隐寺停车场', location: { lat: 30.25, lng: 120.11 } },
      ] }));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'test+key' }), cache as never);
    const request = { nodeId: 'a', endpoint: { title: '灵隐寺' }, region };
    const result = await provider.getPlaces([request]);
    const expected = { latitude: 30.24, longitude: 120.1, normalizedAddress, confidence };
    expect(result.facts).toEqual([{ ...expected, nodeId: 'a', query: '灵隐寺', source: 'tencent_map' }]);
    expect(result.coverage.status).toBe('complete');
    const params = { ...(region ? { region } : {}), key: 'test+key' };
    expect(fetchSpy.mock.calls.map(([input]) => {
      const url = new URL(String(input));
      return [url.pathname, Object.fromEntries(url.searchParams)];
    })).toEqual([
      ['/ws/geocoder/v1/', { address: '灵隐寺', ...params }],
      ['/ws/place/v1/suggestion/', { keyword: '灵隐寺', ...params }],
    ]);
    expect(cache.key).toHaveBeenCalledWith('tencent_map', 'geocode', { query: '灵隐寺', region });
    expect(cache.put).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledWith(expect.objectContaining({
      requestType: 'geocode', cacheKey: cache.get.mock.calls[0][0], payload: expected,
    }));
    cache.get.mockResolvedValueOnce(cache.put.mock.calls[0][0].payload);
    expect((await provider.getPlaces([request])).facts).toEqual(result.facts);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it.each([
    { status: 0, data: [] },
    { status: 0, data: [{ location: { lat: 91, lng: 120.1 } }] },
    { status: 347, data: [{ location: { lat: 30.24, lng: 120.1 } }] },
  ])('does not cache failed or invalid suggestions (%j)', async suggestion => {
    cache.get.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 347 }))
      .mockResolvedValue(Response.json(suggestion));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'test-key' }), cache as never);
    const result = await provider.getPlaces([{ nodeId: 'a', endpoint: { title: '灵隐寺' } }]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.facts).toEqual([]);
    expect(result.coverage.status).toBe('unavailable');
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('uses Tencent waypoint ordering to emit a non-destructive reorder fact', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      return new Response(JSON.stringify(url.includes('waypoint_order=1')
        ? {
            status: 0,
            result: { routes: [{ distance: 15_000, duration: 45, waypoint_order: [1, 0] }] },
          }
        : {
            status: 0,
            result: { routes: [{ distance: 10_000, duration: 25 }] },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);
    const endpoints = [
      { latitude: 0, longitude: 0 },
      { latitude: 0, longitude: 1 },
      { latitude: 0, longitude: 0.1 },
      { latitude: 0, longitude: 0.2 },
    ];
    const ids = ['a', 'b', 'c', 'd'];
    const result = await provider.getRoutes(ids.slice(0, -1).map((id, index) => ({
      fromNodeId: id,
      toNodeId: ids[index + 1],
      from: endpoints[index],
      to: endpoints[index + 1],
      optimizationGroup: '2026-08-13:0',
      fromSequenceIndex: index,
      toSequenceIndex: index + 1,
      transportPreference: 'drive' as const,
    })));

    expect(result.facts.map(fact => `${fact.fromNodeId}:${fact.toNodeId}`).sort()).toEqual(['a:b', 'b:c', 'c:d']);

    expect(result.optimizations).toHaveLength(1);
    expect(result.optimizations[0]).toMatchObject({
      currentNodeIds: ['a', 'b', 'c', 'd'],
      suggestedNodeIds: ['a', 'c', 'b', 'd'],
      source: 'tencent_map',
      confidence: 'high',
    });
    expect(result.optimizations[0].estimatedSavingsMinutes).toBe(30);
    expect(cache.put).toHaveBeenCalledWith(expect.objectContaining({
      requestType: 'waypoint_order',
      payload: { order: [1, 0], durationMinutes: 45, distanceMeters: 15_000 },
    }));
    expect(fetchSpy.mock.calls.some(call => String(call[0]).includes('waypoint_order=1'))).toBe(true);
  });

  it('uses the QWeather v1 daily endpoint and parses local forecast periods', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      days: [{
        forecastStartTime: '2026-08-13T00:00+08:00',
        temperatureMin: { value: 75.2, unit: '°F' },
        temperatureMax: { value: 32, unit: '°C' },
        daytime: {
          condition: { text: '小雨' },
          precipitation: { amount: { value: 0.6, unit: 'mm' }, type: 'rain' },
        },
        nighttime: {
          condition: { text: '多云' },
          precipitation: { amount: { value: 0.02, unit: 'cm' }, type: 'none' },
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const provider = new QWeatherProvider(new ConfigService({
      QWEATHER_API_HOST: 'api.example.test',
      QWEATHER_PROJECT_ID: 'project-1',
      QWEATHER_KEY_ID: 'key-1',
      QWEATHER_PRIVATE_KEY: 'test-key',
    }), cache as never);
    vi.spyOn(provider as never, 'createJwt').mockReturnValue('test-jwt');

    const result = await provider.getForecast({
      latitude: 31.234,
      longitude: 121.469,
      startDate: '2026-08-13',
      endDate: '2026-08-13',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://api.example.test/weather/v1/daily/31.23/121.47?days=10&localTime=true&lang=zh',
    );
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: 'Bearer test-jwt' },
    });
    expect(result.coverage.status).toBe('complete');
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      date: '2026-08-13',
      summary: '小雨转多云',
      minC: 24,
      maxC: 32,
      adverse: true,
    });
    expect(result.facts[0].precipitationMm).toBeCloseTo(0.8);
    expect(cache.key).toHaveBeenCalledWith('qweather', 'weather_daily_v1', expect.any(Object));
    expect(cache.put).toHaveBeenCalledWith(expect.objectContaining({ requestType: 'weather_daily_v1' }));
  });

  it('marks QWeather coverage partial when the forecast misses the requested start date', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      days: [
        {
          forecastStartTime: '2026-08-13T00:00+08:00',
          temperatureMin: { value: 24, unit: '°C' },
          temperatureMax: { value: 31, unit: '°C' },
          daytime: { condition: { text: '晴' } },
        },
        {
          forecastStartTime: '2026-08-14T00:00+08:00',
          temperatureMin: { value: 25, unit: '°C' },
          temperatureMax: { value: 32, unit: '°C' },
          daytime: { condition: { text: '多云' } },
        },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const provider = new QWeatherProvider(new ConfigService({
      QWEATHER_API_HOST: 'api.example.test',
      QWEATHER_PROJECT_ID: 'project-1',
      QWEATHER_KEY_ID: 'key-1',
      QWEATHER_PRIVATE_KEY: 'test-key',
    }), cache as never);
    vi.spyOn(provider as never, 'createJwt').mockReturnValue('test-jwt');

    const result = await provider.getForecast({
      latitude: 31,
      longitude: 121,
      startDate: '2026-08-12',
      endDate: '2026-08-14',
    });

    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.errorCode).toBe('OUTSIDE_FORECAST_WINDOW');
    expect(result.coverage.attribution?.provider).toBe('qweather');
    expect(cache.put).not.toHaveBeenCalled();
  });
});
