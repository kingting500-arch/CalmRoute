import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { AdoptDto, AnswerDto, CreateSessionDto, GenerateDto, FeedbackDto } from './planning.dto';
import { PlanningService } from './planning.service';
import { OptimizeOptions, OptimizerService } from './optimizer.service';

class OptimizeDto implements OptimizeOptions {
  @IsOptional() @IsInt() @Min(1) expectedRevision?: number;
  @IsOptional() @IsIn(['zh-CN', 'zh-TW', 'en']) locale?: OptimizeOptions['locale'];
  @IsOptional() @IsIn(['relaxed', 'balanced', 'compact']) pace?: OptimizeOptions['pace'];
}

const optimizePipe = new ValidationPipe({ expectedType: OptimizeDto, whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('trips')
@UseGuards(JwtAuthGuard)
export class OptimizeController {
  constructor(@Inject(OptimizerService) private readonly optimizer: OptimizerService) {}

  @Post(':id/optimize')
  optimize(@Param('id') id: string, @CurrentUser('userId') user: string, @Body(optimizePipe) dto: OptimizeDto) {
    return this.optimizer.optimize(id, user, dto);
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
