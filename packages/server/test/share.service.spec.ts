import { describe, expect, it, vi } from 'vitest';
import { ShareService } from '../src/share/share.service';

describe('public share projection', () => {
  it('omits owner ids, share tokens, notes, metadata secrets, and precise coordinates', async () => {
    const trip = {
      id: 'trip-1', title: '周末', destination: '上海',
      startDate: new Date('2026-08-13T00:00:00.000Z'), endDate: new Date('2026-08-14T00:00:00.000Z'),
      timeZone: 'Asia/Shanghai', revision: 2, coverImage: '',
      metadata: { pace: 'balanced', origin: '家庭住址' }, shareToken: 'secret-share-token-12345',
      shareExpiresAt: new Date(Date.now() + 86_400_000),
      comfortScore: 80, status: 'draft', createdAt: new Date(), updatedAt: new Date(), userId: 'user-secret',
      user: { nickname: '同行人', avatarUrl: 'https://example.test/avatar.png' },
      nodes: [{
        id: 'node-1', tripId: 'trip-1', type: 'ATTRACTION', title: '公园', location: '上海',
        latitude: 31.123456, longitude: 121.123456,
        startTime: new Date('2026-08-13T01:00:00.000Z'), endTime: new Date('2026-08-13T02:00:00.000Z'),
        sortOrder: 0, notes: '私人备注', metadata: { bookingCode: 'secret' }, createdAt: new Date(), updatedAt: new Date(),
      }],
    };
    const prisma = { trip: { findUnique: vi.fn().mockResolvedValue(trip) } };
    const analysis = {
      buildDerived: vi.fn().mockReturnValue({
        analysis: { risks: [], comfortScore: 80 },
        overview: { completionPercent: 50, pendingCount: 2, riskCount: 0, unresolvedCount: 2, nodeCount: 1, checklist: [] },
      }),
    };
    const result = await new ShareService(prisma as never, analysis as never).findByToken('secret-share-token-12345');
    expect(result.trip).not.toHaveProperty('userId');
    expect(result.trip).not.toHaveProperty('shareToken');
    expect(result.trip.metadata).not.toHaveProperty('origin');
    expect(result.trip.nodes[0]).not.toHaveProperty('notes');
    expect(result.trip.nodes[0]).not.toHaveProperty('metadata');
    expect(result.trip.nodes[0]).not.toHaveProperty('latitude');
    expect(result.trip.nodes[0]).not.toHaveProperty('longitude');
  });

  it('returns the same 404 projection for expired links', async () => {
    const prisma = { trip: { findUnique: vi.fn().mockResolvedValue({
      shareToken: 'expired-share-token-12345',
      shareExpiresAt: new Date(Date.now() - 1),
    }) } };
    const service = new ShareService(prisma as never, {} as never);
    await expect(service.findByToken('expired-share-token-12345')).rejects.toMatchObject({ status: 404 });
  });
});
