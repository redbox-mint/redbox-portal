import { DateTime } from 'luxon';

export const dateOperators = { $eq: '=', $ne: '<>', $lt: '<', $lte: '<=', $gt: '>', $gte: '>=' } as const;
export interface RecordDateFilter {
  field: string;
  operator: keyof typeof dateOperators;
  instant: string | null;
}

/** Split only direct comparisons from already validated record predicates.
 * Never reinterpret the enforced tenant constraint or touch the stored query. */
export function extractRecordDates(where: Record<string, unknown>, paths: readonly string[]): RecordDateFilter[] {
  const dates: RecordDateFilter[] = [];
  for (const field of new Set(paths)) {
    if (field === 'metaMetadata.brandId' || !Object.hasOwn(where, field)) continue;
    const criterion = where[field];
    if (criterion == null || Array.isArray(criterion)) continue;
    const conditions =
      typeof criterion === 'object' && !(criterion instanceof Date)
        ? Object.entries(criterion)
        : [['$eq', criterion] as const];
    const remaining: Record<string, unknown> = {};
    for (const [operator, value] of conditions) {
      if (!Object.hasOwn(dateOperators, operator)) {
        remaining[operator] = value;
        continue;
      }
      const bound =
        value instanceof Date
          ? DateTime.fromJSDate(value)
          : typeof value === 'string'
            ? DateTime.fromISO(value, { zone: 'utc' })
            : null;
      dates.push({ field, operator: operator as keyof typeof dateOperators, instant: bound?.toUTC().toISO() ?? null });
    }
    if (Object.keys(remaining).length) where[field] = remaining;
    else delete where[field];
  }
  return dates;
}
