import { BadRequestException } from '@nestjs/common';
import { ISO_DATE_PATTERN, RFC3339_PATTERN } from '@huaixu/shared';

export function parseIsoDate(value: string, field: string): Date {
  if (!ISO_DATE_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException(`${field} is not a valid calendar date`);
  }
  return parsed;
}

export function parseRfc3339(value: string, field: string): Date {
  if (!RFC3339_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must be RFC3339 with an explicit offset or Z`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new BadRequestException(`${field} is invalid`);
  return parsed;
}

export function assertDateRange(start: Date, end: Date): void {
  if (end.getTime() < start.getTime()) {
    throw new BadRequestException('endDate must not be earlier than startDate');
  }
}

export function assertNodeWindow(start: Date, end: Date): void {
  if (end.getTime() <= start.getTime()) {
    throw new BadRequestException('endTime must be later than startTime');
  }
}

export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format(0);
  } catch {
    throw new BadRequestException('timeZone must be a valid IANA time-zone identifier');
  }
}
