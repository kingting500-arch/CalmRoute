import { Module } from '@nestjs/common';
import { TripModule } from '../trip/trip.module';
import { InsightsModule } from '../insights/insights.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { OptimizeController, PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';
import { PlanningWorker } from './planning.worker';
import { CandidateService } from './candidate.service';
import { CpaAdapter } from './cpa.adapter';
import { AdjustmentController } from './adjustment.controller';
import { AdjustmentService } from './adjustment.service';
import { OptimizerService } from './optimizer.service';
import { OptimizerFacts } from './optimizer-facts';
import { PlanningBudget } from './quota-policy';

@Module({
  imports: [TripModule, InsightsModule, AnalysisModule],
  controllers: [PlanningController, AdjustmentController, OptimizeController],
  providers: [
    PlanningService, PlanningWorker, CandidateService, CpaAdapter, AdjustmentService,
    OptimizerService, OptimizerFacts, PlanningBudget,
  ],
})
export class PlanningModule {}
