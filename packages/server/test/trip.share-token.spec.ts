import { describe, expect, it, vi } from 'vitest';
import { TripService } from '../src/trip/trip.service';

describe('trip share token concurrency', () => {
  it('returns the persisted winner when another request wins creation', async () => {
    const expiresAt = new Date('2026-09-12T00:00:00.000Z');
    const prisma = {
      trip: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: 'trip-1', userId: 'user-1', shareToken: null, shareExpiresAt: null })
          .mockResolvedValueOnce({ shareToken: 'persisted-token-from-other-request', shareExpiresAt: expiresAt }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = new TripService(prisma as never, {} as never);

    await expect(service.ensureShareToken('trip-1', 'user-1')).resolves.toEqual({
      shareToken: 'persisted-token-from-other-request',
      path: '/pages/share/view/index?token=persisted-token-from-other-request',
      expiresAt: expiresAt.toISOString(),
    });
    expect(prisma.trip.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'trip-1', userId: 'user-1', shareToken: null, shareExpiresAt: null },
    }));
  });

  it('reuses an unexpired token and rotates an expired token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T00:00:00.000Z'));
    const activeExpiry = new Date('2026-08-14T00:00:00.000Z');
    const prisma = {
      trip: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'trip-1', userId: 'user-1', shareToken: 'active-token-1234567890', shareExpiresAt: activeExpiry,
        }),
        updateMany: vi.fn(),
      },
    };
    const service = new TripService(prisma as never, {} as never);
    await expect(service.ensureShareToken('trip-1', 'user-1')).resolves.toMatchObject({
      shareToken: 'active-token-1234567890',
      expiresAt: activeExpiry.toISOString(),
    });
    expect(prisma.trip.updateMany).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('supports owner rotate and idempotent revoke', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T00:00:00.000Z'));
    const prisma = {
      trip: {
        findUnique: vi.fn().mockResolvedValue({ id: 'trip-1', userId: 'user-1' }),
        update: vi.fn()
          .mockImplementationOnce(({ data }: { data: Record<string, unknown> }) => ({
            shareToken: data.shareToken,
            shareExpiresAt: data.shareExpiresAt,
          }))
          .mockResolvedValueOnce({}),
      },
    };
    const service = new TripService(prisma as never, {} as never);
    const rotated = await service.rotateShareToken('trip-1', 'user-1', 7);
    expect(rotated.shareToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(rotated.expiresAt).toBe('2026-08-20T00:00:00.000Z');
    await expect(service.revokeShareToken('trip-1', 'user-1')).resolves.toEqual({ revoked: true });
    expect(prisma.trip.update).toHaveBeenLastCalledWith({
      where: { id: 'trip-1' },
      data: { shareToken: null, shareExpiresAt: null },
    });
    vi.useRealTimers();
  });
});
