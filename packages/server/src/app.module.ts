import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { TripModule } from './trip/trip.module';
import { NodeModule } from './node/node.module';
import { AnalysisModule } from './analysis/analysis.module';
import { ShareModule } from './share/share.module';
import { InsightsModule } from './insights/insights.module';
import { HealthModule } from './health/health.module';
import { PlanningModule } from './planning/planning.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    TripModule,
    NodeModule,
    AnalysisModule,
    ShareModule,
    InsightsModule,
    HealthModule,
    PlanningModule,
  ],
})
export class AppModule {}
