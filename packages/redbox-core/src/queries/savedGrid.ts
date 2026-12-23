import { z } from 'zod';
import { isWellFormedRecordGridText } from '@researchdatabox/sails-ng-common';
import { getSavedGridRepository } from '../persistence/runtime';

const fieldId = z.string().min(1).max(512);
// Absent means a legacy definition saved with scalar semantics.
const expectedCardinality = z.enum(['SCALAR', 'LIST']).optional();
const operand = z.string().refine(value => Buffer.byteLength(value, 'utf8') <= 256);
const filter = z
  .strictObject({
    fieldId,
    expectedScalarType: z.enum(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'DATETIME']).optional(),
    expectedCardinality,
    operator: z.enum(['eq', 'contains', 'iprefix', 'gt', 'lt', 'between', 'in', 'exists']),
    values: z.array(operand).min(1).max(20),
  })
  .refine(value => value.operator === 'in' || value.values.length === (value.operator === 'between' ? 2 : 1))
  .refine(value => value.operator !== 'exists' || ['true', 'false'].includes(value.values[0]))
  .refine(value => !['contains', 'iprefix'].includes(value.operator) || !!value.values[0]?.length)
  .refine(value => value.operator !== 'iprefix' || value.values.every(isWellFormedRecordGridText));
const visualDefinition = z.strictObject({
  mode: z.literal('visual').optional(),
  version: z.literal(1),
  name: z.string().trim().min(1).max(120),
  recordType: z.string().min(1).max(120),
  workflowStage: z.string().min(1).max(120).optional(),
  columns: z
    .array(fieldId)
    .min(1)
    .max(30)
    .refine(ids => new Set(ids).size === ids.length),
  filters: z.array(filter).max(10),
  sort: z
    .strictObject({
      fieldId,
      direction: z.enum(['asc', 'desc']),
      expectedScalarType: z.enum(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'DATETIME']).optional(),
      expectedCardinality,
    })
    .nullable(),
  pageSize: z.union([z.literal(25), z.literal(50)]),
});
type QueryJson = null | string | number | boolean | QueryJson[] | { [key: string]: QueryJson };
/** Match the transport parser: each variable value starts at depth zero. Iterative
 * validation rejects excessive nesting before any recursive schema parsing/write. */
function boundedVariables(value: unknown): value is Record<string, QueryJson> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const pending = Object.values(value).map(value => ({ value, depth: 0 }));
  while (pending.length) {
    const { value: entry, depth } = pending.pop()!;
    if (depth > 30) return false;
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') continue;
    if (typeof entry === 'number') {
      if (!Number.isFinite(entry)) return false;
      continue;
    }
    if (typeof entry !== 'object') return false;
    for (const nested of Object.values(entry)) pending.push({ value: nested, depth: depth + 1 });
  }
  return true;
}
const rawDefinition = z.strictObject({
  version: z.literal(1),
  mode: z.literal('graphql'),
  name: z.string().trim().min(1).max(120),
  document: z.string().min(1).max(65536),
  variables: z.custom<Record<string, QueryJson>>(boundedVariables),
  resultPath: z
    .array(
      z
        .string()
        .regex(/^[_A-Za-z][_0-9A-Za-z]*$/)
        .max(128)
    )
    .max(12),
});
export const savedGridDefinition = z.union([visualDefinition, rawDefinition]);
export type SavedGridDefinition = z.infer<typeof savedGridDefinition>;
export const savedGridId = z.string().regex(/^[a-f0-9]{24}$/);
export const savedGridRevision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
export class SavedGridError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code);
  }
}
export interface SavedGridScope {
  brandId: string;
  portal: string;
}
export interface SavedGridRow  {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  portal: string;
  definition: SavedGridDefinition;
  revision: number;
}
export const savedGridListOptions = z.strictObject({
  q: z.string().trim().max(120).optional(),
  mode: z.enum(['visual', 'graphql']).optional(),
});
export type SavedGridListOptions = z.infer<typeof savedGridListOptions>;
export function savedGridRepository() {
  try {
    return getSavedGridRepository();
  } catch {
    throw new SavedGridError(503, 'persistence-failed');
  }
}
