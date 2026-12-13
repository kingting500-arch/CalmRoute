import { Body, Controller, Get, Inject, Param, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { ApplyRecommendationDto } from './insights.dto';
import { InsightsService } from './insights.service';

const applyRecommendationPipe = new ValidationPipe({
  expectedType: ApplyRecommendationDto,
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

@Controller('trips/:tripId/insights')
@UseGuards(JwtAuthGuard)
export class InsightsController {
  constructor(@Inject(InsightsService) private readonly insights: InsightsService) {}

  @Get()
  getInsights(@Param('tripId') tripId: string, @CurrentUser('userId') userId: string) {
    return this.insights.getInsights(tripId, userId);
  }

  @Post('refresh')
  refresh(@Param('tripId') tripId: string, @CurrentUser('userId') userId: string) {
    return this.insights.refresh(tripId, userId);
  }

  @Post(':snapshotId/recommendations/:recommendationId/apply')
  apply(
    @Param('tripId') tripId: string,
    @Param('snapshotId') snapshotId: string,
    @Param('recommendationId') recommendationId: string,
    @CurrentUser('userId') userId: string,
    @Body(applyRecommendationPipe) dto: ApplyRecommendationDto,
  ) {
    return this.insights.apply(tripId, snapshotId, recommendationId, userId, dto);
  }
}
