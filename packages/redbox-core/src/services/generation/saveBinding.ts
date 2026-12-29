import { pointersOverlap } from './pointersOverlap';
import { normalizedSlug } from '../../model/generation/generation-model-helpers';
import { decodeJsonPointer, GenerationError } from '../../model/generation';
import type { GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';
import type { FormAttributes } from '../../persistence/rows';
import type { BindingInput, GenerationProfileRepository } from '../../persistence/generation-profile/GenerationProfileRepository';
import type { WorkflowConfig } from '../../config/workflow.config';

interface ProfileLike { resolvePublished(brandId: string, profileId: string): Promise<GenerationProfileVersionAttributes>; }
interface SchemaLike {
  validateTargets(
    definition: GenerationProfileVersionAttributes['definition'],
    form: NonNullable<FormAttributes['configuration']>,
  ): Map<string, { disabled: boolean }>;
}

export async function saveBinding(brandId: string, input: BindingInput, deps: {
  insertOnly?: boolean;
  store(): GenerationProfileRepository;
  profiles(): ProfileLike;
  schema(): SchemaLike;
  workflow(): WorkflowConfig;
  form(name: string, brandId: string, input: BindingInput, version: GenerationProfileVersionAttributes): Promise<Pick<FormAttributes, 'configuration'> | null>;
}) {
  if (input.targetMode !== 'create' || input.maxSuccessfulRunsPerIntent !== 1 || input.allowMultipleTargetsPerSource !== true) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'The POC binding must be create-only, one-success-per-intent, and allow multiple targets per source');
  }
  if (input.sourceRecordType && (!input.sourceRelationship?.metadataPointer || !String(input.sourceRelationship.metadataPointer).startsWith('/'))) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation source relationship mapping is invalid');
  }
  if (input.sourceRelationship?.metadataPointer) decodeJsonPointer(String(input.sourceRelationship.metadataPointer));
  for (const mapping of input.sourceValueMappings ?? []) {
    decodeJsonPointer(mapping.sourceMetadataPointer);
    decodeJsonPointer(mapping.targetMetadataPointer);
  }
  const profile = await deps.store().profile(brandId, input.profileId);
  if (!profile) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding profile was not found');
  const profileService = deps.profiles();
  const profileVersion = await profileService.resolvePublished(brandId, input.profileId);
  const sourceSlotId = String(input.sourceRelationship?.sourceSlotId ?? '');
  const sourceSlot = profileVersion.definition.sourceSlots.find((slot) => slot.id === sourceSlotId);
  if (!input.allowedRoles.length || (input.sourceRecordType
    ? !sourceSlot || sourceSlot.recordType !== input.sourceRecordType ||
      profileVersion.definition.sourceSlots.some(slot => slot.id !== sourceSlot.id && slot.required !== false)
    : !profileVersion.definition.documentSources || profileVersion.definition.sourceSlots.some((slot) => slot.required !== false) || !!input.sourceRelationship || !!input.sourceValueMappings?.length)) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding source or role allowlist is invalid');
  }
  const workflow = deps.workflow()[input.targetRecordType];
  const starting = workflow && Object.values(workflow).find((stage) => stage.starting);
  const effectiveFormName = input.targetFormName ?? starting?.config.form;
  if (!starting || starting.config.workflow.stage !== input.targetStartingWorkflowStage || !effectiveFormName) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding target workflow is invalid');
  }
  const targetForm = await deps.form(effectiveFormName, brandId, input, profileVersion);
  if (!targetForm?.configuration) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding target form was not found');
  const schemaService = deps.schema();
  const resolvedTargets = schemaService.validateTargets(profileVersion.definition, targetForm.configuration);
  const generatedTargetPointers = new Set(profileVersion.definition.targetFields.map((field) => field.metadataPointer));
  for (const mapping of input.sourceValueMappings ?? []) {
    const target = resolvedTargets.get(mapping.targetMetadataPointer);
    const overlapsGeneratedTarget = [...generatedTargetPointers].some((pointer) =>
      pointersOverlap(pointer, mapping.targetMetadataPointer));
    if (!target || target.disabled || overlapsGeneratedTarget) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation source value mapping does not resolve to a separate editable target');
    }
  }
  const key = normalizedSlug(input.key);
  if (!key) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding key must not be empty');
  if (deps.insertOnly) return deps.store().saveBinding(brandId, { ...input, key }, profileVersion.id, true);
  return deps.store().saveBinding(brandId, { ...input, key }, profileVersion.id);
}
