import { describe, expect, it } from 'vitest';
import { convertPathToWgs84, gcj02ToWgs84, wgs84ToGcj02 } from './coords';

describe('GCJ-02 map display coordinates', () => {
  it.each([
    ['West Lake', 30.2541, 120.1598, 30.2564304, 120.1551070],
    ['Lingyin Temple', 30.2408, 120.1013, 30.2430727, 120.0964902],
    ['Hangzhou East', 30.2908, 120.2129, 30.2932205, 120.2083554],
    ['Beijing', 39.9102265, 116.4037136, 39.908823, 116.39747],
    ['Chengdu', 30.5728, 104.0668, 30.5752566, 104.0642991],
  ] as const)('aligns %s to sub-metre precision', (_, lat, lng, expectedLat, expectedLng) => {
    const [y, x] = gcj02ToWgs84(lat, lng);
    const metres = (dy: number, dx: number) => 111320 * Math.hypot(dy, dx * Math.cos(lat * Math.PI / 180));
    expect(metres(y - lat, x - lng)).toBeGreaterThan(300);
    expect(metres(y - lat, x - lng)).toBeLessThan(600);
    expect(metres(y - expectedLat, x - expectedLng)).toBeLessThan(0.5);
    const [backLat, backLng] = wgs84ToGcj02(y, x);
    expect(Math.abs(backLat - lat)).toBeLessThan(1e-5);
    expect(Math.abs(backLng - lng)).toBeLessThan(1e-5);
    expect(metres(backLat - lat, backLng - lng)).toBeLessThan(0.5);
  });

  it.each([
    ['Tokyo', 35.6762, 139.6503], ['London', 51.5074, -0.1278], ['New York', 40.7128, -74.006],
    ['South', -1, 105], ['North', 60, 110],
  ] as const)('preserves %s', (_, lat, lng) => {
    expect(gcj02ToWgs84(lat, lng)).toEqual([lat, lng]);
    expect(wgs84ToGcj02(lat, lng)).toEqual([lat, lng]);
  });

  it('converts each vertex in order without changing the provider data', () => {
    const path = [[30.2541, 120.1598], [30.2408, 120.1013], [51.5074, -0.1278]] as const;
    const copy = structuredClone(path);
    expect(convertPathToWgs84(path)).toEqual(copy.map(([y, x]) => gcj02ToWgs84(y, x)));
    expect(path).toEqual(copy);
    expect(convertPathToWgs84([])).toEqual([]);
  });
});
