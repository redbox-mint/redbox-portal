import { decodeJsonPointer, GenerationError, GenerationOutputType, GenerationProfileDefinitionV1 } from '../../model/generation';
import type { GenerationProfileAttributes, GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';
import { GENERATION_DOCUMENT_FORMATS, GENERATION_QUESTION_TYPES } from '@researchdatabox/sails-ng-common';

const SUPPORTED_OUTPUTS = new Set(['string', 'richText', 'boolean', 'date', 'enum', 'enumArray', 'object', 'objectArray']);
const GROUNDING_MODES = new Set(['sourceRequired', 'guidanceRequired', 'sourceOrGuidance', 'inferenceAllowed']);
const EXCLUDED_COMPONENT_PARTS = ['attachment', 'file', 'map', 'recordselector', 'workspace', 'button', 'integration', 'identifier'];

function assertUnique(values: string[], label: string): void {
  const normalized = values.map((value) => value.trim());
  if (normalized.some((value) => !value) || new Set(normalized).size !== normalized.length) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', `${label} identifiers must be non-empty and unique`);
  }
}

export interface ProfileStores {
  config(): import('../../config/generationDefaults').GenerationConfig;
  profileStore(): import('../../persistence/generation-profile/GenerationProfileRepository').GenerationProfileRepository;
  knowledgeStore(): import('../../persistence/knowledge/KnowledgeRepository').KnowledgeRepository;
  models(): import('../../persistence/generation-model/GenerationModelRepository').GenerationModelRepository;
  brandId?: string;
}

export function checkProfileScope(input: ProfileStores, brandId: string) {
  if (input.brandId !== undefined && (!brandId || input.brandId !== brandId))
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Invalid profile scope');
}

/** Check after storing a reference as well: deletion claims before scanning profiles. */
export async function checkProfileModel(input: ProfileStores, brandId: string, id: string): Promise<void> {
  checkProfileScope(input, brandId);
  if (!id) return; // An unfinished admin draft may have no model selected yet.
  const model = await input.models().deployment(brandId, id);
  if (!model || model.brandId !== brandId || model.id !== id || model.status === 'deleting') throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
}

export function invalidTargetLength(limit: number | undefined): boolean {
  return limit !== undefined && (!Number.isInteger(limit) || limit < 1);
}

export class GenerationProfiles {
  constructor(private readonly input: ProfileStores) {}

  public validateDefinition(definition: GenerationProfileDefinitionV1, poc = false): GenerationProfileDefinitionV1 {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition) ||
      typeof definition.purpose !== 'string' || !definition.purpose.trim() ||
      typeof definition.systemInstructions !== 'string' || !definition.systemInstructions.trim()) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Profile purpose and system instructions are required');
    }
    if (!Array.isArray(definition.sourceSlots) || !Array.isArray(definition.questions) || !Array.isArray(definition.targetFields) ||
      !Array.isArray(definition.knowledgeCollectionVersionIds) || definition.knowledgeCollectionVersionIds.some(id => typeof id !== 'string' || !id.trim()) ||
      [definition.sourceSlots, definition.questions, definition.targetFields].some(items =>
        items.some(item => !item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string')) ||
      !definition.contextLimits || typeof definition.contextLimits !== 'object' || Array.isArray(definition.contextLimits)) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation profile arrays and context are invalid');
    }
    if (!definition.sourceSlots.length && !definition.documentSources) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'At least one source slot is required');
    }
    const documents = definition.documentSources;
    if (documents !== undefined && (!documents || typeof documents !== 'object' || Array.isArray(documents))) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Document source configuration is invalid');
    }
    if (documents) {
      const limits = this.input.config().documents;
      if (!Array.isArray(documents.formats) || !documents.formats.length ||
        new Set(documents.formats).size !== documents.formats.length ||
        documents.formats.some((format) => !GENERATION_DOCUMENT_FORMATS.includes(format)) ||
        (['maxFiles', 'maxFileBytes', 'maxTextBytes'] as const).some((key) =>
          !Number.isSafeInteger(documents[key]) || documents[key] <= 0 || documents[key] > limits[key])) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Document source limits or formats are invalid');
      }
    }
    assertUnique(definition.sourceSlots.map((slot) => slot.id), 'Source slot');
    assertUnique(definition.questions.map((question) => question.id), 'Question');
    assertUnique(definition.targetFields.map((field) => field.id), 'Target field');
    assertUnique(definition.targetFields.map((field) => field.metadataPointer ?? ''), 'Field to fill');
    if (poc && definition.questions.length !== 5) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'The POC requires exactly five non-branching questions');
    }
    if (!definition.targetFields.length) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'At least one target field is required');
    }
    for (const slot of definition.sourceSlots) {
      if (slot.required !== undefined && typeof slot.required !== 'boolean') {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Source required flag must be boolean');
      }
      if (typeof slot.recordType !== 'string' || !slot.recordType.trim() || !Number.isSafeInteger(slot.maxBytes) ||
        slot.maxBytes <= 0 || slot.maxBytes > this.input.config().context.maxFieldBytes ||
        !Array.isArray(slot.allowedPaths) || !slot.allowedPaths.length || new Set(slot.allowedPaths).size !== slot.allowedPaths.length) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Source slot '${slot.id}' is incomplete`);
      }
      slot.allowedPaths.forEach((pointer) => this.assertPointer(pointer, 'source'));
    }
    for (const question of definition.questions) {
      if (!(question.label?.trim() || question.labelKey?.trim()) || !GENERATION_QUESTION_TYPES.includes(question.type) ||
        (question.maxLength !== undefined && (!Number.isSafeInteger(question.maxLength) || question.maxLength <= 0)) ||
        (question.options !== undefined && !Array.isArray(question.options))) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' is invalid`);
      }
      const isChoice = question.type === 'enum' || question.type === 'multiEnum';
      const options = question.options ?? [];
      if ((isChoice && (!options.length ||
        options.some(option => !option || typeof option.value !== 'string' || !option.value.trim() || !(option.label?.trim() || option.labelKey?.trim())) ||
        new Set(options.map(option => option.value)).size !== options.length)) || (!isChoice && options.length > 0)) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' has invalid options`);
      }
      if (question.maxLength !== undefined && question.type !== 'text' && question.type !== 'textarea') {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' has an unsupported length limit`);
      }
      if (question.sourceDefaultExpression) {
        this.assertPointer(question.sourceDefaultExpression, 'question default');
        if (!definition.sourceSlots.some((slot) => slot.allowedPaths.includes(question.sourceDefaultExpression!))) {
          throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' default is outside the source allowlist`);
        }
      }
    }
    for (const field of definition.targetFields) {
      this.assertPointer(field.metadataPointer, 'target');
      if (field.operation !== 'fill' || !SUPPORTED_OUTPUTS.has(field.output?.kind)) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' uses an unsupported operation or type`);
      }
      if (!Array.isArray(field.expectedComponentClasses) || !field.expectedComponentClasses.length || field.expectedComponentClasses.some((component) =>
        typeof component !== 'string' || EXCLUDED_COMPONENT_PARTS.some((part) => component.toLowerCase().includes(part)))) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' references an unsupported component`);
      }
      if (!GROUNDING_MODES.has(field.grounding) || (field.knowledgeTags !== undefined &&
          (!Array.isArray(field.knowledgeTags) || field.knowledgeTags.length > 100 ||
            field.knowledgeTags.some(tag => typeof tag !== 'string' || tag.length > 200)))) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' has invalid grounding or knowledge tags`);
      }
      this.validateOutput(field.output, field.id);
      if (invalidTargetLength(field.maxLength)) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' has an invalid length`);
      }
      if (field.reviewedAnswerIds !== undefined && (!Array.isArray(field.reviewedAnswerIds) || new Set(field.reviewedAnswerIds).size !== field.reviewedAnswerIds.length ||
        field.reviewedAnswerIds.some((id) => !definition.questions.some((question) => question.id === id)))) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' references an unknown reviewed answer`);
      }
      if (field.fallback && field.fallback.reviewRequired !== true) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${field.id}' fallback must require review`);
      }
    }
    if (typeof definition.modelDeploymentId !== 'string' || !definition.modelDeploymentId.trim()) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'A model deployment is required');
    }
    if (![definition.contextLimits.totalBytes, definition.contextLimits.maxKnowledgeChunks, definition.contextLimits.maxChunkBytes].every(Number.isSafeInteger) ||
      definition.contextLimits.totalBytes <= 0 || definition.contextLimits.totalBytes > this.input.config().context.maxTotalBytes ||
      definition.contextLimits.maxKnowledgeChunks < 0 || definition.contextLimits.maxKnowledgeChunks > this.input.config().context.maxKnowledgeChunks ||
      definition.contextLimits.maxChunkBytes <= 0 || definition.contextLimits.maxChunkBytes > this.input.config().context.maxChunkBytes) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Context limits are invalid');
    }
    return definition;
  }

  public async create(
    brandId: string,
    input: { key: string; name: string; description?: string; definition: GenerationProfileDefinitionV1 },
    actorId: string,
  ): Promise<{ profile: GenerationProfileAttributes; version: GenerationProfileVersionAttributes }> {
    checkProfileScope(this.input, brandId);
    const definition = this.validateDefinition(input.definition);
    await checkProfileModel(this.input, brandId, definition.modelDeploymentId);
    return this.input.profileStore().create(brandId, input, definition, actorId, () => checkProfileModel(this.input, brandId, definition.modelDeploymentId));
  }

  public async createDraft(brandId: string, profileId: string, sourceVersionId: string, actorId: string): Promise<GenerationProfileVersionAttributes> {
    checkProfileScope(this.input, brandId);
    const source = await this.input.profileStore().version(brandId, sourceVersionId);
    if (!source || source.brandId !== brandId || source.id !== sourceVersionId || source.profileId !== profileId) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation profile version was not found');
    const check = () => checkProfileModel(this.input, brandId, source.definition.modelDeploymentId);
    await check();
    return this.input.profileStore().copy(source, actorId, check);
  }

  public async updateDraft(
    brandId: string,
    versionId: string,
    definition: GenerationProfileDefinitionV1,
    expectedContentHash?: string,
  ): Promise<GenerationProfileVersionAttributes> {
    checkProfileScope(this.input, brandId);
    const current = await this.input.profileStore().version(brandId, versionId);
    if (!current || current.brandId !== brandId || current.id !== versionId || current.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only draft profile versions may be edited');
    if (expectedContentHash && current.contentHash !== expectedContentHash) throw new GenerationError('GENERATION_INVALID_STATE', 'Profile draft changed concurrently');
    const validated = this.validateDefinition(definition);
    await checkProfileModel(this.input, brandId, validated.modelDeploymentId);
    return this.input.profileStore().edit(current, validated, () => checkProfileModel(this.input, brandId, validated.modelDeploymentId));
  }

  public async publish(brandId: string, versionId: string, actorId: string, expectedContentHash?: string): Promise<GenerationProfileVersionAttributes> {
    checkProfileScope(this.input, brandId);
    const version = await this.input.profileStore().version(brandId, versionId);
    if (!version || version.brandId !== brandId || version.id !== versionId || version.status !== 'draft') throw new GenerationError('GENERATION_INVALID_STATE', 'Only draft profile versions may be published');
    if (expectedContentHash && version.contentHash !== expectedContentHash) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Profile draft changed concurrently');
    this.validateDefinition(version.definition);
    const deployment = await this.input.models().deployment(brandId, version.definition.modelDeploymentId, true);
    if (!deployment || deployment.id !== version.definition.modelDeploymentId || deployment.brandId !== brandId || deployment.status !== 'published') throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published model deployment was not found');
    for (const id of version.definition.knowledgeCollectionVersionIds) {
      if (!(await this.input.knowledgeStore().published(brandId, [id])).some(row =>
          row.id === id && row.brandId === brandId && row.status === 'published')) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published knowledge version was not found');
      }
    }
    return this.input.profileStore().publish(version, actorId, async () => {
      const pinned = await this.input.models().deployment(brandId, version.definition.modelDeploymentId, true);
      if (!pinned || pinned.brandId !== brandId || pinned.id !== deployment.id || pinned.status !== 'published')
        throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
    });
  }

  public async retire(brandId: string, versionId: string, actorId: string): Promise<GenerationProfileVersionAttributes> {
    checkProfileScope(this.input, brandId);
    return this.input.profileStore().retire(brandId, versionId, actorId);
  }

  public async resolvePublished(brandId: string, profileId: string): Promise<GenerationProfileVersionAttributes> {
    checkProfileScope(this.input, brandId);
    const profile = await this.input.profileStore().profile(brandId, profileId);
    if (!profile?.enabled || profile.brandId !== brandId || profile.id !== profileId || !profile.publishedVersionId) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation profile is not published');
    const version = await this.input.profileStore().version(brandId, profile.publishedVersionId);
    if (!version || version.brandId !== brandId || version.id !== profile.publishedVersionId || version.profileId !== profileId || version.status !== 'published') throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published generation profile version was not found');
    return version;
  }

  private assertPointer(pointer: string, kind: string): void {
    try { decodeJsonPointer(pointer); }
    catch {
      throw new GenerationError('GENERATION_PROFILE_INVALID', `Invalid ${kind} JSON pointer`);
    }
  }

  private validateOutput(output: GenerationOutputType, fieldId: string): void {
    const fail = (): never => {
      throw new GenerationError('GENERATION_PROFILE_INVALID', `Target field '${fieldId}' has an invalid output contract`);
    };
    if (!output || typeof output !== 'object' || Array.isArray(output) || !SUPPORTED_OUTPUTS.has(output.kind)) fail();
    if (output.kind === 'string' || output.kind === 'richText') {
      if (output.maxLength !== undefined && (!Number.isInteger(output.maxLength) || output.maxLength <= 0)) fail();
      return;
    }
    if (output.kind === 'enum' || output.kind === 'enumArray') {
      if (!Array.isArray(output.values) || !output.values.length || output.values.some(value => typeof value !== 'string' || !value.trim()) || new Set(output.values).size !== output.values.length) fail();
      if (output.kind === 'enumArray' && output.maxItems !== undefined &&
        (!Number.isInteger(output.maxItems) || output.maxItems <= 0 || output.maxItems > output.values.length)) fail();
      return;
    }
    if (output.kind === 'object' || output.kind === 'objectArray') {
      if (!output.properties || typeof output.properties !== 'object' || Array.isArray(output.properties) || !Object.keys(output.properties).length) fail();
      for (const [key, nested] of Object.entries(output.properties)) {
        if (!key.trim()) fail();
        this.validateOutput(nested, `${fieldId}.${key}`);
      }
      if (output.kind === 'objectArray' && output.maxItems !== undefined && (!Number.isInteger(output.maxItems) || output.maxItems <= 0)) fail();
    }
  }
}
