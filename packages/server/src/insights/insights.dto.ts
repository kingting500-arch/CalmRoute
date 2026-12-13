import { IsInt, IsString, Length, Min } from 'class-validator';

export class ApplyRecommendationDto {
  @IsInt()
  @Min(1)
  expectedTripRevision!: number;

  @IsString()
  @Length(8, 128)
  idempotencyKey!: string;
}

export class ApplyInsightDto extends ApplyRecommendationDto {
  @IsString() @Length(1, 128) snapshotId!: string;
  @IsString() @Length(1, 512) recommendationId!: string;
}
