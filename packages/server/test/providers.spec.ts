import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { QWeatherProvider } from '../src/insights/providers/qweather.provider';
import { TencentMapProvider } from '../src/insights/providers/tencent-map.provider';

describe('external provider degradation', () => {
  const cache = { get: vi.fn(), put: vi.fn(), key: vi.fn().mockReturnValue('cache-key') };

  it('does not call Tencent Maps without a server-side key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new TencentMapProvider(new ConfigService({}), cache as never);
    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b',
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    }]);
    expect(result.coverage.status).toBe('not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('does not call QWeather without the complete JWT environment', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new QWeatherProvider(new ConfigService({ QWEATHER_API_HOST: 'example.test' }), cache as never);
    const result = await provider.getForecast({ latitude: 31, longitude: 121, startDate: '2026-08-12', endDate: '2026-08-13' });
    expect(result.coverage.status).toBe('not_configured');
    expect(result.coverage.attribution?.provider).toBe('qweather');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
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
        result: { rows: [{ elements: [{ distance: 1200, duration: 600 }] }] },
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
    fetchSpy.mockRestore();
  });

  it('uses the requested road mode in both the Tencent request and cache key', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    cache.key.mockReturnValue('walking-cache-key');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      status: 0,
      result: { rows: [{ elements: [{ distance: 800, duration: 540 }] }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);

    await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b', mode: 'walking',
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    }]);

    expect(cache.key).toHaveBeenCalledWith('tencent_map', 'route_matrix', expect.objectContaining({ mode: 'walking' }));
    expect(fetchSpy.mock.calls[0][0]).toContain('mode=walking');
    fetchSpy.mockRestore();
  });

  it('uses Tencent transit directions for public transport preferences', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    cache.key.mockReturnValue('transit-cache-key');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      status: 0,
      result: { routes: [{ distance: 9000, duration: 1800 }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: 'server-only-secret' }), cache as never);

    const result = await provider.getRoutes([{
      fromNodeId: 'a', toNodeId: 'b', transportPreference: 'public',
      from: { latitude: 31, longitude: 121 }, to: { latitude: 31.1, longitude: 121.1 },
    }]);

    expect(result.facts[0].durationMinutes).toBe(30);
    expect(cache.key).toHaveBeenCalledWith('tencent_map', 'transit_direction', expect.objectContaining({ mode: 'transit' }));
    expect(fetchSpy.mock.calls[0][0]).toContain('/ws/direction/v1/transit?');
    fetchSpy.mockRestore();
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
        result: { rows: [{ elements: [{ distance: 1800, duration: 900 }] }] },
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
    expect(fetchSpy.mock.calls.filter(call => String(call[0]).includes('/ws/geocoder/v1/'))).toHaveLength(2);
    expect(fetchSpy.mock.calls.some(call => String(call[0]).includes('/ws/distance/v1/matrix'))).toBe(true);
    fetchSpy.mockRestore();
  });

  it('uses Tencent waypoint ordering to emit a non-destructive reorder fact', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      return new Response(JSON.stringify(url.includes('/ws/direction/v1/driving')
        ? {
            status: 0,
            result: { routes: [{ distance: 15_000, duration: 3_600, waypoint_order: [1, 0] }] },
          }
        : {
            status: 0,
            result: { rows: [{ elements: [{ distance: 10_000, duration: 3_600 }] }] },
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
    expect(result.optimizations[0].estimatedSavingsMinutes).toBeGreaterThanOrEqual(15);
    expect(fetchSpy.mock.calls.some(call => String(call[0]).includes('waypoint_order=1'))).toBe(true);
    fetchSpy.mockRestore();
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
    fetchSpy.mockRestore();
  });

  it('marks QWeather coverage partial when the forecast misses the requested start date', async () => {
    cache.get.mockResolvedValue(null);
    cache.put.mockResolvedValue(undefined);
    cache.put.mockClear();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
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
    fetchSpy.mockRestore();
  });
});
