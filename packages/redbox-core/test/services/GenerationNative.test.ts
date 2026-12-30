import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buffer } from 'node:stream/consumers';
import Fastify from 'fastify';
import { ObjectId } from 'mongodb';
import { of } from 'rxjs';
import { generation, generationSchema, validateGenerationConfig } from '../../src/config/generation.config.js';
import { createGeneration } from '../../src/generation/create.js';
import { startBoundedDocumentParser } from '../../src/generation/bounded-document-parser.js';
import { extractGenerationDocument } from '../../src/generation/document-extractor.js';
import { generationRepository } from '../../src/persistence/generation/repository.js';
import type { FormAttributes } from '../../src/persistence/rows/index.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import type { RecordModel } from '../../src/model/storage/RecordModel.js';
import { userFromActor } from '../../src/http/actors.js';
import { resolveRequestActor, resolveRequestBrand } from '../../src/http/context.js';
import {
  generationController,
  generationModelAdminController,
  generationProfileAdminController,
} from '../../src/http/controllers/GenerationControllers.js';
import { rawMultipartParserPlugin, bindMultipartRequestView } from '../../src/http/fastify/rawMultipart.js';
import type { RouteBinding } from '../../src/http/fastify/routes.js';
import { StreamingMultipart } from '../../src/http/integrations/multipart.js';
import { sourcePath } from '../support/source-paths.js';

type Row = Record<string, unknown>;
// Retain the native validation, projection, brand predicates and atomic transition filters.
function memoryRepository() {
  const tables = new Map<string, Row[]>();
  const matches = (row: Row, filter: Row): boolean =>
    Object.entries(filter).every(([key, value]) => {
      const actual = row[key];
      if (key === '$or' && Array.isArray(value)) return value.some(term => matches(row, term));
      if (value instanceof ObjectId) return value.equals(String(actual));
      if (value && typeof value === 'object') {
        if ('$in' in value && Array.isArray(value.$in))
          return value.$in.some(item => (item instanceof ObjectId ? item.equals(String(actual)) : item === actual));
        if ('$gt' in value && value.$gt instanceof Date) return actual instanceof Date && actual > value.$gt;
        if ('$gte' in value) return String(actual) >= String(value.$gte);
        if ('$lte' in value)
          return actual instanceof Date && value.$lte instanceof Date
            ? actual <= value.$lte
            : String(actual) <= String(value.$lte);
        throw new Error('Unrecognized generation predicate');
      }
      return value === null ? actual == null : actual === value;
    });
  const list = (name: string, filter: Row) => (tables.get(name) ?? []).filter(row => matches(row, filter));
  return generationRepository({
    async create(name, values) {
      const row = { _id: new ObjectId(), createdAt: new Date().toISOString(), ...values };
      tables.set(name, [...(tables.get(name) ?? []), row]);
      return row;
    },
    async list(name, filter) {
      return list(name, filter);
    },
    async find(name, filter) {
      return list(name, filter)[0] ?? null;
    },
    async count(name, filter) {
      return list(name, filter).length;
    },
    async update(name, filter, values) {
      const row = list(name, filter)[0];
      return row ? Object.assign(row, values) : null;
    },
    async delete(name, filter, many) {
      const rows = list(name, filter);
      tables.set(
        name,
        (tables.get(name) ?? []).filter(row => (many ? !rows.includes(row) : row !== rows[0]))
      );
      return rows[0] ?? null;
    },
  });
}
const brandId = 'brand';
const actor = {
  brandId,
  userId: 'user',
  username: 'researcher',
  branding: 'default',
  portal: 'rdmp',
  roles: ['Researcher'],
};
const identity = { id: actor.userId, username: actor.username, roles: [{ brandId, id: 'editor', name: 'Researcher' }] };
const user = userFromActor(identity);
const brand = Object.assign(new BrandingModel(), {
  id: brandId,
  name: 'default',
  roles: [{ id: 'admin', name: 'Admin' }],
});
const launch = { actor, brand, user, bindingKey: 'demo', sourceOid: 'activity' };
const execute = {
  actor,
  brand,
  user,
  answers: [],
  targetDraft: {},
  targetForm: { recordType: 'plan', formName: 'plan-form', mode: 'create' as const },
};
const manifests = [
  { kind: 'connection', name: 'Demo', key: 'demo', adapterId: 'fake', authStrategy: 'none' },
  { kind: 'deployment', name: 'Demo', key: 'demo', connectionKey: 'demo', modelId: 'fake' },
  {
    kind: 'profile',
    name: 'Demo',
    key: 'demo',
    modelDeploymentKey: 'demo',
    definition: {
      purpose: 'Summary',
      systemInstructions: 'Use reviewed context',
      sourceSlots: [{ id: 'source', recordType: 'activity', allowedPaths: ['/summary'], maxBytes: 1024 }],
      questions: [],
      targetFields: [
        {
          id: 'summary',
          metadataPointer: '/summary',
          expectedComponentClasses: ['TextAreaComponent'],
          output: { kind: 'string', maxLength: 500 },
          operation: 'fill',
          grounding: 'inferenceAllowed',
        },
      ],
      documentSources: { formats: ['txt'], maxFiles: 1, maxFileBytes: 1024, maxTextBytes: 1024 },
      contextLimits: { totalBytes: 4096, maxKnowledgeChunks: 0, maxChunkBytes: 1024 },
    },
  },
  {
    kind: 'binding',
    name: 'Demo',
    key: 'demo',
    profileKey: 'demo',
    enabled: true,
    allowedRoles: ['Researcher'],
    sourceRecordType: 'activity',
    sourceModes: ['view'],
    sourceRelationship: { metadataPointer: '/source', sourceSlotId: 'source' },
    targetRecordType: 'plan',
    targetFormName: 'plan-form',
    targetStartingWorkflowStage: 'draft',
    action: {},
    maxSuccessfulRunsPerIntent: 1,
    allowMultipleTargetsPerSource: true,
  },
];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'redbox-generation-'));
  const repository = memoryRepository();
  const queued: unknown[] = [];
  const target: Row = { source: 'activity' };
  let revoked = false;
  const services = createGeneration({
    config: {
      bootstrap: { bootstrapDataPath: root },
      generation: {
        ...generation,
        enabled: true,
        adapters: ['fake'],
        bootstrap: { enabled: true, directory: '.' },
        artifacts: { ...generation.artifacts, encryptionKeyRef: 'appconfig:brand:fixture', diagnosticRetentionDays: 0 },
      },
      reusableFormDefinitions: {},
      workflow: {
        plan: {
          draft: {
            starting: true,
            config: {
              form: 'plan-form',
              workflow: { stage: 'draft', stageLabel: 'Draft' },
              authorization: { viewRoles: [], editRoles: ['Researcher'] },
            },
          },
        },
      },
    },
    repository,
    log: {
      verbose() {},
      warn(message) {
        throw new Error(String(message));
      },
    },
    user: async () => (revoked ? null : user),
    branding: { getBrandById: () => brand },
    translation: { t: key => key },
    forms: {
      getFormByName: () =>
        of({
          configuration: {
            name: 'plan-form',
            type: 'plan',
            componentDefinitions: [
              {
                name: 'summary',
                model: { class: 'TextAreaModel', config: {} },
                component: { class: 'TextAreaComponent', config: {} },
              },
            ],
          },
        } as FormAttributes),
      listForms: () => of([]),
      buildClientFormConfig() {
        throw new Error('Unexpected form lookup');
      },
    },
    types: { listForBrand: async () => [] },
    roles: { getAdmin: () => brand.roles[0] },
    queue: {
      now: async (name, data) => {
        assert.equal(name, generation.queue.executeJobName);
        queued.push(data);
        return 'job';
      },
    },
    appConfigs: { getGenerationProviderKey: async () => '11'.repeat(32), setGenerationProviderKey: async () => {} },
    records: {
      getMeta: async oid =>
        ({
          redboxOid: oid,
          metaMetadata: { brandId, type: oid === 'activity' ? 'activity' : 'plan', createdBy: actor.username },
          metadata: oid === 'activity' ? { summary: 'Coastal project', private: 'restricted' } : target,
        }) as RecordModel,
      hasViewAccess: () => !revoked,
      hasEditAccess: () => !revoked,
    },
  });
  try {
    for (const manifest of manifests) await writeFile(join(root, manifest.kind + '.json'), JSON.stringify(manifest));
    await services.bootstrap.bootstrap(brand);
    await services.bootstrap.bootstrap(brand);
    assert.equal(await repository.GenerationProfileVersion.count({ brandId }), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return {
    services,
    repository,
    queued,
    target,
    revoke: () => {
      revoked = true;
    },
  };
}

describe('Native generation lifecycle', () => {
  it('defaults off and validates retention and key configuration offline', () => {
    assert.equal(generation.enabled, false);
    assert.throws(() => validateGenerationConfig({ ...generation, enabled: true }), /encryptionKeyRef/);
    assert.throws(() =>
      generationSchema.parse({ ...generation, artifacts: { ...generation.artifacts, maxDiagnosticRetentionDays: 31 } })
    );
  });
  it('seeds once, queues identifiers, tolerates duplicate delivery and commits one receipt', async () => {
    const {
      services: { runs, bindings, worker, provenance },
      repository,
      queued,
      target,
    } = await fixture();
    const { runId } = await runs.launch(launch);
    const session = await bindings.resolveTargetSession(actor, runId, 'plan', 'plan-form');
    assert.deepEqual(session.initialValues, [{ metadataPointer: '/source', value: 'activity' }]);
    assert.equal((await runs.execute({ ...execute, runId })).status, 'queued');
    assert.deepEqual(queued, [{ brandId, runId }]);
    await worker.executeQueuedRun({ data: { brandId, runId } });
    await worker.executeQueuedRun({ data: { brandId, runId } });
    const view = await runs.getForActor(actor, runId);
    assert.equal(view.status, 'completed', JSON.stringify(view.error));
    assert(view.result);
    const artifact = await repository.GenerationRunArtifact.findOne({ brandId, runId });
    assert(artifact?.ciphertext);
    assert.doesNotMatch(JSON.stringify(artifact), /Coastal project|restricted/);
    target.summary = view.result.items[0].value;
    const receipt = {
      targetOid: 'plan',
      candidateDigest: view.result.candidateDigest,
      appliedFieldIds: ['summary'],
      reviewedFieldIds: [],
    };
    for (let attempt = 0; attempt < 2; attempt++)
      assert.equal((await runs.commit(actor, user, brand, runId, receipt)).provenanceCount, 1);
    assert.equal(await repository.GenerationRunArtifact.findOne({ brandId, runId }), null);
    const { fields } = await provenance.getForRecord(actor, user, brand, 'plan');
    assert.equal(fields[0].displayState, 'generated');
    target.summary = 'Edited';
    assert.equal((await provenance.review(actor, user, brand, fields[0].id)).displayState, 'edited');
  });
  it('protects published models and profiles while allowing draft creation and discard', async () => {
    const {
      services: { models, profileAdmin },
    } = await fixture();
    const model = (await models.adminOverview(brandId)).models[0];
    assert.equal((await models.deleteModel(brandId, model.key)).deleted, false);
    const draft = await models.newDeploymentVersion(brandId, model.versions[0].id, actor.userId);
    assert.equal(draft.version, 2);
    assert.equal((await models.discardDeployment(brandId, draft.id)).deleted, true);
    const profile = (await profileAdmin.overview(brandId)).profiles[0];
    assert.equal((await profileAdmin.remove(brandId, profile.key)).deleted, false);
    const version = await profileAdmin.newVersion(brandId, profile.versions[0].id, actor.userId);
    assert.equal(version.status, 'draft');
    assert.equal((await profileAdmin.discard(brandId, version.id)).deleted, true);
    assert.equal((await profileAdmin.overview(brandId)).profiles[0].versions.length, 1);
  });
  it('settles cancelled jobs and expires abandoned drafts without executing them', async () => {
    const {
      services: { runs, worker },
      repository,
    } = await fixture();
    const { runId } = await runs.launch(launch);
    await runs.execute({ ...execute, runId });
    await runs.requestCancel(actor, runId);
    await worker.executeQueuedRun({ data: { brandId, runId } });
    assert.equal((await runs.getForActor(actor, runId)).status, 'cancelled');
    const { runId: id } = await runs.launch(launch);
    await repository.GenerationRun.updateOne({ brandId, id }, { artifactExpiresAt: '2000-01-01T00:00:00.000Z' });
    await runs.expireAbandonedRuns();
    assert.equal((await repository.GenerationRun.findOne({ brandId, id }))?.status, 'expired');
  });
  it('checks access again on the worker and when reopening the target', async () => {
    const {
      services: { runs, worker, bindings },
      repository,
      revoke,
    } = await fixture();
    const { runId } = await runs.launch(launch);
    await runs.execute({ ...execute, runId });
    revoke();
    await assert.rejects(bindings.resolveTargetSession(actor, runId, 'plan'), { code: 'GENERATION_SOURCE_FORBIDDEN' });
    await worker.executeQueuedRun({ attrs: { data: { brandId, runId } } });
    assert.equal(
      (await repository.GenerationRun.findOne({ brandId, id: runId }))?.errorCode,
      'GENERATION_SOURCE_FORBIDDEN'
    );
  });
  it('applies the requested address-space and core limits before the parser starts', async function () {
    if (process.platform !== 'linux') this.skip();
    this.timeout(20000);
    const directory = await mkdtemp(join(tmpdir(), 'redbox parser '));
    try {
      const script = join(directory, 'read limits.cjs');
      await writeFile(script, "process.send(require('node:fs').readFileSync('/proc/self/limits', 'utf8'));");
      const parser = startBoundedDocumentParser(script, 960);
      let limits = '';
      parser.once('message', message => {
        if (typeof message === 'string') limits = message;
      });
      assert.deepEqual(await once(parser, 'close'), [0, null]);
      assert.match(limits, /^Max core file size\s+0\s+0\s+bytes\b/m);
      // Both limits use bytes. 960 MiB is 1,006,632,960 bytes.
      assert.match(limits, /^Max address space\s+1006632960\s+1006632960\s+bytes\b/m);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  for (const format of ['txt', 'pdf', 'docx'] as const)
    it('extracts bounded ' + format + ' context', async function () {
      if (process.platform !== 'linux') this.skip();
      this.timeout(20000);
      const filename = 'grant.' + format;
      const bytes = await readFile(sourcePath(import.meta.dirname, '../fixtures/generation', filename));
      const document = await extractGenerationDocument(
        filename,
        bytes,
        { formats: [format], maxFiles: 1, maxFileBytes: 1024, maxTextBytes: 1024 },
        generation.documents
      );
      assert.match(document.passages.map(item => item.text).join(' '), /coastal/i);
    });
});

describe('Generation Fastify actions', () => {
  it('requires a brand admin, negotiates errors and consumes scoped multipart only after authorization', async function () {
    this.timeout(20000);
    const { services } = await fixture();
    const app = Fastify();
    const files = new Map<string, Buffer>();
    let writes = 0;
    const multipart = new StreamingMultipart(
      {
        async putStream(key: string, stream: import('node:stream').Readable) {
          writes++;
          files.set(key, await buffer(stream));
        },
        async delete(key: string) {
          files.delete(key);
        },
        async exists(key: string) {
          return files.has(key);
        },
      },
      { files: 1, fileSize: 1024, fields: 0, fieldSize: 0 }
    );
    const input = {
      generation: () => services,
      brand: () => brand,
      upload: () => ({ multipart, read: async (key: string) => files.get(key)! }),
    };
    const controller = generationController.create(input);
    const admin = generationModelAdminController.create(input);
    const binding = { method: 'POST' } as RouteBinding;
    await rawMultipartParserPlugin(app, { bindings: [binding] });
    app.addContentTypeParser('multipart/form-data', (_request, _payload, done) => done(null, undefined));
    app.addHook('onRequest', async request => {
      Object.defineProperty(request, 'session', {
        value: {
          get: (key: string) =>
            key === 'passport' && !request.headers.anonymous
              ? { user: request.headers.other ? 'other' : identity.id }
              : undefined,
        },
      });
      resolveRequestBrand(request, { id: brandId, name: 'default' }, 'rdmp');
      resolveRequestActor(
        request,
        request.headers.admin
          ? { ...identity, roles: [{ id: 'admin', name: 'Admin', brandId }] }
          : { ...identity, id: request.headers.other ? 'other' : identity.id }
      );
      bindMultipartRequestView(request, request);
    });
    app.get('/models', admin.overview);
    app.get('/profiles', generationProfileAdminController.create(input).overview);
    app.post('/launch', controller.launch);
    app.post('/runs/:id/documents', { config: { redboxRoute: binding } }, controller.addDocument);
    try {
      assert.equal((await app.inject('/models')).statusCode, 403);
      for (const headers of [
        { admin: 'true', anonymous: 'true' },
        { admin: 'true', authorization: 'test' },
      ]) {
        assert.equal((await app.inject({ url: '/models', headers })).statusCode, 403);
      }
      const overview = await app.inject({ url: '/models', headers: { admin: 'true' } });
      assert.equal(overview.statusCode, 200, overview.body);
      assert.equal(overview.headers['cache-control'], 'no-store');
      assert.equal((await app.inject('/profiles')).statusCode, 403);
      const profiles = await app.inject({ url: '/profiles', headers: { admin: 'true' } });
      assert.equal(profiles.statusCode, 200, profiles.body);
      assert.equal(profiles.json().profiles[0].key, 'demo');
      const invalid = await app.inject({ method: 'POST', url: '/launch?apiVersion=2.0', payload: {} });
      assert.equal(invalid.json().errors[0].code, 'GENERATION_REQUEST_INVALID');
      const started = await app.inject({
        method: 'POST',
        url: '/launch',
        payload: { bindingKey: 'demo', sourceOid: 'activity' },
      });
      assert.equal(started.statusCode, 201, started.body);
      const url = '/runs/' + started.json().runId + '/documents';
      const upload = (other: boolean, text: string) =>
        app.inject({
          method: 'POST',
          url,
          headers: { 'content-type': 'multipart/form-data; boundary=upload', ...(other ? { other: 'true' } : {}) },
          payload:
            '--upload\r\nContent-Disposition: form-data; name="document"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\n' +
            text +
            '\r\n--upload--\r\n',
        });
      assert((await upload(true, 'Private notes')).statusCode >= 400);
      assert.equal(writes, 0);
      const oversized = await upload(false, 'z'.repeat(1100));
      assert.equal(oversized.json().error.code, 'GENERATION_DOCUMENT_LIMIT');
      assert.equal(files.size, 0);
      if (process.platform === 'linux') {
        const accepted = await upload(false, 'Coastal observations');
        assert.equal(accepted.statusCode, 201, accepted.body);
        assert.equal(accepted.json().documents[0].passages[0].text, 'Coastal observations');
        assert.equal(files.size, 0);
      }
    } finally {
      await app.close();
      await multipart.close();
    }
  });
});
