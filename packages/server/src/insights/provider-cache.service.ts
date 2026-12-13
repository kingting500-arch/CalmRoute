import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ProviderAttribution } from '@huaixu/shared';
import { PrismaService } from '../prisma/prisma.service';

// Bump when normalized facts change so previous entries can expire in place.
export const PROVIDER_CACHE_VERSION = 'v2';

@Injectable()
export class ProviderCacheService {
  constructor(private readonly prisma: PrismaService) {}

  key(provider: string, requestType: string, input: unknown): string {
    const route = provider === 'tencent_map'
      && (requestType.endsWith('_direction') || requestType === 'route_matrix' || requestType === 'waypoint_order');
    const prefix = route || provider === 'qweather' ? `${PROVIDER_CACHE_VERSION}:` : '';
    return createHash('sha256')
      .update(`${prefix}${provider}:${requestType}:${JSON.stringify(input)}`)
      .digest('hex');
  }

  async get<T>(cacheKey: string): Promise<T | null> {
    const record = await this.prisma.providerCache.findUnique({ where: { cacheKey } });
    if (!record || record.expiresAt.getTime() <= Date.now()) return null;
    return record.payload as unknown as T;
  }

  async put<T>(params: {
    provider: string;
    requestType: string;
    cacheKey: string;
    payload: T;
    ttlMs: number;
    attribution?: ProviderAttribution;
  }): Promise<void> {
    await this.prisma.providerCache.upsert({
      where: { cacheKey: params.cacheKey },
      create: {
        provider: params.provider,
        requestType: params.requestType,
        cacheKey: params.cacheKey,
        payload: params.payload as Prisma.InputJsonValue,
        attribution: params.attribution as unknown as Prisma.InputJsonValue | undefined,
        expiresAt: new Date(Date.now() + params.ttlMs),
      },
      update: {
        payload: params.payload as Prisma.InputJsonValue,
        attribution: params.attribution as unknown as Prisma.InputJsonValue | undefined,
        expiresAt: new Date(Date.now() + params.ttlMs),
      },
    });
  }
}
