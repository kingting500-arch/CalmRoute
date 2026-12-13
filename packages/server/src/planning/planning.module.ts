import { Module } from '@nestjs/common';
import { TripModule } from '../trip/trip.module';
import { InsightsModule } from '../insights/insights.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { OptimizationHistoryController, OptimizeController, PlanningController } from './planning.controller';
import { OptimizationStore } from './optimization.store';
import { OptimizationChanges } from './optimization-changes.service';
import { DemoController, DemoService } from './demo.controller';
import { ImportController } from './import.controller';
import { ImportService } from './import.service';
import { StatusController } from '../health/status.controller';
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
  controllers: [
    PlanningController, AdjustmentController, OptimizeController, OptimizationHistoryController,
    DemoController, ImportController, StatusController,
  ],
  providers: [
    PlanningService, PlanningWorker, CandidateService, CpaAdapter, AdjustmentService,
    OptimizerService, OptimizerFacts, PlanningBudget, OptimizationStore, OptimizationChanges, DemoService, ImportService,
  ],
})
export class PlanningModule {}
