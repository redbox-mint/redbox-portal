import type { GenerationDependencies } from './dependencies.js';
import {
  canonicalHash,
  decodeJsonPointer,
  GenerationError,
  type GenerationOutputType,
  type GenerationProfileDefinitionV1,
} from '../model/generation/index.js';
import type { GenerationProfileAttributes } from '../model/storage/GenerationProfile.js';
import type { GenerationProfileVersionAttributes } from '../model/storage/GenerationProfileVersion.js';
import { GENERATION_DOCUMENT_FORMATS, GENERATION_QUESTION_TYPES } from '@researchdatabox/sails-ng-common';

const SUPPORTED_OUTPUTS = new Set([
  'string',
  'richText',
  'boolean',
  'date',
  'enum',
  'enumArray',
  'object',
  'objectArray',
]);
const EXCLUDED_COMPONENT_PARTS = [
  'attachment',
  'file',
  'map',
  'recordselector',
  'workspace',
  'button',
  'integration',
  'identifier',
];

function assertUnique(values: string[], label: string): void {
  const normalized = values.map(value => value.trim());
  if (normalized.some(value => !value) || new Set(normalized).size !== normalized.length) {
    throw new GenerationError('GENERATION_PROFILE_INVALID', `${label} identifiers must be non-empty and unique`);
  }
}

/** Check after storing a reference as well: deletion claims before scanning profiles. */
export async function requireProfileModel(
  repository: GenerationDependencies['repository'],
  brandId: string,
  id: string
): Promise<void> {
  if (!id) return; // An unfinished admin draft may have no model selected yet.
  const model = await repository.GenerationModelDeployment.findOne({ id, brandId });
  if (!model || model.status === 'deleting')
    throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Model changed concurrently');
}

export class GenerationProfileService {
  constructor(private readonly input: Pick<GenerationDependencies, 'config' | 'repository'>) {}

  public validateDefinition(definition: GenerationProfileDefinitionV1, poc = false): GenerationProfileDefinitionV1 {
    if (
      !definition ||
      typeof definition !== 'object' ||
      Array.isArray(definition) ||
      typeof definition.purpose !== 'string' ||
      !definition.purpose.trim() ||
      typeof definition.systemInstructions !== 'string' ||
      !definition.systemInstructions.trim()
    ) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Profile purpose and system instructions are required');
    }
    if (
      !Array.isArray(definition.sourceSlots) ||
      !Array.isArray(definition.questions) ||
      !Array.isArray(definition.targetFields) ||
      !Array.isArray(definition.knowledgeCollectionVersionIds) ||
      definition.knowledgeCollectionVersionIds.some(id => typeof id !== 'string' || !id.trim()) ||
      [definition.sourceSlots, definition.questions, definition.targetFields].some(items =>
        items.some(item => !item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string')
      ) ||
      !definition.contextLimits ||
      typeof definition.contextLimits !== 'object' ||
      Array.isArray(definition.contextLimits)
    ) {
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
      const limits = this.input.config.generation.documents;
      if (
        !Array.isArray(documents.formats) ||
        !documents.formats.length ||
        new Set(documents.formats).size !== documents.formats.length ||
        documents.formats.some(format => !GENERATION_DOCUMENT_FORMATS.includes(format)) ||
        (['maxFiles', 'maxFileBytes', 'maxTextBytes'] as const).some(
          key => !Number.isSafeInteger(documents[key]) || documents[key] <= 0 || documents[key] > limits[key]
        )
      ) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Document source limits or formats are invalid');
      }
    }
    assertUnique(
      definition.sourceSlots.map(slot => slot.id),
      'Source slot'
    );
    assertUnique(
      definition.questions.map(question => question.id),
      'Question'
    );
    assertUnique(
      definition.targetFields.map(field => field.id),
      'Target field'
    );
    assertUnique(
      definition.targetFields.map(field => field.metadataPointer ?? ''),
      'Field to fill'
    );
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
      if (
        typeof slot.recordType !== 'string' ||
        !slot.recordType.trim() ||
        !Number.isSafeInteger(slot.maxBytes) ||
        slot.maxBytes <= 0 ||
        slot.maxBytes > this.input.config.generation.context.maxFieldBytes ||
        !Array.isArray(slot.allowedPaths) ||
        !slot.allowedPaths.length ||
        new Set(slot.allowedPaths).size !== slot.allowedPaths.length
      ) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Source slot '${slot.id}' is incomplete`);
      }
      slot.allowedPaths.forEach(pointer => this.assertPointer(pointer, 'source'));
    }
    for (const question of definition.questions) {
      if (
        !(question.label?.trim() || question.labelKey?.trim()) ||
        !GENERATION_QUESTION_TYPES.includes(question.type) ||
        (question.maxLength !== undefined && (!Number.isSafeInteger(question.maxLength) || question.maxLength <= 0)) ||
        (question.options !== undefined && !Array.isArray(question.options))
      ) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' is invalid`);
      }
      const isChoice = question.type === 'enum' || question.type === 'multiEnum';
      const options = question.options ?? [];
      if (
        (isChoice &&
          (!options.length ||
            options.some(
              option =>
                !option ||
                typeof option.value !== 'string' ||
                !option.value.trim() ||
                !(option.label?.trim() || option.labelKey?.trim())
            ) ||
            new Set(options.map(option => option.value)).size !== options.length)) ||
        (!isChoice && options.length > 0)
      ) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', `Question '${question.id}' has invalid options`);
      }
      if (question.maxLength !== undefined && question.type !== 'text' && question.type !== 'textarea') {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          `Question '${question.id}' has an unsupported length limit`
        );
      }
      if (question.sourceDefaultExpression) {
        this.assertPointer(question.sourceDefaultExpression, 'question default');
        if (!definition.sourceSlots.some(slot => slot.allowedPaths.includes(question.sourceDefaultExpression!))) {
          throw new GenerationError(
            'GENERATION_PROFILE_INVALID',
            `Question '${question.id}' default is outside the source allowlist`
          );
        }
      }
    }
    for (const field of definition.targetFields) {
      this.assertPointer(field.metadataPointer, 'target');
      if (field.operation !== 'fill' || !SUPPORTED_OUTPUTS.has(field.output?.kind)) {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          `Target field '${field.id}' uses an unsupported operation or type`
        );
      }
      if (
        !Array.isArray(field.expectedComponentClasses) ||
        !field.expectedComponentClasses.length ||
        field.expectedComponentClasses.some(
          component =>
            typeof component !== 'string' ||
            EXCLUDED_COMPONENT_PARTS.some(part => component.toLowerCase().includes(part))
        )
      ) {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          `Target field '${field.id}' references an unsupported component`
        );
      }
      this.validateOutput(field.output, field.id);
      if (
        field.reviewedAnswerIds !== undefined &&
        (!Array.isArray(field.reviewedAnswerIds) ||
          new Set(field.reviewedAnswerIds).size !== field.reviewedAnswerIds.length ||
          field.reviewedAnswerIds.some(id => !definition.questions.some(question => question.id === id)))
      ) {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          `Target field '${field.id}' references an unknown reviewed answer`
        );
      }
      if (field.fallback && field.fallback.reviewRequired !== true) {
        throw new GenerationError(
          'GENERATION_PROFILE_INVALID',
          `Target field '${field.id}' fallback must require review`
        );
      }
    }
    if (typeof definition.modelDeploymentId !== 'string' || !definition.modelDeploymentId.trim()) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'A model deployment is required');
    }
    if (
      ![
        definition.contextLimits.totalBytes,
        definition.contextLimits.maxKnowledgeChunks,
        definition.contextLimits.maxChunkBytes,
      ].every(Number.isSafeInteger) ||
      definition.contextLimits.totalBytes <= 0 ||
      definition.contextLimits.totalBytes > this.input.config.generation.context.maxTotalBytes ||
      definition.contextLimits.maxKnowledgeChunks < 0 ||
      definition.contextLimits.maxKnowledgeChunks > this.input.config.generation.context.maxKnowledgeChunks ||
      definition.contextLimits.maxChunkBytes <= 0 ||
      definition.contextLimits.maxChunkBytes > this.input.config.generation.context.maxChunkBytes
    ) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Context limits are invalid');
    }
    return definition;
  }

  public async create(
    brandId: string,
    input: { key: string; name: string; description?: string; definition: GenerationProfileDefinitionV1 },
    actorId: string
  ): Promise<{ profile: GenerationProfileAttributes; version: GenerationProfileVersionAttributes }> {
    const definition = this.validateDefinition(input.definition);
    await requireProfileModel(this.input.repository, brandId, definition.modelDeploymentId);
    const profile = await this.input.repository.GenerationProfile.create({
      brandId,
      key: input.key,
      name: input.name,
      nameLower: input.name.trim().toLowerCase(),
      description: input.description,
      createdBy: actorId,
      updatedBy: actorId,
      enabled: true,
    });
    const version = await this.input.repository.GenerationProfileVersion.create({
      brandId,
      profileId: profile.id,
      version: 1,
      status: 'draft',
      schemaVersion: 1,
      definition,
      contentHash: canonicalHash(definition),
      createdBy: actorId,
    });
    try {
      await requireProfileModel(this.input.repository, brandId, definition.modelDeploymentId);
    } catch (error) {
      await this.input.repository.GenerationProfileVersion.destroyOne({ id: version.id, brandId });
      await this.input.repository.GenerationProfile.destroyOne({ id: profile.id, brandId });
      throw error;
    }
    await this.input.repository.GenerationProfile.updateOne(
      { id: profile.id, brandId },
      { latestVersionId: version.id }
    );
    return { profile: { ...profile, latestVersionId: version.id }, version };
  }

  public async createDraft(
    brandId: string,
    profileId: string,
    sourceVersionId: string,
    actorId: string
  ): Promise<GenerationProfileVersionAttributes> {
    const source = await this.input.repository.GenerationProfileVersion.findOne({
      id: sourceVersionId,
      profileId,
      brandId,
    });
    if (!source) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation profile version was not found');
    await requireProfileModel(this.input.repository, brandId, source.definition.modelDeploymentId);
    const existing = await this.input.repository.GenerationProfileVersion.find({ brandId, profileId });
    const next = Math.max(0, ...existing.map(item => Number(item.version))) + 1;
    const draft = await this.input.repository.GenerationProfileVersion.create({
      brandId,
      profileId,
      version: next,
      status: 'draft',
      schemaVersion: source.schemaVersion,
      definition: source.definition,
      contentHash: canonicalHash(source.definition),
      createdBy: actorId,
    });
    try {
      await requireProfileModel(this.input.repository, brandId, source.definition.modelDeploymentId);
    } catch (error) {
      await this.input.repository.GenerationProfileVersion.destroyOne({ id: draft.id, brandId });
      throw error;
    }
    await this.input.repository.GenerationProfile.updateOne(
      { id: profileId, brandId },
      { latestVersionId: draft.id, updatedBy: actorId }
    );
    return draft;
  }

  public async updateDraft(
    brandId: string,
    versionId: string,
    definition: GenerationProfileDefinitionV1,
    expectedContentHash?: string
  ): Promise<GenerationProfileVersionAttributes> {
    const current = await this.input.repository.GenerationProfileVersion.findOne({ id: versionId, brandId });
    if (!current || current.status !== 'draft')
      throw new GenerationError('GENERATION_INVALID_STATE', 'Only draft profile versions may be edited');
    if (expectedContentHash && current.contentHash !== expectedContentHash)
      throw new GenerationError('GENERATION_INVALID_STATE', 'Profile draft changed concurrently');
    const validated = this.validateDefinition(definition);
    await requireProfileModel(this.input.repository, brandId, validated.modelDeploymentId);
    const updated = await this.input.repository.GenerationProfileVersion.updateOne(
      { id: versionId, brandId, status: 'draft', contentHash: current.contentHash },
      {
        definition: validated,
        contentHash: canonicalHash(validated),
      }
    );
    if (!updated) throw new GenerationError('GENERATION_INVALID_STATE', 'Profile draft changed concurrently');
    try {
      await requireProfileModel(this.input.repository, brandId, validated.modelDeploymentId);
    } catch (error) {
      await this.input.repository.GenerationProfileVersion.updateOne(
        { id: versionId, brandId, status: 'draft', contentHash: updated.contentHash },
        {
          definition: current.definition,
          contentHash: current.contentHash,
        }
      );
      throw error;
    }
    return updated;
  }

  public async publish(
    brandId: string,
    versionId: string,
    actorId: string,
    expectedContentHash?: string
  ): Promise<GenerationProfileVersionAttributes> {
    const version = await this.input.repository.GenerationProfileVersion.findOne({ id: versionId, brandId });
    if (!version || version.status !== 'draft')
      throw new GenerationError('GENERATION_INVALID_STATE', 'Only draft profile versions may be published');
    if (expectedContentHash && version.contentHash !== expectedContentHash)
      throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Profile draft changed concurrently');
    this.validateDefinition(version.definition);
    const deployment = await this.input.repository.GenerationModelDeployment.findOne({
      id: version.definition.modelDeploymentId,
      brandId,
      status: 'published',
    });
    if (!deployment)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published model deployment was not found');
    for (const id of version.definition.knowledgeCollectionVersionIds) {
      if (!(await this.input.repository.KnowledgeCollectionVersion.findOne({ id, brandId, status: 'published' }))) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published knowledge version was not found');
      }
    }
    const profile = await this.input.repository.GenerationProfile.findOne({ id: version.profileId, brandId });
    if (!profile || profile.publishedVersionId === versionId)
      throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Profile changed concurrently');
    // Reserve publication on the parent before changing the version. Deletion
    // claims that same parent only while it has no publication reservation.
    const claimed = await this.input.repository.GenerationProfile.updateOne(
      { id: version.profileId, brandId, publishedVersionId: profile.publishedVersionId ?? null },
      { publishedVersionId: versionId, updatedBy: actorId }
    );
    if (!claimed) throw new GenerationError('GENERATION_TARGET_CONFLICT', 'Profile changed concurrently');
    const publishedAt = new Date().toISOString();
    let published: GenerationProfileVersionAttributes | null;
    try {
      published = await this.input.repository.GenerationProfileVersion.updateOne(
        { id: versionId, brandId, status: 'draft', contentHash: version.contentHash },
        {
          status: 'published',
          publishedBy: actorId,
          publishedAt,
        }
      );
      if (!published) throw new GenerationError('GENERATION_INVALID_STATE', 'Profile draft changed concurrently');
    } catch (error) {
      await this.input.repository.GenerationProfile.updateOne(
        { id: version.profileId, brandId, publishedVersionId: versionId },
        { publishedVersionId: profile.publishedVersionId || '' }
      );
      throw error;
    }
    return published;
  }

  public async retire(
    brandId: string,
    versionId: string,
    actorId: string
  ): Promise<GenerationProfileVersionAttributes> {
    const updated = await this.input.repository.GenerationProfileVersion.updateOne(
      { id: versionId, brandId, status: 'published' },
      {
        status: 'retired',
        retiredBy: actorId,
        retiredAt: new Date().toISOString(),
      }
    );
    if (!updated) throw new GenerationError('GENERATION_INVALID_STATE', 'Published profile version was not found');
    return updated;
  }

  public async resolvePublished(brandId: string, profileId: string): Promise<GenerationProfileVersionAttributes> {
    const profile = await this.input.repository.GenerationProfile.findOne({ id: profileId, brandId, enabled: true });
    if (!profile?.publishedVersionId)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation profile is not published');
    const version = await this.input.repository.GenerationProfileVersion.findOne({
      id: profile.publishedVersionId,
      profileId,
      brandId,
      status: 'published',
    });
    if (!version)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Published generation profile version was not found');
    return version;
  }

  private assertPointer(pointer: string, kind: string): void {
    try {
      decodeJsonPointer(pointer);
    } catch {
      throw new GenerationError('GENERATION_PROFILE_INVALID', `Invalid ${kind} JSON pointer`);
    }
  }

  private validateOutput(output: GenerationOutputType, fieldId: string): void {
    const fail = (): never => {
      throw new GenerationError(
        'GENERATION_PROFILE_INVALID',
        `Target field '${fieldId}' has an invalid output contract`
      );
    };
    if (!output || typeof output !== 'object' || Array.isArray(output) || !SUPPORTED_OUTPUTS.has(output.kind)) fail();
    if (output.kind === 'string' || output.kind === 'richText') {
      if (output.maxLength !== undefined && (!Number.isInteger(output.maxLength) || output.maxLength <= 0)) fail();
      return;
    }
    if (output.kind === 'enum' || output.kind === 'enumArray') {
      if (
        !Array.isArray(output.values) ||
        !output.values.length ||
        output.values.some(value => typeof value !== 'string' || !value.trim()) ||
        new Set(output.values).size !== output.values.length
      )
        fail();
      if (
        output.kind === 'enumArray' &&
        output.maxItems !== undefined &&
        (!Number.isInteger(output.maxItems) || output.maxItems <= 0 || output.maxItems > output.values.length)
      )
        fail();
      return;
    }
    if (output.kind === 'object' || output.kind === 'objectArray') {
      if (
        !output.properties ||
        typeof output.properties !== 'object' ||
        Array.isArray(output.properties) ||
        !Object.keys(output.properties).length
      )
        fail();
      for (const [key, nested] of Object.entries(output.properties)) {
        if (!key.trim()) fail();
        this.validateOutput(nested, `${fieldId}.${key}`);
      }
      if (
        output.kind === 'objectArray' &&
        output.maxItems !== undefined &&
        (!Number.isInteger(output.maxItems) || output.maxItems <= 0)
      )
        fail();
    }
  }
}
