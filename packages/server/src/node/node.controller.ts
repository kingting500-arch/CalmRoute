import { Controller, Post, Patch, Delete, Body, Param, UseGuards } from '@nestjs/common';
import { NodeService } from './node.service';
import { CreateNodeDto, UpdateNodeDto, ReorderNodesDto } from './node.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';

@Controller()
@UseGuards(JwtAuthGuard)
export class NodeController {
  constructor(private nodeService: NodeService) {}

  @Post('trips/:tripId/nodes')
  create(
    @Param('tripId') tripId: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateNodeDto,
  ) {
    return this.nodeService.create(tripId, userId, dto);
  }

  @Patch('nodes/:id')
  update(
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateNodeDto,
  ) {
    return this.nodeService.update(id, userId, dto);
  }

  @Delete('nodes/:id')
  remove(@Param('id') id: string, @CurrentUser('userId') userId: string) {
    return this.nodeService.remove(id, userId);
  }

  @Patch('trips/:tripId/nodes/reorder')
  reorder(
    @Param('tripId') tripId: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: ReorderNodesDto,
  ) {
    return this.nodeService.reorder(tripId, userId, dto.orderedIds);
  }

  // Keep the static /reorder route above this parameterized one.
  @Patch('trips/:tripId/nodes/:id')
  updateInTrip(
    @Param('tripId') tripId: string,
    @Param('id') id: string,
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateNodeDto,
  ) {
    return this.nodeService.update(id, userId, dto, tripId);
  }
}
