import { getIdentityRepositories } from '../../persistence/runtime';
import { getGenerationProfileRepository as profileStore } from '../../persistence/generation-profile/runtime';
import { GenerationError } from '../../model/generation';
import type { GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import { requireService, type GenerationOwner } from './require-service';

/** Repeat actor, target, and source authorization when reading or executing a run. */
export async function authorizeRun(owner: GenerationOwner, run: GenerationRunAttributes): Promise<void> {
  const user = await getIdentityRepositories(owner.persistence).one('user', { id: run.initiatedByUserId }, {populate: ['roles']});
  const brand = owner.brand(run.brandId);
  const binding = await profileStore(owner.persistence).binding(run.brandId, run.bindingId);
  const workflow = binding ? owner.config.workflow[binding.targetRecordType] : undefined;
  const starting = workflow && Object.values(workflow).find(stage => stage.starting);
  const roles =
    user && typeof user === 'object' && Array.isArray(Reflect.get(user, 'roles'))
      ? (Reflect.get(user, 'roles') as unknown[])
      : [];
  const roleNames = roles.map(role =>
    role && typeof role === 'object' ? String(Reflect.get(role, 'name') ?? '') : ''
  );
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
    const profile = await profileStore(owner.persistence).version(run.brandId, run.profileVersionId);
    if (!profile?.definition.documentSources || profile.definition.sourceSlots.some(slot => slot.required !== false)) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation requires a source record');
    }
    return;
  }
  const records = requireService<{
    getMeta(oid: string): Promise<{ metaMetadata?: Record<string, unknown> }>;
    hasViewAccess(brand: unknown, user: unknown, roles: unknown[], record: unknown): boolean;
    hasEditAccess(brand: unknown, user: unknown, roles: unknown[], record: unknown): boolean;
   }>(owner, 'recordsservice', ['getMeta', 'hasViewAccess']);
  for (const source of run.sourceRefs) {
    const record = await records.getMeta(source.oid);
    if (
      !record ||
      String(record.metaMetadata?.brandId ?? '') !== run.brandId ||
      binding.sourceRecordType !== source.recordType ||
      String(record.metaMetadata?.type ?? '') !== source.recordType ||
      !records.hasViewAccess(brand, user, roles, record) ||
      (binding.sourceModes?.length && !binding.sourceModes.includes('view') &&
        (typeof records.hasEditAccess !== 'function' || !records.hasEditAccess(brand, user, roles, record)))
    ) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source authorization changed');
    }
  }
}
