const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MongoClient, ObjectId } = require('mongodb');
const { firstValueFrom, of } = require('rxjs');
const { nothingLogger: log } = require('@researchdatabox/sails-ng-common');
// Initialize the compiled application exports before loading the service modules.
require('../../dist/application');
const { storagePorts } = require('./storage-ports.cjs');
const runtime = require('../../dist/persistence/runtime');
const identity = require('../../dist/persistence/identity/runtime');
const storage = require('../../dist/persistence/storage/runtime');
const { ensureStoragePersistenceIndexes } = require('../../dist/persistence/storage/preflight');
const { AuthenticationAccounts } = require('../../dist/authentication');
const { Users } = require('../../dist/identity/Users').Services;
const { Records } = require('../../dist/records/Records').Services;
const { FigshareSourceIntents } = require('../../dist/records/FigshareSourceIntents');
const { record } = require('../../dist/config/record.config');
const { jsonld } = require('../../dist/config/jsonld.config');
const { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } = require('../../dist/RecordStorageConcurrency');

const local = { id: String(new ObjectId()), name: 'local' };
const foreign = { id: String(new ObjectId()), name: 'foreign' };
const type = { name: 'plan', searchable: false, concurrentModification: { mode: 'strict' } };
const stage = {
  name: 'draft',
  starting: true,
  config: { form: 'edit', authorization: { editRoles: [], viewRoles: [] } },
};

const recordTypes = { get: () => of(type) };
const forms = {
  getFormByName: (name, _active, brandId) =>
    of({
      name,
      branding: brandId,
      configuration: { name, componentDefinitions: [] },
      attachmentFields: [],
    }),
  getForm: async () => ({ name: 'edit' }),
};

function pipeline(storageService, repository) {
  const brand = id => [local, foreign].find(item => item.id === id);
  const intents = new FigshareSourceIntents({ log, config: () => ({ processing: { enabled: false } }) });
  return new Records({
    log,
    config: { record: structuredClone(record), jsonld },
    storageService,
    repository,
    branding: { getDefault: () => local, getBrandById: brand, getBrand: brand },
    recordTypes,
    workflows: {
      getFirst: () => of(stage),
      get: () => of(stage),
      getAllForRecordType: () => of([stage]),
      getAllForRecordTypeIncludingHidden: () => of([stage]),
    },
    forms,
    validation: {
      resolve: async () => ({ status: 'unresolved', shouldBlock: false, mode: 'shadow', diagnostics: [] }),
    },
    searchService: { index: async () => true },
    datastreamService: { listDatastreams: async () => [] },
    translation: { t: key => key },
    evaluateContextVariables: () => ({}),
    emitSecurityEvent: async () => {},
    prepareSourceIntent: intents.prepareSourceIntent.bind(intents),
    wakeFigshareRecord: async () => {},
  });
}

function permissions(overrides) {
  return {
    edit: ['owner'],
    view: ['reader'],
    editRoles: ['edit-role'],
    viewRoles: ['view-role'],
    editPending: ['keep-edit'],
    viewPending: ['keep-view'],
    ...overrides,
  };
}

// Observe the actual conditional write. A second Records instance on the same
// guarded adapter commits after the candidate was computed and before dispatch.
function observe(adapter, competitor) {
  const attempts = [];
  const remaining = new Map();
  const service = Object.create(adapter);
  service.updateMeta = async (brand, oid, candidate, user, options) => {
    const expected = options.precondition.expectedRevision;
    if (remaining.get(oid) > 0) {
      remaining.set(oid, remaining.get(oid) - 1);
      const current = await competitor.getMeta(oid);
      assert.equal(current.revision, expected);
      current.metadata.concurrent = expected + 1;
      current.authorization.view.push('concurrent-' + expected);
      const saved = await competitor.updateMetaInternal({
        actor: { kind: 'service', id: 'qualification.competitor' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        oid,
        record: current,
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
      });
      assert.equal(saved.wasPersisted(), true, JSON.stringify(saved));
      assert.equal((await competitor.getMeta(oid)).revision, expected + 1);
    }
    const result = await adapter.updateMeta(brand, oid, candidate, user, options);
    attempts.push({ oid, expected, request: options.requestId, result });
    return result;
  };
  return { service, remaining, attempts };
}

test('owned account and record writes on private Mongo', { timeout: 30000 }, async t => {
  const url = process.env.RB_RECORD_IDENTITY_MONGO_URL;
  assert.match(url, /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/rb_record_identity$/);
  assert.equal(new URL(url).href, url);
  const client = new MongoClient(url);
  const db = client.db();
  const ready = [];
  const owner = {
    config: { datastores: { mongodb: { url }, redboxStorage: { url } } },
    log,
    emit: name => ready.push(name),
  };
  const callbacks = [],
    events = [],
    responses = [];
  let records, competitor, users;
  assert.equal(Object.hasOwn(global, 'sails'), false);
  assert.equal(Object.hasOwn(global, '_'), false);
  try {
    await client.connect();
    assert.deepEqual(await db.listCollections().toArray(), [], 'requires a fresh disposable database');
    const { createPrismaStorage } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage');
    const {
      ensurePrismaStagedStorageIndexes,
    } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/preflight');
    runtime.initializeOwnedPersistence(owner);
    for (const ensure of [ensurePrismaStagedStorageIndexes, ensureStoragePersistenceIndexes, runtime.ensureIdentityPersistenceIndexes]) {
      const reports = await ensure(owner);
      assert.ok(reports.length && reports.every(report => report.index === 'ready'));
    }
    await storage.initializeOwnedStoragePersistence(owner);
    await identity.initializeOwnedIdentityPersistence(owner, {
      async assignPendingAccess(user) {
        const entry = { id: user.id, email: user.email };
        callbacks.push(entry);
        try {
          entry.count = await users.findAndAssignAccessToRecords(user.email, user.id);
        } catch (error) {
          // The repository sanitizes callback failures after committing the user.
          t.diagnostic(String(error));
          throw error;
        }
        return entry.count;
      },
    });
    const adapter = await createPrismaStorage(owner, storagePorts(log, recordTypes, forms));
    assert.deepEqual(ready, []);
    assert.ok(RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION);
    assert.equal(adapter.getCapabilities().recordConcurrency, RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION);
    const repo = identity.getIdentityRepositories(owner);
    const repository = storage.getStorageRepositories(owner);
    competitor = pipeline(adapter, repository);
    const { service, remaining, attempts } = observe(adapter, competitor);
    records = pipeline(service, repository);
    const accounts = new AuthenticationAccounts({
      repository: repo,
      defaultBrand: () => ({ roles: [] }),
      authConfig: () => ({}),
      event() {},
    });
    users = new Users({
      repository: repo,
      accounts,
      log,
      emitSecurityEvent: async (...args) => events.push(args),
      recordAccess: {
        storage: repository,
        records: {
          mutateMetaInternal: options => records.mutateMetaInternal(options),
          async provideUserAccessAndRemovePendingAccess(...args) {
            const response = await records.provideUserAccessAndRemovePendingAccess(...args);
            if (!response.wasPersisted()) t.diagnostic(JSON.stringify(response.problems));
            responses.push(response);
            return response;
          },
        },
      },
    });
    const account = (username, email, extra = {}) =>
      repo.create('user', { name: username, type: 'local', username, email, ...extra });
    const read = redboxOid => db.collection('record').findOne({ redboxOid });
    async function seed(redboxOid, grants, brand = local) {
      const result = await adapter.create(
        brand,
        {
          redboxOid,
          metadata: { title: redboxOid, untouched: { marker: 'original' } },
          metaMetadata: {
            type: type.name,
            form: 'edit',
            brandId: brand.id,
            createdBy: 'owner',
            searchCore: 'plan',
            attachmentFields: [],
          },
          workflow: { stage: 'draft', stageLabel: 'Draft' },
          authorization: permissions(grants),
        },
        type
      );
      assert.equal(result.applicationState, 'applied', JSON.stringify(result));
      const row = await read(redboxOid);
      assert.equal(row.revision, 0);
      assert.ok(row.incarnationId);
      assert.deepEqual(row.authorization, permissions(grants));
      return row;
    }
    async function check(before, grants, revision = 1, changes = {}) {
      const oid = before.redboxOid;
      const row = await read(oid);
      assert.deepEqual(row._id, before._id);
      assert.equal(row.redboxOid, oid);
      assert.equal(row.incarnationId, before.incarnationId);
      assert.equal(row.metaMetadata.brandId, before.metaMetadata.brandId);
      assert.equal(row.revision, revision);
      assert.deepEqual(row.metadata, { ...before.metadata, ...changes });
      assert.deepEqual(row.authorization, permissions(grants));
      await records.drain();
      await competitor.drain();
      const audits = await adapter.getRecordAudit({ oid });
      assert.equal(audits.length, revision);
      assert.deepEqual(
        audits.map(a => a.record.revision).sort(),
        Array.from({ length: revision }, (_, i) => i + 1)
      );
      assert.ok(audits.every(a => a.action === 'updated' && a.redboxOid === oid));
      const latest = audits.find(a => a.record.revision === revision);
      assert.deepEqual(latest.record.authorization, row.authorization);
      assert.deepEqual(latest.record.metadata, row.metadata);
    }

    await t.test('normal creation publishes the persisted revision in audit history', async () => {
      const oid = 'created';
      const saved = await records.create(
        local,
        {
          redboxOid: oid,
          metadata: { title: 'New plan' },
        },
        type,
        { username: 'owner' },
        false,
        false
      );
      assert.ok(saved.wasPersisted(), JSON.stringify(saved));
      await records.drain();
      const row = await read(oid);
      assert.equal(row.revision, 0);
      const history = await adapter.getRecordAudit({ oid });
      assert.equal(history.length, 1);
      assert.equal(history[0].action, 'created');
      assert.equal(history[0].record.revision, row.revision);
      assert.equal(history[0].record.redboxOid, oid);
    });

    await t.test('creation assigns exact pending values globally and retains existing grants', async () => {
      const email = 'initial@example.invalid';
      const name = 'Member Name';
      const edit = await seed('edit', { editPending: [email, 'keep-edit', email], viewPending: [' ' + email] });
      const view = await seed('view', { viewPending: [email], view: ['reader', name] }, foreign);
      const both = await seed('both', { editPending: [email], viewPending: ['keep-view', email] });
      const other = await seed('lookalike', { viewPending: [email.toUpperCase(), email + ' '] });
      const primary = await account(name, email);
      assert.deepEqual(callbacks.splice(0), [{ id: primary.id, email, count: 3 }]);
      assert.equal(await users.findAndAssignAccessToRecords(email, primary.id), 0);
      await check(edit, { edit: ['owner', name], viewPending: [' ' + email] });
      await check(view, { view: ['reader', name], viewPending: [] });
      await check(both, { edit: ['owner', name], view: ['reader', name], editPending: [] });
      assert.deepEqual(await read('lookalike'), other);
      assert.equal(await users.findAndAssignAccessToRecords(' ' + email, primary.id), 1);
      await check(edit, { edit: ['owner', name], view: ['reader', name], viewPending: [] }, 2);
      const literal = 'pending with spaces';
      const linked = await seed('linked', { viewPending: [literal, 'pending  with spaces'] });
      const alias = await account('alias', literal, {
        linkedPrimaryUserId: primary.id,
        accountLinkState: 'linked-alias',
      });
      assert.deepEqual(callbacks.splice(0), [{ id: alias.id, email: literal, count: 1 }]);
      await check(linked, { view: ['reader', name], viewPending: ['pending  with spaces'] });
      assert.equal(responses.length, 5);
      assert.ok(responses.every(response => response.wasPersisted()));
    });

    await t.test('linking rewrites only local direct and literal email grants, roles, history and audit', async () => {
      const email = 'a.+b@example.invalid';
      const primary = await account('primary', 'primary@example.invalid');
      const secondary = await account('secondary', email);
      const unrelated = await account('unrelated', 'unrelated@example.invalid');
      assert.deepEqual(
        callbacks.splice(0).map(entry => entry.count),
        [0, 0, 0]
      );
      const role = (name, branding) => repo.create('role', { name, branding });
      const member = await role('Member', local.id);
      const editor = await role('Editor', local.id);
      const outside = await role('Outside', foreign.id);
      await repo.addMemberships('user', primary.id, [member.id]);
      await repo.addMemberships('user', secondary.id, [member.id, editor.id]);
      await repo.addMemberships('user', unrelated.id, [outside.id]);
      const direct = await seed('direct', { edit: ['owner', 'secondary'], view: ['secondary', 'reader', 'primary'] });
      const pending = await seed('pending', { viewPending: [email.toUpperCase(), 'keep-view', email] });
      const near = await seed('near', { editPending: ['aZZb@example.invalid', 'prefix' + email, email + ' '] });
      const remote = await seed('remote', { edit: ['secondary'], viewPending: [email] }, foreign);
      const summary = await firstValueFrom(users.linkAccounts(primary.id, secondary.id, 'operator', local.id));
      assert.deepEqual(summary.impact, { rolesMerged: 1, recordsRewritten: 2 });
      assert.deepEqual(
        summary.linkedAccounts.map(item => item.id),
        [secondary.id]
      );
      assert.deepEqual(callbacks, []);
      await check(direct, { edit: ['owner', 'primary'], view: ['reader', 'primary'] });
      await check(pending, { view: ['reader', 'primary'] });
      assert.deepEqual(await read('near'), near);
      assert.deepEqual(await read('remote'), remote);
      const alias = await repo.one('user', { id: secondary.id });
      assert.equal(alias.linkedPrimaryUserId, primary.id);
      assert.equal(alias.accountLinkState, 'linked-alias');
      assert.equal((await firstValueFrom(users.getEffectiveUser(alias))).id, primary.id);
      async function roles(user) {
        return (await repo.one('user', { id: user.id }, { populate: ['roles'] })).roles.map(r => r.id).sort();
      }
      assert.deepEqual(await roles(primary), [editor.id, member.id].sort());
      assert.deepEqual(await roles(secondary), []);
      assert.deepEqual(await roles(unrelated), [outside.id]);
      const links = await repo.list('userlink', { secondaryUserId: secondary.id });
      assert.equal(links.length, 1);
      const link = {
        primaryUserId: primary.id,
        primaryUsername: primary.username,
        secondaryUserId: secondary.id,
        secondaryUsername: secondary.username,
        brandId: local.id,
      };
      for (const [key, value] of Object.entries({ ...link, status: 'active', createdBy: 'operator' })) {
        assert.equal(links[0][key], value);
      }
      const audits = await repo.list('useraudit', { action: 'link-accounts' });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].user.username, 'operator');
      assert.deepEqual(JSON.parse(audits[0].additionalContext), { ...link, ...summary.impact });
      assert.equal(events.length, 1);
      assert.deepEqual(events[0].slice(1), ['link-accounts', { ...link, ...summary.impact }]);
      // Ordinary assignment via the linked account still searches across brands.
      assert.equal(await users.findAndAssignAccessToRecords(email, alias.id), 1);
      await check(remote, { edit: ['secondary'], viewPending: [], view: ['reader', 'primary'] });
    });

    for (const exhausted of [false, true]) {
      const oid = exhausted ? 'exhausted' : 'recomputed';
      await t.test(
        exhausted ? 'three real conflicts fail without granting access' : 'a fresh request retains a competing edit',
        async () => {
          const email = oid + '@example.invalid';
          const user = await account(oid, email);
          assert.deepEqual(callbacks.splice(0), [{ id: user.id, email, count: 0 }]);
          const before = await seed(oid, { editPending: [email] });
          remaining.set(oid, exhausted ? 3 : 1);
          const assignment = users.findAndAssignAccessToRecords(email, user.id);
          if (exhausted) await assert.rejects(assignment, /Pending record access mutation failed/);
          else assert.equal(await assignment, 1);
          const writes = attempts.filter(entry => entry.oid === oid);
          assert.deepEqual(
            writes.map(entry => entry.expected),
            exhausted ? [0, 1, 2] : [0, 1]
          );
          assert.equal(new Set(writes.map(entry => entry.request)).size, writes.length);
          for (const { request, result } of writes) {
            assert.ok(request);
            assert.equal(result.requestId, request);
          }
          for (const { result } of exhausted ? writes : writes.slice(0, 1)) {
            assert.equal(result.applicationState, 'not-applied');
            assert.equal(result.nonApplicationReason, 'stale-revision');
            assert.equal(result.success, false);
          }
          const response = responses.at(-1);
          assert.equal(response.requestId, writes.at(-1).request);
          assert.equal(response.wasPersisted(), !exhausted);
          if (exhausted) {
            assert.equal(response.outcome, 'not-saved');
            assert.ok(
              response.problems.some(problem => problem.issues.some(issue => issue.code === 'record-revision-stale'))
            );
            await check(
              before,
              {
                editPending: [email],
                view: ['reader', 'concurrent-0', 'concurrent-1', 'concurrent-2'],
              },
              3,
              { concurrent: 3 }
            );
          } else {
            assert.equal(writes[1].result.applicationState, 'applied');
            assert.equal(writes[1].result.committedRevision, 2);
            await check(
              before,
              {
                edit: ['owner', oid],
                editPending: [],
                view: ['reader', 'concurrent-0'],
              },
              2,
              { concurrent: 1 }
            );
          }
          t.diagnostic(
            JSON.stringify(
              writes.map(({ expected, request, result }) => ({
                oid,
                expected,
                request,
                state: result.applicationState,
                reason: result.nonApplicationReason,
                revision: result.committedRevision,
              }))
            )
          );
        }
      );
    }
  } finally {
    try {
      await Promise.all([records?.close(), competitor?.close()]);
    } finally {
      try {
        await runtime.cleanupPersistence(owner);
        assert.equal(Object.hasOwn(global, 'sails'), false);
        assert.equal(owner.config.beforeShutdown, undefined);
        assert.deepEqual(runtime.persistenceStatus(owner), {
          ready: false,
          cleanupPending: false,
          resources: [],
          operations: 0,
          prismaClients: 0,
          pools: 0,
        });
      } finally {
        await client.close();
      }
    }
  }
});
