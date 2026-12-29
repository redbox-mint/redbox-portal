import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canonicalHash, type GenerationProfileDefinitionV1 } from '../../model/generation';
import { containsEmbeddedSecret, normalizedSlug } from '../../model/generation/generation-model-helpers';
import type { BindingInput } from '../../persistence/generation-profile/GenerationProfileRepository';
import type { GenerationModels } from './GenerationModels';
import type { GenerationProfiles, ProfileStores } from './GenerationProfiles';
import type { GenerationKnowledge, GenerationKnowledgeDocumentInput } from './GenerationKnowledge';
import { validateModelDraft, validConnectionHeaders } from './model-admin-validation';

const actor = 'bootstrap-data';
const order = ['connection', 'deployment', 'knowledge', 'profile', 'binding'];
const text = z.string().refine(value => !!value.trim());
const key = text.transform(normalizedSlug).pipe(text);
const dictionary = z.record(z.string(), z.unknown());
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const document = z.object({
  file: text, documentKey: text, title: text, authority: text.default('approvedGuidance'),
  effectiveFrom: date.optional(), effectiveTo: date.optional(), owner: text.optional(),
  classification: text.default('public'), tags: z.array(text).default([]),
}).strict();
type Manifest = Record<string, unknown> & { kind: string; key: string };
export interface BootstrapInputs extends ProfileStores {
  modelService(): Pick<GenerationModels, 'createConnection' | 'createDeployment' | 'publishDeployment'>;
  profiles(): Pick<GenerationProfiles, 'create' | 'publish'>;
  knowledge(): Pick<GenerationKnowledge, 'createCollection' | 'createVersion' | 'publish'>;
  prepare?(docs: GenerationKnowledgeDocumentInput[]): void;
  bind(brandId: string, input: BindingInput): Promise<unknown>;
  warn(): void;
}

export interface BootstrapFiles {
  list(root: string): Promise<string[]>;
  read(root: string, relative: string): Promise<string>;
}
const disk: BootstrapFiles = {
  list: root => fs.readdir(root),
  async read(root, relative) {
    const base = await fs.realpath(root);
    const file = await fs.realpath(path.resolve(base, relative));
    const child = path.relative(base, file);
    if (!child || child === '..' || child.startsWith('..' + path.sep) || path.isAbsolute(child) || !(await fs.stat(file)).isFile())
      throw new Error('Invalid bootstrap file');
    return fs.readFile(file, 'utf8');
  },
};

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid generation bootstrap input');
}

export class GenerationBootstrap {
  constructor(private readonly input: BootstrapInputs, private readonly files: BootstrapFiles = disk) {}

  public async bootstrap(brandId: string, root: string) {
    const config = this.input.config();
    if (!config.enabled || !config.bootstrap.enabled) return;
    check(brandId && (!this.input.brandId || brandId === this.input.brandId));
    let files: string[];
    try {
      files = await this.files.list(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw new Error('Generation bootstrap unavailable');
    }
    const manifests: Manifest[] = [];
    const failed = new Set<string>();
    const selections = new Map<string, string>();
    for (const file of files.filter(name => name.endsWith('.json')).sort()) {
      try {
        const value = dictionary.parse(JSON.parse(await this.files.read(root, file)));
        const kind = text.parse(value.kind);
        check(order.includes(kind));
        manifests.push({ ...value, kind, key: key.parse(value.key) });
      } catch { this.input.warn(); }
    }
    for (const item of manifests.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      try {
        check(!containsEmbeddedSecret(item));
        switch (item.kind) {
          case 'connection': await this.connection(brandId, item); break;
          case 'deployment':
            check(!failed.has('connection:' + key.parse(item.connectionKey)));
            await this.deployment(brandId, item);
            break;
          case 'knowledge': selections.set(item.key, await this.guidance(brandId, root, item)); break;
          case 'profile': await this.profile(brandId, item, failed, selections); break;
          case 'binding': {
            const profileKey = key.parse(item.profileKey);
            check(!failed.has('profile:' + profileKey));
            const profile = await this.input.profileStore().byKey(brandId, profileKey);
            check(profile?.publishedVersionId && profile.brandId === brandId && profile.key === profileKey);
            const { kind: _kind, profileKey: _profileKey, ...fields } = item;
            check(fields.targetMode === undefined || fields.targetMode === 'create');
            await this.input.bind(brandId, { ...fields, profileId: profile.id, targetMode: 'create',
              createdBy: actor, updatedBy: actor } as BindingInput);
            break;
          }
        }
      } catch {
        failed.add(item.kind + ':' + item.key);
        this.input.warn();
      }
    }
  }

  private async connection(brandId: string, item: Manifest) {
    if (await this.input.models().provider(brandId, item.key)) return;
    const { kind: _kind, ...fields } = z.object({
      kind: text, key: text, name: text, adapterId: text, enabled: z.boolean().default(true),
      endpoint: z.string().default(''), authStrategy: text, secretRef: text.optional(),
      nonSecretHeaders: z.record(z.string(), z.string()).optional(), dataPolicy: dictionary.optional(),
      timeoutMs: z.number().int().positive().max(2147483647).default(this.input.config().provider.timeoutMs),
    }).strict().parse(item);
    check(validConnectionHeaders(fields.nonSecretHeaders));
    check(!Object.keys(fields.nonSecretHeaders ?? {}).some(name =>
      /^(?:connection|content-length|transfer-encoding|upgrade|proxy-.+|te|trailer)$/i.test(name)));
    if (fields.endpoint) {
      const url = new URL(fields.endpoint);
      check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash);
    }
    await this.input.modelService().createConnection(brandId, { ...fields, key: item.key, createdBy: actor, updatedBy: actor });
  }

  private async deployment(brandId: string, item: Manifest) {
    if ((await this.input.models().deployments(brandId, { key: item.key })).length) return;
    const connectionKey = key.parse(item.connectionKey);
    const connection = await this.input.models().provider(brandId, connectionKey);
    check(connection && connection.brandId === brandId && connection.key === connectionKey && connection.enabled && !connection.deletionClaim);
    check(!this.input.brandId || this.input.config().adapters.includes(connection.adapterId));
    const draft = validateModelDraft({ name: item.name, connectionId: connection.id, modelId: item.modelId,
      parameters: item.parameters, routingPolicy: item.routingPolicy }, connection.adapterId);
    const service = this.input.modelService();
    const created = await service.createDeployment(brandId, {
      ...draft, key: item.key, version: z.number().int().positive().default(1).parse(item.version),
      status: 'draft', createdBy: actor, requiredCapabilities: z.record(text, z.boolean()).default({
        structuredOutput: true, nonStreaming: true, textInput: true,
      }).parse(item.requiredCapabilities),
    });
    await service.publishDeployment(brandId, created.id, actor, created.contentHash);
  }

  private async guidance(brandId: string, root: string, item: Manifest) {
    const docs: GenerationKnowledgeDocumentInput[] = [];
    for (const { file, ...metadata } of z.array(document).parse(item.documents)) {
      const relative = path.relative(root, path.resolve(root, file));
      check(!path.isAbsolute(file) && relative && relative !== '..' && !relative.startsWith('..' + path.sep));
      docs.push({ ...metadata, sourceUri: file, mediaType: 'text/markdown',
        content: await this.files.read(root, file), ordinal: docs.length });
    }
    this.input.prepare?.(docs);
    const content = dictionary.default({}).parse(item.manifest);
    const hash = canonicalHash({ manifest: content, documents: docs });
    const service = this.input.knowledge();
    const store = this.input.knowledgeStore();
    const collections = await store.collections(brandId, [item.key]);
    check(collections.length <= 1);
    const collection = collections[0] ?? await service.createCollection(brandId, {
      key: item.key, name: text.parse(item.name), description: z.string().optional().parse(item.description),
    }, actor);
    check(collection.brandId === brandId && collection.key === item.key && collection.enabled !== false);
    const existing = (await store.publishedForCollection(brandId, collection.id)).find(row =>
      row.brandId === brandId && row.collectionId === collection.id && row.status === 'published' &&
      row.contentHash === hash && row.retrievalStrategy === 'tagged');
    if (existing && existing.id === collection.publishedVersionId) return existing.id;
    const version = existing ?? await service.createVersion(brandId, collection.id, content, actor);
    check(version.brandId === brandId && version.collectionId === collection.id);
    return (await service.publish(brandId, version.id, docs, actor, collection)).id;
  }

  private async profile(brandId: string, item: Manifest, failed: Set<string>, selections: Map<string, string>) {
    if (await this.input.profileStore().byKey(brandId, item.key)) return;
    const model = key.parse(item.modelDeploymentKey);
    const keys = z.array(key).default([]).parse(item.knowledgeCollectionKeys);
    check(!failed.has('deployment:' + model) && new Set(keys).size === keys.length && keys.every(k => !failed.has('knowledge:' + k)));
    const deployments = (await this.input.models().deployments(brandId, { key: model })).filter(row => row.status === 'published');
    check(deployments.length === 1 && deployments[0].brandId === brandId && deployments[0].key === model);
    const store = this.input.knowledgeStore();
    const selected = keys.length ? await store.collections(brandId, keys) : [];
    check(selected.length === keys.length);
    const ids: string[] = [];
    for (const name of keys) {
      const c = selected.find(row => row.key === name);
      check(c?.publishedVersionId && c.brandId === brandId && c.enabled !== false &&
        (!selections.has(name) || selections.get(name) === c.publishedVersionId));
      const rows = await store.published(brandId, [c.publishedVersionId], c.id);
      check(rows.length === 1 && rows[0].id === c.publishedVersionId && rows[0].brandId === brandId &&
        rows[0].collectionId === c.id && rows[0].status === 'published');
      ids.push(c.publishedVersionId);
    }
    const source = dictionary.parse(item.definition);
    check(source.knowledgeCollectionVersionIds === undefined ||
      (Array.isArray(source.knowledgeCollectionVersionIds) && !source.knowledgeCollectionVersionIds.length));
    const definition = { ...source, modelDeploymentId: deployments[0].id,
      knowledgeCollectionVersionIds: ids } as GenerationProfileDefinitionV1;
    const service = this.input.profiles();
    const created = await service.create(brandId, { key: item.key, name: text.parse(item.name),
      description: z.string().optional().parse(item.description), definition }, actor);
    if (this.input.brandId && keys.length) {
      const current = await store.collections(brandId, keys);
      check(current.length === selected.length && selected.every(previous => current.some(row =>
        row.brandId === brandId && row.id === previous.id && row.key === previous.key && row.enabled !== false &&
        row.publishedVersionId === previous.publishedVersionId && row.selectionId === previous.selectionId)));
    }
    await service.publish(brandId, created.version.id, actor, created.version.contentHash);
  }
}
