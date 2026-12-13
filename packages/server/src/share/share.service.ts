import { Injectable, NotFoundException } from '@nestjs/common';
import { AnalysisService } from '../analysis/analysis.service';
import { PrismaService } from '../prisma/prisma.service';
import { jsonObject, serializeNode, serializeTrip, tripNodeOrderBy } from '../prisma/mappers';

@Injectable()
export class ShareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analysisService: AnalysisService,
  ) {}

  async findByToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) throw new NotFoundException('Shared trip not found');
    const trip = await this.prisma.trip.findUnique({
      where: { shareToken: token },
      include: {
        nodes: { orderBy: tripNodeOrderBy() },
        user: { select: { nickname: true, avatarUrl: true } },
      },
    });
    if (!trip || !trip.shareExpiresAt || trip.shareExpiresAt.getTime() <= Date.now()) {
      throw new NotFoundException('Shared trip not found');
    }

    const { user, ...withNodes } = trip;
    const derived = this.analysisService.buildDerived(withNodes);
    const serialized = serializeTrip(withNodes);
    const publicMetadata = {
      pace: jsonObject(trip.metadata).pace,
      travelerProfile: jsonObject(trip.metadata).travelerProfile,
      firstVisit: jsonObject(trip.metadata).firstVisit,
    };
    const publicTrip = {
      id: serialized.id,
      title: serialized.title,
      destination: serialized.destination,
      startDate: serialized.startDate,
      endDate: serialized.endDate,
      timeZone: serialized.timeZone,
      coverImage: serialized.coverImage,
      status: serialized.status,
      metadata: Object.fromEntries(Object.entries(publicMetadata).filter(([, value]) => value !== undefined)),
      comfortScore: derived.analysis.comfortScore,
      nodes: trip.nodes.map(node => {
        const item = serializeNode(node);
        return {
          id: item.id,
          tripId: item.tripId,
          type: item.type,
          title: item.title,
          location: item.location,
          startTime: item.startTime,
          endTime: item.endTime,
          sortOrder: item.sortOrder,
        };
      }),
    };

    return { trip: publicTrip, analysis: derived.analysis, overview: derived.overview, user };
  }
}
