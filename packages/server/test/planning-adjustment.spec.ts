import { describe, expect, it, vi } from 'vitest';
import { NodeType } from '@huaixu/shared';
import { understandAdjustment } from '../src/planning/adjustment-policy';
import { AdjustmentService, proposeChanges } from '../src/planning/adjustment.service';
import type { TripNode } from '@prisma/client';
import type { RouteRequest } from '../src/insights/providers/types';
const node = (id: string, day: number, hour: number, locked = false): TripNode => ({ id, title: `地点${id}`, type: NodeType.ATTRACTION, tripId: 'trip', startTime: new Date(`2026-10-0${day}T${hour}:00:00+08:00`), endTime: new Date(`2026-10-0${day}T${hour + 1}:00:00+08:00`), location: '', latitude: null, longitude: null, notes: '', metadata: { locked }, sortOrder: 0, createdAt: new Date(), updatedAt: new Date() });
describe('bounded natural-language adjustments', () => {
  it('targets the explicit relative day, not the currently selected day', () => {
    expect(understandAdjustment('第二天下午不逛景点了', new Date('2026-10-01'), new Date('2026-10-02'), '2026-10-01')).toEqual({ action: 'rest_afternoon', selectedDate: '2026-10-02' });
  });
  it('refuses ambiguous instructions or a nonexistent day', () => {
    expect(() => understandAdjustment('不要晚一点', new Date('2026-10-01'), new Date('2026-10-02'))).toThrow();
    expect(() => understandAdjustment('第三天下午休息', new Date('2026-10-01'), new Date('2026-10-02'))).toThrow();
  });
  it('only changes mutable afternoon attractions on the selected day', () => {
    const nodes = [node('a', 1, 14), node('b', 2, 10), node('c', 2, 14), node('d', 2, 16, true)];
    expect(proposeChanges(nodes, 'rest_afternoon', 'Asia/Shanghai', '2026-10-02').map(change => change.nodeId)).toEqual(['c']);
    expect(nodes[2].type).toBe(NodeType.ATTRACTION);
  });
});

describe('nearby replacement preview', () => {
  const setup = (minutes = 15, locked = false) => {
    const before = { ...node('previous', 1, 10), location: '前一站', latitude: 30.24, longitude: 120.14 };
    const target = { ...node('target', 1, 12, locked), location: '旧地点', latitude: 30.245, longitude: 120.145 };
    const after = { ...node('next', 1, 14), location: '后一站', latitude: 30.25, longitude: 120.15 };
    const trip = { id: 'trip', userId: 'owner', revision: 1, destination: '杭州', timeZone: 'Asia/Shanghai', metadata: {}, nodes: [before, target, after], startDate: new Date('2026-10-01'), endDate: new Date('2026-10-01') };
    const db = { trip: { findFirst: vi.fn().mockResolvedValue(trip) }, tripChange: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockImplementation(({ create }) => ({ id: 'change', resultRevision: null, ...create })) } };
    const candidates = { search: vi.fn().mockResolvedValue([{ id: 'new-place', title: '新的附近地点', address: '地图地址', city: '杭州', latitude: 30.246, longitude: 120.146, category: '景点', source: 'tencent_map', checkedAt: new Date().toISOString() }]) };
    const map = { getRoutes: vi.fn().mockImplementation(async (pairs: RouteRequest[]) => ({ facts: pairs.map(p => ({ fromNodeId: p.fromNodeId, toNodeId: p.toNodeId, durationMinutes: minutes, distanceMeters: 500 })) })) };
    return { service: new AdjustmentService(db as any, candidates as any, map as any, {} as never), db, candidates, target };
  };
  it('checks both adjacent routes and produces a nonmutating map-sourced preview', async () => {
    const { service, target } = setup();
    const result = await service.propose('trip', 'owner', 1, 'replace', 'unique', '2026-10-01', 'target');
    expect(result.source).toBe('tencent_map');
    expect(result.changes[0].after.title).toBe('新的附近地点');
    expect(result.changes[0].after.startTime).toBe(target.startTime.toISOString());
    expect(target.title).toBe('地点target');
  });
  it('refuses a replacement whose commute does not fit', async () => {
    const { service, db } = setup(55);
    await expect(service.propose('trip', 'owner', 1, 'replace', 'unique', '2026-10-01', 'target')).rejects.toThrow('交通时间');
    expect(db.tripChange.upsert).not.toHaveBeenCalled();
  });
  it('does not call external services for a locked activity', async () => {
    const { service, candidates } = setup(15, true);
    await expect(service.propose('trip', 'owner', 1, 'replace', 'unique', '2026-10-01', 'target')).rejects.toThrow('未固定');
    expect(candidates.search).not.toHaveBeenCalled();
  });
});
