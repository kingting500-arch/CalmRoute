import {
  Body, Controller, Get, Inject, Injectable, InternalServerErrorException, NotFoundException,
  Param, Post, Query, UseGuards, ValidationPipe,
} from '@nestjs/common';
import { IsIn, ValidateIf } from 'class-validator';
import { DemoCloneResponse, SUPPORTED_LOCALES, SupportedLocale } from '@huaixu/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { AnalysisService } from '../analysis/analysis.service';
import { serializeTrip, tripNodeOrderBy } from '../prisma/mappers';
import { PrismaService } from '../prisma/prisma.service';
import { demoData, demos, demoSummary } from './demo-fixtures';
import { OptimizationStore } from './optimization.store';
import { OptimizerService } from './optimizer.service';

class DemoOptions {
  @ValidateIf((_, value) => value !== undefined) @IsIn(SUPPORTED_LOCALES) locale?: SupportedLocale;
}

const demoPipe = new ValidationPipe({ expectedType: DemoOptions, whitelist: true, forbidNonWhitelisted: true, transform: true });

@Injectable()
export class DemoService {
  constructor(private readonly db: PrismaService, private readonly analysis: AnalysisService,
    private readonly optimizer: OptimizerService, private readonly store: OptimizationStore) {}

  async clone(slug: string, userId: string, locale: SupportedLocale = 'zh-CN'): Promise<DemoCloneResponse> {
    const demo = demos.find(item => item.slug === slug);
    if (!demo) throw new NotFoundException('找不到示例行程');
    // Demo routing and solving are entirely local. Commit the clone and its
    // verified preview together so a failed proof cannot leave an orphan trip.
    return this.db.$transaction(async tx => {
      const source = await tx.trip.create({
        data: demoData(demo, userId, locale), include: { nodes: { orderBy: tripNodeOrderBy() } },
      });
      const optimization = await this.store.run(userId, this.analysis.toSnapshot(source), { locale },
        report => this.optimizer.preview(source, { locale }, report), tx);
      if (!optimization.proof || optimization.proof.blockedCountAfter || optimization.engineSource !== 'solver') {
        throw new InternalServerErrorException('示例行程核验未通过');
      }
      const trip = serializeTrip(source);
      return { trip: { ...trip, origin: 'demo', nodes: trip.nodes! }, optimization };
    });
  }
}

@Controller()
export class DemoController {
  constructor(@Inject(DemoService) private readonly service: DemoService) {}

  @Get('demos')
  list(@Query(demoPipe) options: DemoOptions) {
    return demos.map(demo => demoSummary(demo, options.locale ?? 'zh-CN'));
  }

  @Post('trips/from-demo/:slug')
  @UseGuards(JwtAuthGuard)
  clone(@Param('slug') slug: string, @CurrentUser('userId') userId: string, @Body(demoPipe) options: DemoOptions) {
    return this.service.clone(slug, userId, options.locale);
  }
}
