export {};
const { current, service } = require('../../helpers/portalFixture.cjs');

type Disposal = () => Promise<unknown>;
const disposals: Disposal[] = [];
async function release() {
  const failures: unknown[] = [];
  for (const dispose of disposals.splice(0).reverse()) {
    try { await dispose(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Suite cleanup failed');
}

const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');

const brands = () => persistence.getBrandingRepository(current().owner);

async function preserveDefault() {
  const owner = current().owner;
  const table = (await persistence.mongoDatabase(owner, 'mongodb')).collection('brandingconfig');
  const history = (await persistence.mongoDatabase(owner, 'redboxStorage')).collection('brandingconfighistory');
  // The migration enumerates and can prune every brand. Require a dedicated
  // single-brand database before registering any destructive cleanup.
  async function onlyDefault() {
    const rows = await table.find({}).limit(2).toArray();
    expect(rows).to.have.length(1);
    const row = rows[0];
    expect(row.name).to.equal('default');
    expect(row._id._bsontype).to.equal('ObjectId');
    const selected = await brands().listBrands();
    expect(selected.map(item => [item.id, item.name])).to.deep.equal([[row._id.toHexString(), 'default']]);
    return row;
  }
  const saved = await onlyDefault();
  async function requireIsolation() {
    const row = await onlyDefault();
    expect(row._id.equals(saved._id)).to.equal(true);
    return saved._id.toHexString();
  }
  const where = { branding: saved._id };
  const rows = await history.find(where).toArray();
  disposals.push(() => service('BrandingService').loadAvailableBrands(null).toPromise());
  disposals.push(() => table.replaceOne({ _id: saved._id }, saved, { upsert: true }));
  disposals.push(async () => {
    await history.deleteMany(where);
    if (rows.length) await history.insertMany(rows);
  });
  return { table, history, id: saved._id, requireIsolation };
}

function ownPreview(token: string) {
  for (const prefix of ['branding-preview:', 'branding-preview-images:']) {
    disposals.push(async () => {
      const cache = current().cacheEntries();
      const entry = await cache.findByName(prefix + token);
      if (entry) await cache.deleteById(entry.id);
    });
  }
}
/** Obtain a real token even when only individual routes enable CSRF. */
async function csrfToken(agent: supertest.Agent): Promise<string> {
  const response = await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token) throw new Error('The integration session did not receive a CSRF token');
  return token;
}


function ownSession(agent: supertest.Agent) {
  disposals.push(async () => {
    const token = await csrfToken(agent);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).expect(302);
  });
}

const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
import supertest from 'supertest';

const FONTS_DIR = path.join('test', 'resources', 'fonts');
const REGULAR_FONT = path.join(FONTS_DIR, 'test-font-regular.woff2');
const BOLD_FONT = path.join(FONTS_DIR, 'test-font-bold.woff2');
const VARIABLE_FONT = path.join(FONTS_DIR, 'test-font-variable.woff2');
const TRUNCATED_FONT = path.join(FONTS_DIR, 'test-font-truncated.woff2');

describe('Branding typeface lifecycle (mounted)', function () {
  this.timeout(180000);
  const admin = { id: 'admin', displayName: 'Admin' };
  let isolated: Awaited<ReturnType<typeof preserveDefault>>;
  let agent;
  let csrf: string;

  before(async function () {
    isolated = await preserveDefault();
    const app = current().server;
    agent = supertest.agent(app);
    const initialCsrf = await csrfToken(agent);
    const login = await agent
      .post('/user/login_local')
      .set('X-CSRF-Token', initialCsrf)
      .set('X-Source', 'jsclient')
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
      .expect(200);
    if (login.body.user) ownSession(agent);
    expect(login.body.user.username).to.equal('admin');
    csrf = await csrfToken(agent);
    const brand = await brands().getBrand({ name: 'default' });
    const disk = service('StorageManagerService').primaryDisk();
    for (const file of [REGULAR_FONT, BOLD_FONT, VARIABLE_FONT, TRUNCATED_FONT]) {
      const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const key = service('BrandingTypefaceService').storageKey(brand.id, hash);
      if (!(await disk.exists(key))) disposals.push(async () => {
        if (await disk.exists(key)) await disk.delete(key);
      });
    }
  });

  after(release);
  beforeEach(async function () {
    const id = await isolated.requireIsolation();
    const brand = await brands().getBrand({ id });
    if (!brand) {
      throw new Error('Default brand not found');
    }
    await brands().reviseBrand(brand.id, {
      css: '',
      hash: '',
      version: 0,
      variables: {},
      typeface: null,
      draftTypeface: null, draftImages: null, imageCleanup: [],
      draftRevision: 0,
    });
    for (const row of await brands().listHistories(brand.id)) await brands().removeHistory(row.id);
    await service('BrandingService').refreshBrandingCache(brand.id);
  });

  async function counters() {
    const brand = await brands().getBrand({ name: 'default' });
    return { expectedVersion: brand.version || 0, expectedDraftRevision: brand.draftRevision || 0 };
  }

  it('runs the typeface backfill migration idempotently against legacy-shaped data', async function () {
    const { migrateBrandingTypefaces } = require('@researchdatabox/redbox-core/dist/branding/typefaceMigration.js');
    const { table, history, id, requireIsolation } = isolated;
    const brand = { id: await requireIsolation() };
    const backfill = async () => {
      await requireIsolation();
      await migrateBrandingTypefaces({
        repository: brands(), historyMaxVersions: current().config.branding.historyMaxVersions, log: current().log,
      });
    };
    await brands().reviseBrand(brand.id, { version: 2, hash: 'h2', css: 'c2', variables: {} });
    const first = await brands().insertHistory({ branding: brand.id, version: 1, hash: 'h1', css: 'c1', variables: {} });
    const second = await brands().insertHistory({ branding: brand.id, version: 2, hash: 'h2', css: 'c2', variables: {} });
    const target = { _id: id, name: 'default', version: 2 };
    // The Prisma storage codec persists history.branding as BSON ObjectId.
    const scope = { branding: id };
    async function physical() {
      const row = await table.findOne(target);
      expect(row).to.exist;
      const versions = await history.find(scope).sort({ version: 1 }).toArray();
      expect(versions.map(item => [item._id.toHexString(), item.version])).to.deep.equal([
        [first.id, 1], [second.id, 2],
      ]);
      return { row, versions };
    }
    const inserted = await physical();
    const exact = inserted.versions.map(item => ({ _id: item._id, version: item.version }));
    await requireIsolation();
    const changed = await table.updateOne(target, { $unset: { typeface: '', draftTypeface: '', draftRevision: '' } });
    expect(changed.matchedCount).to.equal(1);
    expect(changed.modifiedCount).to.equal(1);
    const stripped = await history.updateMany({ ...scope, $or: exact }, { $unset: { typeface: '' } });
    // Inserts may already omit typeface. Require both exact matches and verify absence directly.
    expect(stripped.matchedCount).to.equal(2);
    const legacy = await physical();
    for (const field of ['typeface', 'draftTypeface', 'draftRevision']) {
      expect(legacy.row).not.to.have.own.property(field);
    }
    for (const item of legacy.versions) expect(item).not.to.have.own.property('typeface');

    async function migrated() {
      const { row, versions } = await physical();
      expect(row).to.have.own.property('typeface', null);
      expect(row).to.have.own.property('draftTypeface', null);
      expect(row).to.have.own.property('draftRevision', 0);
      for (const item of versions) expect(item).to.have.own.property('typeface', null);
      // Compare complete BSON including timestamps, numeric types and field order.
      const raw = await table.findOne(target, { raw: true });
      const snapshots = await history.find(scope, { raw: true }).sort({ version: 1 }).toArray();
      expect(snapshots).to.have.length(2);
      return [raw, ...snapshots].map(bytes => {
        expect(Buffer.isBuffer(bytes)).to.equal(true);
        return Buffer.from(bytes);
      });
    }
    await backfill();
    const written = await migrated();
    const histories = await brands().listHistories(brand.id, 'ASC');
    expect(histories.map(h => h.version)).to.deep.equal([1, 2]);
    expect(histories.every(h => h.typeface === null)).to.equal(true);
    const before = JSON.stringify(histories.map(h => ({ version: h.version, typeface: h.typeface })));
    await backfill();
    expect(await migrated()).to.deep.equal(written);
    const after = await brands().listHistories(brand.id, 'ASC');
    expect(JSON.stringify(after.map(h => ({ version: h.version, typeface: h.typeface })))).to.equal(before);
  });

  it('covers a complete service lifecycle from upload through restore and default', async function () {
    const regularBytes = fs.readFileSync(REGULAR_FONT);
    const boldBytes = fs.readFileSync(BOLD_FONT);
    const face = await service('BrandingTypefaceService').inspectAndStoreFace({
      brandingId: (await brands().getBrand({ name: 'default' })).id,
      slot: 'regular',
      bytes: regularBytes,
      originalFilename: 'regular.woff2',
      existingFaces: [],
    });
    expect(face.sha256).to.match(/^[0-9a-f]{64}$/);

    await service('BrandingService').uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes: regularBytes,
      originalFilename: 'regular.woff2',
      expectedDraftRevision: 0,
      actor: admin,
    });
    await service('BrandingService').uploadTypefaceFace({
      branding: 'default',
      slot: 'bold',
      bytes: boldBytes,
      originalFilename: 'bold.woff2',
      expectedDraftRevision: 1,
      actor: admin,
    });

    let rejected;
    try {
      await service('BrandingService').uploadTypefaceFace({
        branding: 'default',
        slot: 'italic',
        bytes: fs.readFileSync(VARIABLE_FONT),
        expectedDraftRevision: 2,
        actor: admin,
      });
    } catch (e) {
      rejected = e;
    }
    expect(rejected).to.exist;
    expect(rejected.code).to.equal('typeface-variable-font');

    try {
      await service('BrandingService').uploadTypefaceFace({
        branding: 'default',
        slot: 'italic',
        bytes: fs.readFileSync(TRUNCATED_FONT),
        expectedDraftRevision: 2,
        actor: admin,
      });
      throw new Error('expected truncation rejection');
    } catch (e) {
      expect(e.code).to.equal('typeface-invalid-font');
    }

    const preview = await service('BrandingService').preview('default', 'rdmp', 2);
    ownPreview(preview.token);
    expect(preview.token).to.match(/^[0-9a-f]{32}$/);
    const fetched = await service('BrandingService').fetchPreview(preview.token);
    expect(fetched.css).to.contain('ReDBox Brand Typeface');

    const published = await service('BrandingService').publish('default', 'rdmp', admin, await counters());
    expect(published.version).to.equal(1);

    const brand = await brands().getBrand({ name: 'default' });
    const stored = await service('BrandingTypefaceService').readFace(brand.id, face.sha256);
    expect(Buffer.from(stored).equals(regularBytes)).to.equal(true);

    // Shared draft conflict across sessions.
    let conflict;
    try {
      await service('BrandingService').saveDraft({
        branding: 'default',
        variables: { primary: '#ffffff' },
        expectedDraftRevision: 2,
        actor: admin,
      });
    } catch (e) {
      conflict = e;
    }
    expect(conflict).to.exist;
    expect(conflict.code).to.equal('branding-conflict');

    const versions = await service('BrandingService').listVersions('default');
    expect(versions).to.have.length(1);
    const restored = await service('BrandingService').restore({
      branding: 'default',
      versionId: versions[0].id,
      ...(await counters()),
      actor: admin,
    });
    expect(restored.version).to.equal(2);

    // Deprecated rollback alias keeps restore semantics.
    const rolled = await service('BrandingService').rollback(versions[0].id, admin, {
      branding: 'default',
      ...(await counters()),
    });
    expect(rolled.version).to.equal(3);

    await service('BrandingService').useDefaultTypography({
      branding: 'default',
      expectedDraftRevision: (await counters()).expectedDraftRevision,
      actor: admin,
    });
    const republished = await service('BrandingService').publish('default', 'rdmp', admin, await counters());
    const state = await service('BrandingService').getAdminState('default');
    expect(state.active.typeface.mode).to.equal('default');
    expect(republished.version).to.be.greaterThan(3);
  });

  it('serves the published face over public GET and HEAD without a session', async function () {
    const regularBytes = fs.readFileSync(REGULAR_FONT);
    await service('BrandingService').uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes: regularBytes,
      originalFilename: 'regular.woff2',
      expectedDraftRevision: 0,
      actor: admin,
    });
    await service('BrandingService').publish('default', 'rdmp', admin, await counters());
    const state = await service('BrandingService').getAdminState('default');
    const sha = state.active.typeface.faces.regular.sha256;

    const getRes = await supertest(current().server).get(`/fonts/branding/default/${sha}.woff2`);
    expect(getRes.status, `public font GET body: ${getRes.text}`).to.equal(200);
    expect(getRes.headers['content-type']).to.contain('font/woff2');
    expect(getRes.headers['cache-control']).to.contain('immutable');
    expect(getRes.headers.etag).to.equal(`"${sha}"`);

    const headRes = await supertest(current().server).head(`/fonts/branding/default/${sha}.woff2`).expect(200);
    expect(headRes.headers.etag).to.equal(`"${sha}"`);
    expect(headRes.text ?? '').to.equal('');

    await supertest(current().server)
      .get(`/fonts/branding/default/${'0'.repeat(64)}.woff2`)
      .expect(404);
  });

  it('drives the AJAX journey from config through restore with conflicts and policy denial', async function () {
    const config = await agent.get('/default/rdmp/app/branding/config').expect(200);
    expect(config.body.draft, `AJAX config body: ${JSON.stringify(config.body).slice(0, 500)}`).to.exist;
    expect(config.body.draft.revision).to.equal(0);
    expect(config.body.versions).to.be.an('array');

    await agent
      .post('/default/rdmp/app/branding/draft')
      .set('X-CSRF-Token', csrf)
      .send({ variables: { primary: '#123123' }, expectedDraftRevision: 99 })
      .expect(409);
    const saved = await agent
      .post('/default/rdmp/app/branding/draft')
      .set('X-CSRF-Token', csrf)
      .send({ variables: { primary: '#123123' }, expectedDraftRevision: 0 })
      .expect(200);
    expect(saved.body.draft.revision).to.equal(1);

    const uploaded = await agent
      .put('/default/rdmp/app/branding/draft/typeface/faces/regular')
      .set('X-CSRF-Token', csrf)
      .field('expectedDraftRevision', '1')
      .attach('face', REGULAR_FONT)
      .expect(200);
    expect(uploaded.body.draft.typeface.faces.regular.sha256).to.match(/^[0-9a-f]{64}$/);

    const published = await agent
      .post('/default/rdmp/app/branding/publish')
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 0, expectedDraftRevision: 2 })
      .expect(200);
    expect(published.body.active.version).to.equal(1);

    const versions = await agent.get('/default/rdmp/app/branding/versions').expect(200);
    expect(versions.body).to.have.length(1);

    const versionPreview = await agent
      .post(`/default/rdmp/app/branding/versions/${versions.body[0].id}/preview`)
      .set('X-CSRF-Token', csrf)
      .send({})
      .expect(200);
    ownPreview(versionPreview.body.token);
    expect(versionPreview.body.token).to.exist;

    const restored = await agent
      .post(`/default/rdmp/app/branding/restore/${versions.body[0].id}`)
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 1, expectedDraftRevision: 3 })
      .expect(200);
    expect(restored.body.active.version).to.equal(2);

    const rolled = await agent
      .post(`/default/rdmp/app/branding/rollback/${versions.body[0].id}`)
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 2, expectedDraftRevision: 4 })
      .expect(200);
    expect(rolled.headers.deprecation).to.equal('true');
    expect(rolled.body.active.version).to.equal(3);

    // Anonymous JSON requests fail authentication before the Admin check.
    await supertest(current().server)
      .get('/default/rdmp/app/branding/config')
      .set('Content-Type', 'application/json')
      .expect(401);
  });
});
