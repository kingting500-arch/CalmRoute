import { Controller, Get, Header, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { GatewayStatus } from '@huaixu/shared';
import { CpaAdapter } from '../planning/cpa.adapter';
import { PrismaService } from '../prisma/prisma.service';

@Controller('status')
export class StatusController {
  constructor(
    @Inject(CpaAdapter) private readonly cpa: CpaAdapter,
    @Inject(PrismaService) private readonly db: PrismaService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(): Promise<GatewayStatus> {
    const now = Date.now();
    const groups = await this.db.aiCall.groupBy({
      by: ['status'],
      where: { createdAt: { gte: new Date(now - 3_600_000), lte: new Date(now) } },
      _count: { _all: true },
      _sum: { latencyMs: true },
    }).catch(() => { throw new ServiceUnavailableException('Gateway metrics unavailable'); });
    let count = 0, successes = 0, latency = 0;
    for (const group of groups) {
      count += group._count._all;
      if (group.status === 'success') successes += group._count._all;
      latency += group._sum.latencyMs ?? 0;
    }
    return {
      configured: this.cpa.configured,
      circuitBreaker: this.cpa.circuitBreaker,
      lastHour: {
        count,
        successRate: count ? successes / count : null,
        avgLatencyMs: count ? latency / count : null,
      },
    };
  }
}
