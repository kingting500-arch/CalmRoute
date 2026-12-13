import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { AnalysisService } from './analysis.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';

@Controller('trips')
@UseGuards(JwtAuthGuard)
export class AnalysisController {
  constructor(private analysisService: AnalysisService) {}

  @Get(':id/analysis')
  analyze(@Param('id') id: string, @CurrentUser('userId') userId: string) {
    return this.analysisService.analyze(id, userId);
  }
}
