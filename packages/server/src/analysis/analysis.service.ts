import { createHash, randomUUID } from 'crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Trip, TripNode } from '@prisma/client';
import {
  buildCoreInsight,
  insightToDerived,
  TripDerived,
  TripInsight,
  TripSnapshot,
} from '@huaixu/shared';
import { PrismaService } from '../prisma/prisma.service';
import { jsonObject, serializeNode, tripNodeOrderBy } from '../prisma/mappers';

export const INSIGHT_ENGINE_VERSION = '2.0.0';

export type TripWithNodes = Trip & { nodes: TripNode[]; backupNodes?: TripSnapshot['backupNodes'] };

@Injectable()
export class AnalysisService {
  constructor(private readonly prisma: PrismaService) {}

  async analyze(tripId: string, userId: string) {
    const trip = await this.loadOwnedTrip(tripId, userId);
    const insight = this.buildCore(this.toSnapshot(trip));
    await this.persistComfortScore(tripId, insight.analysis.comfortScore);
    return insight.analysis;
  }

  async loadOwnedTrip(tripId: string, userId: string, includeBackups = false): Promise<TripWithNodes> {
    const row = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: {
        nodes: { orderBy: tripNodeOrderBy() },
        optimizations: includeBackups && {
          where: { userId, status: 'applied' }, orderBy: [{ acceptedAt: 'desc' }, { createdAt: 'desc' }],
          take: 1, select: { afterSnapshot: true },
        },
      },
    });
    if (!row) throw new NotFoundException('Trip not found');
    if (row.userId !== userId) throw new ForbiddenException();
    // Each applied snapshot owns the complete list. Undo exposes the previous
    // applied snapshot again, so never merge across the optimization history.
    const { optimizations, ...trip } = row;
    const latest = optimizations?.[0]?.afterSnapshot as unknown as TripSnapshot | undefined;
    if (!latest?.backupNodes?.length) return trip;
    const seen = new Set(trip.nodes.map(node => node.id));
    const backupNodes = latest.backupNodes.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return backupNodes.length ? { ...trip, backupNodes } : trip;
  }

  toSnapshot(trip: TripWithNodes): TripSnapshot {
    return {
      tripId: trip.id,
      revision: trip.revision,
      destination: trip.destination,
      startDate: trip.startDate.toISOString().slice(0, 10),
      endDate: trip.endDate.toISOString().slice(0, 10),
      timeZone: trip.timeZone,
      metadata: jsonObject(trip.metadata),
      nodes: trip.nodes.map(node => serializeNode(node)),
      ...(trip.backupNodes?.length ? { backupNodes: trip.backupNodes } : {}),
    };
  }

  hashSnapshot(snapshot: TripSnapshot): string {
    const normalized = {
      ...snapshot,
      nodes: snapshot.nodes.map(node => ({
        id: node.id,
        type: node.type,
        title: node.title,
        location: node.location,
        latitude: node.latitude ?? null,
        longitude: node.longitude ?? null,
        startTime: node.startTime,
        endTime: node.endTime,
        sortOrder: node.sortOrder,
        metadata: node.metadata,
      })),
    };
    return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  buildCore(snapshot: TripSnapshot, identity?: { snapshotId?: string; inputHash?: string; generatedAt?: string }): TripInsight {
    const generatedAt = identity?.generatedAt ?? new Date().toISOString();
    return buildCoreInsight(snapshot, {
      snapshotId: identity?.snapshotId ?? `core_${randomUUID()}`,
      inputHash: identity?.inputHash ?? this.hashSnapshot(snapshot),
      generatedAt,
      engineVersion: INSIGHT_ENGINE_VERSION,
    });
  }

  buildDerived(trip: TripWithNodes): TripDerived {
    return insightToDerived(this.buildCore(this.toSnapshot(trip)));
  }

  async recomputeAndPersist(tripId: string): Promise<TripDerived> {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: { nodes: { orderBy: tripNodeOrderBy() } },
    });
    if (!trip) throw new NotFoundException('Trip not found');
    const derived = this.buildDerived(trip);
    await this.persistComfortScore(tripId, derived.analysis.comfortScore);
    return derived;
  }

  async persistComfortScore(tripId: string, comfortScore: number | null): Promise<void> {
    await this.prisma.trip.update({ where: { id: tripId }, data: { comfortScore } });
  }
}
