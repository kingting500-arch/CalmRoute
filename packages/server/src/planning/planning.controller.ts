import { Body, Controller, Delete, Get, Headers, Inject, Param, Patch, Post, Sse, UseGuards, ValidationPipe } from '@nestjs/common';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsString, Matches, MaxLength, Min, ValidateIf } from 'class-validator';
import { ApplyOptimizationRequest, PreviewOptimizationRequest, SUPPORTED_LOCALES, UndoOptimizationRequest } from '@huaixu/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { AdoptDto, AnswerDto, CreateSessionDto, GenerateDto, FeedbackDto } from './planning.dto';
import { PlanningService } from './planning.service';
import { OptimizeOptions, OptimizerService } from './optimizer.service';
import { OptimizationStore } from './optimization.store';
import { OptimizationChanges } from './optimization-changes.service';

const optional = () => ValidateIf((_, value) => value !== undefined);

class OptimizeDto implements OptimizeOptions {
  @optional() @IsInt() @Min(1) expectedRevision?: number;
  @optional() @IsIn(SUPPORTED_LOCALES) locale?: OptimizeOptions['locale'];
  @optional() @IsIn(['relaxed', 'balanced', 'compact']) pace?: OptimizeOptions['pace'];
  @optional() @IsString() @MaxLength(120) preference?: string;
  @optional() @Matches(/^[A-Za-z0-9_-]{1,96}$/) idempotencyKey?: string;
  @optional() @IsBoolean() stream?: boolean;
}

class PreviewDto implements PreviewOptimizationRequest {
  @IsArray() @ArrayUnique() @IsString({ each: true }) changeIds!: string[];
  @optional() @IsIn(SUPPORTED_LOCALES) locale?: OptimizeOptions['locale'];
}

class ApplyDto implements ApplyOptimizationRequest {
  @IsInt() @Min(1) expectedRevision!: number;
  @optional() @IsIn(SUPPORTED_LOCALES) locale?: OptimizeOptions['locale'];
  @optional() @IsArray() @ArrayUnique() @IsString({ each: true }) changeIds?: string[];
  @optional() @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsInt({ each: true }) @Min(0, { each: true })
  selectedOpIndices?: number[];
}

class UndoDto implements UndoOptimizationRequest {
  @optional() @IsInt() @Min(1) expectedRevision?: number;
}

const validate = (expectedType: typeof OptimizeDto | typeof PreviewDto | typeof ApplyDto | typeof UndoDto) =>
  new ValidationPipe({ expectedType, whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('trips')
@UseGuards(JwtAuthGuard)
export class OptimizeController {
  constructor(@Inject(OptimizerService) private readonly optimizer: OptimizerService) {}

  @Post(':id/optimize')
  optimize(@Param('id') id: string, @CurrentUser('userId') user: string, @Body(validate(OptimizeDto)) dto: OptimizeDto) {
    return this.optimizer.optimize(id, user, dto);
  }
}

@Controller('trips/:id/optimize/:optId')
@UseGuards(JwtAuthGuard)
export class OptimizationHistoryController {
  constructor(@Inject(OptimizationStore) private readonly store: OptimizationStore,
    @Inject(OptimizationChanges) private readonly changes: OptimizationChanges) {}

  @Get()
  get(@Param('id') id: string, @Param('optId') optId: string, @CurrentUser('userId') user: string) {
    return this.store.get(id, optId, user);
  }

  @Sse('stream')
  stream(@Param('id') id: string, @Param('optId') optId: string, @CurrentUser('userId') user: string,
    @Headers('last-event-id') lastId?: string) {
    return this.store.stream(id, optId, user, lastId);
  }

  @Post('preview')
  preview(@Param('id') id: string, @Param('optId') optId: string, @CurrentUser('userId') user: string,
    @Body(validate(PreviewDto)) dto: PreviewDto) {
    return this.changes.preview(id, optId, user, dto);
  }

  @Post('apply')
  apply(@Param('id') id: string, @Param('optId') optId: string, @CurrentUser('userId') user: string,
    @Body(validate(ApplyDto)) dto: ApplyDto) {
    return this.changes.apply(id, optId, user, dto);
  }

  @Post('undo')
  undo(@Param('id') id: string, @Param('optId') optId: string, @CurrentUser('userId') user: string,
    @Body(validate(UndoDto)) dto: UndoDto) {
    return this.changes.undo(id, optId, user, dto.expectedRevision);
  }
}

@Controller('planning')
@UseGuards(JwtAuthGuard)
export class PlanningController {
  constructor(private readonly service: PlanningService) {}
  @Get('home') home(@CurrentUser('userId') user: string) { return this.service.home(user); }
  @Post('sessions') create(@CurrentUser('userId') user: string, @Body() dto: CreateSessionDto) { return this.service.create(user, dto); }
  @Get('sessions/:id') get(@Param('id') id: string, @CurrentUser('userId') user: string) { return this.service.get(id, user); }
  @Patch('sessions/:id/answers') answer(@Param('id') id: string, @CurrentUser('userId') user: string, @Body() dto: AnswerDto) { return this.service.answer(id, user, dto); }
  @Post('sessions/:id/generate') generate(@Param('id') id: string, @CurrentUser('userId') user: string, @Body() dto: GenerateDto) { return this.service.generate(id, user, dto); }
  @Post('sessions/:id/adopt') adopt(@Param('id') id: string, @CurrentUser('userId') user: string, @Body() dto: AdoptDto) { return this.service.adopt(id, user, dto); }
  @Post('sessions/:id/feedback') feedback(@Param('id') id: string, @CurrentUser('userId') user: string, @Body() dto: FeedbackDto) { return this.service.feedback(id, user, dto); }
  @Delete('sessions/:id') remove(@Param('id') id: string, @CurrentUser('userId') user: string) { return this.service.remove(id, user); }
  @Get('jobs/:id') job(@Param('id') id: string, @CurrentUser('userId') user: string) { return this.service.getJob(id, user); }
  @Post('jobs/:id/cancel') cancel(@Param('id') id: string, @CurrentUser('userId') user: string) { return this.service.cancel(id, user); }
}
