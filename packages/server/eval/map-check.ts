import { createHash } from 'node:crypto';
import type { TencentMapProvider } from '../src/insights/providers/tencent-map.provider';
import type { PrismaService } from '../src/prisma/prisma.service';

// Shanghai: People's Square to the Bund. Run serially before any other provider work.
const leg = {
  fromNodeId: 'square', toNodeId: 'bund', mode: 'walking' as const,
  from: { latitude: 31.23535, longitude: 121.47524 },
  to: { latitude: 31.24004, longitude: 121.49096 },
};
const coordinates = (point: typeof leg.from) => [point.latitude.toFixed(5), point.longitude.toFixed(5)];
const normalized = { from: coordinates(leg.from), to: coordinates(leg.to), mode: leg.mode };
const cacheKey = createHash('sha256')
  .update('v2:tencent_map:walking_direction:' + JSON.stringify(normalized)).digest('hex');

type Direction = { duration?: number; distance?: number };
type Result = { rawMinutes: number | null; minutes: number | null; versionedHit: boolean; ok: boolean };

export async function checkMap(map: TencentMapProvider, db: PrismaService): Promise<Result> {
  const result: Result = { rawMinutes: null, minutes: null, versionedHit: false, ok: false };
  const original = globalThis.fetch;
  let requests = 0;
  const read = async () => {
    try {
      globalThis.fetch = async (input, init) => {
        requests++;
        const response = await original(input, init);
        if (response.ok && requests === 1) {
          const body: { status?: number; result?: { routes?: Direction[] } } = await response.clone().json();
          const route = body.status === 0 && body.result?.routes?.find(({ duration, distance }) =>
            typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 && (distance === undefined
              ? duration > 0 : Number.isFinite(distance) && distance >= 0));
          if (route) result.rawMinutes = route.duration ?? null;
        }
        return response;
      };
      return await map.getRoutes([leg]);
    } finally {
      globalThis.fetch = original;
    }
  };

  const cold = await read();
  const fact = cold.facts[0];
  if (cold.coverage.status !== 'complete' || fact?.source !== 'tencent_map' || requests !== 1) return result;
  result.minutes = fact.durationMinutes;
  const cached = await db.providerCache.findUnique({ where: { cacheKey } });
  if (cached?.provider !== 'tencent_map' || cached.requestType !== 'walking_direction'
    || cached.expiresAt.getTime() <= Date.now()
    || (cached.payload as { durationMinutes?: number } | null)?.durationMinutes !== result.minutes) return result;

  const warm = await read();
  result.versionedHit = requests === 1 && warm.coverage.status === 'cached'
    && warm.facts[0]?.source === 'tencent_map' && warm.facts[0].durationMinutes === result.minutes;
  result.ok = result.versionedHit && result.rawMinutes !== null && result.rawMinutes > 0
    && Math.max(1, Math.round(result.rawMinutes)) === result.minutes;
  return result;
}
