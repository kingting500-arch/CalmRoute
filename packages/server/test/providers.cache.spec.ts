import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import { ProviderCacheService } from '../src/insights/provider-cache.service';

function legacyHash(provider: string, requestType: string, input: unknown): string {
  return createHash('sha256')
    .update(`${provider}:${requestType}:${JSON.stringify(input)}`)
    .digest('hex');
}

describe('ProviderCacheService version isolation', () => {
  it.each(['geocode', 'planning_candidates_v2'])('preserves existing %s keys', requestType => {
    const cache = new ProviderCacheService({} as never);
    const input = { city: '上海', keyword: '外滩' };
    expect(cache.key('tencent_map', requestType, input)).toBe(legacyHash('tencent_map', requestType, input));
  });

  it.each([
    ['tencent_map', 'route_matrix'],
    ['tencent_map', 'walking_direction'],
    ['tencent_map', 'driving_direction'],
    ['tencent_map', 'transit_direction'],
    ['tencent_map', 'waypoint_order'],
    ['qweather', 'weather_daily_v1'],
  ])('isolates %s/%s with v3 for directions only', async (provider, requestType) => {
    const input = { latitude: '31.2300', longitude: '121.4700' };
    const legacyKey = legacyHash(provider, requestType, input);
    const ttlMs = 24 * 60 * 60 * 1_000;
    const legacy = { payload: { stale: true }, expiresAt: new Date(Date.now() + ttlMs) };
    type Row = { payload: unknown; expiresAt: Date };
    const records = new Map<string, Row>([[legacyKey, legacy]]);
    const providerCache = {
      findUnique: ({ where }: { where: { cacheKey: string } }) => records.get(where.cacheKey) ?? null,
      upsert: ({ create }: { create: Row & { cacheKey: string } }) => records.set(create.cacheKey, create),
    };
    const cache = new ProviderCacheService({ providerCache } as never);
    const cacheKey = cache.key(provider, requestType, input);
    const version = requestType.endsWith('_direction') ? 'v3' : 'v2';
    expect(cacheKey).toBe(legacyHash(`${version}:${provider}`, requestType, input));
    expect(cacheKey).not.toBe(legacyKey);
    await expect(cache.get(cacheKey)).resolves.toBeNull();

    const payload = provider === 'qweather' ? [{ adverse: true }] : { durationMinutes: 45 };
    await cache.put({ provider, requestType, cacheKey, payload, ttlMs });
    await expect(cache.get(cache.key(provider, requestType, input))).resolves.toEqual(payload);
    expect(records.get(legacyKey)).toBe(legacy);
  });
});
