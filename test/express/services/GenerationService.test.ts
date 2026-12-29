const { current, service } = require('../../helpers/portalFixture.cjs');
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { set } from 'lodash';
import * as sinon from 'sinon';

async function csrfToken(http: supertest.Agent) {
  const response = await http.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token.trim()) throw new Error('Missing CSRF token');
  return token;
}
function cookie(response: supertest.Response) {
  const prefix = (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const fields = ([] as string[]).concat(response.headers['set-cookie'] ?? []).filter(value => value.startsWith(prefix));
  if (fields.length !== 1) throw new Error('Expected one session cookie');
  return fields[0].split(';', 1)[0].slice(prefix.length);
}
const compiled = (name: string) => require('@researchdatabox/redbox-core/dist/' + name);
const generation = (name: string) => compiled('services/generation/' + name);
const { GenerationError } = compiled('model/generation/index');
const { FakeGenerationProvider } = generation('providers/FakeGenerationProvider');
import { mongoDatabase, prismaDatabase, getIdentityRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { escapeRegExp } from 'lodash';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(current().owner, 'redboxStorage') : await prismaDatabase(current().owner, 'mongodb');
  return (client.orm as any)[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) await entity.where(prismaModelFilter({ _id: row.id })).delete();
  return rows;
}
import { firstValueFrom } from 'rxjs';
// The runner image does not require package test directories. Use the pinned PDF bytes below.
import supertest from 'supertest';
import type { GenerationProviderRequest, GenerationProfileDefinitionV1 } from '@researchdatabox/redbox-core/dist/model/generation/index';

const BINDING_KEY = 'create-demo-rdmp-from-activity';
const PROFILE_KEY = 'research-activity-to-demo-rdmp';
const ENCRYPTION_ENV = 'RBPORTAL_GENERATION_INTEGRATION_KEY';

describe('AI-assisted form generation', function () {
  this.timeout(120_000);

  let brand: any;
  let user: any;
  let actor: any;
  let sourceOid: string;
  let api: any, other: any, runs: any, profilePorts: any;
  let GenerationCryptoService: any, GenerationProfileService: any, GenerationModelService: any;
  let bootstrap: () => Promise<void>;
  let registered: Record<string, any>;
  const sandbox = sinon.createSandbox();
  let http: supertest.Agent;
  let loginStarted = false;
  const username = 'generation' + randomUUID().replace(/-/g, '');
  const password = randomUUID() + 'aA1!';
  let temporaryId: string;

  function scoped(account: any) {
    const brandId = String(brand.id);
    const roles = account.roles.filter((r: any) => String(r.branding?.id ?? r.branding) === brandId)
      .map((r: any) => ({ id: String(r.id), name: r.name, brandId }));
    return current().generation.launch({
      brand: { id: brandId, name: brand.name }, portal: 'rdmp',
      actor: { id: String(account.id), username: account.username, roles },
    }, new AbortController().signal);
  }
  async function transitionRun(brandId: string, id: string, from: string, to: string, changes: any, attempt: number) {
    const result = await runs.transition({ brandId, id }, [from], to, changes, attempt);
    if (!result) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation run state changed concurrently');
    return result;
  }
  async function createBinding(brandId: string, input: any) {
    return generation('saveBinding').saveBinding(brandId, input, {
      store: profilePorts.profileStore, profiles: profilePorts.profiles, schema: profilePorts.schema,
      workflow: profilePorts.workflow,
      form: (name: string, scope: string) => firstValueFrom(service('FormsService').getFormByName(name, true, scope)),
    });
  }
  const createdTargetOids: string[] = [];
  const createdRunIds: string[] = [];
  const sourceTestKeys: string[] = [];

  before(async function () {
    const BrandingService = service('BrandingService'), UsersService = service('UsersService');
    const RolesService = service('RolesService');
    brand = BrandingService.getDefault();
    expect(brand.name).to.equal('default');
    const roles = await firstValueFrom<any[]>(RolesService.getRolesWithBrand(brand));
    const adminRole = RolesService.getAdminFromRoles(roles);
    const existing = await firstValueFrom<any>(UsersService.getUserWithId(adminRole.users[0].id));
    other = scoped(await firstValueFrom(UsersService.getEffectiveUser(existing)));
    const created = await firstValueFrom<any>(UsersService.addLocalUser(username, 'Generation test', username + '@example.invalid', password));
    temporaryId = String(created.id);
    await firstValueFrom(UsersService.updateUserRoles(temporaryId, [adminRole.id]));
    user = await firstValueFrom(UsersService.getEffectiveUser(await firstValueFrom(UsersService.getUserWithId(temporaryId))));
    expect(String(user.id)).to.equal(temporaryId);
    expect(String(existing.id)).not.to.equal(temporaryId);
    const roleNames = user.roles.filter((r: any) => String(r.branding?.id ?? r.branding) === String(brand.id))
      .map((role: any) => String(role.name));
    expect(roleNames).to.include('Admin');
    actor = {
      brandId: String(brand.id),
      branding: String(brand.name),
      portal: 'rdmp',
      userId: String(user.id),
      username: String(user.username),
      roles: roleNames,
    };

    const { owner, generation: native } = current();
    for (const name of ['BedrockGenerationProviderClient', 'OpenRouterGenerationProviderClient']) {
      const Client = generation('providers/' + name)[name];
      sandbox.stub(Client.prototype, 'invoke').rejects(new Error('External generation is forbidden'));
    }
    const config = owner.config.generation;
    expect(config.enabled).to.equal(true);
    expect(config.adapters).to.include('fake');
    expect(config.bootstrap.enabled).to.equal(true);
    expect(config.artifacts.encryptionKeyRef).to.equal('env:' + ENCRYPTION_ENV);
    expect(config.artifacts.diagnosticRetentionDays).to.equal(0);
    expect(config.adapters).to.deep.equal(['fake']);
    expect(config.outbound.allowedHosts).to.deep.equal([]);
    api = scoped(user);
    GenerationModelService = native.models(actor.brandId);
    profilePorts = Reflect.get(native.profiles(actor.brandId), 'input');
    GenerationProfileService = profilePorts.profiles();
    const modelPorts = Reflect.get(GenerationModelService, 'input');
    const key = await modelPorts.resolver().resolve(config.artifacts.encryptionKeyRef);
    if (key !== Buffer.alloc(32, 19).toString('base64')) throw new Error('Use only the integration fixture key');
    expect(modelPorts.registry().list()).to.deep.equal(['fake']);
    GenerationCryptoService = new (generation('Crypto').GenerationCrypto)(() => config.artifacts, modelPorts.resolver);
    runs = profilePorts.runStore();
    const reference = {
      branding: { get: () => BrandingService }, roles: { get: () => RolesService },
      forms: { get: () => service('FormsService') },
    };
    bootstrap = compiled('application/portal/generationBootstrap').portalGenerationBootstrap(
      owner, { reference }, native.models, process.cwd());
    const worker = Reflect.get(service('AgendaQueueService'), 'input').handler('generationworkerservice.executeQueuedRun');
    expect(worker).to.be.a('function');
    registered = {
      generationbindingservice: api, generationbootstrapservice: compiled('application/portal/generationBootstrap'),
      generationcontextservice: generation('context'), generationcryptoservice: GenerationCryptoService,
      generationknowledgeservice: profilePorts.knowledge(), generationmodelservice: GenerationModelService,
      generationpersistenceservice: runs, generationprofileservice: GenerationProfileService,
      generationpromptservice: profilePorts.prompt(),
      generationprovenanceservice: compiled('persistence/generation-provenance/runtime').getGenerationProvenanceRepository(owner),
      generationproviderregistryservice: modelPorts.registry(), generationrunservice: api,
      generationschemaservice: profilePorts.schema(), generationsecretresolverservice: modelPorts.resolver(),
      generationworkerservice: generation('worker'),
    };
    expect(api.resolveActions).to.be.a('function');
    expect(api.resolveCreateLaunches).to.be.a('function');
    expect(api.resolveTargetSession).to.be.a('function');
    expect(api.launch).to.be.a('function');
    expect(api.commit).to.be.a('function');
    expect(registered.generationcontextservice.prepareContext).to.be.a('function');
    expect(registered.generationworkerservice.executeQueuedRun).to.be.a('function');
    expect(registered.generationproviderregistryservice.get('fake').adapterId).to.equal('fake');

    await runs.repairRetention();
    const seeds = { 'metadata.bootstrapSeedId': { $exists: true } };
    const beforeSeeds = new Set((await fixtureRows('Record', seeds)).map(row => String(row.id)));
    try {
      await service('RecordsService').bootstrapData();
    } finally {
      for (const row of await fixtureRows('Record', seeds)) {
        if (!beforeSeeds.has(String(row.id)) && row.redboxOid) createdTargetOids.push(String(row.redboxOid));
      }
    }
    const sourceRecord = await fixtureRow('Record', { 'metadata.bootstrapSeedId': 'researchActivity:1' });
    sourceOid = String(sourceRecord?.redboxOid ?? '');
    expect(sourceOid).not.to.equal('');
    await bootstrap();
  });

  after(async function () {
    const failures: unknown[] = [];
    async function restore(work: () => unknown) {
      try { await work(); } catch (error) { failures.push(error); }
    }
    await restore(() => sandbox.restore());
    if (loginStarted) await restore(async () => {
      const token = await csrfToken(http);
      const logout = await http.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
      expect(cookie(logout)).to.equal('');
    });
    for (const oid of new Set(createdTargetOids)) {
      await restore(() => fixtureRemove('GenerationFieldProvenance', { brandId: actor.brandId, targetRecordOid: oid }));
      await restore(() => fixtureRemove('RecordAudit', { redboxOid: oid }));
      await restore(() => fixtureRemove('Record', { redboxOid: oid }));
    }
    for (const runId of createdRunIds) {
      await restore(() => fixtureRemove('GenerationRunArtifact', { brandId: actor.brandId, runId }));
      await restore(() => fixtureRemove('GenerationFieldProvenance', { brandId: actor.brandId, runId }));
      await restore(() => fixtureRemove('GenerationRun', { brandId: actor.brandId, id: runId }));
    }
    for (const key of sourceTestKeys) {
      let profile: any;
      await restore(async () => { profile = await fixtureRow('GenerationProfile', { brandId: actor.brandId, key }); });
      if (profile) await restore(() => fixtureRemove('GenerationProfileVersion', { brandId: actor.brandId, profileId: profile.id }));
      await restore(() => fixtureRemove('GenerationBinding', { brandId: actor.brandId, key }));
      await restore(() => fixtureRemove('GenerationProfile', { brandId: actor.brandId, key }));
      await restore(() => fixtureRemove('GenerationModelDeployment', { brandId: actor.brandId, key }));
      await restore(() => fixtureRemove('GenerationModelConnection', { brandId: actor.brandId, key }));
    }
    if (temporaryId) {
      await restore(() => getIdentityRepositories(current().owner).replaceMemberships('user', temporaryId, []));
      await restore(() => fixtureRemove('UserAudit', { 'user.username': username }));
      await restore(() => fixtureRemove('User', { id: temporaryId, username }));
    }
    if (failures.length) throw new AggregateError(failures, 'Generation cleanup failed');
  });

  it('registers all durable models and orchestration services', async function () {
    const models = [
      'GenerationProfile', 'GenerationProfileVersion', 'GenerationBinding',
      'GenerationModelConnection', 'GenerationModelDeployment', 'KnowledgeCollection',
      'KnowledgeCollectionVersion', 'KnowledgeDocument', 'KnowledgeChunk',
      'GenerationRun', 'GenerationRunArtifact', 'GenerationFieldProvenance',
    ];
    const client = await prismaDatabase(current().owner, 'mongodb');
    for (const name of models) {
      expect(Reflect.get(client.orm, name.toLowerCase())).to.have.property('where').that.is.a('function');
      expect(Reflect.has(globalThis, name)).to.equal(false);
    }

    const services = [
      'generationbindingservice', 'generationbootstrapservice', 'generationcontextservice',
      'generationcryptoservice', 'generationknowledgeservice', 'generationmodelservice',
      'generationpersistenceservice', 'generationprofileservice', 'generationpromptservice',
      'generationprovenanceservice', 'generationproviderregistryservice', 'generationrunservice',
      'generationschemaservice', 'generationsecretresolverservice', 'generationworkerservice',
    ];
    services.forEach((name) => expect(registered[name], name).to.be.an('object'));
  });

  it('bootstraps the published demo graph idempotently', async function () {
    const countsBefore = await Promise.all([
      fixtureCount('GenerationModelConnection', { brandId: actor.brandId }),
      fixtureCount('GenerationModelDeployment', { brandId: actor.brandId }),
      fixtureCount('KnowledgeCollection', { brandId: actor.brandId }),
      fixtureCount('GenerationProfile', { brandId: actor.brandId }),
      fixtureCount('GenerationBinding', { brandId: actor.brandId }),
    ]);

    await bootstrap();

    const countsAfter = await Promise.all([
      fixtureCount('GenerationModelConnection', { brandId: actor.brandId }),
      fixtureCount('GenerationModelDeployment', { brandId: actor.brandId }),
      fixtureCount('KnowledgeCollection', { brandId: actor.brandId }),
      fixtureCount('GenerationProfile', { brandId: actor.brandId }),
      fixtureCount('GenerationBinding', { brandId: actor.brandId }),
    ]);
    expect(countsAfter).to.deep.equal(countsBefore);
    expect(countsAfter).to.deep.equal([2, 2, 1, 1, 1]);

    const deployment = await fixtureRow('GenerationModelDeployment', { brandId: actor.brandId, key: 'demo-fake-rdmp-v1' });
    const profile = await fixtureRow('GenerationProfile', { brandId: actor.brandId, key: PROFILE_KEY });
    const version = await fixtureRow('GenerationProfileVersion', { brandId: actor.brandId, id: profile.publishedVersionId });
    const binding = await fixtureRow('GenerationBinding', { brandId: actor.brandId, key: BINDING_KEY });
    expect(deployment.status).to.equal('published');
    expect(version.status).to.equal('published');
    expect(version.definition.questions).to.have.length(5);
    expect(version.definition.targetFields).to.have.length(9);
    expect(binding.profileId).to.equal(profile.id);
  });

  it('creates the required native indexes and encrypts artifacts with scoped AAD', async function () {
    const manager = (await mongoDatabase(current().owner, 'mongodb'));
    const artifactIndexes = await manager.collection('generationrunartifact').indexes();
    const provenanceIndexes = await manager.collection('generationfieldprovenance').indexes();
    expect(artifactIndexes.some((index: any) => index.name === 'generation_artifact_expiry_date_ttl' && index.expireAfterSeconds === 0 && index.key.expiresAtDate === 1)).to.equal(true);
    expect(artifactIndexes.some((index: any) => index.name === 'generation_artifact_brand_run' && index.unique === true)).to.equal(true);
    expect(provenanceIndexes.some((index: any) => index.name === 'generation_provenance_run_field' && index.unique === true)).to.equal(true);

    const plaintext = { marker: `not-plaintext-${Date.now()}`, nested: { approved: true } };
    const envelope = await GenerationCryptoService.encrypt(actor.brandId, 'crypto-test-run', plaintext);
    expect(envelope.ciphertext).not.to.contain(plaintext.marker);
    expect(await GenerationCryptoService.decrypt(actor.brandId, 'crypto-test-run', envelope)).to.deep.equal(plaintext);
    await expectRejected(
      GenerationCryptoService.decrypt('another-brand', 'crypto-test-run', envelope),
      'GENERATION_ARTIFACT_EXPIRED',
    );
  });

  it('enforces brand-scoped compare-and-set run transitions', async function () {
    const binding = await fixtureRow('GenerationBinding', { brandId: actor.brandId, key: BINDING_KEY });
    const profile = await fixtureRow('GenerationProfile', { brandId: actor.brandId, key: PROFILE_KEY });
    const version = await fixtureRow('GenerationProfileVersion', { brandId: actor.brandId, id: profile.publishedVersionId });
    const run = await fixtureCreate('GenerationRun', {
      brandId: actor.brandId,
      bindingId: binding.id,
      profileVersionId: version.id,
      modelDeploymentId: version.definition.modelDeploymentId,
      knowledgeCollectionVersionIds: version.definition.knowledgeCollectionVersionIds,
      initiatedByUserId: actor.userId,
      initiatedByUsername: actor.username,
      sourceRefs: [{ slotId: 'activity', recordType: 'researchActivity', oid: sourceOid }],
      targetDescriptor: { recordType: 'demoRdmp', formName: 'demoRdmp-1.0-draft', mode: 'create' },
      status: 'draft', phase: 'context', attemptCount: 0, retryable: false,
      artifactExpiresAt: new Date(Date.now() + 60_000).toISOString(), diagnosticRetentionDays: 0,
    });
    createdRunIds.push(String(run.id));

    const queued = await transitionRun(actor.brandId, run.id, 'draft', 'queued', { attemptCount: 1 }, 0);
    expect(queued.status).to.equal('queued');
    await expectRejected(
      transitionRun(actor.brandId, run.id, 'draft', 'queued', { attemptCount: 1 }, 0),
      'GENERATION_INVALID_STATE',
    );
    expect(await runs.run({ brandId: 'wrong-brand', id: run.id })).to.equal(null);
  });

  it('generates through Agenda, saves normally, and commits provenance idempotently', async function () {
    const source = await service('RecordsService').getMeta(sourceOid);
    expect(source).to.be.an('object');
    const actions = await api.resolveActions({
      actor, brand, user, record: source, formName: source.metaMetadata.form, mode: 'view',
    });
    expect(actions.map((action: any) => action.bindingKey)).to.include(BINDING_KEY);

    const pinned = await fixtureRow('GenerationProfile', { brandId: actor.brandId, key: PROFILE_KEY });
    const spec = await fixtureRow('GenerationProfileVersion', { brandId: actor.brandId, id: pinned.publishedVersionId });
    const model = await fixtureRow('GenerationModelDeployment', { brandId: actor.brandId, id: spec.definition.modelDeploymentId });
    const connection = await fixtureRow('GenerationModelConnection', { brandId: actor.brandId, id: model.connectionId });
    expect(model.key).to.equal('demo-fake-rdmp-v1');
    expect(connection).to.include({ adapterId: 'fake', authStrategy: 'none' });
    expect(!!connection.secretRef).to.equal(false);
    const launch = await api.launch(BINDING_KEY, sourceOid);
    createdRunIds.push(String(launch.runId));
    expect(launch.targetUrl).to.contain(`/record/demoRdmp/edit?generationRunId=${launch.runId}`);
    const nativeArtifact = await (await mongoDatabase(current().owner, 'mongodb'))
      .collection('generationrunartifact').findOne({ brandId: actor.brandId, runId: launch.runId });
    if (!nativeArtifact) throw new Error('Missing native artifact');
    expect(nativeArtifact.expiresAtDate).to.be.instanceOf(Date);
    expect(nativeArtifact.expiresAtDate.toISOString()).to.equal(nativeArtifact.expiresAt);
    const draft = await api.getRun(launch.runId);
    expect(draft.questions).to.have.length(5);

    await api.execute(launch.runId, {
      answers: [
        { id: 'projectPurpose', value: 'Explore fictional coastal community wellbeing.' },
        { id: 'humanParticipants', value: true },
        { id: 'sensitiveData', value: true },
        { id: 'expectedDataTypes', value: ['De-identified survey responses', 'Synthetic interview transcripts', 'Aggregate statistics'] },
        { id: 'retentionPeriod', value: '7 years' },
      ],
      targetForm: { recordType: 'demoRdmp', formName: 'demoRdmp-1.0-draft', mode: 'create' },
      targetDraft: { researchActivity: { oid: sourceOid } },
    });

    const completed = await waitForRun(launch.runId, ['completed', 'failed'], 60_000);
    expect(completed.status, completed.errorCode || completed.errorSummary).to.equal('completed');
    const view = await api.getRun(launch.runId);
    expect(view.result.items).to.have.length(9);
    // Evidence is labelled with readable source field names, not record paths.
    for (const [fieldId, sourceLabel] of Object.entries({
      rdmpTitle: 'Title',
      projectSummary: 'Plain Language Summary',
      dataDescription: 'Methods',
      dataTypes: 'Expected Data Types',
    })) {
      const item = view.result.items.find((candidate: any) => candidate.fieldId === fieldId);
      expect(item.evidence.map((evidence: any) => evidence.label), fieldId).to.deep.equal([sourceLabel]);
    }
    // sharingAccess falls back to its reviewed default; "May suggest" fields are always marked for review.
    const flagged = view.result.items.filter((item: any) => item.reviewRequired);
    expect(flagged.map((item: any) => item.fieldId).sort()).to.deep.equal(
      ['ethicsStatement', 'retentionDisposal', 'sensitivityClassification', 'sharingAccess', 'storageApproach']);
    expect(flagged.find((item: any) => item.fieldId === 'sharingAccess')).to.include({ reviewReasonCode: 'SHARING_CONSENT_REQUIRES_REVIEW' });

    const metadata: Record<string, unknown> = { researchActivity: { oid: sourceOid } };
    for (const item of view.result.items) metadata[item.metadataPointer.slice(1)] = item.value;
    const targetType = await firstValueFrom(service('RecordTypesService').get(brand, 'demoRdmp'));
    const requestedOid = `generation-integration-${randomUUID()}`;
    if (await fixtureRow('Record', { redboxOid: requestedOid })) throw new Error('Occupied generation target');
    createdTargetOids.push(requestedOid);
    const createResponse = await service('RecordsService').create(
      brand,
      {
        redboxOid: requestedOid,
        metadata,
        workflow: { stage: 'draft', name: 'Draft' },
        metaMetadata: {
          type: 'demoRdmp', packageType: 'demoRdmp', brandId: actor.brandId,
          createdBy: actor.username, searchCore: 'default', form: 'demoRdmp-1.0-draft', attachmentFields: [],
        },
        authorization: { edit: [actor.username], view: [], editRoles: ['Admin'], viewRoles: ['Admin'] },
      },
      targetType,
      user,
      false,
      false,
    );
    expect(createResponse.isSuccessful()).to.equal(true);
    const targetOid = String(createResponse.oid);
    createdTargetOids.push(targetOid);

    const receipt = { targetOid, candidateDigest: view.result.candidateDigest, appliedFieldIds: view.result.items.map((item: { fieldId: string }) => item.fieldId), reviewedFieldIds: ['sharingAccess'] };
    const committed = await api.commit(launch.runId, receipt);
    expect(committed).to.include({ committed: true, provenanceCount: 9, targetOid });
    expect(await api.commit(launch.runId, receipt)).to.deep.equal(committed);
    expect(await fixtureRow('GenerationRunArtifact', { brandId: actor.brandId, runId: launch.runId })).to.equal(null);

    const provenance = await api.getProvenance(targetOid);
    expect(provenance.fields).to.have.length(9);
    expect(provenance.fields.every((field: any) => field.displayState === 'generated')).to.equal(true);
    const sharing = provenance.fields.find((field: any) => field.profileFieldId === 'sharingAccess');
    expect(sharing.reviewRequired).to.equal(false);
    expect(sharing.reviewedAt).to.be.a('string');
  });
  it('generates from documents alone or combined with records and reuses the pipeline for another form', async function () {
    http = supertest.agent(current().server);
    const handshake = await http.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
    const anonymous = cookie(handshake);
    const loginCsrf = handshake.body._csrf;
    if (!anonymous || typeof loginCsrf !== 'string' || !loginCsrf.trim()) throw new Error('Invalid anonymous session');
    const local = (current().config.brandingAware('default').auth ?? current().config.brandingConfigurationDefaults.auth).local;
    const credentials = { branding: 'default', portal: 'rdmp' };
    set(credentials, local.usernameField ?? 'username', username);
    set(credentials, local.passwordField ?? 'password', password);
    loginStarted = true;
    const login = await http
      .post('/user/login_local')
      .set('X-CSRF-Token', loginCsrf)
      .set('X-Source', 'jsclient')
      .send(credentials)
      .expect(200).catch(() => { throw new Error('Generation login failed'); });
    const authenticated = cookie(login);
    if (!authenticated || anonymous === authenticated) throw new Error('Session did not rotate');
    expect(login.body.user.id).to.equal(temporaryId);
    const profileResponse = await http.get('/default/rdmp/user/info').expect(200);
    expect(profileResponse.body.user.id).to.equal(temporaryId);
    const csrf = await csrfToken(http);
    const providerId = registered.generationproviderregistryservice.get('fake').adapterId;
    const capabilities = { structuredOutput: true, textInput: true, nonStreaming: true };
    const documentProvider = {
      adapterId: providerId,
      getConfigurationSchema: () => ({}), getSecretSchema: () => ({}),
      getCapabilities: async () => capabilities,
      healthCheck: async () => ({ ok: true, capabilities, checkedAt: new Date().toISOString() }),
      invoke: async (input: GenerationProviderRequest) => {
        const catalogueMessage = input.messages.find((message) => message.content.startsWith('OUTPUT FIELD CATALOGUE\n'));
        const catalogue = JSON.parse(catalogueMessage!.content.split('\n').slice(1).join('\n')) as Array<{ id: string; allowedEvidenceIds: string[] }>;
        return {
          content: JSON.stringify({ answers: Object.fromEntries(catalogue.map((field) => [field.id, {
            value: 'Synthetic coastal observation grant.', evidenceIds: field.allowedEvidenceIds,
            rationale: 'Synthetic fixture citing the supplied project evidence; approvals still need review.',
          }])) }),
          requestedModel: 'document-fixture', actualModel: 'document-fixture', actualProvider: providerId,
        };
      },
    };
    const invoke = FakeGenerationProvider.prototype.invoke;
    sandbox.stub(FakeGenerationProvider.prototype, 'invoke').callsFake(function (this: any, ...args: any[]) {
      const [input, signal] = args;
      if (input.deployment.modelId !== 'document-fixture') return invoke.apply(this, args);
      signal.throwIfAborted();
      if (!createdRunIds.includes(input.correlationId) || input.connection.secret || input.connection.endpoint !== 'https://fake.invalid/v1')
        throw new Error('Unexpected document provider scope');
      return documentProvider.invoke(input);
    });
    const providerKey = `document-provider-${randomUUID()}`;
    sourceTestKeys.push(providerKey);
    const connection = await GenerationModelService.createConnection(actor.brandId, {
      key: providerKey, name: providerKey, adapterId: providerId, enabled: true,
      endpoint: 'https://fake.invalid/v1', authStrategy: 'none', timeoutMs: 10000,
      createdBy: actor.userId, updatedBy: actor.userId,
    });
    const deployment = await GenerationModelService.createDeployment(actor.brandId, {
      key: providerKey, name: providerKey, version: 1, status: 'draft', connectionId: connection.id,
      modelId: 'document-fixture', requiredCapabilities: capabilities, createdBy: actor.userId,
    });
    await GenerationModelService.publishDeployment(actor.brandId, deployment.id, actor.userId);
    const bytes = Buffer.from('JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9Db3VudCAyIC9LaWRzIFszIDAgUiA1IDAgUl0gPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA3IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA2NyA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDcyIDcyMCBUZCAoU3ludGhldGljIGNvYXN0YWwgb2JzZXJ2YXRpb24gZ3JhbnQuKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA3IDAgUiA+PiA+PiAvQ29udGVudHMgNiAwIFIgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0xlbmd0aCA5NiA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDcyIDcyMCBUZCAoRXRoaWNzIGFwcHJvdmFsIHdpbGwgYmUgcmVxdWVzdGVkOyBhcHByb3ZhbCBoYXMgbm90IGJlZW4gZ3JhbnRlZC4pIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvVHlwZSAvRm9udCAvU3VidHlwZSAvVHlwZTEgL0Jhc2VGb250IC9IZWx2ZXRpY2EgPj4KZW5kb2JqCnhyZWYKMCA4CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMjEgMDAwMDAgbiAKMDAwMDAwMDI0NyAwMDAwMCBuIAowMDAwMDAwMzY0IDAwMDAwIG4gCjAwMDAwMDA0OTAgMDAwMDAgbiAKMDAwMDAwMDYzNiAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDggL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjcwNgolJUVPRg==', 'base64');

    for (const scenario of [
      { recordType: 'demoRdmp', withRecord: false },
      { recordType: 'demoRdmp', withRecord: true },
      { recordType: 'researchActivity', withRecord: false },
    ]) {
      const key = `document-source-${scenario.recordType}-${scenario.withRecord}-${randomUUID()}`.toLowerCase();
      sourceTestKeys.push(key);
      const formName = `${scenario.recordType}-1.0-draft`;
      const definition: GenerationProfileDefinitionV1 = {
        purpose: 'Synthetic source capability test', systemInstructions: 'Use supplied project evidence.',
        sourceSlots: scenario.withRecord ? [{ id: 'activity', recordType: 'researchActivity', required: false, allowedPaths: ['/title'], maxBytes: 1024 }] : [],
        documentSources: { formats: ['pdf', 'docx', 'txt'], maxFiles: 5, maxFileBytes: 5242880, maxTextBytes: 64000 },
        questions: [],
        targetFields: [{ id: 'title', metadataPointer: '/title', expectedComponentClasses: ['SimpleInputComponent'], output: { kind: 'string', maxLength: 250 }, operation: 'fill', grounding: 'sourceRequired' }],
        knowledgeCollectionVersionIds: [], modelDeploymentId: deployment.id,
        contextLimits: { totalBytes: 16000, maxKnowledgeChunks: 0, maxChunkBytes: 4000 },
      };
      const profile = await GenerationProfileService.create(actor.brandId, { key, name: key, definition }, actor.userId);
      await GenerationProfileService.publish(actor.brandId, profile.version.id, actor.userId);
      await createBinding(actor.brandId, {
        key, name: key, enabled: true, profileId: profile.profile.id,
        ...(scenario.withRecord ? { sourceRecordType: 'researchActivity', sourceRelationship: { sourceSlotId: 'activity', metadataPointer: '/researchActivity/oid' } } : {}),
        targetRecordType: scenario.recordType, targetFormName: formName, targetStartingWorkflowStage: 'draft', targetMode: 'create',
        allowedRoles: ['Admin'], action: { kind: 'generation.launch', labelKey: 'generation-use-documents' },
        allowMultipleTargetsPerSource: true, maxSuccessfulRunsPerIntent: 1, createdBy: actor.userId, updatedBy: actor.userId,
      });
      const launch = await api.launch(key);
      createdRunIds.push(launch.runId);
      const session = await api.resolveTargetSession(actor, launch.runId, scenario.recordType, formName);
      expect(session.initialValues.length).to.equal(0);
      const launches = await api.resolveCreateLaunches(actor, scenario.recordType, formName);
      expect(launches.find((item: { bindingKey: string }) => item.bindingKey === key).allowDocumentsOnly).to.equal(true);
      const uploadResponse = await http.post(`/default/rdmp/generation/runs/${launch.runId}/documents`)
        .set('X-CSRF-Token', csrf)
        .set('X-Source', 'jsclient').set('X-ReDBox-Api-Version', '2.0')
        .attach('document', bytes, { filename: 'grant.pdf', contentType: 'application/pdf' }).expect(201);
      const uploaded = uploadResponse.body.data;
      expect(uploaded.documents).to.have.length(1);
      const documentId = uploaded.documents[0].id;
      const removable = await http.post(`/default/rdmp/generation/runs/${launch.runId}/documents`)
        .set('X-CSRF-Token', csrf)
        .set('X-Source', 'jsclient').set('X-ReDBox-Api-Version', '2.0')
        .attach('document', Buffer.from('Temporary supplementary note'), { filename: 'note.txt', contentType: 'text/plain' }).expect(201);
      const note = removable.body.data.documents.find((item: { name: string }) => item.name === 'note.txt');
      await http.delete(`/default/rdmp/generation/runs/${launch.runId}/documents/${note.id}`)
        .set('X-CSRF-Token', csrf)
        .set('X-Source', 'jsclient').set('X-ReDBox-Api-Version', '2.0').expect(200);
      await expectRejected(other.addDocument(launch.runId, async () => ({ filename: 'grant.pdf', bytes: Buffer.from(bytes) })), 'GENERATION_ACTION_NOT_AVAILABLE');
      // Keep the authenticated principal fixed and move only our draft across the tenant boundary.
      const db = await mongoDatabase(current().owner, 'mongodb');
      const collection = db.collection('generationrun');
      const draft = await collection.findOne({ brandId: actor.brandId, initiatedByUserId: actor.userId, bindingId: (await fixtureRow('GenerationBinding', { brandId: actor.brandId, key })).id });
      if (!draft || String(draft._id) !== launch.runId) throw new Error('Missing owned draft');
      const foreign = 'wrong-brand-' + randomUUID();
      try {
        expect((await collection.updateOne({ _id: draft._id, brandId: actor.brandId }, { $set: { brandId: foreign } })).matchedCount).to.equal(1);
        expect(await runs.run({ id: launch.runId, brandId: foreign })).to.exist;
        await expectRejected(api.getRun(launch.runId), 'GENERATION_ACTION_NOT_AVAILABLE');
      } finally {
        await collection.updateOne({ _id: draft._id, brandId: foreign }, { $set: { brandId: actor.brandId } });
        expect(await runs.run({ id: launch.runId, brandId: actor.brandId })).to.exist;
      }
      const execution = { answers: [], targetForm: { recordType: scenario.recordType, formName, mode: 'create' }, targetDraft: {}, documentIds: [documentId], ...(scenario.withRecord ? { sourceOid } : {}) };
      await expectRejected(api.execute(launch.runId, execution), 'GENERATION_DOCUMENT_REVIEW_REQUIRED');
      await expectRejected(api.execute(launch.runId, { ...execution, documentsReviewed: true, documentIds: ['another-runs-document'] }), 'GENERATION_SOURCE_FORBIDDEN');
      await api.execute(launch.runId, { ...execution, documentsReviewed: true });
      const completed = await waitForRun(launch.runId, ['completed', 'failed'], 60000);
      expect(completed.status, completed.errorSummary).to.equal('completed');
      const view = await api.getRun(launch.runId);
      const item = view.result.items[0];
      expect(item.reviewRequired).to.equal(true);
      expect(item.evidence.some((evidence: { label: string }) => evidence.label === 'grant.pdf — Page 2')).to.equal(true);
      expect(item.evidence.some((evidence: { id: string }) => evidence.id.startsWith('source:'))).to.equal(scenario.withRecord);
      const metadata = { title: item.value, ...(scenario.withRecord ? { researchActivity: { oid: sourceOid } } : {}) };
      const recordType = await firstValueFrom(service('RecordTypesService').get(brand, scenario.recordType));
      if (await fixtureRow('Record', { redboxOid: key })) throw new Error('Occupied generation target');
      createdTargetOids.push(key);
      const saved = await service('RecordsService').create(brand, {
        redboxOid: key, metadata, workflow: { stage: 'draft', name: 'Draft' },
        metaMetadata: { type: scenario.recordType, packageType: scenario.recordType, brandId: actor.brandId, createdBy: actor.username, searchCore: 'default', form: formName, attachmentFields: [] },
        authorization: { edit: [actor.username], view: [], editRoles: ['Admin'], viewRoles: ['Admin'] },
      }, recordType, user, false, false);
      expect(saved.isSuccessful()).to.equal(true);
      createdTargetOids.push(String(saved.oid));
      await api.commit(launch.runId, { targetOid: saved.oid, candidateDigest: view.result.candidateDigest, appliedFieldIds: view.result.items.map((item: { fieldId: string }) => item.fieldId), reviewedFieldIds: ['title'] });
      expect(await fixtureRow('GenerationRunArtifact', { brandId: actor.brandId, runId: launch.runId })).to.equal(null);
      const provenance = await api.getProvenance(saved.oid);
      expect(provenance.fields[0].evidence).to.deep.equal(item.evidence);
      expect(provenance.fields[0].reviewRequired).to.equal(false);
      expect(completed.sourceRefs.length).to.equal(scenario.withRecord ? 1 : 0);
    }
  });
});

async function waitForRun(runId: string, statuses: string[], timeoutMs: number): Promise<any> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const run = await fixtureRow('GenerationRun', { id: runId });
    if (run && statuses.includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for generation run ${runId}`);
}

async function expectRejected(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected rejection ${code}`);
  } catch (error) {
    expect((error as { code?: string }).code).to.equal(code);
  }
}
