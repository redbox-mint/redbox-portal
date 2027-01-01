import type { GenerationDependencies } from './dependencies.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BrandingModel } from '../model/index.js';
import { canonicalHash, GenerationError, type GenerationProfileDefinitionV1 } from '../model/generation/index.js';
import type { GenerationBindingAttributes } from '../model/storage/GenerationBinding.js';
import type { GenerationModelConnectionAttributes } from '../model/storage/GenerationModelConnection.js';
import type { GenerationModelDeploymentAttributes } from '../model/storage/GenerationModelDeployment.js';
import type { GenerationKnowledgeDocumentInput } from './GenerationKnowledgeService.js';
import { normalizedSlug } from '../model/storage/generation-model-helpers.js';

type Manifest = {
  kind: string;
  key: string;
  name: string;
  description?: string;
  documents?: Array<Partial<GenerationKnowledgeDocumentInput> & { file?: string }>;
  [key: string]: unknown;
} & Partial<GenerationModelDeploymentAttributes> &
  Partial<GenerationBindingAttributes> &
  Pick<
    GenerationModelConnectionAttributes,
    | 'adapterId'
    | 'authStrategy'
    | 'dataPolicy'
    | 'enabled'
    | 'endpoint'
    | 'secretRef'
    | 'nonSecretHeaders'
    | 'timeoutMs'
  >;

const KIND_ORDER: Record<string, number> = { connection: 0, deployment: 1, knowledge: 2, profile: 3, binding: 4 };

export class GenerationBootstrapService {
  constructor(
    private readonly input: Pick<
      GenerationDependencies,
      'bindings' | 'config' | 'knowledge' | 'log' | 'models' | 'profiles' | 'repository'
    >
  ) {}

  public async bootstrap(brand: BrandingModel): Promise<void> {
    if (!this.input.config.generation.enabled || !this.input.config.generation.bootstrap.enabled) return;
    const root = path.resolve(
      String(this.input.config.bootstrap.bootstrapDataPath ?? 'bootstrap-data'),
      this.input.config.generation.bootstrap.directory
    );
    let files: string[];
    try {
      files = (await fs.readdir(root)).filter(file => file.endsWith('.json')).toSorted();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.input.log.verbose(`Generation bootstrap directory is absent: ${root}`);
        return;
      }
      throw error;
    }
    const manifests: Array<{ filename: string; manifest: Manifest }> = [];
    for (const filename of files) {
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(root, filename), 'utf8')) as Manifest;
        const key = normalizedSlug(parsed.key);
        if (!parsed.kind || !key) throw new Error('kind and a non-empty normalized key are required');
        manifests.push({ filename, manifest: { ...parsed, key } });
      } catch (error) {
        this.input.log.warn(
          `Skipped invalid generation bootstrap file '${filename}': ${error instanceof Error ? error.message : 'invalid JSON'}`
        );
      }
    }
    manifests.sort(
      (a, b) =>
        (KIND_ORDER[a.manifest.kind] ?? 99) - (KIND_ORDER[b.manifest.kind] ?? 99) ||
        a.filename.localeCompare(b.filename)
    );
    for (const item of manifests) {
      try {
        await this.loadManifest(String(brand.id), root, item.manifest);
      } catch (error) {
        const safe =
          error instanceof GenerationError ? error.code : error instanceof Error ? error.message : 'unknown error';
        this.input.log.warn(`Skipped generation bootstrap file '${item.filename}': ${safe}`);
      }
    }
  }

  private async loadManifest(brandId: string, root: string, manifest: Manifest): Promise<void> {
    const actor = 'bootstrap-data';
    switch (manifest.kind) {
      case 'connection':
        await this.loadConnection(brandId, manifest, actor);
        return;
      case 'deployment':
        await this.loadDeployment(brandId, manifest, actor);
        return;
      case 'knowledge':
        await this.loadKnowledge(brandId, root, manifest, actor);
        return;
      case 'profile':
        await this.loadProfile(brandId, manifest, actor);
        return;
      case 'binding':
        await this.loadBinding(brandId, manifest, actor);
        return;
      default:
        throw new Error(`Unsupported generation manifest kind '${manifest.kind}'`);
    }
  }

  private async loadConnection(brandId: string, manifest: Manifest, actor: string): Promise<void> {
    if ('apiKey' in manifest || 'token' in manifest || 'password' in manifest || 'authorization' in manifest) {
      throw new Error('Embedded secrets are prohibited');
    }
    if (await this.input.repository.GenerationModelConnection.findOne({ brandId, key: manifest.key })) return;
    const modelService = this.input.models;
    await modelService.createConnection(brandId, {
      key: manifest.key,
      name: manifest.name,
      adapterId: manifest.adapterId,
      enabled: manifest.enabled ?? true,
      endpoint: manifest.endpoint,
      authStrategy: manifest.authStrategy,
      secretRef: manifest.secretRef,
      nonSecretHeaders: manifest.nonSecretHeaders,
      dataPolicy: manifest.dataPolicy,
      timeoutMs: manifest.timeoutMs ?? this.input.config.generation.provider.timeoutMs,
      createdBy: actor,
      updatedBy: actor,
    });
  }

  private async loadDeployment(brandId: string, manifest: Manifest, actor: string): Promise<void> {
    const connection = await this.input.repository.GenerationModelConnection.findOne({
      brandId,
      key: normalizedSlug(manifest.connectionKey),
    });
    if (!connection) throw new Error('Referenced generation connection was not found');
    const version = Number(manifest.version ?? 1);
    const existing = await this.input.repository.GenerationModelDeployment.find({ brandId, key: manifest.key });
    if (existing.length) return;
    const modelService = this.input.models;
    const deployment = await modelService.createDeployment(brandId, {
      key: manifest.key,
      version,
      name: manifest.name,
      status: 'draft',
      connectionId: connection.id,
      modelId: manifest.modelId!,
      parameters: manifest.parameters,
      routingPolicy: manifest.routingPolicy,
      requiredCapabilities: manifest.requiredCapabilities ?? {
        structuredOutput: true,
        nonStreaming: true,
        textInput: true,
      },
      capabilitySnapshot: undefined,
      createdBy: actor,
      publishedBy: undefined,
      publishedAt: undefined,
    });
    await modelService.publishDeployment(brandId, deployment.id, actor);
  }

  private async loadKnowledge(brandId: string, root: string, manifest: Manifest, actor: string): Promise<void> {
    let collection = await this.input.repository.KnowledgeCollection.findOne({ brandId, key: manifest.key });
    const service = this.input.knowledge;
    collection ??= await service.createCollection(
      brandId,
      { key: manifest.key, name: manifest.name, description: manifest.description },
      actor
    );
    if (!collection) throw new Error('Knowledge collection could not be created');
    const docs = await Promise.all(
      (manifest.documents ?? []).map(async (doc, ordinal) => {
        const relative = String(doc.file ?? '');
        const resolved = path.resolve(root, relative);
        if (!relative || !resolved.startsWith(`${root}${path.sep}`)) throw new Error('Knowledge file path is invalid');
        return {
          documentKey: String(doc.documentKey ?? ''),
          title: String(doc.title ?? ''),
          authority: String(doc.authority ?? 'approvedGuidance') as GenerationKnowledgeDocumentInput['authority'],
          effectiveFrom: typeof doc.effectiveFrom === 'string' ? doc.effectiveFrom : undefined,
          effectiveTo: typeof doc.effectiveTo === 'string' ? doc.effectiveTo : undefined,
          owner: typeof doc.owner === 'string' ? doc.owner : undefined,
          classification: String(doc.classification ?? 'public'),
          sourceUri: relative,
          mediaType: 'text/markdown' as const,
          content: await fs.readFile(resolved, 'utf8'),
          tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
          ordinal,
        };
      })
    );
    if (collection.publishedVersionId) {
      const current = await this.input.repository.KnowledgeCollectionVersion.findOne({
        id: collection.publishedVersionId,
        brandId,
        collectionId: collection.id,
      });
      if (current?.contentHash === canonicalHash({ manifest: manifest.manifest ?? {}, documents: docs })) return;
    }
    const version = await service.createVersion(
      brandId,
      collection.id,
      (manifest.manifest ?? {}) as Record<string, unknown>,
      actor
    );
    await service.publish(brandId, version.id, docs, actor);
  }

  private async loadProfile(brandId: string, manifest: Manifest, actor: string): Promise<void> {
    const existing = await this.input.repository.GenerationProfile.findOne({ brandId, key: manifest.key });
    // Startup seeds missing profiles; publication belongs to administrators.
    if (existing) return;
    const deployment = await this.input.repository.GenerationModelDeployment.findOne({
      brandId,
      key: normalizedSlug(manifest.modelDeploymentKey),
      status: 'published',
    });
    const knowledgeKeys = Array.isArray(manifest.knowledgeCollectionKeys)
      ? manifest.knowledgeCollectionKeys.filter((key): key is string => typeof key === 'string').map(normalizedSlug)
      : [];
    const knowledge = await this.input.repository.KnowledgeCollection.find({ brandId, key: { in: knowledgeKeys } });
    if (!deployment || knowledge.length !== knowledgeKeys.length || knowledge.some(item => !item.publishedVersionId)) {
      throw new Error('Profile dependencies are not published');
    }
    const knowledgeByKey = new Map(knowledge.map(item => [item.key, item]));
    const definition = {
      ...(manifest.definition as GenerationProfileDefinitionV1),
      modelDeploymentId: deployment.id,
      knowledgeCollectionVersionIds: knowledgeKeys.map(key => knowledgeByKey.get(key)!.publishedVersionId!),
    };
    const service = this.input.profiles;
    const created = await service.create(
      brandId,
      {
        key: manifest.key,
        name: manifest.name,
        description: manifest.description,
        definition,
      },
      actor
    );
    await service.publish(brandId, created.version.id, actor);
  }

  private async loadBinding(brandId: string, manifest: Manifest, actor: string): Promise<void> {
    const profile = await this.input.repository.GenerationProfile.findOne({
      brandId,
      key: normalizedSlug(manifest.profileKey),
    });
    if (!profile?.publishedVersionId) throw new Error('Binding profile is not published');
    const service = this.input.bindings;
    const { kind: _kind, profileKey: _profileKey, ...value } = manifest;
    await service.createOrUpdate(brandId, {
      ...(value as GenerationBindingAttributes),
      profileId: profile.id,
      targetMode: 'create',
      createdBy: actor,
      updatedBy: actor,
    });
  }
}
