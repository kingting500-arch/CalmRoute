import { randomBytes } from 'crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { TripSnapshot } from '@huaixu/shared';
import { AnalysisService } from '../analysis/analysis.service';
import { assertDateRange, assertNodeWindow, assertTimeZone, parseIsoDate, parseRfc3339 } from '../common/date-contract';
import { PrismaService } from '../prisma/prisma.service';
import { serializeTrip, tripNodeOrderBy } from '../prisma/mappers';
import { CreateTripDto, UpdateTripDto } from './trip.dto';

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const DEFAULT_SHARE_TTL_DAYS = 30;

export interface ShareContract {
  shareToken: string;
  path: string;
  expiresAt: string;
}

@Injectable()
export class TripService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analysisService: AnalysisService,
  ) {}

  async findAll(userId: string) {
    const trips = await this.prisma.trip.findMany({
      where: { userId },
      orderBy: { startDate: 'desc' },
      include: {
        nodes: { orderBy: tripNodeOrderBy() },
        _count: { select: { nodes: true } },
      },
    });

    return trips.map(trip => {
      const derived = this.analysisService.buildDerived(trip);
      const serialized = serializeTrip(trip);
      const { nodes: _nodes, ...summary } = serialized;
      void _nodes;
      return {
        ...summary,
        comfortScore: derived.analysis.comfortScore,
        overview: derived.overview,
        _count: trip._count,
      };
    });
  }

  async findOne(id: string, userId: string) {
    const payload = await this.buildPayloadForOwner(id, userId);
    const latest = await this.prisma.tripOptimization.findFirst({
      where: { tripId: id, userId, status: 'applied' },
      orderBy: { acceptedAt: 'desc' }, select: { afterSnapshot: true },
    });
    const snapshot = latest?.afterSnapshot as unknown as TripSnapshot | undefined;
    const backupNodes = snapshot?.backupNodes?.filter(n => !payload.trip.nodes?.some(node => node.id === n.id));
    return backupNodes?.length ? { ...payload, trip: { ...payload.trip, backupNodes } } : payload;
  }

  async create(userId: string, dto: CreateTripDto) {
    const startDate = parseIsoDate(dto.startDate, 'startDate');
    const endDate = parseIsoDate(dto.endDate, 'endDate');
    assertDateRange(startDate, endDate);
    const timeZone = dto.timeZone ?? DEFAULT_TIME_ZONE;
    assertTimeZone(timeZone);

    const createdId = await this.prisma.$transaction(async tx => {
      const created = await tx.trip.create({
        data: {
          title: dto.title.trim(),
          destination: dto.destination?.trim() ?? '',
          startDate,
          endDate,
          timeZone,
          coverImage: dto.coverImage ?? '',
          metadata: (dto.metadata ?? {}) as Prisma.InputJsonObject,
          userId,
        },
      });

      if (dto.initialNodes?.length) {
        const data = dto.initialNodes.map((node, index) => {
          const nodeStart = parseRfc3339(node.startTime, `initialNodes[${index}].startTime`);
          const nodeEnd = parseRfc3339(node.endTime, `initialNodes[${index}].endTime`);
          assertNodeWindow(nodeStart, nodeEnd);
          return {
            type: node.type,
            title: node.title.trim(),
            location: node.location?.trim() ?? '',
            latitude: node.latitude,
            longitude: node.longitude,
            startTime: nodeStart,
            endTime: nodeEnd,
            notes: node.notes ?? '',
            metadata: (node.metadata ?? {}) as Prisma.InputJsonObject,
            sortOrder: index,
            tripId: created.id,
          };
        });
        await tx.tripNode.createMany({ data });
      }
      return created.id;
    });

    return this.buildPayloadForOwner(createdId, userId, true);
  }

  async update(id: string, userId: string, dto: UpdateTripDto) {
    const existing = await this.assertOwnership(id, userId);
    const startDate = dto.startDate ? parseIsoDate(dto.startDate, 'startDate') : existing.startDate;
    const endDate = dto.endDate ? parseIsoDate(dto.endDate, 'endDate') : existing.endDate;
    assertDateRange(startDate, endDate);
    const timeZone = dto.timeZone ?? existing.timeZone;
    assertTimeZone(timeZone);

    const updated = await this.prisma.trip.updateMany({
      where: { id, userId, revision: existing.revision },
      data: {
        title: dto.title?.trim(),
        destination: dto.destination?.trim(),
        startDate: dto.startDate ? startDate : undefined,
        endDate: dto.endDate ? endDate : undefined,
        timeZone: dto.timeZone ? timeZone : undefined,
        coverImage: dto.coverImage,
        metadata: dto.metadata === undefined ? undefined : dto.metadata as Prisma.InputJsonObject,
        status: dto.status,
        revision: { increment: 1 },
      },
    });

    if (!updated.count) throw new ConflictException('行程已变化，请刷新后再保存');

    return this.buildPayloadForOwner(id, userId, true);
  }

  async remove(id: string, userId: string) {
    await this.assertOwnership(id, userId);
    const deleted = await this.prisma.trip.delete({ where: { id } });
    return { deletedId: deleted.id };
  }

  async ensureShareToken(id: string, userId: string, expiresInDays = DEFAULT_SHARE_TTL_DAYS): Promise<ShareContract> {
    const trip = await this.assertOwnership(id, userId);
    if (trip.shareToken && trip.shareExpiresAt && trip.shareExpiresAt.getTime() > Date.now()) {
      return this.shareContract(trip.shareToken, trip.shareExpiresAt);
    }

    const candidate = randomBytes(24).toString('base64url');
    const expiresAt = this.shareExpiry(expiresInDays);
    await this.prisma.trip.updateMany({
      where: {
        id,
        userId,
        shareToken: trip.shareToken,
        shareExpiresAt: trip.shareExpiresAt,
      },
      data: { shareToken: candidate, shareExpiresAt: expiresAt },
    });
    // Concurrent create/renew requests race through the same old state. Only
    // one conditional update can win; every caller returns the persisted winner.
    const current = await this.prisma.trip.findUnique({
      where: { id },
      select: { shareToken: true, shareExpiresAt: true },
    });
    const shareToken = current?.shareToken;
    if (!shareToken || !current.shareExpiresAt) throw new NotFoundException('Trip not found');
    return this.shareContract(shareToken, current.shareExpiresAt);
  }

  async rotateShareToken(id: string, userId: string, expiresInDays = DEFAULT_SHARE_TTL_DAYS): Promise<ShareContract> {
    await this.assertOwnership(id, userId);
    const shareToken = randomBytes(24).toString('base64url');
    const shareExpiresAt = this.shareExpiry(expiresInDays);
    const updated = await this.prisma.trip.update({
      where: { id },
      data: { shareToken, shareExpiresAt },
      select: { shareToken: true, shareExpiresAt: true },
    });
    return this.shareContract(updated.shareToken!, updated.shareExpiresAt!);
  }

  async revokeShareToken(id: string, userId: string): Promise<{ revoked: true }> {
    await this.assertOwnership(id, userId);
    await this.prisma.trip.update({
      where: { id },
      data: { shareToken: null, shareExpiresAt: null },
    });
    return { revoked: true };
  }

  async buildPayloadForOwner(id: string, userId: string, persistComfort = false) {
    const trip = await this.analysisService.loadOwnedTrip(id, userId);
    const derived = this.analysisService.buildDerived(trip);
    if (persistComfort && trip.comfortScore !== derived.analysis.comfortScore) {
      await this.analysisService.persistComfortScore(id, derived.analysis.comfortScore);
    }
    return {
      trip: { ...serializeTrip(trip), comfortScore: derived.analysis.comfortScore },
      analysis: derived.analysis,
      overview: derived.overview,
    };
  }

  private async assertOwnership(id: string, userId: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id } });
    if (!trip) throw new NotFoundException('Trip not found');
    if (trip.userId !== userId) throw new ForbiddenException();
    return trip;
  }

  private shareExpiry(expiresInDays: number): Date {
    const days = Number.isInteger(expiresInDays) && expiresInDays >= 1 && expiresInDays <= 365
      ? expiresInDays
      : DEFAULT_SHARE_TTL_DAYS;
    return new Date(Date.now() + days * 86_400_000);
  }

  private shareContract(shareToken: string, expiresAt: Date): ShareContract {
    return {
      shareToken,
      path: `/pages/share/view/index?token=${shareToken}`,
      expiresAt: expiresAt.toISOString(),
    };
  }
}
