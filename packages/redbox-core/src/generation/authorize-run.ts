import type { GenerationAuthorization } from './dependencies.js';
import { GenerationError } from '../model/generation/index.js';
import type { GenerationRunAttributes } from '../model/storage/GenerationRun.js';

/** Repeat actor, target, and source authorization when reading or executing a run. */
export async function authorizeRun(input: GenerationAuthorization, run: GenerationRunAttributes): Promise<void> {
  const user = await input.user(run.initiatedByUserId, run.brandId);
  const brand = input.branding.getBrandById(run.brandId);
  const binding = await input.repository.GenerationBinding.findOne({ id: run.bindingId, brandId: run.brandId });
  const workflow = binding ? input.config.workflow[binding.targetRecordType] : undefined;
  const starting = workflow && Object.values(workflow).find(stage => stage.starting);
  const roles = user?.roles ?? [];
  const roleNames = roles.map(role => role.name);
  if (
    !user ||
    !brand ||
    !binding?.enabled ||
    binding.targetRecordType !== run.targetDescriptor.recordType ||
    !binding.allowedRoles.some(role => roleNames.includes(role)) ||
    !starting ||
    starting.config.workflow.stage !== binding.targetStartingWorkflowStage ||
    !starting.config.authorization.editRoles.some(role => roleNames.includes(role))
  ) {
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation authorization changed');
  }
  if (!run.sourceRefs.length) {
    const profile = await input.repository.GenerationProfileVersion.findOne({
      id: run.profileVersionId,
      brandId: run.brandId,
    });
    if (!profile?.definition.documentSources || profile.definition.sourceSlots.some(slot => slot.required !== false)) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation requires a source record');
    }
    return;
  }
  const records = input.records;
  for (const source of run.sourceRefs) {
    const record = await records.getMeta(source.oid);
    if (
      !record ||
      String(record.metaMetadata?.brandId ?? '') !== run.brandId ||
      binding.sourceRecordType !== source.recordType ||
      String(record.metaMetadata?.type ?? '') !== source.recordType ||
      (binding.sourceWorkflowStages?.length && !binding.sourceWorkflowStages.includes(record.workflow?.stage)) ||
      !records.hasViewAccess(brand, user, roles, record) ||
      (binding.sourceModes?.length &&
        !binding.sourceModes.includes('view') &&
        (typeof records.hasEditAccess !== 'function' || !records.hasEditAccess(brand, user, roles, record)))
    ) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source authorization changed');
    }
  }
}
