import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, Matches, Min, MaxLength } from 'class-validator';
import { RFC3339_PATTERN, SUPPORTED_LOCALES, SupportedLocale } from '@huaixu/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { AdjustmentService } from './adjustment.service';

class PreviewDto {
  @IsInt() @Min(1) expectedRevision!: number;
  @IsIn(['later', 'relax', 'replace', 'text', 'delay30']) action!: 'later' | 'relax' | 'replace' | 'text' | 'delay30';
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,96}$/) idempotencyKey!: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) selectedDate?: string;
  @IsOptional() @IsString() @MaxLength(80) nodeId?: string;
  @IsOptional() @Matches(RFC3339_PATTERN) fromTime?: string;
  @IsOptional() @IsString() @MaxLength(120) text?: string;
  @IsOptional() @IsIn(SUPPORTED_LOCALES) locale?: SupportedLocale;
}
class ApplyDto { @IsInt() @Min(1) expectedRevision!: number; }
@Controller('trips/:tripId')
@UseGuards(JwtAuthGuard)
export class AdjustmentController {
  constructor(private readonly service: AdjustmentService) {}
  @Post(['adjustments', 'adjustments/propose'])
  propose(@Param('tripId') trip: string, @CurrentUser('userId') user: string, @Body() dto: PreviewDto) {
    return this.service.propose(trip, user, dto.expectedRevision, dto.action, dto.idempotencyKey,
      dto.selectedDate, dto.nodeId, dto.text, dto.locale ?? 'zh-CN', dto.fromTime);
  }
  @Post('adjustments/:id/apply') apply(@Param('tripId') trip: string, @Param('id') id: string, @CurrentUser('userId') user: string, @Body() dto: ApplyDto) { return this.service.apply(trip, id, user, dto.expectedRevision); }
  @Post('changes/:id/undo') undo(@Param('tripId') trip: string, @Param('id') id: string, @CurrentUser('userId') user: string) { return this.service.undo(trip, id, user); }
}
