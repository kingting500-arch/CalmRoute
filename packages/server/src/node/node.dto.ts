import { ArrayNotEmpty, IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { NodeType, RFC3339_PATTERN } from '@huaixu/shared';

export class CreateNodeDto {
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(1) expectedRevision?: number;
  @IsEnum(NodeType)
  type!: NodeType;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @Matches(RFC3339_PATTERN, { message: 'startTime must be RFC3339 with an explicit offset or Z' })
  startTime!: string;

  @Matches(RFC3339_PATTERN, { message: 'endTime must be RFC3339 with an explicit offset or Z' })
  endTime!: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class UpdateNodeDto {
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(1) expectedRevision?: number;
  @ValidateIf((_, value) => value !== undefined) @IsBoolean() isLocked?: boolean;
  @IsOptional()
  @IsEnum(NodeType)
  type?: NodeType;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsOptional()
  @Matches(RFC3339_PATTERN, { message: 'startTime must be RFC3339 with an explicit offset or Z' })
  startTime?: string;

  @IsOptional()
  @Matches(RFC3339_PATTERN, { message: 'endTime must be RFC3339 with an explicit offset or Z' })
  endTime?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class ReorderNodesDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  orderedIds!: string[];
}
