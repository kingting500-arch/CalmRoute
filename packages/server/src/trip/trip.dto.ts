import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { ISO_DATE_PATTERN } from '@huaixu/shared';
import { CreateNodeDto } from '../node/node.dto';

export class CreateTripDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  destination?: string;

  @Matches(ISO_DATE_PATTERN, { message: 'startDate must use YYYY-MM-DD' })
  startDate!: string;

  @Matches(ISO_DATE_PATTERN, { message: 'endDate must use YYYY-MM-DD' })
  endDate!: string;

  @IsOptional()
  @IsString()
  timeZone?: string;

  @IsOptional()
  @IsString()
  coverImage?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateNodeDto)
  initialNodes?: CreateNodeDto[];
}

export class UpdateTripDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  destination?: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'startDate must use YYYY-MM-DD' })
  startDate?: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'endDate must use YYYY-MM-DD' })
  endDate?: string;

  @IsOptional()
  @IsString()
  timeZone?: string;

  @IsOptional()
  @IsString()
  coverImage?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @IsIn(['draft', 'active', 'completed', 'archived'])
  status?: string;
}

export class ShareTripDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number;
}
