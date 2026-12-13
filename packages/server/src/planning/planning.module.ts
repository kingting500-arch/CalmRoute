import { Module } from '@nestjs/common';
import { TripModule } from '../trip/trip.module';
import { InsightsModule } from '../insights/insights.module';
import { PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';
import { PlanningWorker } from './planning.worker';
import { CandidateService } from './candidate.service';
import { CpaAdapter } from './cpa.adapter';
import { AdjustmentController } from './adjustment.controller';
import { AdjustmentService } from './adjustment.service';

@Module({ imports: [TripModule, InsightsModule], controllers: [PlanningController, AdjustmentController], providers: [PlanningService, PlanningWorker, CandidateService, CpaAdapter, AdjustmentService] })
export class PlanningModule {}
