import { IsInt, IsOptional, IsString, MaxLength, Min, IsIn, Matches } from 'class-validator';

export class CreateSessionDto {
  @IsOptional() @IsString() @MaxLength(1200) prompt?: string;
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,96}$/) idempotencyKey!: string;
}
export class AnswerDto {
  @IsInt() @Min(1) expectedVersion!: number;
  @IsIn(['destination', 'duration', 'dates', 'mood', 'transport', 'companions', 'lateStart', 'notes', 'constraints']) questionId!: string;
  @IsString() @MaxLength(1200) value!: string;
}
export class GenerateDto {
  @IsInt() @Min(1) expectedVersion!: number;
  @IsString() @MaxLength(96) idempotencyKey!: string;
}
export class AdoptDto {
  @IsInt() @Min(1) draftVersion!: number;
  @IsOptional() @IsString() @MaxLength(10) startDate?: string;
}
export class FeedbackDto {
  @IsInt() @Min(1) draftVersion!: number;
  @IsIn(['yes', 'no']) fit!: 'yes' | 'no';
  @IsOptional() @IsIn(['too_busy', 'too_generic', 'places', 'other']) reason?: 'too_busy' | 'too_generic' | 'places' | 'other';
}
