import { Body, Controller, Inject, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString,
  Matches, Max, MaxLength, Min, NotContains, ValidateNested,
} from 'class-validator';
import {
  ISO_DATE_PATTERN, NodeType, SUPPORTED_LOCALES, type ImportCommitRequest, type ImportCommitRow,
  type ImportExtractRequest, type InsightConfidence, type SupportedLocale,
} from '@huaixu/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { ImportService } from './import.service';

class ExtractDto implements ImportExtractRequest {
  @IsString() @Matches(/\S/) @NotContains('\0') @MaxLength(6000) text!: string;
  @IsOptional() @IsString() @NotContains('\0') @MaxLength(120) destination?: string;
  @IsOptional() @IsIn(SUPPORTED_LOCALES) locale?: SupportedLocale;
}

class RowDto implements ImportCommitRow {
  @IsInt() @Min(1) dayIndex!: number;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) start!: string;
  @Matches(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/) end!: string;
  @IsString() @Matches(/\S/) @NotContains('\0') @MaxLength(120) title!: string;
  @IsOptional() @IsEnum(NodeType) type?: NodeType;
  @IsOptional() @IsBoolean() isLocked?: boolean;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsString() quote?: string;
  @IsOptional() @IsBoolean() timeEstimated?: boolean;
  @IsOptional() @IsIn(['high', 'medium', 'low']) confidence?: InsightConfidence;
}

class CommitDto implements ImportCommitRequest {
  @IsString() @Matches(/\S/) @NotContains('\0') draftId!: string;
  @Matches(ISO_DATE_PATTERN) startDate!: string;
  @IsOptional() @IsString() @NotContains('\0') @MaxLength(80) title?: string;
  @IsOptional() @IsString() @NotContains('\0') @MaxLength(120) destination?: string;
  @IsArray() @ArrayNotEmpty() @Type(() => RowDto) @ValidateNested({ each: true }) rows!: RowDto[];
}

const options = { whitelist: true, forbidNonWhitelisted: true, transform: true };

@Controller('import')
@UseGuards(JwtAuthGuard)
export class ImportController {
  constructor(@Inject(ImportService) private readonly service: ImportService) {}

  @Post('extract')
  extract(
    @CurrentUser('userId') userId: string,
    @Body(new ValidationPipe({ ...options, expectedType: ExtractDto })) dto: ExtractDto,
  ) {
    return this.service.extract(userId, dto);
  }

  @Post('commit')
  commit(
    @CurrentUser('userId') userId: string,
    @Body(new ValidationPipe({ ...options, expectedType: CommitDto })) dto: CommitDto,
  ) {
    return this.service.commit(userId, dto);
  }
}
