import type { TripNode } from '@huaixu/shared';
import { describe, expect, it } from 'vitest';
import { getRecordedDemo } from './demo-bundle';
import { shiftLate } from './offline';

const { trip } = getRecordedDemo('hangzhou-2d-messy', 'en');

function stop(start: string, end: string, extra: Partial<TripNode> = {}): TripNode {
  return {
    ...trip.nodes[0], id: start, startTime: `2026-12-14T${start}:00Z`,
    endTime: `2026-12-14T${end}:00Z`, ...extra,
  };
}

describe('offline delay', () => {
  const now = '2026-12-14T01:15:00Z';
  const zone = 'Asia/Shanghai';

  it('shifts current and upcoming visits together without touching past or next-day stops', () => {
    const stops = [stop('00:30', '01:15'), stop('02:00', '03:00'), stop('01:15', '02:00'), stop('16:00', '17:00')];
    const next = shiftLate(stops, now, zone);
    expect(next[0]).toBe(stops[0]);
    expect(next[1].startTime).toBe('2026-12-14T02:30:00.000Z');
    expect(next[2].endTime).toBe(next[1].startTime);
    expect(next[3]).toBe(stops[3]);
    expect(stops[2].startTime).toBe('2026-12-14T01:15:00Z');
  });

  it('respects locked windows, their boarding buffer and earlier tight connections', () => {
    const stops = [
      stop('01:00', '02:00'), stop('02:00', '03:00'),
      stop('04:00', '04:30', { metadata: { locked: true, bufferMinutes: 35 } }),
      stop('05:00', '05:45', { isLocked: true }),
      stop('06:30', '07:00', { metadata: { executionStatus: 'skipped' } }),
    ];
    expect(shiftLate(stops, now, zone)).toEqual(stops);
  });

  it('allows an exact 24:00 end but never spills into tomorrow in the trip time zone', () => {
    const late = stop('15:00', '15:31');
    expect(shiftLate([late], now, zone)).toEqual([late]);
    expect(shiftLate([stop('15:00', '15:30')], now, zone)[0].endTime).toBe('2026-12-14T16:00:00.000Z');
  });
});
