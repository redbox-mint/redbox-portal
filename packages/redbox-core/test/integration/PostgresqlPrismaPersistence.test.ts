import { verifyRecordRenditions } from '../helpers/recordRenditions.js';
import { verifyFigshareReview } from '../helpers/figshareAdministration.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { I18nEntries } from '../../src/translations/I18nEntries.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import { sourcePath } from '../support/source-paths.js';
import { withCacheClaim } from '../../src/persistence/cache/claims.js';
import { getPartyImportStore } from '../../src/persistence/cache/runtime.js';
import { initializeCachePersistence, getCacheEntryRepository } from '../../src/persistence/cache/runtime.js';
import {
  initializeMigrationPersistence,
  getMigrationLedgerRepository,
} from '../../src/persistence/migration/runtime.js';
import { postgresqlDatabase, postgresqlPrismaDatabase } from '../../src/persistence/postgresqlRuntime.js';
import { cleanupPersistence, initializePersistence, persistenceStatus } from '../../src/persistence/runtime.js';
import { postgresqlRecordDocuments } from '../../src/persistence/storage/PostgresqlRecordDocuments.js';
import { inspectPostgresqlRecords } from '../../src/persistence/storage/postgresqlRecords.js';
import { initializeReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime.js';
import { executeNamedQuery } from '../../src/persistence/reference/NamedQueryExecution.js';
import { postgresqlCounterRepository } from '../../src/persistence/storage/PostgresqlCounterRepository.js';
import {
  getConfigurationRepositories,
  initializeConfigurationPersistence,
} from '../../src/persistence/configuration/runtime.js';

import { postgresqlRepositoryGroups } from '../../src/persistence/prisma/postgresqlSelection.js';
import { initializeBrandingPersistence, getBrandingRepository } from '../../src/persistence/branding/runtime.js';
import { initializeIdentityPersistence, getIdentityRepositories } from '../../src/persistence/identity/runtime.js';
import { initializeProgressPersistence, getProgressRepositories } from '../../src/persistence/progress/runtime.js';
import { initializeHarvestPersistence, getHarvestRepositories } from '../../src/persistence/harvest/runtime.js';
import { initializeFigsharePersistence, getFigshareSyncRepository } from '../../src/persistence/figshare/runtime.js';
import {
  initializeVocabularyPersistence,
  getVocabularyRepositories,
} from '../../src/persistence/vocabulary/runtime.js';
import { initializeSiemPersistence, getSiemRepository } from '../../src/persistence/siem/runtime.js';
import { initializeStoragePersistence, getStorageRepositories } from '../../src/persistence/storage/runtime.js';

const url = process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL;

describe('Prisma PostgreSQL persistence', function () {
  this.timeout(12_000);
  const app = {
    config: { datastores: { postgresql: { url, groups: [...postgresqlRepositoryGroups] } } },
    log: { warn() {} },
  };

  before(function () {
    if (!url) this.skip();
    assert.equal(new URL(url!).pathname, '/redbox_prisma_test');
  });

  afterEach(async () => {
    await cleanupPersistence(app);
    assert.deepEqual(persistenceStatus(app).resources, []);
  });

  it('selects PostgreSQL cache and preserves JSON and timestamps on partial writes', async () => {
    await initializeCachePersistence(app);
    const cache = getCacheEntryRepository(app);
    const name = randomUUID();
    const data = { values: [false, 0, null, { nested: true }] };
    assert.equal(await cache.findByName(name), null);
    try {
      await cache.create({ name, data, ts_added: 1.25 });
      const original = await cache.findByName(name);
      assert(original);
      assert.deepEqual(original.data, data);
      await assert.rejects(cache.create({ name, ts_added: 2 }), { code: 'duplicate-cache-entry' });
      await cache.updateByName(name, { name, ts_added: 2.5 });
      const updated = await cache.findByName(name);
      assert.equal(updated?.ts_added, 2.5);
      assert.equal(updated?.createdAt, original.createdAt);
      assert.deepEqual(updated?.data, data);
      await cache.deleteById(original.id);
      assert.equal(await cache.findByName(name), null);
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      const row = await cache.findByName(name);
      if (row) await cache.deleteById(row.id);
    }
  });

  it('selects PostgreSQL migration history with name uniqueness and numeric ordering', async () => {
    await initializeMigrationPersistence(app);
    const ledger = getMigrationLedgerRepository(app);
    const prefix = randomUUID();
    const names = [prefix + '-first', prefix + '-second'];
    try {
      await ledger.recordExecution({ name: names[1], ranAt: 5000 });
      await ledger.recordExecution({ name: names[0], ranAt: 1000 });
      assert.deepEqual(
        (await ledger.executedNames()).filter(name => name.startsWith(prefix)),
        names
      );
      await assert.rejects(ledger.recordExecution({ name: names[0], ranAt: 2000 }), { code: 'duplicate-migration' });
      assert.equal(await ledger.isExecuted(names[0]), true);
      await ledger.removeExecution(names[0]);
      assert.equal(await ledger.isExecuted(names[0]), false);
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      for (const name of names) await ledger.removeExecution(name);
    }
  });

  it('round-trips a record document and admits one writer at a given revision', async () => {
    await initializePersistence(app);
    const db = await postgresqlPrismaDatabase(app, url!);
    const records = db.orm.redbox.Record;
    const identities = db.orm.redbox.RecordIdentity;
    const id = new ObjectId().toHexString();
    const oid = randomUUID();
    const authorization = { view: ['reader'], edit: ['writer'] };
    try {
      await identities.create({ id: new ObjectId().toHexString(), redboxOid: oid });
      await records.create({
        id,
        redboxOid: oid,
        revision: 1,
        auth_view: authorization.view,
        auth_edit: authorization.edit,
        metadata: { name: 'initial' },
      });
      const change = (name: string) =>
        records.where({ id, revision: 1 }).updateAndCount({ revision: 2, metadata: { name } });
      const results = (await Promise.all([change('first'), change('second')])).toSorted((a, b) => a - b);
      assert.deepEqual(results, [0, 1]);
      const stored = await records.where({ redboxOid: oid }).first();
      assert.equal(stored?.revision, 2);
      assert.deepEqual(stored?.auth_view, authorization.view);
      assert.deepEqual(stored?.auth_edit, authorization.edit);
      const metadata = stored?.metadata;
      assert(metadata && typeof metadata === 'object' && !Array.isArray(metadata));
      const name: unknown = Reflect.get(metadata, 'name');
      assert(name === 'first' || name === 'second');
    } finally {
      await records.where({ id }).deleteAndCount();
      await identities.where({ redboxOid: oid }).deleteAndCount();
    }
  });

  it('preserves record scope, field presence and the atomic lifecycle before-image', async () => {
    await initializePersistence(app);
    const indexes = await inspectPostgresqlRecords(app);
    assert.deepEqual(
      indexes.filter(index => index.name === 'redboxOid foreign key').map(index => index.index),
      ['ready', 'ready']
    );
    const db = await postgresqlPrismaDatabase(app, url!);
    const records = postgresqlRecordDocuments(db, 'record');
    const tombstones = postgresqlRecordDocuments(db, 'deletedrecord');
    const identity = postgresqlRecordDocuments(db, 'recordidentity');
    const oid = randomUUID();
    const scope = { redboxOid: oid, 'metaMetadata.brandId': 'brand', 'authorization.view': { $in: ['reader'] } };
    const pool = postgresqlDatabase(app, url!);
    try {
      for (const table of ['record', 'deletedrecord']) {
        await assert.rejects(
          pool.query(`INSERT INTO redbox.${table} (_id, "redboxOid") VALUES ($1, $2)`, [
            new ObjectId().toHexString(),
            oid,
          ]),
          { code: '23503' }
        );
      }
      await identity.insertOne({ redboxOid: oid, incarnationId: 'incarnation' });
      await assert.rejects(identity.insertOne({ redboxOid: oid }), { code: 'duplicate-record' });
      const harvestSource = {
        algorithm: 'redbox-legacy-harvest-source-v2',
        mode: 'replace',
        metadataHash: 'source',
        actorHash: 'actor',
      };
      await records.insertOne({
        redboxOid: oid,
        harvestSource,
        revision: 0,
        recordVersion: 0,
        incarnationId: 'incarnation',
        harvestId: null,
        metaMetadata: { brandId: 'brand', type: 'data', attachmentFields: [], raid: { custom: true } },
        metadata: { title: 'Example', items: [{ label: 'included' }, { label: 'another' }] },
        authorization: { view: ['reader'], edit: [], editPending: null },
        authorization_view: ['stale-viewer'],
        authorization_edit: ['stale-editor'],
        authorization_editPending: 'pending-editor',
        workflow: { stage: 'draft', stageLabel: null },
      });
      const physical = await db.orm.redbox.Record.where({ redboxOid: oid }).first();
      assert.deepEqual((await records.findOne(scope))?.harvestSource, harvestSource);
      assert.deepEqual(physical?.auth_view, ['reader']);
      assert.deepEqual(physical?.auth_edit, []);
      assert.deepEqual(physical?.auth_edit_pending, ['pending-editor']);
      assert.equal(await records.count({ redboxOid: oid, authorization_view: 'stale-viewer' }), 0);
      const legacyUpdate = await records.findOneAndUpdate(scope, {
        $set: { authorization_view: ['stale-viewer'], authorization_viewPending: 'pending-viewer' },
      });
      assert.deepEqual(legacyUpdate?.authorization, {
        view: ['reader'],
        edit: [],
        editPending: ['pending-editor'],
        viewPending: ['pending-viewer'],
      });
      assert.equal(physical?.workflow_stage, 'draft');
      assert.deepEqual(physical?.workflow_extra, { stageLabel: null });
      assert.equal(physical?.meta_brand_id, 'brand');
      assert.deepEqual(physical?.meta_extra, { raid: { custom: true } });
      const revised = await records.findOneAndUpdate(scope, {
        $set: { 'workflow.stage': 'review', 'authorization.view': ['reader', 'reviewer'] },
        $unset: { 'metaMetadata.attachmentFields': true },
      });
      assert.deepEqual(revised?.workflow, { stage: 'review', stageLabel: null });
      assert.deepEqual(revised?.authorization, {
        view: ['reader', 'reviewer'],
        edit: [],
        editPending: ['pending-editor'],
        viewPending: ['pending-viewer'],
      });
      assert.deepEqual(revised?.metaMetadata, { brandId: 'brand', type: 'data', raid: { custom: true } });
      assert.equal(await records.count(scope), 1);
      assert.equal(await records.count({ ...scope, 'metaMetadata.brandId': 'other' }), 0);
      assert.equal(await records.count({ ...scope, 'authorization.view': { $in: [] } }), 0);
      assert.equal(await records.count({ ...scope, 'metadata.items.label': 'another' }), 1);
      assert.equal(await records.count({ ...scope, 'metadata.title': { $regex: '^example$', $options: 'i' } }), 1);
      assert.equal(await records.count({ ...scope, harvestId: { $exists: true } }), 1);
      const change = (title: string) =>
        records.findOneAndUpdate(
          { ...scope, revision: 0 },
          { $set: { 'metadata.title': title }, $inc: { revision: 1, recordVersion: 1 } }
        );
      const outcomes = await Promise.all([change('first'), change('second')]);
      assert.equal(outcomes.filter(Boolean).length, 1);
      assert.equal(await records.findOneAndDelete({ ...scope, revision: 0 }), null);
      const removed = await records.findOneAndDelete({ ...scope, revision: 1 });
      assert(removed);
      assert.equal(removed.harvestId, null);
      assert.equal(Object.hasOwn(removed, 'notification'), false);
      assert.equal(removed.recordVersion, 1);
      const deletedBy = { brandId: 'brand', id: 'user-id', username: 'deleter' };
      await tombstones.insertOne({
        redboxOid: oid,
        revision: 2,
        deletedRecordMetadata: removed,
        deletedBy,
        dateDeleted: '2026-02-01T00:00:00.000Z',
      });
      const deletion = {
        redboxOid: oid,
        'deletedRecordMetadata.metaMetadata.brandId': 'brand',
        'deletedBy.brandId': 'brand',
        'deletedBy.username': 'deleter',
        dateDeleted: { $gte: '2026-01-31T00:00:00.000Z' },
      };
      assert.equal(await tombstones.count(deletion), 1);
      assert.equal(await tombstones.count({ ...deletion, 'deletedBy.username': 'other' }), 0);
      assert.equal(await tombstones.count({ ...deletion, dateDeleted: { $gte: '2026-02-02T00:00:00.000Z' } }), 0);
      assert.deepEqual((await tombstones.list(deletion, { limit: 1 }))[0].deletedBy, deletedBy);
      assert.deepEqual((await tombstones.findOne({ redboxOid: oid }))?.deletedRecordMetadata, removed);
      assert.equal(await records.findOne(scope), null);
      await assert.rejects(pool.query('DELETE FROM redbox.recordidentity WHERE "redboxOid" = $1', [oid]), {
        code: '23503',
      });
    } finally {
      await records.deleteOne({ redboxOid: oid });
      await tombstones.deleteOne({ redboxOid: oid });
      await identity.deleteOne({ redboxOid: oid });
    }
  });

  it('stores form, workflow and record type definitions and scopes stored queries in PostgreSQL', async () => {
    await initializeReferencePersistence(app);
    const refs = getReferenceRepositories(app);
    const { forms, workflows, recordTypes } = refs;
    const brand = new ObjectId().toHexString();
    const other = new ObjectId().toHexString();
    const name = randomUUID();
    try {
      const form = await forms.createDefinition({ branding: brand, name, configuration: { order: 2 } });
      await forms.createDefinition({ branding: other, name, configuration: { order: 1 } });
      const type = await recordTypes.createDefinition({ branding: brand, name });
      await assert.rejects(recordTypes.createDefinition({ branding: brand, name }), { code: 'E_UNIQUE' });
      const step = await workflows.createDefinition({ name: 'draft', starting: true, recordType: type.id, config: {} });
      await workflows.attachForm(step.id, form.id);
      assert.deepEqual(
        (await refs.workflowForms(type.id)).map(step => step.form),
        [form]
      );
      assert.deepEqual(await forms.findByIds([form.id]), [form]);
      assert.deepEqual(await forms.findByIds([]), []);
      const page = await executeNamedQuery(
        app,
        {
          target: 'form',
          tenant: brand,
          expression: { name },
          sort: [{ 'configuration.order': 'ASC' }],
          rows: 5,
          start: 0,
          select: ['name'],
        },
        true
      );
      assert.equal(page.total, 1);
      assert.deepEqual(page.records, [{ id: form.id, name }]);
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      // Dedicated integration database; only remove the rows tagged by this test.
      const pool = postgresqlDatabase(app, url!);
      await pool.query(
        'DELETE FROM redbox.workflowstep WHERE "recordType" IN (SELECT _id FROM redbox.recordtype WHERE branding = $1)',
        [brand]
      );
      await recordTypes.removeForBrand(brand);
      await forms.removeByName(name, brand);
      await forms.removeByName(name, other);
    }
  });

  it('preserves translation metadata, dotted keys and preview state in PostgreSQL', async () => {
    await initializeConfigurationPersistence(app);
    const repository = getConfigurationRepositories(app);
    const brand = Object.assign(new BrandingModel(), { id: new ObjectId().toHexString() });
    const reloads: string[] = [];
    const entries = new I18nEntries({
      repository,
      localesDirectory: sourcePath(import.meta.dirname, '../../../../language-defaults'),
      log: nothingLogger,
      getBrand: () => brand,
      getBrandById: () => brand,
      reloadResources: id => {
        reloads.push(id);
      },
    });
    const target = [brand, 'zz', 'translation'] as const;
    try {
      await entries.setBundle(...target, { label: 'Parent', 'label.help': 'Help' }, 'Fixture');
      const before = await entries.listEntries(...target);
      assert.equal(before.length, 2);
      reloads.length = 0;
      assert.deepEqual(await entries.updateDisplayName(...target, 'Renamed'), {
        locale: 'zz',
        namespace: 'translation',
        displayName: 'Renamed',
      });
      assert.deepEqual(await entries.listEntries(...target), before);
      assert.deepEqual(reloads, []);
      const json = JSON.stringify({ label: 'Changed', 'label.help': 'Help', unknown: 'Ignored' });
      const preview = await entries.previewImport(...target, json);
      assert.equal(preview.counts.unknown, 1);
      const applied = await entries.applyImport(...target, json, false, preview.previewToken);
      assert.equal(applied.applied, 1);
      assert.equal(applied.failed, 0);
      assert.deepEqual(reloads, [brand.id]);
      assert.deepEqual(await entries.exportBundle(...target), { label: 'Changed', 'label.help': 'Help' });
      await assert.rejects(entries.applyImport(...target, json, false, preview.previewToken), { status: 409 });
      assert(await entries.revertEntry(...target, 'menu-admin'));
      assert.equal(
        (await entries.editorEntries(...target))?.find(row => row.key === 'menu-admin')?.provenance,
        'default'
      );
      assert.equal((await entries.getBundle(...target))?.displayName, 'Renamed');
    } finally {
      const pool = postgresqlDatabase(app, url!);
      await pool.query('DELETE FROM redbox.i18ntranslation WHERE branding = $1', [brand.id]);
      await pool.query('DELETE FROM redbox.i18nbundle WHERE branding = $1', [brand.id]);
    }
  });

  it('stores configuration, translation batches and fenced leases in PostgreSQL', async () => {
    await initializeConfigurationPersistence(app);
    const { appConfigs, dashboards, translations, secretLeases } = getConfigurationRepositories(app);
    const brand = new ObjectId().toHexString();
    const name = randomUUID();
    const now = Date.now();
    const configData = { schemaVersion: 1 as const, workflows: {}, views: {}, contexts: {} };
    try {
      await appConfigs.createConfiguration({ branding: brand, configKey: name, configData: { enabled: false } });
      assert.deepEqual((await appConfigs.replaceForBrandAndKey(brand, name, { enabled: true }))?.configData, {
        enabled: true,
      });
      await dashboards.createAggregate({ branding: brand, revision: 0, configData });
      const contenders = await Promise.all([
        dashboards.compareAndSwap(brand, 0, { revision: 1, configData }),
        dashboards.compareAndSwap(brand, 0, { revision: 1, configData }),
      ]);
      assert.deepEqual(
        contenders.toSorted((a, b) => Number(a) - Number(b)),
        [false, true]
      );

      await translations.addEntries([
        { branding: brand, locale: 'en', key: 'test[.a', value: 'A' },
        { branding: brand, locale: 'en', key: 'test[.b', value: 'B' },
        { branding: brand, locale: 'en', key: 'unrelated', value: 'C' },
      ]);
      assert.deepEqual(
        (await translations.listForLocale(brand, 'en', 'translation', 'test[.', true)).map(entry => entry.value),
        ['A', 'B']
      );
      await secretLeases.acquire(name, 'first', now, now + 1000);
      await assert.rejects(secretLeases.acquire(name, 'second', now, now + 2000), { code: 'E_UNIQUE' });
      await secretLeases.acquire(name, 'second', now + 1000, now + 3000);
      assert.equal(await secretLeases.publishToken(name, 'first', now + 1001, 'stale'), false);
      assert.equal(await secretLeases.publishToken(name, 'second', now + 1001, 'current'), true);
      assert.equal((await secretLeases.inspect(name))?.cacheToken, 'current');
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      await appConfigs.removeForBrandAndKey(brand, name);
      const pool = postgresqlDatabase(app, url!);
      await pool.query('DELETE FROM redbox.dashboardconfiguration WHERE branding = $1', [brand]);
      await pool.query('DELETE FROM redbox.i18ntranslation WHERE branding = $1', [brand]);
      await pool.query('DELETE FROM redbox.appconfigsecretlocks WHERE _id = $1', [name]);
    }
  });

  it('allocates each PostgreSQL counter value once and refuses a competing brand', async () => {
    await initializePersistence(app);
    const pool = postgresqlDatabase(app, url!);
    const counter = postgresqlCounterRepository(await postgresqlPrismaDatabase(app, url!));
    const brand = new ObjectId().toHexString();
    const name = randomUUID();
    try {
      const results = await Promise.all(Array.from({ length: 32 }, () => counter.incrementGlobal(name, brand)));
      assert.deepEqual(
        results.sort((a, b) => a - b),
        Array.from({ length: 32 }, (_, index) => index + 1)
      );
      await assert.rejects(counter.incrementGlobal(name, new ObjectId().toHexString()), { code: 'storage-validation' });
      assert.equal(await counter.incrementGlobal(name, brand), 33);
    } finally {
      await pool.query('DELETE FROM redbox.counter WHERE name = $1', [name]);
    }
  });

  it('persists branding, identity memberships and progress without a MongoDB pool', async () => {
    await initializeBrandingPersistence(app);
    await initializeIdentityPersistence(app);
    await initializeProgressPersistence(app);
    const brands = getBrandingRepository(app);
    const identities = getIdentityRepositories(app);
    const { progress } = getProgressRepositories(app);
    const name = randomUUID();
    const brand = await brands.createBrand({ name });
    const role = await identities.create('role', { name, branding: brand.id });
    const replacement = await identities.create('role', { name: 'replacement-' + name, branding: brand.id });
    const user = await identities.create('user', {
      username: name,
      name: 'Local Admin',
      type: 'local',
      email: name + '@test.invalid',
      password: name,
      roles: [role.id],
    });
    const pool = postgresqlDatabase(app, url!);
    try {
      const populated = await identities.one('user', { username: { startsWith: name } }, { populate: ['roles'] });
      assert.deepEqual(
        populated?.roles?.map(role => Reflect.get(role as object, 'id')),
        [role.id]
      );
      const membership = [user.id, role.id] as const;
      assert.equal((await identities.listBrandUsers(brand.id, [], 'local'))[0].id, user.id);
      assert.deepEqual(await identities.listBrandUsers(brand.id, [], 'oidc'), []);
      await identities.update('role', { id: role.id, branding: brand.id }, { description: 'Custom text' });
      assert.equal((await identities.one('role', { id: role.id }))?.description, 'Custom text');
      assert.equal(await identities.removeRoleMembership(...membership, String(replacement.id)), true);
      assert.equal(await identities.removeRoleMembership(...membership, String(replacement.id)), false);
      assert.equal(await identities.removeRoleMembership(String(user.id), String(replacement.id)), true);
      assert.equal(await identities.removeRoleMembership(String(user.id), String(replacement.id)), false);
      assert.equal(await identities.verifyPassword(String(user.id), name), true);
      assert.equal(Object.hasOwn(populated!, 'password'), false);
      assert.equal((await brands.reviseDraft(brand.id, 0, { draftRevision: 1 }))?.draftRevision, 1);
      assert.equal(await brands.reviseDraft(brand.id, 0, { draftRevision: 1 }), null);
      const row = await progress.startProgress({
        name,
        branding: brand.id,
        started_by: name,
        metadata: { value: false },
      });
      assert.deepEqual((await progress.listProgress({ where: { id: row.id } }))[0].metadata, { value: false });
      await progress.removeProgress({ id: row.id });
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      await identities.removeMemberships('user', user.id, [role.id, replacement.id]);
      await identities.remove('role', { id: replacement.id });
      await identities.remove('user', { id: user.id });
      await identities.remove('role', { id: role.id });
      await pool.query('DELETE FROM redbox.brandingconfig WHERE _id = $1', [brand.id]);
    }
  });

  it('scopes and atomically claims Figshare reviews in PostgreSQL', async () => {
    await initializeFigsharePersistence(app);
    const oid = randomUUID();
    const pool = postgresqlDatabase(app, url!);
    try {
      await verifyFigshareReview(getFigshareSyncRepository(app), oid, 'brand-1');
    } finally {
      await pool.query('DELETE FROM redbox.figshareadminpreview WHERE oid = $1', [oid]);
      await pool.query('DELETE FROM redbox.figsharesync WHERE oid = $1', [oid]);
    }
  });
  it('qualifies PostgreSQL harvest counters, SIEM leases and Figshare revision fences', async () => {
    await initializeHarvestPersistence(app);
    await initializeSiemPersistence(app);
    await initializeFigsharePersistence(app);
    const harvest = getHarvestRepositories(app).runs;
    const siem = getSiemRepository(app);
    const figshare = getFigshareSyncRepository(app);
    const brand = new ObjectId().toHexString();
    const eventId = randomUUID();
    const now = new Date().toISOString();
    const pool = postgresqlDatabase(app, url!);
    const run = await harvest.createRun({
      brandId: brand,
      sourceRunId: eventId,
      sourceName: 'native',
      recordType: 'data',
      startedAt: now,
    });
    assert(run.id);
    try {
      const counters = { totalProcessed: 1, created: 1, updated: 0, deleted: 0, unchanged: 0, failed: 0 };
      await Promise.all(Array.from({ length: 10 }, () => harvest.completeChunkCounters(run, counters, false, now)));
      assert.equal((await harvest.findRun({ id: run.id }))?.totalProcessed, 10);
      const event = {
        eventId,
        brandId: brand,
        eventType: 'record.updated',
        category: 'recordLifecycle',
        severity: 'info',
        occurredAt: now,
        source: 'test',
        deliveryState: 'pending',
      } as const;
      await Promise.all([siem.capture(event), siem.capture(event)]);
      const candidate = await siem.findEvent(eventId, brand);
      assert(candidate);
      const claims = await Promise.all(Array.from({ length: 8 }, () => siem.claimDelivery(candidate, 30_000)));
      assert.equal(claims.filter(Boolean).length, 1);
      const owned = claims.find(value => value !== null)!;
      assert.equal(await siem.saveDelivery({ ...owned, leaseToken: 'stale' }, { deliveryState: 'delivered' }), false);
      assert.equal(await siem.saveDelivery(owned, { deliveryState: 'delivered' }), true);
      await Promise.all([figshare.initialise(eventId, brand), figshare.initialise(eventId, brand)]);
      await figshare.request(eventId, 'sync');
      assert.equal(
        (await figshare.due()).some(row => row.oid === eventId),
        true
      );
      const leases = await Promise.all(
        Array.from({ length: 8 }, (_, i) => figshare.claim(eventId, brand, 'worker-' + i, 30_000))
      );
      assert.equal(leases.filter(Boolean).length, 1);
      await assert.rejects(figshare.change(eventId, () => {}, 'stale'));
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      await harvest.removeRun(run.id);
      await pool.query('DELETE FROM redbox.securityevent WHERE "eventId" = $1', [eventId]);
      await pool.query('DELETE FROM redbox.figsharesync WHERE oid = $1', [eventId]);
    }
  });

  it('atomically consumes party imports and expires only their old previews on PostgreSQL', async () => {
    await initializeCachePersistence(app);
    const store = getPartyImportStore(app);
    const token = randomUUID();
    const name = 'party-import:' + token;
    const other = 'figshare-vocabulary-sync:' + token;
    const stale = 'party-import:' + randomUUID();
    try {
      await store.create({ name, ts_added: 300, data: { hash: 'preview' } });
      await store.create({ name: other, ts_added: 100, data: { owner: token } });
      await store.create({ name: stale, ts_added: 100, data: { hash: 'stale' } });
      await store.expirePartyImports(200);
      assert.equal(await store.findByName(stale), null);
      assert(await store.findByName(other));
      assert.equal(await store.consumePartyImport(token, 'different'), false);
      const results = await Promise.all(Array.from({ length: 8 }, () => store.consumePartyImport(token, 'preview')));
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(await store.findByName(name), null);
    } finally {
      for (const key of [name, other, stale]) {
        const row = await store.findByName(key);
        if (row) await store.deleteById(row.id);
      }
    }
  });

  it('persists Figshare mirror settings, selects due mirrors and excludes concurrent edits in PostgreSQL', async () => {
    await initializeVocabularyPersistence(app);
    await initializeCachePersistence(app);
    const vocabulary = getVocabularyRepositories(app);
    const cache = getCacheEntryRepository(app);
    const branding = new ObjectId().toHexString();
    const name = `figshare-vocabulary-sync:${branding}:public:10`;
    const row = await vocabulary.createSource({
      branding,
      vocabulary: new ObjectId().toHexString(),
      scope: 'public',
      taxonomyId: '10',
      displayName: 'Mirror',
      createdBy: 'admin',
      updatedBy: 'admin',
    });
    const dueAt = '2026-04-01T00:00:00.000Z';
    const due = () => vocabulary.listSources({ branding, dueAt }, { sort: 'nextSyncAt ASC, id ASC', limit: 25 });
    try {
      assert.deepEqual(await due(), []);
      await withCacheClaim(cache, name, branding, async () => {
        await assert.rejects(
          withCacheClaim(cache, name, branding, async () => assert.fail('duplicate claim')),
          { code: 'duplicate-cache-entry' }
        );
        await vocabulary.reviseSource(row.id, { settingsRevision: 1, syncSchedule: 'daily', nextSyncAt: dueAt });
      });
      assert.equal(await cache.findByName(name), null);
      const [scheduled] = await due();
      assert.equal(scheduled.id, row.id);
      assert.equal(scheduled.settingsRevision, 1);
      assert.equal(scheduled.syncSchedule, 'daily');
      await vocabulary.reviseSource(row.id, {
        nextSyncAt: null,
        lastScheduleAttemptAt: dueAt,
        lastScheduleStatus: 'succeeded',
      });
      assert.deepEqual(await due(), []);
      const synced = await vocabulary.getSource({ branding, id: row.id });
      assert.equal(synced?.lastScheduleAttemptAt, dueAt);
      assert.equal(synced?.lastScheduleStatus, 'succeeded');
      assert.equal(synced?.nextSyncAt ?? null, null);
    } finally {
      await vocabulary.removeSource(row.id);
    }
  });

  it('claims and publishes each saved record rendition once', async () => {
    await initializeStoragePersistence(app);
    const key = await verifyRecordRenditions(getStorageRepositories(app).renditions);
    const db = await postgresqlPrismaDatabase(app, url!);
    await db.orm.redbox.RecordRenditionJob.where({ oid: key.oid }).deleteAndCount();
  });

  it('preserves vocabulary extension fields and stores attachment metadata in PostgreSQL', async () => {
    await initializeVocabularyPersistence(app);
    await initializeStoragePersistence(app);
    const vocabulary = getVocabularyRepositories(app);
    const { attachments } = getStorageRepositories(app);
    const brand = new ObjectId().toHexString();
    const oid = randomUUID();
    const storageKey = 'test/' + oid;
    const row = await vocabulary.createVocabulary({ name: oid, slug: oid, branding: brand, extension: { count: 1 } });
    const other = await vocabulary.createVocabulary({
      name: oid + '-foreign',
      slug: oid + '-foreign',
      branding: new ObjectId().toHexString(),
    });
    try {
      const filter = { branding: brand, search: oid };
      assert.equal(await vocabulary.countVocabularies(filter), 1);
      assert.deepEqual(
        (await vocabulary.listVocabularies(filter, { limit: 10, offset: 0 })).map(item => item.id),
        [row.id]
      );
      assert.deepEqual(await vocabulary.listVocabularies(filter, { limit: 10, offset: 1 }), []);
    } finally {
      await vocabulary.removeVocabulary(other.id);
    }
    try {
      const updated = await vocabulary.reviseVocabulary(row.id, { anotherExtension: true });
      assert.deepEqual(Reflect.get(updated!, 'extension'), { count: 1 });
      assert.equal(Reflect.get(updated!, 'anotherExtension'), true);
      const entries = await vocabulary.createEntries([{ vocabulary: row.id, label: 'Value', value: 'Code' }]);
      assert.equal(entries[0].labelLower, 'value');
      await attachments.upsert({ oid, fileId: 'file', storageKey, filename: 'test.txt' });
      assert.equal((await attachments.findOneByStorageKey(storageKey))?.oid, oid);
      assert.equal(persistenceStatus(app).pools, 0);
    } finally {
      await vocabulary.removeVocabularyEntries(row.id);
      await vocabulary.removeVocabulary(row.id);
      const pool = postgresqlDatabase(app, url!);
      await pool.query('DELETE FROM redbox.attachmentmetadata WHERE oid = $1', [oid]);
    }
  });
});
