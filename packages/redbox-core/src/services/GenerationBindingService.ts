import type { GenerationOwner } from './generation/require-service';
import { initialValues, completionValues, sourceAction, targetUrl } from './generation/launch';
import { saveBinding } from './generation/saveBinding';
import { pointersOverlap } from './generation/pointersOverlap';
export { pointersOverlap };
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import type { BindingInput } from '../persistence/generation-profile/GenerationProfileRepository';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import type { FormRuntimeAction, GenerationLaunchDefinition, GenerationRuntimeInitialValue, GenerationRuntimeSession } from '@researchdatabox/sails-ng-common';
import { Services as services } from '../CoreService';
import type { BrandingModel, UserModel } from '../model';
import { decodeJsonPointer, GenerationActorContext, GenerationError } from '../model/generation';
import type { GenerationBindingAttributes, GenerationProfileVersionAttributes } from '../model/generation/GenerationProfiles';
import { firstValueFrom } from 'rxjs';
import type { FormAttributes } from '../persistence/rows';
import { requireService } from './generation/require-service';
import { normalizedSlug } from '../model/generation/generation-model-helpers';

type RecordLike = { redboxOid?: string; metadata?: Record<string, unknown>; metaMetadata?: Record<string, unknown>; workflow?: Record<string, unknown> };
interface RecordsLike {
  getMeta(oid: string): Promise<RecordLike>;
  hasViewAccess(brand: BrandingModel, user: UserModel, roles: unknown[], record: RecordLike): boolean;
  hasEditAccess(brand: BrandingModel, user: UserModel, roles: unknown[], record: RecordLike): boolean;
}
interface ProfileLike { resolvePublished(brandId: string, profileId: string): Promise<GenerationProfileVersionAttributes>; }
interface SchemaLike {
  validateTargets(
    definition: GenerationProfileVersionAttributes['definition'],
    form: NonNullable<FormAttributes['configuration']>,
  ): Map<string, { disabled: boolean }>;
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

export namespace Services {
  export class GenerationBindingService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['createOrUpdate', 'resolveActions', 'resolveCreateLaunches', 'authorizeLaunch', 'buildInitialValues', 'buildCompletionValues', 'resolveTargetSession', 'buildTargetUrl'];

    public async createOrUpdate(
      brandId: string,
      input: BindingInput,
    ): Promise<GenerationBindingAttributes> {
      return saveBinding(brandId, input, {
        store: () => profileStore(this.owner.persistence), workflow: () => this.owner.config.workflow,
        profiles: () => requireService<ProfileLike>(this.owner, 'generationprofileservice', ['resolvePublished']),
        schema: () => requireService<SchemaLike>(this.owner, 'generationschemaservice', ['validateTargets']),
        form: async name => await firstValueFrom(this.owner.forms.getFormByName(name, true, brandId)) as FormAttributes | null,
      });
    }

    public async resolveActions(context: GenerationActionContext): Promise<FormRuntimeAction[]> {
      if (!this.owner.config.generation.enabled) return [];
      const sourceType = String(context.record.metaMetadata?.type ?? '');
      if (!sourceType) return [];
      const bindings = await profileStore(this.owner.persistence).bindings(context.actor.brandId, { sourceRecordType: sourceType });
      const actions: FormRuntimeAction[] = [];
      for (const binding of bindings) {
        try {
          this.assertBindingContext(binding, context);
          const profileService = requireService<ProfileLike>(this.owner, 'generationprofileservice', ['resolvePublished']);
          await profileService.resolvePublished(context.actor.brandId, binding.profileId);
          if (!this.canCreateTarget(binding, context.actor.roles)) continue;
          actions.push(sourceAction(binding, String(context.record.redboxOid ?? '')));
        } catch (error) {
          if (!(error instanceof GenerationError)) throw error;
        }
      }
      return actions.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    }

    public async resolveCreateLaunches(
      actor: GenerationActorContext,
      targetRecordType: string,
      targetFormName?: string,
    ): Promise<GenerationLaunchDefinition[]> {
      if (!this.owner.config.generation.enabled) return [];
      const bindings = await profileStore(this.owner.persistence).bindings(actor.brandId, { targetRecordType });
      const launches: GenerationLaunchDefinition[] = [];
      for (const binding of bindings) {
        try {
          if (binding.targetFormName && targetFormName && binding.targetFormName !== targetFormName) continue;
          if (!this.canCreateTarget(binding, actor.roles) || !binding.allowedRoles.some((role) => actor.roles.includes(role))) continue;
          const profileService = requireService<ProfileLike>(this.owner, 'generationprofileservice', ['resolvePublished']);
          const profile = await profileService.resolvePublished(actor.brandId, binding.profileId);
          const allowDocumentsOnly = !!profile.definition.documentSources && profile.definition.sourceSlots.every((slot) => slot.required === false);
          const sourcePointer = String(binding.sourceRelationship?.metadataPointer ?? '').trim();
          if (!sourcePointer.startsWith('/') && !allowDocumentsOnly) continue;
          if (sourcePointer) decodeJsonPointer(sourcePointer);
          launches.push({ bindingKey: binding.key, ...(sourcePointer ? { sourcePointer } : {}), ...(allowDocumentsOnly ? { allowDocumentsOnly: true } : {}) });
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
      if (!this.owner.config.generation.enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation is disabled');
      const binding = await profileStore(this.owner.persistence).enabledBinding(input.actor.brandId, normalizedSlug(input.bindingKey));
      if (!binding) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation action is not available');
      if (!binding.allowedRoles.some((role) => input.actor.roles.includes(role))) {
        throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation role is not available');
      }
      if (!this.canCreateTarget(binding, input.actor.roles)) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Target record cannot be created');
      const profileService = requireService<ProfileLike>(this.owner, 'generationprofileservice', ['resolvePublished']);
      const profileVersion = await profileService.resolvePublished(input.actor.brandId, binding.profileId);
      if (!input.sourceOid) {
        if (!profileVersion.definition.documentSources || profileVersion.definition.sourceSlots.some((slot) => slot.required !== false)) {
          throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'A source record is required by this profile');
        }
        return { binding, profileVersion };
      }
      const records = requireService<RecordsLike>(this.owner, 'recordsservice', ['getMeta', 'hasViewAccess']);
      const source = await records.getMeta(input.sourceOid);
      if (!source || String(source.metaMetadata?.brandId ?? '') !== input.actor.brandId ||
        !records.hasViewAccess(input.brand, input.user, input.user.roles, source)) {
        throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source is not available');
      }
      const mode = input.mode ?? (binding.sourceModes?.length && !binding.sourceModes.includes('view') ? 'edit' : 'view');
      if (mode === 'edit' && (typeof records.hasEditAccess !== 'function' ||
        !records.hasEditAccess(input.brand, input.user, input.user.roles, source))) {
        throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source cannot be edited');
      }
      const context: GenerationActionContext = {
        actor: input.actor, brand: input.brand, user: input.user, record: source,
        formName: String(source.metaMetadata?.form ?? ''), mode,
      };
      this.assertBindingContext(binding, context);
      return { binding, profileVersion, source };
    }

    public buildInitialValues(binding: GenerationBindingAttributes, sourceOid: string): GenerationRuntimeSession['initialValues'] {
      return initialValues(binding, sourceOid);
    }

    public buildCompletionValues(
      binding: GenerationBindingAttributes,
      sourceMetadata: Record<string, unknown>,
    ): GenerationRuntimeInitialValue[] {
      return completionValues(binding, sourceMetadata);
    }

    public async resolveTargetSession(
      actor: GenerationActorContext,
      runId: string,
      targetRecordType: string,
      targetFormName?: string,
    ): Promise<GenerationRuntimeSession> {
      const run = await runStore(this.owner.persistence).run({ id: runId, brandId: actor.brandId, initiatedByUserId: actor.userId });
      if (!run || run.status === 'expired' || run.status === 'cancelled') throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation session was not found');
      const binding = await profileStore(this.owner.persistence).binding(actor.brandId, run.bindingId);
      if (!binding || binding.targetRecordType !== targetRecordType ||
        (binding.targetFormName && targetFormName && binding.targetFormName !== targetFormName)) {
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation session does not match this target form');
      }
      return {
        runId: run.id, bindingKey: binding.key, autoOpen: run.status !== 'committed',
        initialValues: this.buildInitialValues(binding, run.sourceRefs[0]?.oid ?? ''),
      };
    }

    public buildTargetUrl(binding: GenerationBindingAttributes, actor: GenerationActorContext, runId: string): string {
      return targetUrl(binding, actor, runId);
    }

    private assertBindingContext(binding: GenerationBindingAttributes, context: GenerationActionContext): void {
      const recordType = String(context.record.metaMetadata?.type ?? '');
      const workflow = String(context.record.workflow?.stage ?? context.record.metaMetadata?.workflowStage ?? '');
      if (binding.sourceRecordType !== recordType ||
        (binding.sourceModes?.length && !binding.sourceModes.includes(context.mode)) ||
        (binding.sourceWorkflowStages?.length && !binding.sourceWorkflowStages.includes(workflow)) ||
        (binding.allowedRoles?.length && !context.actor.roles.some((role) => binding.allowedRoles.includes(role)))) {
        throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation binding does not match this record');
      }
    }

    private canCreateTarget(binding: GenerationBindingAttributes, actorRoles: string[]): boolean {
      const workflow = this.owner.config.workflow[binding.targetRecordType];
      const starting = workflow && Object.values(workflow).find((stage) => stage.starting);
      if (!starting || starting.config.workflow.stage !== binding.targetStartingWorkflowStage) return false;
      return actorRoles.some((role) => starting.config.authorization.editRoles.includes(role));
    }
  }
}
