import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    try {
      await this.$connect();
    } catch {
      // Keep the process live so /health/ready can report a recoverable 503.
      // Prisma will attempt to reconnect when a later query is issued.
      this.logger.warn('Database unavailable during startup; readiness is degraded');
    }
  }

  async onModuleDestroy() {
    try {
      await this.$disconnect();
    } catch {
      // Shutdown must not hang because the database is already unavailable.
    }
  }
}
