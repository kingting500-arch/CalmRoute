import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TripNode } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { json } from './planning.service';
import { NodeType } from '@huaixu/shared';
import { CandidateService } from './candidate.service';
import { TencentMapProvider } from '../insights/providers/tencent-map.provider';
import type { RouteRequest } from '../insights/providers/types';
import { EMPTY_PROFILE } from './interview-policy';
import { AdjustmentAction, understandAdjustment } from './adjustment-policy';

type NodeState = { title: string; type: string; location: string; latitude: number | null; longitude: number | null; startTime: string; endTime: string; notes: string; metadata: Prisma.JsonValue };
export interface NodeChange { nodeId: string; before: NodeState; after: NodeState; }
const state = (node: TripNode): NodeState => ({ title: node.title, type: node.type, location: node.location, latitude: node.latitude, longitude: node.longitude, startTime: node.startTime.toISOString(), endTime: node.endTime.toISOString(), notes: node.notes, metadata: node.metadata });
const meta = (node: TripNode) => (node.metadata || {}) as Record<string, unknown>;

export function proposeChanges(nodes: TripNode[], action: 'later' | 'relax' | 'rest_afternoon', timeZone: string, selectedDate?: string): NodeChange[] {
  const day = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const mutable = nodes.filter(node => (!selectedDate || day(node.startTime) === selectedDate) && !meta(node).locked && !['done', 'skipped'].includes(String(meta(node).executionStatus)));
  const changes: NodeChange[] = [];
  if (action === 'later') {
    for (const node of mutable) {
      const before = state(node);
      const start = new Date(node.startTime.getTime() + 3600_000), end = new Date(node.endTime.getTime() + 3600_000);
      if (day(start) !== day(node.startTime) || day(end) !== day(node.endTime)) throw new BadRequestException('晚一小时会跨到下一天，请单独调整最后一站');
      changes.push({ nodeId: node.id, before, after: { ...before, startTime: start.toISOString(), endTime: end.toISOString() } });
    }
    const windows = nodes.map(node => { const change = changes.find(item => item.nodeId === node.id); return { start: Date.parse(change?.after.startTime || node.startTime.toISOString()), end: Date.parse(change?.after.endTime || node.endTime.toISOString()) }; }).sort((a, b) => a.start - b.start);
    if (windows.some((item, index) => index > 0 && item.start < windows[index - 1].end)) throw new BadRequestException('晚出发会碰到固定安排或已有重叠，请单独调整；固定项目不会移动');
  } else {
    const groups = new Map<string, TripNode[]>();
    for (const node of mutable.filter(item => item.type === NodeType.ATTRACTION)) groups.set(day(node.startTime), [...(groups.get(day(node.startTime)) || []), node]);
    for (const group of groups.values()) {
      const chosen = action === 'rest_afternoon' ? group.filter(node => Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(node.startTime)) >= 12) : group.length >= 2 ? [group[group.length - 1]] : [];
      for (const node of chosen) {
        const before = state(node);
        changes.push({ nodeId: node.id, before, after: { ...before, title: '给自己留点空白', type: NodeType.FREE_TIME, location: '', latitude: null, longitude: null, notes: '原来的游览时段改为休息或自由活动，不必继续赶路。', metadata: { executionStatus: 'pending' } } });
        const transfer = mutable.filter(n => n.type === NodeType.TRANSPORT && n.endTime <= node.startTime && day(n.startTime) === day(node.startTime)).reverse().find(n => n.title === `前往${node.title}`);
        if (transfer) changes.push({ nodeId: transfer.id, before: state(transfer), after: { ...state(transfer), title: '不用赶路的时间', type: NodeType.FREE_TIME, location: '', latitude: null, longitude: null, notes: '目的地已改为自由活动，这段通勤也留给自己。', metadata: { executionStatus: 'pending' } } });
      }
    }
  }
  if (!changes.length) throw new BadRequestException('现在的安排已经很轻松，或可调整的项目已固定；无需再改');
  return changes;
}

@Injectable()
export class AdjustmentService {
  constructor(private readonly db: PrismaService, private readonly candidates: CandidateService, private readonly map: TencentMapProvider) {}
  private async owned(id: string, userId: string) {
    const trip = await this.db.trip.findFirst({ where: { id, userId }, include: { nodes: { orderBy: [{ startTime: 'asc' }, { sortOrder: 'asc' }] } } });
    if (!trip) throw new NotFoundException('找不到这份行程');
    return trip;
  }
  private view(change: { id: string; sourceRevision: number; resultRevision: number | null; changes: Prisma.JsonValue; before: Prisma.JsonValue }) {
    return { id: change.id, expectedRevision: change.sourceRevision, resultRevision: change.resultRevision, changes: change.changes as unknown as NodeChange[], source: (change.before as { action?: string })?.action === 'replace' ? 'tencent_map' : 'rules' };
  }
  async propose(tripId: string, userId: string, revision: number, action: AdjustmentAction, key: string, selectedDate?: string, nodeId?: string, text?: string) {
    const trip = await this.owned(tripId, userId);
    const existing = await this.db.tripChange.findUnique({ where: { tripId_idempotencyKey: { tripId, idempotencyKey: key } } });
    if (existing) {
      const input = existing.before as { action?: string; selectedDate?: string; nodeId?: string; text?: string };
      if (existing.sourceRevision !== revision || input.action !== action || input.selectedDate !== selectedDate || input.nodeId !== nodeId || input.text !== text) throw new ConflictException('此请求已用于不同调整');
      return this.view(existing);
    }
    if (trip.revision !== revision) throw new ConflictException('行程已变化，请先重新加载');
    const command = action === 'text' ? understandAdjustment(text || '', trip.startDate, trip.endDate, selectedDate) : { action, selectedDate };
    const changes = command.action === 'replace' ? await this.replace(trip, nodeId, selectedDate) : proposeChanges(trip.nodes, command.action as 'later' | 'relax' | 'rest_afternoon', trip.timeZone, command.selectedDate);
    const input = json({ action, selectedDate, nodeId, text });
    const change = await this.db.tripChange.upsert({ where: { tripId_idempotencyKey: { tripId, idempotencyKey: key } }, create: { tripId, idempotencyKey: key, sourceRevision: revision, changes: json(changes), before: input }, update: {} });
    if (change.sourceRevision !== revision || JSON.stringify(change.before) !== JSON.stringify(input)) {
      // PostgreSQL JSONB key order is not insertion order.
      const previous = change.before as Record<string, unknown>;
      if (change.sourceRevision !== revision || Object.entries(input as Record<string, unknown>).some(([name, value]) => previous[name] !== value) || Object.keys(previous).length !== Object.keys(input).length) throw new ConflictException('此请求已用于不同调整');
    }
    return this.view(change);
  }
  private async replace(trip: Awaited<ReturnType<AdjustmentService['owned']>>, nodeId?: string, selectedDate?: string): Promise<NodeChange[]> {
    const index = trip.nodes.findIndex(node => node.id === nodeId), node = trip.nodes[index];
    const date = (value: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: trip.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
    if (!node || node.type !== NodeType.ATTRACTION || meta(node).locked || ['done', 'skipped'].includes(String(meta(node).executionStatus)) || (selectedDate && date(node.startTime) !== selectedDate)) throw new BadRequestException('请选择当天尚未完成、未固定的景点');
    if (node.latitude === null || node.longitude === null) throw new BadRequestException('这个地点缺少坐标，请先在节点编辑中选定地图位置');
    const signal = AbortSignal.timeout(6500);
    const pool = await this.candidates.search({ ...EMPTY_PROFILE, destination: trip.destination.replace(/市$/, ''), mood: 'slow', days: 1 }, signal);
    const distance = (lat: number, lng: number) => Math.hypot((lat - node.latitude!) * 111, (lng - node.longitude!) * 111 * Math.cos(lat * Math.PI / 180));
    const place = pool.filter(candidate => candidate.id !== meta(node).placeId && !trip.nodes.some(n => n.title === candidate.title) && distance(candidate.latitude, candidate.longitude) <= 2).sort((a, b) => distance(a.latitude, a.longitude) - distance(b.latitude, b.longitude))[0];
    if (!place || signal.aborted) throw new BadRequestException('附近暂时没有找到可靠的替代地点；原安排保持不变');
    const sameDay = trip.nodes.filter(n => date(n.startTime) === date(node.startTime));
    const position = sameDay.findIndex(n => n.id === node.id);
    const hasLocation = (n: TripNode) => Boolean(n.location || (n.latitude !== null && n.longitude !== null));
    const previous = sameDay.slice(0, position).reverse().find(hasLocation), next = sameDay.slice(position + 1).find(hasLocation);
    const pairs: RouteRequest[] = [];
    const drive = (trip.metadata as Record<string, unknown> | null)?.preferredTransport === 'drive';
    if (previous) pairs.push({ fromNodeId: previous.id, toNodeId: node.id, from: previous, to: place, region: trip.destination, mode: drive ? 'driving' : 'walking', transportPreference: drive ? 'drive' : 'public' });
    if (next) pairs.push({ fromNodeId: node.id, toNodeId: next.id, from: place, to: next, region: trip.destination, mode: drive ? 'driving' : 'walking', transportPreference: drive ? 'drive' : 'public' });
    const facts = pairs.length ? (await this.map.getRoutes(pairs, signal)).facts : [];
    for (const pair of pairs) {
      const from = sameDay.find(n => n.id === pair.fromNodeId)!, to = sameDay.find(n => n.id === pair.toNodeId)!;
      const blockedMinutes = sameDay.filter(n => n.id !== from.id && n.id !== to.id && n.startTime >= from.endTime && n.endTime <= to.startTime && (n.type !== NodeType.TRANSPORT || meta(n).locked || ['done', 'skipped'].includes(String(meta(n).executionStatus)))).reduce((sum, n) => sum + (n.endTime.getTime() - n.startTime.getTime()) / 60000, 0);
      const available = (to.startTime.getTime() - from.endTime.getTime()) / 60000 - blockedMinutes;
      const fact = facts.find(f => f.fromNodeId === pair.fromNodeId && f.toNodeId === pair.toNodeId);
      if (!fact || !Number.isFinite(fact.durationMinutes) || fact.durationMinutes + 10 > available) throw new BadRequestException('替代地点的交通时间无法放进现有安排，先保留原地点；你也可以手动选一个更近的地方');
    }
    if (signal.aborted) throw new BadRequestException('地图暂时没有响应，原安排保持不变');
    const before = state(node);
    const changes: NodeChange[] = [{ nodeId: node.id, before, after: { ...before, title: place.title, location: place.address, latitude: place.latitude, longitude: place.longitude, notes: '附近地点替换；活动时段不变。营业和预约要求仍需确认。', metadata: { ...meta(node), source: 'tencent_map', placeId: place.id, checkedAt: place.checkedAt } as Prisma.JsonValue } }];
    // Keep the visible transfer label in sync with its new destination.
    const transfer = sameDay.slice(0, position).reverse().find(n => n.type === NodeType.TRANSPORT && n.title === `前往${node.title}`);
    if (transfer && !meta(transfer).locked && !['done', 'skipped'].includes(String(meta(transfer).executionStatus))) changes.push({ nodeId: transfer.id, before: state(transfer), after: { ...state(transfer), title: `前往${place.title}`, notes: '替换地点后重新检查了交通估算，另留 10 分钟余地；以实时导航为准。' } });
    return changes;
  }
  async apply(tripId: string, changeId: string, userId: string, expectedRevision: number) {
    await this.owned(tripId, userId);
    return this.db.$transaction(async tx => {
      const change = await tx.tripChange.findFirst({ where: { id: changeId, tripId } });
      if (!change) throw new NotFoundException('找不到这份调整');
      if (change.undoneAt) throw new ConflictException('此调整已撤销');
      if (change.resultRevision) return this.view(change);
      if (change.sourceRevision !== expectedRevision) throw new ConflictException('预览已过期，请重新生成');
      const locked = await tx.trip.updateMany({ where: { id: tripId, userId, revision: expectedRevision }, data: { revision: { increment: 1 } } });
      if (!locked.count) throw new ConflictException('行程已变化，旧预览不会覆盖新编辑');
      for (const item of change.changes as unknown as NodeChange[]) {
        await tx.tripNode.update({ where: { id: item.nodeId, tripId }, data: { ...item.after, startTime: new Date(item.after.startTime), endTime: new Date(item.after.endTime), metadata: json(item.after.metadata) } });
      }
      return this.view(await tx.tripChange.update({ where: { id: changeId }, data: { resultRevision: expectedRevision + 1 } }));
    });
  }
  async undo(tripId: string, changeId: string, userId: string) {
    await this.owned(tripId, userId);
    return this.db.$transaction(async tx => {
      const change = await tx.tripChange.findFirst({ where: { id: changeId, tripId } });
      if (!change?.resultRevision) throw new NotFoundException('找不到可撤销的调整');
      if (change.undoneAt) return { undone: true };
      const locked = await tx.trip.updateMany({ where: { id: tripId, userId, revision: change.resultRevision }, data: { revision: { increment: 1 } } });
      if (!locked.count) throw new ConflictException('此后已有新编辑，不能用旧内容覆盖；请手动调整');
      for (const item of change.changes as unknown as NodeChange[]) await tx.tripNode.update({ where: { id: item.nodeId, tripId }, data: { ...item.before, startTime: new Date(item.before.startTime), endTime: new Date(item.before.endTime), metadata: json(item.before.metadata) } });
      await tx.tripChange.update({ where: { id: changeId }, data: { undoneAt: new Date() } });
      return { undone: true };
    });
  }
}
