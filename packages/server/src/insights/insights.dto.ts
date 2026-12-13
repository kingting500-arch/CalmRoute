import { IsInt, IsString, Length, Min } from 'class-validator';

export class ApplyRecommendationDto {
  @IsInt()
  @Min(1)
  expectedTripRevision!: number;

  @IsString()
  @Length(8, 128)
  idempotencyKey!: string;
}
