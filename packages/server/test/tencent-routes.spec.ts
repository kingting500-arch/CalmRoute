import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeTencentPolyline, simplifyPolyline, TencentMapProvider } from '../src/insights/providers/tencent-map.provider';
import type { RouteRequest } from '../src/insights/providers/types';

const mixed: RouteRequest = {
  mode: 'mixed', fromNodeId: 'a', toNodeId: 'b',
  from: { latitude: 30, longitude: 120 }, to: { latitude: 30.03, longitude: 120.02 },
};
const flat = [30, 120, 1234, -2345, 8766, 2345];
const direction = (geometry: object) => Response.json({
  status: 0, result: { routes: [{ duration: 26, distance: 3500, ...geometry }] },
});
function setup(key = 'test') {
  const cache = {
    key: vi.fn((_provider, type) => type),
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn(),
  };
  const provider = new TencentMapProvider(new ConfigService({ TENCENT_MAP_KEY: key }), cache as never);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
  const modes = () => fetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').pop());
  return { provider, cache, fetch, modes };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Tencent route geometry', () => {
  it('accumulates signed deltas at full precision without mutating the flat array', () => {
    const input = [...flat];
    const points = decodeTencentPolyline(input);
    expect(points[0]).toEqual([30, 120]);
    expect(points[1][0]).toBeCloseTo(30.001234, 8);
    expect(points[1][1]).toBeCloseTo(119.997655, 8);
    expect(simplifyPolyline(points)).toEqual([[30, 120], [30.00123, 119.99766], [30.01, 120]]);
    expect(input).toEqual(flat);
  });

  it('rejects malformed delta chains and keeps valid minutes without a usable line', async () => {
    for (const data of [[], [1], [30, 120, 1], [30, NaN], [30, 120, Infinity, 0], [90, 120, 1, 0], [0, 185]]) {
      expect(decodeTencentPolyline(data)).toEqual([]);
    }
    const { provider, fetch, cache } = setup();
    fetch.mockResolvedValueOnce(direction({ polyline: [30, 120, 1, 1] }));
    const { facts } = await provider.getRoutes([{ ...mixed, mode: 'driving' }]);
    expect(facts[0]).toMatchObject({ durationMinutes: 26, source: 'tencent_map' });
    expect(facts[0]).not.toHaveProperty('polyline');
    expect(cache.put.mock.calls[0][0].payload).not.toHaveProperty('polyline');
  });

  it('caps dense paths, keeps rounded endpoints and selects a sharp turn over collinear points', () => {
    const path = Array.from({ length: 1001 }, (_, i): [number, number] =>
      [30.000006 + (i % 2) * 0.001, 120 + i / 10000]);
    const line = simplifyPolyline(path);
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line[0]).toEqual([30.00001, 120]);
    expect(line.at(-1)).toEqual([30.00001, 120.1]);
    expect(simplifyPolyline([[0, 0], [0, 1], [0, 2], [1, 2], [2, 2]], 3))
      .toEqual([[0, 0], [0, 2], [2, 2]]);
  });
});

describe('mixed directions', () => {
  it('walks at the 1500 m threshold and reuses the walking cache with new node IDs', async () => {
    const { provider, fetch, modes, cache } = setup();
    const request = { ...mixed, from: { latitude: 0, longitude: 0 },
      to: { latitude: 1500 / 6371000 * 180 / Math.PI, longitude: 0 } };
    fetch.mockResolvedValueOnce(direction({ polyline: [0, 0, 13490, 0] }));
    const result = await provider.getRoutes([request]);
    const expected = { source: 'tencent_map', confidence: 'high', polyline: [[0, 0], [0.01349, 0]] };
    expect(result.facts[0]).toMatchObject(expected);
    expect(cache.put.mock.calls[0][0]).toMatchObject({ requestType: 'walking_direction', payload: expected });
    cache.get.mockResolvedValueOnce(cache.put.mock.calls[0][0].payload);
    const cached = await provider.getRoutes([{ ...request, mode: 'walking', fromNodeId: 'c' }]);
    expect(cached.facts[0]).toMatchObject({ ...expected, fromNodeId: 'c' });
    expect(cached.coverage.status).toBe('cached');
    expect(modes()).toEqual(['walking']);
  });

  it('decodes each transit step independently and joins only the first line at shared stops', async () => {
    const { provider, fetch, modes } = setup();
    fetch.mockResolvedValueOnce(direction({ steps: [
      { mode: 'WALKING', polyline: [30, 120, 10000, 0] },
      { mode: 'TRANSIT', lines: [{ polyline: [30.01, 120, 10000, 20000] }, { polyline: [20, 90, 1, 2] }] },
      { mode: 'WALKING', polyline: [30.02, 120.02, 10000, 0] },
    ] }));
    const { facts } = await provider.getRoutes([{ ...mixed, mode: 'walking', transportPreference: 'mixed' }]);
    expect(modes()).toEqual(['transit']);
    expect(facts[0]).toMatchObject({
      source: 'tencent_map', confidence: 'high', durationMinutes: 26,
      polyline: [[30, 120], [30.01, 120], [30.02, 120.02], [30.03, 120.02]],
    });
  });

  it.each(['no routes', 'network error'])('drives when transit has %s', async reason => {
    const { provider, fetch, modes, cache } = setup();
    if (reason === 'no routes') fetch.mockResolvedValueOnce(Response.json({ status: 0, result: { routes: [] } }));
    else fetch.mockRejectedValueOnce(new Error('offline'));
    fetch.mockResolvedValueOnce(direction({ polyline: [30, 120, 30000, 20000] }));
    const { facts } = await provider.getRoutes([mixed]);
    expect(modes()).toEqual(['transit', 'driving']);
    expect(facts[0]).toMatchObject({ source: 'tencent_map', polyline: [[30, 120], [30.03, 120.02]] });
    expect(cache.put.mock.calls[0][0].requestType).toBe('driving_direction');
  });

  it('estimates a short walk on timeout and never stores it as a direction', async () => {
    vi.useFakeTimers();
    const { provider, fetch, modes, cache } = setup();
    fetch.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = provider.getRoutes([{ ...mixed, to: { latitude: 30.01, longitude: 120 } }]);
    await vi.advanceTimersByTimeAsync(1500);
    const { facts } = await pending;
    expect(modes()).toEqual(['walking']);
    expect(facts[0]).toMatchObject({ source: 'haversine', confidence: 'low' });
    expect(facts[0]).not.toHaveProperty('polyline');
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('estimates known coordinates without a key and never sends text to Tencent', async () => {
    const { provider, fetch } = setup('');
    const result = await provider.getRoutes([mixed, { ...mixed, from: { location: '西湖' } }]);
    expect(result.coverage.status).toBe('not_configured');
    expect(result.facts).toMatchObject([{ source: 'haversine', confidence: 'low' }]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
