import { Module } from '@nestjs/common';
import { AnalysisModule } from '../analysis/analysis.module';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';
import { ProviderCacheService } from './provider-cache.service';
import { QWeatherProvider } from './providers/qweather.provider';
import { TencentMapProvider } from './providers/tencent-map.provider';

@Module({
  imports: [AnalysisModule],
  controllers: [InsightsController],
  providers: [InsightsService, ProviderCacheService, TencentMapProvider, QWeatherProvider],
  exports: [InsightsService, ProviderCacheService, TencentMapProvider, QWeatherProvider],
})
export class InsightsModule {}
