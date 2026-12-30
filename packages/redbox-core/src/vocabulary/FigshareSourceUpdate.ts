import { z } from 'zod';

/** Shared by the route contract and direct service callers. */
export const figshareSourceUpdateInput = z
  .object({
    expectedRevision: z.number().int().min(0),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(value => !/[<>\p{Cc}]/u.test(value)),
    scope: z.enum(['public', 'account']),
    archived: z.boolean(),
    syncSchedule: z.enum(['manual', 'daily', 'weekly']),
  })
  .strict();
