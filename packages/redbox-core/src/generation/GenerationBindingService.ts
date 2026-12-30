import { configText } from '../forms/config-text.js';
import { authorizeRun } from './authorize-run.js';
import type { GenerationDependencies } from './dependencies.js';
import type {
  FormRuntimeAction,
  GenerationLaunchDefinition,
  GenerationRuntimeInitialValue,
  GenerationRuntimeSession,
} from '@researchdatabox/sails-ng-common';
import type { BrandingModel, UserModel } from '../model/index.js';
import {
  decodeJsonPointer,
  getJsonPointer,
  type GenerationActorContext,
  GenerationError,
} from '../model/generation/index.js';
import type { GenerationBindingAttributes } from '../model/storage/GenerationBinding.js';
import type { GenerationProfileVersionAttributes } from '../model/storage/GenerationProfileVersion.js';
import { firstValueFrom } from 'rxjs';
import type { FormAttributes } from '../persistence/rows/index.js';
import { normalizedSlug } from '../model/storage/generation-model-helpers.js';

type RecordLike = {
  redboxOid?: string;
  metadata?: Record<string, unknown>;
  metaMetadata?: { type?: string; form?: string; brandId?: string; workflowStage?: string };
  workflow?: { stage?: string };
};

export function pointersOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

export interface GenerationActionContext {
  actor: GenerationActorContext;
  brand: BrandingModel;
  user: UserModel;
  record: RecordLike;
  formName?: string;
  mode: 'view' | 'edit';
}

export interface AuthorizedGenerationLaunch {
  binding: GenerationBindingAttributes;
  profileVersion: GenerationProfileVersionAttributes;
  source?: RecordLike;
}

export class GenerationBindingService {
  constructor(
    private readonly input: Pick<
      GenerationDependencies,
      'user' | 'branding' | 'config' | 'forms' | 'profiles' | 'records' | 'repository' | 'schema'
    >
  ) {}

  public async createOrUpdate(
    brandId: string,
    input: Omit<GenerationBindingAttributes, 'id' | 'brandId' | 'nameLower'>
  ): Promise<GenerationBindingAttributes> {
    if (
      input.targetMode !== 'create' ||
      input.maxSuccessfulRunsPerIntent !== 1 ||
      input.allowMultipleTargetsPerSource !== true
    ) {
      throw new GenerationError(
        'GENERATION_PROFILE_INVALID',
        'The POC binding must be create-only, one-success-per-intent, and allow multiple targets per source'
      );
    }
    if (
      input.sourceRecordType &&
      (!input.sourceRelationship?.metadataPointer ||
        !configText(input.sourceRelationship.metadataPointer).startsWith('/'))
    ) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation source relationship mapping is invalid');
    }
    if (input.sourceRelationship?.metadataPointer)
      decodeJsonPointer(configText(input.sourceRelationship.metadataPointer));
    for (const mapping of input.sourceValueMappings ?? []) {
      decodeJsonPointer(mapping.sourceMetadataPointer);
      decodeJsonPointer(mapping.targetMetadataPointer);
    }
    const profile = await this.input.repository.GenerationProfile.findOne({ id: input.profileId, brandId });
    if (!profile) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding profile was not found');
    const profileService = this.input.profiles;
    const profileVersion = await profileService.resolvePublished(brandId, input.profileId);
    const sourceSlotId = configText(input.sourceRelationship?.sourceSlotId, '');
    const sourceSlot = profileVersion.definition.sourceSlots.find(slot => slot.id === sourceSlotId);
    if (
      !input.allowedRoles.length ||
      (input.sourceRecordType
        ? !sourceSlot || sourceSlot.recordType !== input.sourceRecordType
        : !profileVersion.definition.documentSources ||
          profileVersion.definition.sourceSlots.some(slot => slot.required !== false) ||
          !!input.sourceRelationship ||
          !!input.sourceValueMappings?.length)
    ) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding source or role allowlist is invalid');
    }
    const workflow = this.input.config.workflow[input.targetRecordType];
    const starting = workflow && Object.values(workflow).find(stage => stage.starting);
    const effectiveFormName = input.targetFormName ?? starting?.config.form;
    if (!starting || starting.config.workflow.stage !== input.targetStartingWorkflowStage || !effectiveFormName) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding target workflow is invalid');
    }
    const targetForm = (await firstValueFrom(
      this.input.forms.getFormByName(effectiveFormName, true, brandId)
    )) as FormAttributes | null;
    if (!targetForm?.configuration)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding target form was not found');
    const schemaService = this.input.schema;
    const resolvedTargets = schemaService.validateTargets(profileVersion.definition, targetForm.configuration);
    const generatedTargetPointers = new Set(profileVersion.definition.targetFields.map(field => field.metadataPointer));
    for (const mapping of input.sourceValueMappings ?? []) {
      const target = resolvedTargets.get(mapping.targetMetadataPointer);
      const overlapsGeneratedTarget = [...generatedTargetPointers].some(pointer =>
        pointersOverlap(pointer, mapping.targetMetadataPointer)
      );
      if (!target || target.disabled || overlapsGeneratedTarget) {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          'Generation source value mapping does not resolve to a separate editable target'
        );
      }
    }
    const key = normalizedSlug(input.key);
    if (!key) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation binding key must not be empty');
    const values = { ...input, key, nameLower: input.name.trim().toLowerCase() };
    const existing = await this.input.repository.GenerationBinding.findOne({ brandId, key });
    if (existing) {
      const updated = await this.input.repository.GenerationBinding.updateOne({ id: existing.id, brandId }, values);
      if (!updated) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation binding changed concurrently');
      return updated;
    }
    return this.input.repository.GenerationBinding.create({ ...values, brandId });
  }

  public async resolveActions(context: GenerationActionContext): Promise<FormRuntimeAction[]> {
    if (!this.input.config.generation.enabled) return [];
    const sourceType = String(context.record.metaMetadata?.type ?? '');
    if (!sourceType) return [];
    const bindings = await this.input.repository.GenerationBinding.find({
      brandId: context.actor.brandId,
      sourceRecordType: sourceType,
      enabled: true,
    });
    const actions: FormRuntimeAction[] = [];
    for (const binding of bindings) {
      try {
        this.assertBindingContext(binding, context);
        const profileService = this.input.profiles;
        await profileService.resolvePublished(context.actor.brandId, binding.profileId);
        if (!this.canCreateTarget(binding, context.actor.roles)) continue;
        const action = binding.action;
        actions.push({
          id: binding.key,
          bindingKey: binding.key,
          kind: 'generation.launch',
          labelKey: configText(action.labelKey, 'generation-action-create'),
          helpTextKey: typeof action.helpTextKey === 'string' ? action.helpTextKey : undefined,
          icon: typeof action.icon === 'string' ? action.icon : undefined,
          placement: typeof action.placement === 'string' ? action.placement : undefined,
          order: Number(action.order ?? 0),
          sourceOid: String(context.record.redboxOid ?? ''),
        });
      } catch (error) {
        if (!(error instanceof GenerationError)) throw error;
      }
    }
    return actions.toSorted((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  }

  public async resolveCreateLaunches(
    actor: GenerationActorContext,
    targetRecordType: string,
    targetFormName?: string
  ): Promise<GenerationLaunchDefinition[]> {
    if (!this.input.config.generation.enabled) return [];
    const bindings = await this.input.repository.GenerationBinding.find({
      brandId: actor.brandId,
      targetRecordType,
      enabled: true,
    });
    const launches: GenerationLaunchDefinition[] = [];
    for (const binding of bindings) {
      try {
        if (binding.targetFormName && targetFormName && binding.targetFormName !== targetFormName) continue;
        if (
          !this.canCreateTarget(binding, actor.roles) ||
          !binding.allowedRoles.some(role => actor.roles.includes(role))
        )
          continue;
        const profileService = this.input.profiles;
        const profile = await profileService.resolvePublished(actor.brandId, binding.profileId);
        const allowDocumentsOnly =
          !!profile.definition.documentSources && profile.definition.sourceSlots.every(slot => slot.required === false);
        const sourcePointer = configText(binding.sourceRelationship?.metadataPointer, '').trim();
        if (!sourcePointer.startsWith('/') && !allowDocumentsOnly) continue;
        if (sourcePointer) decodeJsonPointer(sourcePointer);
        launches.push({
          bindingKey: binding.key,
          ...(sourcePointer ? { sourcePointer } : {}),
          ...(allowDocumentsOnly ? { allowDocumentsOnly: true } : {}),
        });
      } catch (error) {
        if (!(error instanceof GenerationError)) throw error;
      }
    }
    return launches;
  }

  public async authorizeLaunch(input: {
    actor: GenerationActorContext;
    brand: BrandingModel;
    user: UserModel;
    bindingKey: string;
    sourceOid?: string;
    mode?: 'view' | 'edit';
  }): Promise<AuthorizedGenerationLaunch> {
    if (!this.input.config.generation.enabled)
      throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation is disabled');
    const binding = await this.input.repository.GenerationBinding.findOne({
      brandId: input.actor.brandId,
      key: normalizedSlug(input.bindingKey),
      enabled: true,
    });
    if (!binding) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation action is not available');
    if (!binding.allowedRoles.some(role => input.actor.roles.includes(role))) {
      throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation role is not available');
    }
    if (!this.canCreateTarget(binding, input.actor.roles))
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Target record cannot be created');
    const profileService = this.input.profiles;
    const profileVersion = await profileService.resolvePublished(input.actor.brandId, binding.profileId);
    if (!input.sourceOid) {
      if (
        !profileVersion.definition.documentSources ||
        profileVersion.definition.sourceSlots.some(slot => slot.required !== false)
      ) {
        throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'A source record is required by this profile');
      }
      return { binding, profileVersion };
    }
    const records = this.input.records;
    const source = await records.getMeta(input.sourceOid);
    if (
      !source ||
      String(source.metaMetadata?.brandId ?? '') !== input.actor.brandId ||
      !records.hasViewAccess(input.brand, input.user, input.user.roles, source)
    ) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source is not available');
    }
    const mode = input.mode ?? (binding.sourceModes?.length && !binding.sourceModes.includes('view') ? 'edit' : 'view');
    if (
      mode === 'edit' &&
      (typeof records.hasEditAccess !== 'function' ||
        !records.hasEditAccess(input.brand, input.user, input.user.roles, source))
    ) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source cannot be edited');
    }
    const context: GenerationActionContext = {
      actor: input.actor,
      brand: input.brand,
      user: input.user,
      record: source,
      formName: String(source.metaMetadata?.form ?? ''),
      mode,
    };
    this.assertBindingContext(binding, context);
    return { binding, profileVersion, source };
  }

  public buildInitialValues(
    binding: GenerationBindingAttributes,
    sourceOid: string
  ): GenerationRuntimeSession['initialValues'] {
    if (!sourceOid) return [];
    const pointer = configText(binding.sourceRelationship?.metadataPointer, '');
    if (!pointer.startsWith('/'))
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation relationship mapping is invalid');
    decodeJsonPointer(pointer);
    return [{ metadataPointer: pointer, value: sourceOid }];
  }

  public buildCompletionValues(
    binding: GenerationBindingAttributes,
    sourceMetadata: Record<string, unknown>
  ): GenerationRuntimeInitialValue[] {
    const values = (binding.sourceValueMappings ?? []).flatMap(mapping => {
      decodeJsonPointer(mapping.targetMetadataPointer);
      const value = getJsonPointer(sourceMetadata, mapping.sourceMetadataPointer);
      return value === undefined
        ? []
        : [{ metadataPointer: mapping.targetMetadataPointer, value: structuredClone(value) }];
    });
    if (Buffer.byteLength(JSON.stringify(values), 'utf8') > 256 * 1024) {
      throw new GenerationError(
        'GENERATION_PROFILE_INVALID',
        'Generation completion values exceed the configured size limit'
      );
    }
    return values;
  }

  public async resolveTargetSession(
    actor: GenerationActorContext,
    runId: string,
    targetRecordType: string,
    targetFormName?: string
  ): Promise<GenerationRuntimeSession> {
    const run = await this.input.repository.GenerationRun.findOne({
      id: runId,
      brandId: actor.brandId,
      initiatedByUserId: actor.userId,
    });
    if (!run || run.status === 'expired' || run.status === 'cancelled')
      throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation session was not found');
    await authorizeRun(this.input, run);
    const binding = await this.input.repository.GenerationBinding.findOne({
      id: run.bindingId,
      brandId: actor.brandId,
    });
    if (
      !binding ||
      binding.targetRecordType !== targetRecordType ||
      (binding.targetFormName && targetFormName && binding.targetFormName !== targetFormName)
    ) {
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation session does not match this target form');
    }
    return {
      runId: run.id,
      bindingKey: binding.key,
      autoOpen: run.status !== 'committed',
      initialValues: this.buildInitialValues(binding, run.sourceRefs[0]?.oid ?? ''),
    };
  }

  public buildTargetUrl(binding: GenerationBindingAttributes, actor: GenerationActorContext, runId: string): string {
    const base = `/${encodeURIComponent(actor.branding)}/${encodeURIComponent(actor.portal)}/record/${encodeURIComponent(binding.targetRecordType)}/edit`;
    const params = new URLSearchParams({ generationRunId: runId });
    if (binding.targetFormName) params.set('formName', binding.targetFormName);
    return `${base}?${params.toString()}`;
  }

  private assertBindingContext(binding: GenerationBindingAttributes, context: GenerationActionContext): void {
    const recordType = String(context.record.metaMetadata?.type ?? '');
    const workflow = String(context.record.workflow?.stage ?? context.record.metaMetadata?.workflowStage ?? '');
    if (
      binding.sourceRecordType !== recordType ||
      (binding.sourceModes?.length && !binding.sourceModes.includes(context.mode)) ||
      (binding.sourceWorkflowStages?.length && !binding.sourceWorkflowStages.includes(workflow)) ||
      (binding.allowedRoles?.length && !context.actor.roles.some(role => binding.allowedRoles.includes(role)))
    ) {
      throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation binding does not match this record');
    }
  }

  private canCreateTarget(binding: GenerationBindingAttributes, actorRoles: string[]): boolean {
    const workflow = this.input.config.workflow[binding.targetRecordType];
    const starting = workflow && Object.values(workflow).find(stage => stage.starting);
    if (!starting || starting.config.workflow.stage !== binding.targetStartingWorkflowStage) return false;
    return actorRoles.some(role => starting.config.authorization.editRoles.includes(role));
  }
}
