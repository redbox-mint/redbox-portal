import type { GenerationCommitRequest } from '@researchdatabox/sails-ng-common';
import { getGenerationProvenanceRepository } from '../../persistence/generation-provenance/runtime';
import { immutableReceipt, toFieldView } from '../../services/generation/provenance';
import { commitReceipt } from '../../services/generation/receipts';
import { cancelRun, executeRun } from '../../services/generation/execution';
import { projectAllowedPaths } from '../../services/generation/context';
import { documentExtractor } from '../../services/generation/documentExtractor';
import { changeDocuments, checkDocumentCount, documentPolicy, editableDocuments, liveArtifact, type Upload } from '../../services/generation/documentChanges';
import { GENERATION_RUN_PHASES } from '@researchdatabox/sails-ng-common';
import { firstValueFrom } from 'rxjs';
import type { GenerationExecuteRequest as Execution, GenerationLaunchDefinition, FormRuntimeAction } from '@researchdatabox/sails-ng-common';
import type { FormDeliveryInput } from '../../forms/FormDelivery';
import type { HttpRequestContext } from '../../http/express/policies';
import type { GenerationConfig } from '../../config/generationDefaults';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import { GenerationError, getJsonPointer, type GenerationActorContext, type GenerationArtifactPayload } from '../../model/generation';
import { normalizedSlug } from '../../model/generation/generation-model-helpers';
import type { GenerationBindingAttributes } from '../../model/generation/GenerationProfiles';
import { GENERATION_RUN_TRANSITIONS, type GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import type { PersistenceOwner } from '../../persistence/owner';
import { runAcceptedPersistenceWork } from '../../persistence/runtime';
import { getGenerationRunRepository } from '../../persistence/generation-run/runtime';
import { getGenerationProfileRepository } from '../../persistence/generation-profile/runtime';
import { getGenerationModelRepository } from '../../persistence/generation-model/runtime';
import { getKnowledgeRepository } from '../../persistence/knowledge/runtime';
import { GenerationCrypto, envelopeFromArtifact } from '../../services/generation/Crypto';
import { GenerationSchema } from '../../services/generation/Schema';
import { GenerationProfiles } from '../../services/generation/GenerationProfiles';
import { profileFormFields } from '../../services/generation/profile-admin-fields';
import { pointersOverlap } from '../../services/generation/pointersOverlap';
import { completionValues, initialValues, questionDefaults, reserveLaunch, runView, sourceAction, targetUrl } from '../../services/generation/launch';
import type { portalDataPlan } from './data';

type Owner = PersistenceOwner & { config: Pick<PortalDomainConfiguration, 'reusableFormDefinitions'> & { generation: GenerationConfig } };
type Data = Pick<ReturnType<typeof portalDataPlan>, 'reference' | 'records' | 'users' | 'queue'>;
type Controls = NonNullable<FormDeliveryInput['generation']>;
function deny(): never {
  throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation authorization changed');
}

async function identity(data: Data, context: HttpRequestContext) {
  const { actor, portal } = context;
  const brandId = context.brand.id;
  const brand = data.reference.branding.get().getBrandById(brandId);
  if (!brandId || !brand?.name || String(brand.id) !== brandId || brand.name !== context.brand.name ||
      !portal || !actor?.id || !actor.username?.trim() || !actor.roles.length) deny();
  const users = data.users.get();
  const account = await firstValueFrom(users.getUserWithId(actor.id));
  if (!account || String(account.id) !== actor.id || account.username !== actor.username || account.loginDisabled ||
      account.effectiveLoginDisabled || account.accountLinkState === 'linked-alias' || account.linkedPrimaryUserId) deny();
  const user = await firstValueFrom(users.getEffectiveUser(account));
  if (!user || String(user.id) !== actor.id || user.username !== actor.username || user.loginDisabled ||
      user.effectiveLoginDisabled || user.accountLinkState === 'linked-alias' || !Array.isArray(user.roles)) deny();
  const roles = user.roles.filter(role => String(role?.branding?.id ?? role?.branding) === brandId);
  const names = roles.map(role => role.name);
  if (roles.length !== actor.roles.length || new Set(names).size !== roles.length ||
      new Set(roles.map(role => String(role.id))).size !== roles.length ||
      roles.some(role => !role.id || !role.name?.trim() || !actor.roles.some(r =>
        r.brandId === brandId && r.id === String(role.id) && r.name === role.name))) deny();
  for (const role of roles) {
    const current = data.reference.roles.get().getRole(brand, role.name);
    if (!current?.id || current.name !== role.name || String(current.id) !== String(role.id) ||
        String(current.branding?.id ?? current.branding) !== brandId) deny();
  }
  return { brand, user: { ...user, id: actor.id, username: actor.username, roles,
    type: String(user.type ?? ''), name: String(user.name ?? ''), email: String(user.email ?? '') }, actor: {
    brandId, branding: brand.name, portal, userId: actor.id, username: actor.username, roles: names,
  } satisfies GenerationActorContext };
}

export function portalGenerationLaunch(owner: Owner, data: Data, environment: Readonly<NodeJS.ProcessEnv>, root: string,
  startParser?: Parameters<typeof documentExtractor>[2], retain: <T>(work: Promise<T>) => Promise<T> = work => work) {
  const config = owner.config.generation;
  const ref = data.reference;
  const extract = documentExtractor(() => config.documents, environment, startParser);
  let uploads = 0;
  return (context: HttpRequestContext, signal: AbortSignal, checkRequest?: () => void) => {
    const brandId = context.brand.id;
    const stores = {
      brandId, config: () => config, profileStore: () => getGenerationProfileRepository(owner),
      knowledgeStore: () => getKnowledgeRepository(owner), models: () => getGenerationModelRepository(owner),
    };
    const profiles = new GenerationProfiles(stores);
    const runs = () => getGenerationRunRepository(owner);
    const crypto = () => new GenerationCrypto(() => config.artifacts, () => ({
      resolve: async (reference: string) => {
        const [scheme, name, key, ...extra] = reference.split(':');
        let value: string | undefined;
        if (scheme.toLowerCase() === 'env' && name && key === undefined && Object.hasOwn(environment, name)) value = environment[name];
        if (scheme.toLowerCase() === 'appconfig' && name === brandId && key && !extra.length && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))
          value = ref.appConfigs.get().getGenerationProviderKey(brandId, key);
        if (!value || typeof value !== 'string') throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation key unavailable');
        return value;
      },
    }));
    type Scope = Awaited<ReturnType<typeof identity>>;
    async function accepted<T>(work: (scope: Scope) => Promise<T>) {
      if (!config.enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation disabled');
      return runAcceptedPersistenceWork(owner, async () => {
        signal.throwIfAborted();
        const scope = await identity(data, context);
        signal.throwIfAborted();
        return work(scope);
      });
    }

    async function authorize({ actor, brand, user }: Scope, binding: GenerationBindingAttributes, run?: GenerationRunAttributes, executing = false) {
      signal.throwIfAborted();
      const name = binding.targetRecordType;
      if (!name || !binding.targetStartingWorkflowStage || !binding.enabled || binding.brandId !== brandId || !binding.id || !binding.key || binding.targetMode !== 'create' ||
          !binding.allowedRoles.some(role => actor.roles.includes(role))) deny();
      const store = stores.profileStore();
      const profileVersion = run ? await store.version(brandId, run.profileVersionId) : await profiles.resolvePublished(brandId, binding.profileId);
      if (!profileVersion || profileVersion.brandId !== brandId || profileVersion.profileId !== binding.profileId ||
          profileVersion.status !== 'published') deny();
      const definition = profiles.validateDefinition(profileVersion.definition);
      if (run) {
        const parent = await store.profile(brandId, binding.profileId);
        if (!parent?.enabled || parent.brandId !== brandId || parent.id !== binding.profileId ||
            profileVersion.id !== run.profileVersionId || run.modelDeploymentId !== definition.modelDeploymentId ||
            JSON.stringify(run.knowledgeCollectionVersionIds) !== JSON.stringify(definition.knowledgeCollectionVersionIds)) deny();
      }
      if (!run || executing) {
        const model = await stores.models().deployment(brandId, definition.modelDeploymentId, true);
        if (model?.brandId !== brandId || model.id !== definition.modelDeploymentId || model.status !== 'published') deny();
        for (const id of definition.knowledgeCollectionVersionIds) {
          if (!(await stores.knowledgeStore().published(brandId, [id])).some(row =>
            row.brandId === brandId && row.id === id && row.status === 'published')) deny();
        }
      }
      const type = await firstValueFrom(ref.types.get().get(brand, name));
      if (!type || !('id' in type) || typeof type.id !== 'string' || !type.id) deny();
      const step = await firstValueFrom(ref.workflows.get().getFirst({ id: type.id }));
      const start = step?.config as { form?: string; workflow?: { stage?: string }; authorization?: { editRoles?: unknown } } | undefined;
      if (!step?.starting || !start?.form || start.workflow?.stage !== binding.targetStartingWorkflowStage ||
          !Array.isArray(start.authorization?.editRoles) || !start.authorization.editRoles.some(role => actor.roles.includes(role)) ||
          !await data.records.get().hasCreateAccess(brand, user, user.roles, name, step.name))
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target unavailable');
      const forms = ref.forms.get();
      const row = await firstValueFrom(forms.getFormByStartingWorkflowStep(brand, name, true));
      const target = definition.targetForm;
      if (!row?.configuration || row.name !== start.form || row.configuration.type !== name ||
          String(typeof row.branding === 'object' ? row.branding?.id : row.branding) !== brandId ||
          (binding.targetFormName && binding.targetFormName !== row.name) ||
          (target && (target.recordType !== name || target.formName !== row.name)) ||
          (run && (run.targetDescriptor.mode !== 'create' || run.targetDescriptor.recordType !== name ||
            run.targetDescriptor.formName !== row.name))) deny();
      const effective = await forms.buildClientFormConfig(structuredClone(row.configuration), 'edit', actor.roles, null,
        owner.config.reusableFormDefinitions, brand.name, undefined, { brand, user }, false, true, { hydrateVocabulary: false });
      const frame = { ...row.configuration, componentDefinitions: effective.componentDefinitions };
      const fields = new GenerationSchema(() => config.provider.maxResponseBytes).validateTargets(definition, frame, true);
      const outputs = profileFormFields(frame, label => label);
      for (const field of definition.targetFields) {
        const output = outputs.find(item => item.pointer === field.metadataPointer)?.output;
        const limit = field.maxLength ?? ('maxLength' in field.output ? field.output.maxLength : undefined);
        if (!output || output.kind !== field.output.kind ||
            ('maxLength' in output && output.maxLength && (limit ?? Infinity) > output.maxLength) ||
            ('values' in output && (!('values' in field.output) ||
              JSON.stringify([...output.values].sort()) !== JSON.stringify([...field.output.values].sort())))) deny();
      }
      const slot = definition.sourceSlots.find(item => item.id === binding.sourceRelationship?.sourceSlotId);
      const documents = !!definition.documentSources && definition.sourceSlots.every(item => item.required === false);
      const pointer = binding.sourceRelationship?.metadataPointer;
      const overlaps = (path: string) => definition.targetFields.some(field => pointersOverlap(field.metadataPointer, path));
      if (binding.sourceRecordType) {
        if (!slot || slot.recordType !== binding.sourceRecordType || definition.sourceSlots.some(item => item !== slot && item.required !== false) ||
            typeof pointer !== 'string' || !pointer.startsWith('/') || overlaps(pointer)) deny();
        const relation = fields.get(pointer) ?? (pointer.endsWith('/oid') ? fields.get(pointer.slice(0, -4)) : undefined);
        if (!relation || relation.disabled || (!fields.has(pointer) && relation.componentClass !== 'RecordSelectorComponent')) deny();
        for (const mapping of binding.sourceValueMappings ?? []) {
          const path = mapping.targetMetadataPointer;
          const field = fields.get(path);
          if (!outputs.find(item => item.pointer === path)?.output ||
              !slot.allowedPaths.includes(mapping.sourceMetadataPointer) || !field || field.disabled || overlaps(path) || pointersOverlap(path, pointer)) deny();
        }
      } else if (!documents || binding.sourceRelationship || binding.sourceValueMappings?.length) deny();
      const source = async (oid?: string, requested?: 'view' | 'edit') => {
        if (!oid) {
          if (!documents) deny();
          return undefined;
        }
        if (!slot || !binding.sourceRecordType) deny();
        const records = data.records.get();
        const record = await records.getMeta(oid);
        const meta = record?.metaMetadata;
        const stage = String(record?.workflow?.stage ?? (meta && Reflect.get(meta, 'workflowStage')) ?? '');
        const mode = requested ?? (binding.sourceModes?.length && !binding.sourceModes.includes('view') ? 'edit' : 'view');
        if (!record || record.redboxOid !== oid || !meta || String(meta.brandId) !== brandId || meta.type !== slot.recordType ||
            Reflect.get(record, 'deletedRecordMetadata') || Reflect.get(record, 'deleted') || Reflect.get(meta, 'deleted') ||
            Reflect.get(meta, 'isDeleted') || record.lifecycleState || record.lifecycleOperationId ||
            (binding.sourceModes?.length && !binding.sourceModes.includes(mode)) ||
            (binding.sourceWorkflowStages?.length && !binding.sourceWorkflowStages.includes(stage)) ||
            !records.hasViewAccess(brand, user, user.roles, record) ||
            (mode === 'edit' && !records.hasEditAccess(brand, user, user.roles, record))) deny();
        const metadata = record.metadata ?? {};
        for (const path of [...definition.questions.map(q => q.sourceDefaultExpression),
          ...(binding.sourceValueMappings ?? []).map(mapping => mapping.sourceMetadataPointer)]) {
          if (!path?.startsWith('/')) continue;
          if (!slot.allowedPaths.includes(path)) deny();
          const value = getJsonPointer(metadata, path);
          if (value !== undefined && Buffer.byteLength(JSON.stringify(value)) > slot.maxBytes) deny();
        }
        return { metadata };
      };
      return { binding, profileVersion, form: row.name, documents, pointer, source };
    }

    async function existing(scope: Scope, id: string, executing = false) {
      const run = await runs().run({ id, brandId, initiatedByUserId: scope.actor.userId });
      if (!run || run.id !== id || run.brandId !== brandId || run.initiatedByUserId !== scope.actor.userId)
        throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Run unavailable');
      const binding = await stores.profileStore().binding(brandId, run.bindingId);
      if (!binding || binding.id !== run.bindingId || !Object.hasOwn(GENERATION_RUN_TRANSITIONS, run.status) ||
          !GENERATION_RUN_PHASES.includes(run.phase) || run.sourceRefs.length > 1) deny();
      const access = await authorize(scope, binding, run, executing);
      const source = run.sourceRefs[0];
      if (source && (!source.oid || source.recordType !== binding.sourceRecordType || source.slotId !== binding.sourceRelationship?.sourceSlotId)) deny();
      const original = await access.source(source?.oid);
      signal.throwIfAborted();
      return { ...access, run, original };
    }

    // Form delivery constructs its actor independently. Never combine one actor's form with another actor's controls.
    function matchActor(expected: GenerationActorContext, actual: GenerationActorContext) {
      if (expected.brandId !== actual.brandId || expected.branding !== actual.branding || expected.portal !== actual.portal ||
          expected.userId !== actual.userId || expected.username !== actual.username || expected.roles.length !== actual.roles.length ||
          !expected.roles.every(role => actual.roles.includes(role))) deny();
    }

    async function viewFor(scope: Scope, id: string) {
      const { run, profileVersion, binding } = await existing(scope, id);
      const view = await runView(scope.actor, id, run, { config, crypto, runs, scoped: true, profile: async () => profileVersion });
      if (!view.completionValues?.length) return view;
      // Binding edits retain the ID. Frozen copies carry a target and value but no original source pointer.
      const mappings = run.sourceRefs.length ? binding.sourceValueMappings : undefined;
      const targets = new Set(mappings?.map(mapping => mapping.targetMetadataPointer));
      return { ...view, completionValues: view.completionValues.filter(copy => targets.has(copy.metadataPointer)) };
    }

    async function mutate(scope: Scope, id: string, operation: string | ((limit: number) => Promise<Upload>)) {
      const first = await existing(scope, id);
      editableDocuments(first.run, config.provider.maxRetries + 1);
      const policy = documentPolicy(first.profileVersion);
      const artifact = await runs().artifact({ brandId, runId: id });
      liveArtifact(first.run, artifact, true);
      const refresh = async () => {
        signal.throwIfAborted();
        checkRequest?.();
        const current = await identity(data, context);
        const access = await existing(current, id);
        editableDocuments(access.run, config.provider.maxRetries + 1);
        if (access.run.bindingId !== first.run.bindingId || access.run.profileVersionId !== first.run.profileVersionId ||
            access.run.status !== first.run.status || access.run.attemptCount !== first.run.attemptCount ||
            JSON.stringify(documentPolicy(access.profileVersion)) !== JSON.stringify(policy))
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation input changed');
        return access;
      };
      // Bound intake as well as extraction. A slow client must not accumulate unbounded frames.
      const uploading = typeof operation !== 'string';
      if (uploading && uploads >= config.documents.concurrency)
        throw new GenerationError('GENERATION_RATE_LIMITED', 'Document upload busy', true);
      if (uploading) uploads++;
      let upload: Upload | undefined;
      try {
        signal.throwIfAborted();
        checkRequest?.();
        if (typeof operation !== 'string') {
          // Validate the current count before intake and again on the reserved snapshot.
          const payload = await crypto().decrypt<GenerationArtifactPayload>(brandId, id, envelopeFromArtifact(artifact));
          checkDocumentCount(payload.documents?.length ?? 0, policy, config.documents.maxFiles);
          liveArtifact(first.run, artifact, true);
          signal.throwIfAborted();
          upload = await operation(Math.min(config.documents.maxFileBytes, policy.maxFileBytes));
        }
        const access = await refresh();
        return await changeDocuments(access.run, typeof operation === 'string' ? { remove: operation } : { upload: upload! }, {
          runs, crypto, signal, profile: async () => access.profileVersion, maxFiles: () => config.documents.maxFiles,
          extract: async (filename, bytes, active) => {
            try { return await extract(filename, bytes, active, signal); }
            finally { bytes.fill(0); }
          },
          reauthorize: async () => { await refresh(); },
          view: async () => {
            checkRequest?.();
            const view = await viewFor(await identity(data, context), id);
            signal.throwIfAborted();
            checkRequest?.();
            return view;
          },
        });
      } finally {
        if (uploading) uploads--;
        upload?.bytes.fill(0);
      }
    }

    async function submit(scope: Scope, id: string, input: Execution | 'cancel') {
      const { run } = await existing(scope, id);
      checkRequest?.();
      signal.throwIfAborted();
      if (input === 'cancel') {
        await cancelRun(run, runs());
      } else {
        await executeRun(run, input, {
          actor: scope.actor, signal, config, runs, crypto,
          enqueue: (name, payload) => data.queue.get().now(name, payload),
          authorize: async oid => {
            signal.throwIfAborted();
            const current = await identity(data, context);
            matchActor(scope.actor, current.actor);
            const access = await existing(current, id, true);
            const { binding, profileVersion, run: fresh } = access;
            if (fresh.bindingId !== run.bindingId || fresh.profileVersionId !== run.profileVersionId ||
                fresh.status !== run.status || fresh.attemptCount !== run.attemptCount ||
                fresh.retryable !== run.retryable || fresh.artifactExpiresAt !== run.artifactExpiresAt ||
                JSON.stringify(fresh.sourceRefs) !== JSON.stringify(run.sourceRefs)) deny();
            const definition = profileVersion.definition;
            if (oid !== run.sourceRefs[0]?.oid) {
              const parent = await stores.profileStore().profile(brandId, binding.profileId);
              const enabled = await stores.profileStore().enabledBinding(brandId, normalizedSlug(binding.key));
              if (parent?.publishedVersionId !== run.profileVersionId || enabled?.id !== binding.id ||
                  !enabled.enabled || enabled.brandId !== brandId || enabled.profileId !== binding.profileId) deny();
            }
            const selected = oid === run.sourceRefs[0]?.oid ? access.original : await access.source(oid);
            const slot = definition.sourceSlots.find(item => item.id === binding.sourceRelationship?.sourceSlotId);
            checkRequest?.();
            signal.throwIfAborted();
            return { binding, definition, metadata: selected && slot
              ? projectAllowedPaths(selected.metadata, slot.allowedPaths, slot.maxBytes) : {} };
          },
        });
      }
      signal.throwIfAborted();
      checkRequest?.();
      return viewFor(await identity(data, context), id);
    }

    async function currentScope(scope: Scope) {
      signal.throwIfAborted();
      checkRequest?.();
      const current = await identity(data, context);
      matchActor(scope.actor, current.actor);
      signal.throwIfAborted();
      return current;
    }

    async function savedRecord(scope: Scope, oid: string, edit: boolean, run?: GenerationRunAttributes) {
      signal.throwIfAborted();
      const records = data.records.get();
      const record = await records.getMeta(oid);
      const { brand, user, actor } = await currentScope(scope);
      const meta = record?.metaMetadata;
      if (!oid || !record || record.redboxOid !== oid || !meta || String(meta.brandId) !== brandId ||
          record.lifecycleState || record.lifecycleOperationId || Reflect.get(record, 'deletedRecordMetadata') ||
          Reflect.get(record, 'deleted') || Reflect.get(meta, 'deleted') || Reflect.get(meta, 'isDeleted') ||
          !records.hasViewAccess(brand, user, user.roles, record) ||
          (edit && !records.hasEditAccess(brand, user, user.roles, record)) ||
          (run && (meta.type !== run.targetDescriptor.recordType || meta.createdBy !== actor.username ||
            run.initiatedByUsername !== actor.username)))
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Saved record unavailable');
      checkRequest?.();
      return record.metadata ?? {};
    }

    function commit(scope: Scope, id: string, request: GenerationCommitRequest) {
      return commitReceipt(scope.actor, id, request, {
        runs: runs(), fields: getGenerationProvenanceRepository(owner), crypto, signal,
        target: async run => { await savedRecord(scope, request.targetOid, true, run); },
        authorize: async run => {
          const access = await existing(await currentScope(scope), id, true);
          const { run: fresh, binding } = access;
          if (fresh.attemptCount !== run.attemptCount || fresh.status !== run.status ||
              fresh.commitToken !== run.commitToken || fresh.candidateDigest !== run.candidateDigest ||
              fresh.bindingId !== run.bindingId || fresh.profileVersionId !== run.profileVersionId ||
              fresh.artifactExpiresAt !== run.artifactExpiresAt ||
              JSON.stringify(fresh.targetDescriptor) !== JSON.stringify(run.targetDescriptor) ||
              JSON.stringify(fresh.sourceRefs) !== JSON.stringify(run.sourceRefs)) deny();
          const metadata = await savedRecord(scope, request.targetOid, true, fresh);
          const pointer = binding.sourceRelationship?.metadataPointer;
          const linked = typeof pointer === 'string' ? getJsonPointer(metadata, pointer) : undefined;
          if (fresh.sourceRefs.length ? linked !== fresh.sourceRefs[0].oid : linked != null && linked !== '')
            throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved record source changed');
          return access.profileVersion.definition.targetFields;
        },
      });
    }

    async function getProvenance(scope: Scope, oid: string) {
      await savedRecord(scope, oid, false);
      const rows = await getGenerationProvenanceRepository(owner).forRecord(brandId, oid);
      if (rows.some(row => row.brandId !== brandId || row.targetRecordOid !== oid || !row.id || !row.runId)) deny();
      const metadata = await savedRecord(scope, oid, false);
      return { recordOid: oid, fields: rows.map(row => toFieldView(row, metadata)) };
    }

    async function reviewProvenance(scope: Scope, id: string) {
      const fields = getGenerationProvenanceRepository(owner);
      const row = await fields.field(brandId, id);
      if (!row || row.id !== id || row.brandId !== brandId || !row.targetRecordOid || !row.runId || !row.profileFieldId)
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Field unavailable');
      await savedRecord(scope, row.targetRecordOid, true);
      signal.throwIfAborted();
      const updated = await fields.review(row, scope.actor.userId);
      if (!updated || updated.id !== id || immutableReceipt(updated) !== immutableReceipt(row) ||
          !updated.reviewedBy || !updated.reviewedAt || updated.reviewRequired) deny();
      return toFieldView(updated, await savedRecord(scope, row.targetRecordOid, true));
    }

    const controls: Controls = {
      resolveTargetSession: (actor, id, type, form) => accepted(async scope => {
        matchActor(scope.actor, actor);
        const { run, binding } = await existing(scope, id);
        if (run.status === 'expired' || run.status === 'cancelled' || run.targetDescriptor.recordType !== type ||
            !form || run.targetDescriptor.formName !== form) deny();
        if (run.status !== 'committed') {
          const artifact = await runs().artifact({ brandId, runId: id });
          if (!artifact || artifact.brandId !== brandId || artifact.runId !== id ||
              !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now()))
            throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation session expired');
        }
        return { runId: id, bindingKey: binding.key, autoOpen: run.status !== 'committed',
          initialValues: initialValues(binding, run.sourceRefs[0]?.oid ?? '') };
      }),
      resolveActions: input => accepted(async scope => {
        matchActor(scope.actor, input.actor);
        const actions: FormRuntimeAction[] = [];
        const sourceRecordType = input.record.metaMetadata?.type;
        const oid = input.record.redboxOid;
        if (!sourceRecordType || !oid) deny();
        for (const binding of await stores.profileStore().bindings(brandId, { sourceRecordType })) {
          try {
            if (binding.sourceRecordType !== sourceRecordType) continue;
            const access = await authorize(scope, binding);
            await access.source(oid, input.mode);
            actions.push(sourceAction(binding, oid));
          } catch (error) { if (!(error instanceof GenerationError)) throw error; }
        }
        return actions.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      }),
      resolveCreateLaunches: (actor, targetRecordType, form) => accepted(async scope => {
        matchActor(scope.actor, actor);
        const launches: GenerationLaunchDefinition[] = [];
        for (const binding of await stores.profileStore().bindings(brandId, { targetRecordType })) {
          try {
            if (binding.targetRecordType !== targetRecordType) continue;
            const access = await authorize(scope, binding);
            if (access.form === form) launches.push({ bindingKey: binding.key,
              ...(typeof access.pointer === 'string' ? { sourcePointer: access.pointer } : {}),
              ...(access.documents ? { allowDocumentsOnly: true } : {}) });
          } catch (error) { if (!(error instanceof GenerationError)) throw error; }
        }
        return launches;
      }),
    };
    return {
      ...controls,
      launch: (key: string, sourceOid?: string) => accepted(async scope => {
        const binding = await stores.profileStore().enabledBinding(brandId, normalizedSlug(key));
        if (!binding || binding.key !== normalizedSlug(key)) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Unknown binding');
        const access = await authorize(scope, binding);
        const source = await access.source(sourceOid);
        return reserveLaunch({ actor: scope.actor, sourceOid }, { ...access, source }, access.form, {
          runs, config, crypto, signal, defaults: questionDefaults, completion: completionValues,
          url: (...args) => root + targetUrl(...args),
        });
      }),
      commit: (id: string, request: GenerationCommitRequest) => retain(accepted(scope => commit(scope, id, request))),
      getProvenance: (oid: string) => retain(accepted(scope => getProvenance(scope, oid))),
      reviewProvenance: (id: string) => retain(accepted(scope => reviewProvenance(scope, id))),
      execute: (id: string, input: Execution) => retain(accepted(scope => submit(scope, id, input))),
      cancel: (id: string) => retain(accepted(scope => submit(scope, id, 'cancel'))),
      getRun: (id: string) => accepted(scope => viewFor(scope, id)),
      addDocument: (id: string, receive: (maxBytes: number) => Promise<Upload>) =>
        accepted(scope => mutate(scope, id, receive)),
      removeDocument: (id: string, documentId: string) => accepted(scope => mutate(scope, id, documentId)),
    };
  };
}
