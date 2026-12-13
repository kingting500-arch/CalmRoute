import { Controller, Get, Post, Patch, Delete, Body, Param, UseGuards } from '@nestjs/common';
import { TripService } from './trip.service';
import { CreateTripDto, ShareTripDto, UpdateTripDto } from './trip.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';

@Controller('trips')
@UseGuards(JwtAuthGuard)
export class TripController {
  constructor(private tripService: TripService) {}

  @Get()
  findAll(@CurrentUser('userId') userId: string) {
    return this.tripService.findAll(userId);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser('userId') userId: string) {
    return this.tripService.findOne(id, userId);
  }

  @Post()
  create(@CurrentUser('userId') userId: string, @Body() dto: CreateTripDto) {
    return this.tripService.create(userId, dto);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateTripDto,
  ) {
    return this.tripService.update(id, userId, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser('userId') userId: string) {
    return this.tripService.remove(id, userId);
  }

  /**
   * Idempotent: lazily creates a shareToken if absent and returns it.
   * Used by the client before invoking WX's native share sheet so the
   * share URL always points at a valid token.
   */
  @Post(':id/share')
  async ensureShareToken(
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: ShareTripDto,
  ) {
    return this.tripService.ensureShareToken(id, userId, dto?.expiresInDays);
  }

  /** Replaces the current token immediately; the previous public link becomes invalid. */
  @Post(':id/share/rotate')
  rotateShareToken(
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: ShareTripDto,
  ) {
    return this.tripService.rotateShareToken(id, userId, dto?.expiresInDays);
  }

  /** Idempotently disables public access to this trip. */
  @Delete(':id/share')
  revokeShareToken(
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
  ) {
    return this.tripService.revokeShareToken(id, userId);
  }
}
