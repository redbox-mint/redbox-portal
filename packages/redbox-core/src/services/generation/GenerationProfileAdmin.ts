import { resolveOptionLabels } from './option-labels';
import { GENERATION_QUESTION_OPTION_LIMIT } from '@researchdatabox/sails-ng-common';
import { pointersOverlap } from './pointersOverlap';
import { checkProfileModel, checkProfileScope, invalidTargetLength, type GenerationProfiles, type ProfileStores } from './GenerationProfiles';
import type { RecordTypeAttributes } from '../../persistence/rows';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import type { GenerationProfileDefinition, ProfileProblem, ProfileOverview, ProfileSummary, ProfileTestResult, ProfileVersion } from '@researchdatabox/sails-ng-common';
import { canonicalHash, GenerationError, type GenerationEvidence, type GenerationFrozenInput } from '../../model/generation';
import { profileCopySchema, profileCreateSchema, profileSaveSchema, profileTestCaseSchema } from './profile-admin-validation';
import { profileFormFields } from './profile-admin-fields';
import { buildEvidenceAliases } from './Schema';
import type { GenerationProfileAttributes, GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';

import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { Forms } from '../../forms/Forms';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import type { GenerationSchema } from './Schema';
import type { GenerationPrompt } from './Prompt';
import type { GenerationModels } from './GenerationModels';
import type { validateAnswers } from './validateAnswers';

interface Inputs extends ProfileStores {
  workflow(): PortalDomainConfiguration['workflow'];
  reusable(): PortalDomainConfiguration['reusableFormDefinitions'];
  brand(id: string): BrandingModel;
  admin(brand: BrandingModel): { id: string; name: string } | undefined;
  translate(id: string, key: string): string;
  label(key: string, brand: string): string;
  types(id: string): Promise<RecordTypeAttributes[]>;
  forms(): Pick<Forms, 'listForms' | 'buildClientFormConfig'>;
  actor(id: string): Promise<{ name?: string } | null | undefined>;
  runStore(): Pick<import('../../persistence/generation-run/GenerationRunRepository').GenerationRunRepository, 'profileUsage'>;
  dispatch?(): Pick<GenerationProfileAdmin, 'catalog' | 'validate'>;
  profiles(): Pick<GenerationProfiles, 'validateDefinition' | 'publish' | 'createDraft' | 'retire'>;
  schema(full?: boolean): Pick<GenerationSchema, 'buildProviderSchema' | 'validateCandidate'>;
  prompt(): Pick<GenerationPrompt, 'build'>;
  knowledge(): { retrieve(brandId: string, ids: string[], tags: string[], limits: { maxChunks: number; maxBytes: number }): Promise<GenerationEvidence[]> };
  validateAnswers: typeof validateAnswers;
  checkConnection?(row: import('../../model/generation/GenerationModels').GenerationModelConnectionAttributes): Promise<void>;
  trials(): Pick<GenerationModels, 'testProfileRequests'>;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid profile settings');
  return parsed.data;
}

export class GenerationProfileAdmin {
  constructor(private readonly input: Inputs) {}

  private get dispatch(): Pick<GenerationProfileAdmin, 'catalog' | 'validate'> {
    return this.input.dispatch?.() ?? this;
  }

  private enabled() { if (!this.input.config().enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Drafting is disabled'); }
  private async profile(brandId: string, key: string) {
    const profile = await this.input.profileStore().byKey(brandId, key);
    if (!profile || profile.brandId !== brandId || profile.key !== key) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Profile unavailable');
    return profile;
  }
  private async version(brandId: string, id: string) {
    const version = await this.input.profileStore().version(brandId, id);
    if (!version || version.brandId !== brandId || version.id !== id) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Version unavailable');
    return version;
  }
  public async catalog(brandId: string): Promise<Omit<ProfileOverview, 'profiles'>> {
    checkProfileScope(this.input, brandId);
    const brand = this.input.brand(brandId);
    const translate = (value: string) => this.input.label(value, brand.name);
    const typeLabel = (name: string) => {
      const key = name + '-title-label';
      const label = translate(key);
      return label === key ? name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase()) : label;
    };
    const types = await this.input.types(brandId);
    if (!Array.isArray(types)) throw new GenerationError('GENERATION_INVALID_STATE', 'Invalid record types');
    const rows = await firstValueFrom(this.input.forms().listForms(brandId));
    if (this.input.brandId && [...types, ...rows].some(row =>
      String(typeof row.branding === 'object' ? row.branding?.id : row.branding) !== brandId))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid form scope');
    const admin = this.input.admin(brand);
    if (!admin) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Brand Admin role unavailable');
    const configAccess = { brand, user: { id: 'profile-form-catalogue', username: '', type: 'local', name: '', email: '', roles: [{ id: String(admin.id), name: admin.name }] } };

    const forms: ProfileOverview['forms'] = [];
    for (const row of rows) {
      const config = row.configuration;
      if (!config?.type || !types.some(t => t.name === config.type)) continue;
      // Reuse the runtime constructor, role pruning and vocabulary hydration.
      const effective = await this.input.forms().buildClientFormConfig(structuredClone(config), 'edit', ['Admin', 'Researcher', 'Librarians'], null, this.input.reusable(), brand.name, undefined, configAccess, false, true);
      const type = types.find(t => t.name === config.type)!;
      const stage = Object.values(this.input.workflow()[type.name] ?? {}).find(w => w.config.form === row.name)?.config.workflow.stageLabel;
      const configuredLabel: unknown = Reflect.get(config, 'label');
      const formLabel = typeof configuredLabel === 'string' && configuredLabel ? translate(configuredLabel) : typeLabel(type.name);
      const label = rows.filter(r => r.configuration?.type === type.name).length > 1 && stage ? formLabel + ' · ' + translate(stage) : formLabel;
      forms.push({ name: row.name, recordType: config.type, label, fields: profileFormFields(effective, translate) });
    }
    const deployments = await this.input.models().deployments(brandId, { published: true });
    const models: ProfileOverview['models'] = [];
    for (const deployment of deployments) {
      if (deployment.brandId !== brandId || deployment.status !== 'published') continue;
      const c = await this.input.models().connection(brandId, deployment.connectionId);
      if (!c || c.brandId !== brandId || c.id !== deployment.connectionId) continue;
      await this.input.checkConnection?.(c);
      models.push({ id: deployment.id, key: deployment.key, name: deployment.name, version: deployment.version, provider: c.name, available: c.enabled && !c.deletionClaim && this.input.config().adapters.includes(c.adapterId) });
    }
    const collections = await this.input.knowledgeStore().collections(brandId);
    const guidance: ProfileOverview['guidance'] = [];
    for (const collection of collections) {
      if (collection.brandId !== brandId) continue;
      const versions = await this.input.knowledgeStore().publishedForCollection(brandId, collection.id);
      for (const version of versions.sort((a, b) => b.version - a.version)) {
        if (version.brandId !== brandId || version.collectionId !== collection.id || version.status !== 'published') continue;
        const chunks = await this.input.knowledgeStore().chunks(brandId, [version.id]);
        guidance.push({ id: version.id, name: collection.name, version: version.version, topics: [...new Set(chunks.filter(row => row.brandId === brandId && row.collectionVersionId === version.id).flatMap(c => c.tags ?? []))].sort() });
      }
    }
    // The editor copies these limits into documentSources. Keep operational limits server-side.
    const { maxFiles, maxFileBytes, maxTextBytes } = this.input.config().documents;
    return { enabled: this.input.config().enabled, forms, models, guidance,
      recordTypes: types.map(t => ({ name: t.name, label: typeLabel(t.name), formName: Object.values(this.input.workflow()[t.name] ?? {}).find(w => w.starting)?.config.form ?? forms.find(f => f.recordType === t.name)?.name })),
      limits: { context: { ...this.input.config().context }, documents: { ...(this.input.brandId ? { maxFiles, maxFileBytes, maxTextBytes } : this.input.config().documents), formats: ['pdf', 'docx', 'txt'] }, cooldownMs: 5000 } };
  }
  /** Warnings on save; the same problems block publication. No internal error text crosses the boundary. */
  public async validate(brandId: string, definition: GenerationProfileDefinition, profileId?: string, catalog?: Omit<ProfileOverview, 'profiles'>): Promise<ProfileProblem[]> {
    checkProfileScope(this.input, brandId);
    const c = catalog ?? await this.dispatch.catalog(brandId);
    const problems: ProfileProblem[] = [];
    const add = (section: string, key: string, label?: string, row?: string, form?: string) => problems.push({ section, row, label, form, messageKey: 'ai-profiles-problem-' + key });
    if (!definition.purpose?.trim()) add('about', 'purpose');
    if (!definition.systemInstructions?.trim() || definition.systemInstructions.length > 4000) add('about', 'instructions');
    if (!c.models.some(m => m.id === definition.modelDeploymentId && m.available)) add('model', 'model');
    for (const id of definition.knowledgeCollectionVersionIds ?? []) if (!c.guidance.some(g => g.id === id)) add('guidance', 'guidance');
    for (const slot of definition.sourceSlots ?? []) {
      const type = c.recordTypes.find(t => t.name === slot.recordType);
      const form = c.forms.find(f => f.name === type?.formName);
      if (!type || !form || !slot.allowedPaths.length) add('source', 'source');
      if (!Number.isSafeInteger(slot.maxBytes) || slot.maxBytes <= 0 || slot.maxBytes > c.limits.context.maxFieldBytes) add('source', 'source-size');
      for (const path of slot.allowedPaths ?? []) if (!form?.fields.some(f => f.pointer === path)) add('source', 'source-field', undefined, path);
    }
    for (const q of definition.questions ?? []) {
      const label = q.label || (q.labelKey ? this.input.translate(brandId, q.labelKey) : this.input.translate(brandId, 'ai-profiles-question-text'));
      if (q.options && q.options.length > GENERATION_QUESTION_OPTION_LIMIT) add('questions', 'question-options', label, q.id);
      if (!(q.label?.trim() || q.labelKey?.trim()) || (q.maxLength !== undefined && (!Number.isSafeInteger(q.maxLength) || q.maxLength <= 0)) ||
        (['enum', 'multiEnum'].includes(q.type) && (!q.options?.length || new Set(q.options.map(o => o.value)).size !== q.options.length)) ||
        (q.sourceDefaultExpression && !definition.sourceSlots.some(slot => slot.allowedPaths.includes(q.sourceDefaultExpression!)))) add('questions', 'question', label, q.id);
    }
    const bindings = profileId ? await this.input.profileStore().bindings(brandId, { profileId }) : [];
    if (bindings.some(row => row.brandId !== brandId || row.profileId !== profileId))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid binding scope');
    for (const binding of bindings) {
      const slot = definition.sourceSlots.find(s => s.id === binding.sourceRelationship?.sourceSlotId);
      if (binding.sourceRecordType
        ? !slot || slot.recordType !== binding.sourceRecordType || definition.sourceSlots.some(s => s.id !== slot.id && s.required !== false)
        : !definition.documentSources || definition.sourceSlots.some(s => s.required !== false) || !!binding.sourceRelationship || !!binding.sourceValueMappings?.length) {
        add('source', 'action-source', binding.name);
      }
    }
    const target = definition.targetForm ?? (bindings[0] ? { recordType: bindings[0].targetRecordType, formName: bindings[0].targetFormName! } : undefined);
    const form = c.forms.find(f => f.name === target?.formName && f.recordType === target.recordType);
    if (!form) add('fields', 'form');
    for (const binding of bindings) {
      for (const field of definition.targetFields ?? []) {
        if (binding.sourceValueMappings?.some(mapping => pointersOverlap(field.metadataPointer, mapping.targetMetadataPointer))) {
          const label = form?.fields.find(f => f.pointer === field.metadataPointer)?.label || field.label || this.input.translate(brandId, 'ai-profiles-unnamed-field');
          add('fields', 'action-copied-field', label, field.id, binding.name);
        }
      }
    }
    const targets = [form, ...bindings.map(b => c.forms.find(f => f.name === (b.targetFormName || c.recordTypes.find(t => t.name === b.targetRecordType)?.formName) && f.recordType === b.targetRecordType))];
    for (const field of definition.targetFields ?? []) {
      for (const targetForm of targets) {
        const actual = targetForm?.fields.find(f => f.pointer === field.metadataPointer);
        const label = actual?.label || field.label || this.input.translate(brandId, 'ai-profiles-unnamed-field');
        if (invalidTargetLength(field.maxLength) || (field.maxLength !== undefined && actual?.output &&
          'maxLength' in actual.output && actual.output.maxLength && field.maxLength > actual.output.maxLength)) {
          add('fields', 'length', label, field.id);
        }
        if (!actual) add('fields', 'target-field', label, field.id, targetForm?.label);
        else if (!actual.output) add('fields', 'field-uneditable', label, field.id, targetForm?.label);
        else if (!field.expectedComponentClasses.includes(actual.component) || actual.output.kind !== field.output?.kind ||
          ('values' in actual.output && (!('values' in field.output) || canonicalHash([...actual.output.values].sort()) !== canonicalHash([...field.output.values].sort()))) ||
          ('maxLength' in actual.output && actual.output.maxLength && (field.maxLength ?? ('maxLength' in field.output ? field.output.maxLength ?? Infinity : Infinity)) > actual.output.maxLength)) add('fields', 'field-changed', label, field.id, targetForm?.label);
      }
    }
    for (const field of definition.targetFields ?? []) {
      const label = form?.fields.find(f => f.pointer === field.metadataPointer)?.label || field.label || this.input.translate(brandId, 'ai-profiles-unnamed-field');
      if (field.grounding === 'guidanceRequired' && !definition.knowledgeCollectionVersionIds.length) add('guidance', 'field-guidance', label, field.id);
      if (field.fallback) {
        try {
          this.input.schema().validateCandidate({ runId: 'profile-validation',
            definition: { ...definition, targetFields: [{ ...field, grounding: 'inferenceAllowed' }] }, evidence: [], baseTargetDigest: '',
            rawContent: JSON.stringify({ answers: { [field.id]: { value: field.fallback.value, evidenceIds: [], rationale: '' } } }) });
        } catch { add('fields', 'fallback', label, field.id); }
      }
    }
    if (!definition.targetFields.length) add('fields', 'fields');
    // Attribute the core validator's remaining rule to the section or row that can fix it.
    // Never expose its internal identifiers or append a catch-all warning.
    try { this.input.profiles().validateDefinition(definition); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      const question = definition.questions.find(q => message.startsWith(`Question '${q.id}'`));
      const field = definition.targetFields.find(f => message.startsWith(`Target field '${f.id}'`) || message.startsWith(`Target field '${f.id}.`));
      if (question) add('questions', 'question', question.label || this.input.translate(brandId, question.labelKey || 'ai-profiles-question-text'), question.id);
      else if (field) add('fields', message.endsWith(' has an invalid length') ? 'length' : 'field-settings', form?.fields.find(f => f.pointer === field.metadataPointer)?.label || field.label || this.input.translate(brandId, 'ai-profiles-unnamed-field'), field.id);
      else if (message === 'Context limits are invalid') add('model', 'model-limits');
      else if (message.startsWith('Document source')) add('source', 'document-settings');
      else if (message.startsWith('Source') || message.startsWith('Invalid source') || message === 'At least one source slot is required') {
        if (!problems.some(p => p.section === 'source')) add('source', 'source-settings');
      }
      else if (message.startsWith('Question') || message.startsWith('Invalid question')) add('questions', 'question-settings');
      else if (message.startsWith('Target field') || message.startsWith('Field to fill') || message.startsWith('Invalid target')) add('fields', 'field-list');
      else if (message === 'At least one target field is required') add('fields', 'fields');
      else if (message === 'A model deployment is required') add('model', 'model');
      else if (message === 'Generation profile arrays and context are invalid') add('guidance', 'guidance');
      else if (message === 'Profile purpose and system instructions are required') {
        // Already named individually above.
      } else throw error;
    }
    return problems.filter((p, i, all) => all.findIndex(q => JSON.stringify(q) === JSON.stringify(p)) === i);
  }
  private async actorLabel(brandId: string, id?: string): Promise<string | undefined> {
    if (!id) return undefined;
    if (id === 'bootstrap-data') return this.input.translate(brandId, 'ai-profiles-actor-bootstrap');
    const user = /^[a-f0-9]{24}$/i.test(id) ? await this.input.actor(id) : undefined;
    return user?.name || this.input.translate(brandId, 'ai-profiles-actor-admin');
  }
  private async summary(brandId: string, profile: GenerationProfileAttributes, c: Omit<ProfileOverview, 'profiles'>): Promise<ProfileSummary> {
    if (profile.brandId !== brandId) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid profile scope');
    const versions = await this.input.profileStore().versions(brandId, profile.id);
    const bindings = await this.input.profileStore().bindings(brandId, { profileId: profile.id });
    if ([...versions, ...bindings].some(row => row.brandId !== brandId || row.profileId !== profile.id))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid profile scope');
    const runCount = await this.input.runStore().profileUsage(brandId, versions.map(v => v.id));
    const safeVersions: ProfileVersion[] = [];
    for (const v of versions.sort((a, b) => b.version - a.version)) {
      const definition = structuredClone(v.definition);
      if (!definition.targetForm && bindings[0]) definition.targetForm = { recordType: bindings[0].targetRecordType, formName: bindings[0].targetFormName || c.recordTypes.find(t => t.name === bindings[0].targetRecordType)?.formName || '' };
      const { id, version, status, contentHash, createdBy, createdAt, publishedBy, publishedAt, retiredBy, retiredAt } = v;
      const visible = this.input.brandId
        ? { id, version, status, contentHash, createdBy, createdAt, publishedBy, publishedAt, retiredBy, retiredAt } : v;
      safeVersions.push({ ...visible, createdByName: await this.actorLabel(brandId, v.createdBy), publishedByName: await this.actorLabel(brandId, v.publishedBy), retiredByName: await this.actorLabel(brandId, v.retiredBy), definition, problems: await this.dispatch.validate(brandId, definition, profile.id, c) });
    }
    return { id: profile.id, key: profile.key, name: profile.name, publishedVersionId: profile.publishedVersionId,
      hasPublished: versions.some(v => !!v.publishedAt || v.status === 'published' || v.status === 'retired'), runCount, versions: safeVersions,
      uses: bindings.map(b => ({ key: b.key, name: b.name, href: `/record/${encodeURIComponent(b.targetRecordType)}/edit${b.targetFormName ? '?formName=' + encodeURIComponent(b.targetFormName) : ''}` })) };
  }
  public async overview(brandId: string): Promise<ProfileOverview> {
    checkProfileScope(this.input, brandId);
    const c = await this.dispatch.catalog(brandId);
    const profiles: ProfileSummary[] = [];
    for (const p of await this.input.profileStore().profiles(brandId)) profiles.push(await this.summary(brandId, p, c));
    return { ...c, profiles };
  }
  private async createWithDefinition(brandId: string, name: string, definition: GenerationProfileDefinition, actor: string) {
    this.enabled();
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) + '-' + randomUUID().slice(0, 8);
    await checkProfileModel(this.input, brandId, definition.modelDeploymentId);
    const { profile } = await this.input.profileStore().create(brandId, { key, name }, definition, actor, () => checkProfileModel(this.input, brandId, definition.modelDeploymentId));
    return this.summary(brandId, profile, await this.dispatch.catalog(brandId));
  }
  public async create(brandId: string, input: unknown, actor: string) {
    checkProfileScope(this.input, brandId);
    const body = parse(profileCreateSchema, input); const c = await this.dispatch.catalog(brandId);
    const form = c.forms.find(f => f.name === body.targetFormName);
    if (!form || !c.recordTypes.some(t => t.name === body.sourceRecordType)) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Select an available record type and form');
    return this.createWithDefinition(brandId, body.name, { purpose: '', systemInstructions: '', targetForm: { recordType: form.recordType, formName: form.name },
      sourceSlots: [{ id: 'source', recordType: body.sourceRecordType, allowedPaths: [], maxBytes: c.limits.context.maxFieldBytes }], questions: [], targetFields: [],
      knowledgeCollectionVersionIds: [], modelDeploymentId: c.models.filter(m => m.available).length === 1 ? c.models.find(m => m.available)!.id : '', contextLimits: { totalBytes: c.limits.context.maxTotalBytes, maxKnowledgeChunks: c.limits.context.maxKnowledgeChunks, maxChunkBytes: c.limits.context.maxChunkBytes }, fixtureTests: [] }, actor);
  }
  public async save(brandId: string, id: string, input: unknown, actor: string) {
    checkProfileScope(this.input, brandId);
    this.enabled();
    if (this.input.brandId) {
      // Bound recursion before Zod descends into nested output contracts.
      const pending = [{ value: input, depth: 0 }];
      while (pending.length) {
        const { value, depth } = pending.pop()!;
        if (depth > 64) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Profile nesting too deep');
        if (value && typeof value === 'object')
          for (const child of Object.values(value)) pending.push({ value: child, depth: depth + 1 });
      }
    }
    const body = parse(profileSaveSchema, input);
    const v = await this.version(brandId, id);
    if (v.status !== 'draft' || body.expectedContentHash !== v.contentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Draft changed');
    const definition = body.definition;
    if (this.input.brandId && (!input || typeof input !== 'object' || !('definition' in input) ||
        canonicalHash(definition) !== canonicalHash(input.definition)))
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unexpected profile settings');
    if (Buffer.byteLength(JSON.stringify(definition)) > Math.min(this.input.config().provider.maxRequestBytes, 250000)) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Profile too large');
    const problems = await this.dispatch.validate(brandId, definition, v.profileId);
    await checkProfileModel(this.input, brandId, definition.modelDeploymentId);
    const updated = await this.input.profileStore().edit(v, definition, () => checkProfileModel(this.input, brandId, definition.modelDeploymentId), { name: body.name, actor });
    return { ...updated, problems };
  }
  public async publish(brandId: string, id: string, input: unknown, actor: string) {
    checkProfileScope(this.input, brandId);
    this.enabled(); const body = parse(z.object({ expectedContentHash: z.string().min(1).max(200) }).strict(), input);
    const v = await this.version(brandId, id);
    if (v.status !== 'draft' || v.contentHash !== body.expectedContentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Draft changed');
    if ((await this.dispatch.validate(brandId, v.definition, v.profileId)).length) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Fix problems before publishing');
    return this.input.profiles().publish(brandId, id, actor, v.contentHash);
  }
  public async newVersion(brandId: string, id: string, actor: string) {
    checkProfileScope(this.input, brandId);
    this.enabled(); const v = await this.version(brandId, id);
    const drafts = (await this.input.profileStore().versions(brandId, v.profileId)).filter(row => row.status === 'draft');
    if (drafts.length) throw new GenerationError('GENERATION_INVALID_STATE', 'Edit or discard the existing draft');
    return this.input.profiles().createDraft(brandId, v.profileId, id, actor);
  }
  public async duplicate(brandId: string, key: string, input: unknown, actor: string) {
    checkProfileScope(this.input, brandId);
    const body = parse(profileCopySchema, input); const profile = await this.profile(brandId, key);
    const summary = await this.summary(brandId, profile, await this.dispatch.catalog(brandId));
    return this.createWithDefinition(brandId, body.name, structuredClone(summary.versions[0].definition), actor);
  }
  public async discard(brandId: string, id: string) {
    checkProfileScope(this.input, brandId);
    this.enabled(); const v = await this.version(brandId, id);
    if (v.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only drafts can be discarded');
    const versions = await this.input.profileStore().versions(brandId, v.profileId);
    if (versions.length === 1) {
      const profile = await this.input.profileStore().profile(brandId, v.profileId);
      if (!profile || profile.id !== v.profileId || profile.brandId !== brandId || versions[0].id !== id || versions[0].contentHash !== v.contentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Draft changed');
      return this.removeUnused(brandId, profile, v);
    }
    await this.input.profileStore().discard(v);
    return { deleted: true, uses: [], hasPublished: false, runCount: 0 };
  }
  public async remove(brandId: string, key: string) {
    checkProfileScope(this.input, brandId);
    this.enabled();
    return this.removeUnused(brandId, await this.profile(brandId, key));
  }
  private async removeUnused(brandId: string, profile: GenerationProfileAttributes, draft?: GenerationProfileVersionAttributes) {
    const summary = await this.summary(brandId, profile, await this.dispatch.catalog(brandId));
    if (draft && (summary.versions.length !== 1 || summary.versions[0].id !== draft.id || summary.versions[0].contentHash !== draft.contentHash))
      throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Draft changed');
    const result = { deleted: false, uses: summary.uses, hasPublished: summary.hasPublished, runCount: summary.runCount };
    if (result.hasPublished || result.uses.length || result.runCount) return result;
    await this.input.profileStore().remove(profile, summary.versions, async ids => this.input.runStore().profileUsage(brandId, ids));
    return { ...result, deleted: true };
  }
  public async retire(brandId: string, id: string, actor: string) {
    checkProfileScope(this.input, brandId);
    this.enabled();
    return this.input.profiles().retire(brandId, id, actor);
  }
  public async runTests(brandId: string, id: string, actor: string): Promise<ProfileTestResult[]> {
    checkProfileScope(this.input, brandId);
    this.enabled();
    const v = await this.version(brandId, id);
    const d = v.definition;
    const c = await this.dispatch.catalog(brandId);
    if ((await this.dispatch.validate(brandId, d, v.profileId, c)).length) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Fix problems before testing');
    if (Buffer.byteLength(JSON.stringify(d.fixtureTests ?? [])) > Math.min(this.input.config().provider.maxRequestBytes, 250000))
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Test examples too large');
    const fixtures = parse(z.array(profileTestCaseSchema).min(1).max(5), d.fixtureTests ?? []);
    if (!d.sourceSlots.length) {
      return fixtures.map(fixture => ({ name: fixture.name, ranAt: new Date().toISOString(), passed: false,
        fields: d.targetFields.map(field => ({ label: c.forms.find(f => f.name === d.targetForm?.formName)?.fields.find(f => f.pointer === field.metadataPointer)?.label || field.label || 'Field',
          evidence: [], passed: false, errorKey: 'ai-profiles-test-documents-unavailable' })) }));
    }
    const schema = this.input.schema(true);
    const prompt = this.input.prompt();
    const knowledgeService = this.input.knowledge();
    const knowledge = await knowledgeService.retrieve(brandId, d.knowledgeCollectionVersionIds, [...new Set(d.targetFields.flatMap(f => f.knowledgeTags ?? []))], { maxChunks: d.contextLimits.maxKnowledgeChunks, maxBytes: d.contextLimits.totalBytes });
    const contexts: Array<{ evidence: GenerationEvidence[]; aliases: ReturnType<typeof buildEvidenceAliases> }> = [];
    const requests = fixtures.map((fixture) => {
      const evidence: GenerationEvidence[] = [];
      const slot = d.sourceSlots[0];
      const form = c.forms.find(f => f.name === c.recordTypes.find(t => t.name === slot.recordType)?.formName);
      for (const path of slot.allowedPaths) {
        const value = fixture.source?.[path]; if (value === undefined || value === '') continue;
        if (Buffer.byteLength(JSON.stringify(value)) > slot.maxBytes) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Test source too large');
        const field = slot.fields?.find(f => f.metadataPointer === path);
        evidence.push({ id: 'test:' + path, label: field?.label || form?.fields.find(f => f.pointer === path)?.label || 'Source record',
          selectedOptions: resolveOptionLabels(field?.options, undefined, Array.isArray(value) ? value : [value]),
          kind: 'source', content: value, contentHash: canonicalHash(value) });
      }
      const answers = d.questions.map(q => {
        if (Object.hasOwn(fixture.answers, q.id)) return { id: q.id, value: fixture.answers[q.id] };
        const path = q.sourceDefaultExpression;
        return { id: q.id, value: path && slot.allowedPaths.includes(path) ? fixture.source[path] ?? null : null };
      });
      this.input.validateAnswers(d, answers);
      for (const answer of answers) evidence.push({ id: 'answer:' + answer.id, label: d.questions.find(q => q.id === answer.id)?.label || 'Question', questionId: answer.id, kind: 'source', content: answer.value, contentHash: canonicalHash(answer.value) });
      const all = [...evidence, ...knowledge]; const aliases = buildEvidenceAliases(all); contexts.push({ evidence: all, aliases });
      const frozenInput: GenerationFrozenInput = { sources: [], answers, sourceEvidence: evidence, targetForm: { ...d.targetForm!, mode: 'create' }, targetDraft: {}, baseTargetDigest: canonicalHash({}) };
      if (Buffer.byteLength(JSON.stringify(frozenInput)) + Buffer.byteLength(JSON.stringify(knowledge)) > d.contextLimits.totalBytes) throw new GenerationError('GENERATION_REQUEST_INVALID', 'Test context too large');
      return prompt.build({ brandId, correlationId: randomUUID(), definition: d, frozenInput, knowledge, evidenceAliases: aliases, responseSchema: schema.buildProviderSchema(d, all, aliases), connection: { endpoint: '', timeoutMs: 0 }, deployment: { modelId: '' } });
    });
    const modelService = this.input.trials();
    const responses = await modelService.testProfileRequests(brandId, actor, d.modelDeploymentId, requests);
    return responses.map((response, index) => {
      const result: ProfileTestResult = { name: String(fixtures[index].name || index + 1), ranAt: new Date().toISOString(), passed: true, fields: [] };
      for (const field of d.targetFields) {
        const label = c.forms.find(f => f.name === d.targetForm?.formName)?.fields.find(f => f.pointer === field.metadataPointer)?.label ?? field.label ?? 'Field';
        let preview: unknown;
        try {
          const parsed = JSON.parse(response.content);
          const value: unknown = parsed?.answers?.[field.id]?.value;
          preview = typeof value === 'string' ? value.slice(0, 500) : typeof value === 'boolean' || Array.isArray(value) && value.every(v => typeof v === 'string') ? value : undefined;
          if (!parsed || Object.keys(parsed).length !== 1 || !parsed.answers || Array.isArray(parsed.answers) ||
              Object.keys(parsed.answers).length !== d.targetFields.length || Object.keys(parsed.answers).some(key => !d.targetFields.some(f => f.id === key))) throw new GenerationError('GENERATION_OUTPUT_SCHEMA_INVALID', 'Test answer fields do not match');
          const candidate = schema.validateCandidate({ runId: 'synthetic-test', rawContent: JSON.stringify({ answers: { [field.id]: parsed.answers?.[field.id] } }), definition: { ...d, targetFields: [field] }, evidence: contexts[index].evidence, evidenceAliases: contexts[index].aliases, baseTargetDigest: canonicalHash({}) });
          const item = candidate.items[0]; result.fields.push({ label, value: item.value, evidence: item.evidence.map(e => e.label), passed: true, reviewRequired: item.reviewRequired });
        } catch { result.passed = false; result.fields.push({ label, value: this.input.brandId ? undefined : preview, evidence: [], passed: false, errorKey: 'ai-profiles-test-rule-failed' }); }
      }
      return result;
    });
  }
}
