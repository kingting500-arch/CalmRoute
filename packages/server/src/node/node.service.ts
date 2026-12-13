import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalysisService } from '../analysis/analysis.service';
import { assertNodeWindow, parseRfc3339 } from '../common/date-contract';
import { PrismaService } from '../prisma/prisma.service';
import { jsonObject, serializeNode } from '../prisma/mappers';
import { CreateNodeDto, UpdateNodeDto } from './node.dto';

@Injectable()
export class NodeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analysisService: AnalysisService,
  ) {}

  async create(tripId: string, userId: string, dto: CreateNodeDto) {
    const trip = await this.verifyTripOwnership(tripId, userId);
    const startTime = parseRfc3339(dto.startTime, 'startTime');
    const endTime = parseRfc3339(dto.endTime, 'endTime');
    assertNodeWindow(startTime, endTime);

    const created = await this.prisma.$transaction(async tx => {
      await this.claimRevision(tx, tripId, dto.expectedRevision ?? trip.revision);
      const maxOrder = await tx.tripNode.aggregate({ where: { tripId }, _max: { sortOrder: true } });
      const node = await tx.tripNode.create({
        data: {
          type: dto.type,
          title: dto.title.trim(),
          location: dto.location?.trim() ?? '',
          latitude: dto.latitude,
          longitude: dto.longitude,
          startTime,
          endTime,
          notes: dto.notes ?? '',
          metadata: (dto.metadata ?? {}) as Prisma.InputJsonObject,
          sortOrder: (maxOrder._max.sortOrder ?? -1) + 1,
          tripId,
        },
      });
      return node;
    });

    const derived = await this.analysisService.recomputeAndPersist(tripId);
    return { node: serializeNode(created), tripId, ...derived };
  }

  async update(id: string, userId: string, dto: UpdateNodeDto, tripId?: string) {
    const existing = await this.prisma.tripNode.findUnique({
      where: { id },
      include: { trip: { select: { id: true, userId: true, revision: true } } },
    });
    if (!existing || (tripId && existing.trip.id !== tripId)) throw new NotFoundException('Node not found');
    if (existing.trip.userId !== userId) throw new ForbiddenException();

    let metadata = dto.metadata;
    if (dto.isLocked !== undefined) {
      metadata = { ...jsonObject(existing.metadata), ...metadata };
      if (['done', 'skipped'].includes(String(metadata.executionStatus))) throw new ConflictException('此安排已经结束');
      // A booking's anchor and its transfer reserve also count as locks in the solver.
      // Keep them dormant while unlocked so re-locking restores the original reserve.
      const keys = ['anchorKind', 'fixedAnchor', 'bufferMinutes'];
      if (dto.isLocked) {
        const saved = jsonObject(metadata.unlockedAnchor as Prisma.JsonValue);
        for (const key of keys) if (saved[key] !== undefined) metadata[key] = saved[key];
        delete metadata.unlockedAnchor;
      } else {
        const saved: Record<string, unknown> = {};
        for (const key of keys) {
          if (metadata[key] !== undefined) saved[key] = metadata[key];
          delete metadata[key];
        }
        if (Object.keys(saved).length) metadata.unlockedAnchor = saved;
      }
      metadata.isLocked = metadata.locked = dto.isLocked;
    }
    const startTime = dto.startTime ? parseRfc3339(dto.startTime, 'startTime') : existing.startTime;
    const endTime = dto.endTime ? parseRfc3339(dto.endTime, 'endTime') : existing.endTime;
    assertNodeWindow(startTime, endTime);
    const updated = await this.prisma.$transaction(async tx => {
      await this.claimRevision(tx, existing.trip.id, dto.expectedRevision ?? existing.trip.revision);
      const node = await tx.tripNode.update({
        where: { id },
        data: {
          type: dto.type,
          title: dto.title?.trim(),
          location: dto.location?.trim(),
          latitude: dto.latitude,
          longitude: dto.longitude,
          startTime: dto.startTime ? startTime : undefined,
          endTime: dto.endTime ? endTime : undefined,
          notes: dto.notes,
          metadata: metadata === undefined ? undefined : metadata as Prisma.InputJsonObject,
        },
      });
      return node;
    });

    const derived = await this.analysisService.recomputeAndPersist(existing.trip.id);
    return { node: serializeNode(updated), tripId: existing.trip.id, ...derived };
  }

  async remove(id: string, userId: string) {
    const existing = await this.prisma.tripNode.findUnique({
      where: { id },
      include: { trip: { select: { id: true, userId: true, revision: true } } },
    });
    if (!existing) throw new NotFoundException('Node not found');
    if (existing.trip.userId !== userId) throw new ForbiddenException();

    await this.prisma.$transaction(async tx => {
      await this.claimRevision(tx, existing.trip.id, existing.trip.revision);
      await tx.tripNode.delete({ where: { id } });
    });
    const derived = await this.analysisService.recomputeAndPersist(existing.trip.id);
    return { deletedId: id, tripId: existing.trip.id, ...derived };
  }

  async reorder(tripId: string, userId: string, orderedIds: string[]) {
    const trip = await this.verifyTripOwnership(tripId, userId);
    const nodes = await this.prisma.tripNode.findMany({ where: { tripId }, select: { id: true } });
    const current = nodes.map(node => node.id).sort();
    const requested = [...new Set(orderedIds)].sort();
    if (current.length !== requested.length || current.some((id, index) => id !== requested[index])) {
      throw new NotFoundException('Ordered node ids do not exactly match the trip nodes');
    }

    await this.prisma.$transaction(async tx => {
      await this.claimRevision(tx, tripId, trip.revision);
      for (const [sortOrder, id] of orderedIds.entries()) await tx.tripNode.update({ where: { id }, data: { sortOrder } });
    });
    const derived = await this.analysisService.recomputeAndPersist(tripId);
    return { orderedIds, tripId, ...derived };
  }

  private async verifyTripOwnership(tripId: string, userId: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    if (trip.userId !== userId) throw new ForbiddenException();
    return trip;
  }

  private async claimRevision(tx: Prisma.TransactionClient, id: string, revision: number) {
    const updated = await tx.trip.updateMany({ where: { id, revision }, data: { revision: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictException('行程已有新编辑，请刷新后再保存');
  }
}
