import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CalmProof, CalmProofSchema, ShareForkResponse, ShareView } from '@huaixu/shared';
import { Prisma } from '@prisma/client';
import { AnalysisService } from '../analysis/analysis.service';
import { PrismaService } from '../prisma/prisma.service';
import { jsonObject, serializeTrip, tripNodeOrderBy } from '../prisma/mappers';

function publicMetadata(value: Prisma.JsonValue) {
  const { pace, travelerProfile, firstVisit, preferredTransport } = jsonObject(value);
  const result: ShareView['trip']['metadata'] = {};
  if (pace === 'relaxed' || pace === 'balanced' || pace === 'packed') result.pace = pace;
  if (travelerProfile === 'solo' || travelerProfile === 'family' || travelerProfile === 'couple' || travelerProfile === 'friends') result.travelerProfile = travelerProfile;
  if (preferredTransport === 'public' || preferredTransport === 'drive' || preferredTransport === 'mixed') result.preferredTransport = preferredTransport;
  if (typeof firstVisit === 'boolean') result.firstVisit = firstVisit;
  return result;
}

function publicProof(raw: unknown): CalmProof | null {
  const parsed = CalmProofSchema.safeParse(raw);
  if (!parsed.success) return null;
  // Stored JSON can acquire other fields over time. Publish metrics only.
  const p = parsed.data;
  return {
    scoreBefore: p.scoreBefore, scoreAfter: p.scoreAfter, scoreDelta: p.scoreDelta,
    commuteMinutesBefore: p.commuteMinutesBefore, commuteMinutesAfter: p.commuteMinutesAfter,
    commuteMinutesSaved: p.commuteMinutesSaved, blockedCountBefore: p.blockedCountBefore,
    blockedCountAfter: p.blockedCountAfter, backtrackIndexBefore: p.backtrackIndexBefore,
    backtrackIndexAfter: p.backtrackIndexAfter, routingCoverageRatio: p.routingCoverageRatio,
    weatherCoverage: p.weatherCoverage, engineSource: p.engineSource,
  };
}

function forkMetadata(value: Prisma.JsonValue, ids: Map<string, string>) {
  const data = jsonObject(value);
  const result: Record<string, Prisma.InputJsonValue> = {};
  for (const key of ['locked', 'isLocked', 'fixedAnchor', 'isBuffer', 'isCommute', 'outdoor', 'isOutdoor']) {
    if (typeof data[key] === 'boolean') result[key] = data[key];
  }
  for (const key of ['bufferMinutes', 'durationMinutes']) {
    if (typeof data[key] === 'number') result[key] = data[key];
  }
  for (const key of ['fromNodeId', 'toNodeId']) {
    const id = typeof data[key] === 'string' && ids.get(data[key]);
    if (id) result[key] = id;
  }
  if (data.kind === 'commute' || data.kind === 'buffer' || data.kind === 'rest') result.kind = data.kind;
  if (data.anchorKind === 'arrival' || data.anchorKind === 'departure' || data.anchorKind === 'activity') result.anchorKind = data.anchorKind;
  if (Array.isArray(data.closedWeekdays)) result.closedWeekdays = data.closedWeekdays.filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
  if (Array.isArray(data.closedDates)) result.closedDates = data.closedDates.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d));
  for (const key of ['openTime', 'closeTime']) {
    if (typeof data[key] === 'string' && /^\d{1,2}:\d{2}$/.test(data[key])) result[key] = data[key];
  }
  return result;
}

@Injectable()
export class ShareService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AnalysisService) private readonly analysisService: AnalysisService,
  ) {}

  private async sharedTrip(token: string) {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) throw new NotFoundException('Shared trip not found');
    const trip = await this.prisma.trip.findUnique({
      where: { shareToken: token },
      include: {
        nodes: { orderBy: tripNodeOrderBy() },
        user: { select: { nickname: true, avatarUrl: true } },
        optimizations: {
          where: { status: { in: ['pending', 'applied'] }, proof: { not: Prisma.JsonNull } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { proof: true },
        },
      },
    });
    if (!trip || !trip.shareExpiresAt || trip.shareExpiresAt.getTime() <= Date.now()) {
      throw new NotFoundException('Shared trip not found');
    }

    return trip;
  }

  async findByToken(token: string): Promise<ShareView> {
    const trip = await this.sharedTrip(token);
    const { user: { nickname, avatarUrl }, optimizations } = trip;
    const { analysis, overview } = this.analysisService.buildDerived(trip);
    const serialized = serializeTrip(trip);
    const publicTrip = {
      id: serialized.id,
      title: serialized.title,
      destination: serialized.destination,
      startDate: serialized.startDate,
      endDate: serialized.endDate,
      timeZone: serialized.timeZone,
      coverImage: serialized.coverImage,
      status: serialized.status,
      metadata: publicMetadata(trip.metadata),
      comfortScore: analysis.comfortScore,
      nodes: serialized.nodes!.map(({ id, tripId, type, title, location, startTime, endTime, sortOrder }) => ({
        id, tripId, type, title, location, startTime, endTime, sortOrder,
      })),
    };

    return { trip: publicTrip, proof: publicProof(optimizations?.[0]?.proof), analysis, overview, user: { nickname, avatarUrl } };
  }

  async fork(token: string, userId: string): Promise<ShareForkResponse> {
    const source = await this.sharedTrip(token);
    // A fork must not reveal private notes or exact coordinates omitted by the public view.
    const ids = new Map(source.nodes.map(node => [node.id, randomUUID()]));
    const copy = await this.prisma.trip.create({
      data: {
        userId, origin: 'share_fork', title: source.title, destination: source.destination,
        startDate: source.startDate, endDate: source.endDate, timeZone: source.timeZone,
        coverImage: source.coverImage, metadata: publicMetadata(source.metadata),
        nodes: { create: source.nodes.map(node => ({
          id: ids.get(node.id), type: node.type, title: node.title, location: node.location,
          startTime: node.startTime, endTime: node.endTime, sortOrder: node.sortOrder,
          metadata: forkMetadata(node.metadata, ids),
        })) },
      },
      include: { nodes: { orderBy: tripNodeOrderBy() } },
    });
    const trip = serializeTrip(copy);
    return { trip: { ...trip, origin: 'share_fork', nodes: trip.nodes! } };
  }
}
