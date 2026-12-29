import { z } from 'zod';
import { savedGridRevision } from './savedGrid';

export const createBody = z.strictObject({ definition: z.unknown() });
export const updateBody = createBody.extend({ revision: savedGridRevision });
export const deleteBody = z.strictObject({ revision: savedGridRevision });
export const stageRecordType = z.string().min(1).max(120);
export const savedGridSchemaQuery = z.strictObject({
  recordType: z.string().min(1).max(200).optional(),
  workflowStage: z.string().min(1).max(200).optional(),
});
