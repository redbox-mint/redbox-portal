import { DateTime } from 'luxon';

export function normalizeCalendarDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value)) return undefined;
  const zone = typeof sails !== 'undefined' ? sails.config.record?.calendarTimeZone : undefined;
  const date = DateTime.fromISO(value, { zone });
  return date.toISODate() ?? undefined;
}
