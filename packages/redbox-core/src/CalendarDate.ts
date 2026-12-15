import { DateTime } from 'luxon';

function isCalendarInput(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value);
}

export function normalizeCalendarDateInZone(value: unknown, zone?: string): string | undefined {
  if (!isCalendarInput(value)) return undefined;
  return DateTime.fromISO(value, { zone }).toISODate() ?? undefined;
}

export function normalizeCalendarDate(value: unknown): string | undefined {
  if (!isCalendarInput(value)) return undefined;
  const zone = typeof sails !== 'undefined' ? sails.config.record?.calendarTimeZone : undefined;
  return normalizeCalendarDateInZone(value, zone);
}
