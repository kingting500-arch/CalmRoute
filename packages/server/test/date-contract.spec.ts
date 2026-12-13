import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertTimeZone, parseIsoDate, parseRfc3339 } from '../src/common/date-contract';

describe('date and time contracts', () => {
  it('accepts a real YYYY-MM-DD date and rejects a normalized impossible date', () => {
    expect(parseIsoDate('2028-02-29', 'startDate').toISOString()).toBe('2028-02-29T00:00:00.000Z');
    expect(() => parseIsoDate('2026-02-30', 'startDate')).toThrow(BadRequestException);
  });

  it('requires RFC3339 timestamps to carry an explicit offset or Z', () => {
    expect(parseRfc3339('2026-08-13T09:30:00+08:00', 'startTime').toISOString())
      .toBe('2026-08-13T01:30:00.000Z');
    expect(() => parseRfc3339('2026-08-13T09:30:00', 'startTime')).toThrow(BadRequestException);
  });

  it('accepts IANA time zones and rejects unknown identifiers', () => {
    expect(() => assertTimeZone('Asia/Shanghai')).not.toThrow();
    expect(() => assertTimeZone('Mars/Olympus_Mons')).toThrow(BadRequestException);
  });
});
