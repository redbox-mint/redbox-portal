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
  const saved = await table.findOne({ name: 'default' });
  if (!saved) throw new Error('Missing default brand');
  const where = { branding: saved._id };
  const rows = await history.find(where).toArray();
  disposals.push(() => service('BrandingService').loadAvailableBrands(null).toPromise());
  disposals.push(() => table.replaceOne({ _id: saved._id }, saved, { upsert: true }));
  disposals.push(async () => {
    await history.deleteMany(where);
    if (rows.length) await history.insertMany(rows);
  });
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

const { expect } = require('chai');
const supertest = require('supertest');
const _ = require('lodash');

describe('The BrandingService', function () {

  before(function (done) {
    done();
  });

  it('should have one brand', function (done) {
    var brands = service('BrandingService').getAvailable();
    brands.should.have.length(1);
    done();
  });

  it('should return the default brand', function (done) {
    var defBrand = service('BrandingService').getDefault();
    defBrand.should.have.property('name', 'default');
    defBrand = service('BrandingService').getBrand('default');
    defBrand.should.have.property('name', 'default');
    done();
  });

  it('should resolve the correct brand and portal through page delivery', async function () {
    const rootContext = current().config.server.rootContext;
    const brandPortal = '/' + current().config.auth.defaultBrand + '/' + current().config.auth.defaultPortal;
    const redirected = await supertest(current().server).get(rootContext + '/').expect(302);
    expect(redirected.headers.location).to.equal(rootContext + brandPortal + '/home');
    const page = await supertest(current().server).get(rootContext + brandPortal + '/home').expect(200);
    expect(page.text).to.include('href="' + rootContext + brandPortal + '/user/login"');
  });

  // Task 5 tests for branding configuration functionality
  describe('Branding Configuration (Task 5)', function () {
    this.timeout(180000);
    const admin = { id: 'admin', displayName: 'Admin' };

    // Ensure each test runs with a clean branding state to avoid version/history interference
    before(preserveDefault);
    after(release);
    beforeEach(async () => {
      const brand = await brands().getBrand({ name: 'default' });
      if (!brand) {
        throw new Error('Default brand not found - tests require a default brand to exist');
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

    async function revision() {
      const brand = await brands().getBrand({ name: 'default' });
      return brand.draftRevision || 0;
    }

    async function counters() {
      const brand = await brands().getBrand({ name: 'default' });
      return { expectedVersion: brand.version || 0, expectedDraftRevision: brand.draftRevision || 0 };
    }

    it('saveDraft accepts valid variables and rejects invalid keys', async () => {
      const state = await service('BrandingService').saveDraft({ branding: 'default', variables: { 'site-branding-area-background-color': '#ffffff' }, expectedDraftRevision: await revision(), actor: admin });
      expect(state.draft.variables).to.have.property('site-branding-area-background-color', '#ffffff');

      let err;
      try { await service('BrandingService').saveDraft({ branding: 'default', variables: { 'branding-font-family': 'Arial, sans-serif' }, expectedDraftRevision: state.draft.revision, actor: admin }); } catch (e) { err = e; }
      expect(err).to.exist;
      expect(err.message).to.match(/Invalid variable key/);
    });

    it('preview issues token and stores CSS', async () => {
      await service('BrandingService').saveDraft({ branding: 'default', variables: { 'site-branding-area-background-color': '#abcabc' }, expectedDraftRevision: await revision(), actor: admin });
      const { token, url, hash } = await service('BrandingService').preview('default', 'default', await revision());
      ownPreview(token);
      expect(token).to.match(/^[0-9a-f]{32}$/);
      expect(url).to.include(token);
      expect(hash).to.match(/^[0-9a-f]{32}$/);
      const data = await service('BrandingService').fetchPreview(token);
      expect(data.css).to.be.a('string');
      expect(data.css).to.include('--rb-site-branding-area-background-color: #abcabc;');
      expect(data.css).to.include('--mu-panel-bg: var(--rb-panel-branding-background-color, #b1101a);');
    });

    it('preview token expires after TTL', async () => {
      await service('BrandingService').saveDraft({ branding: 'default', variables: { 'site-branding-area-background-color': '#123123' }, expectedDraftRevision: await revision(), actor: admin });
      const { token } = await service('BrandingService').preview('default', 'default', await revision());
      ownPreview(token);
      const name = 'branding-preview:' + token;
      const repository = current().cacheEntries();
      const entry = await repository.findByName(name);
      // Manually age the entry beyond TTL
      const ttlSeconds = Number.isFinite(_.get(current(), 'config.branding.previewTtlSeconds')) ? current().config.branding.previewTtlSeconds : 300;
      const expiredTs = Math.floor(Date.now() / 1000) - (ttlSeconds + 10);
      await repository.updateByName(name, { name, data: entry.data, ts_added: expiredTs });
      let err; try { await service('BrandingService').fetchPreview(token); } catch (e) { err = e; }
      expect(err).to.exist;
      expect(err.message).to.match(/preview-expired/);
    });

    it('publish bumps version, changes hash, creates history + restore works', async () => {
      // Capture starting version in case other suites have already published
      const starting = await brands().getBrand({ name: 'default' });
      const baseVersion = (starting && starting.version) || 0;
      // First draft & publish
      await service('BrandingService').saveDraft({ branding: 'default', variables: { 'site-branding-area-background-color': '#aabbcc' }, expectedDraftRevision: await revision(), actor: admin });
      const pub1 = await service('BrandingService').publish('default', 'default', admin, await counters());
      expect(pub1.version).to.equal(baseVersion + 1);
      const brandAfterFirst = await brands().getBrand({ name: 'default' });
      const firstHash = brandAfterFirst.hash;
      const histories1 = await brands().listHistories(brandAfterFirst.id);
      expect(histories1).to.have.length(1 + baseVersion); // include any pre-existing history entries
      expect(brandAfterFirst.css).to.include('--rb-site-branding-area-background-color: #aabbcc;');

      // Second draft & publish with different value
      await service('BrandingService').saveDraft({ branding: 'default', variables: { 'site-branding-area-background-color': '#112233' }, expectedDraftRevision: await revision(), actor: admin });
      const pub2 = await service('BrandingService').publish('default', 'default', admin, await counters());
      expect(pub2.version).to.equal(baseVersion + 2);
      const brandAfterSecond = await brands().getBrand({ name: 'default' });
      expect(brandAfterSecond.hash).to.not.equal(firstHash);
      const histories2 = await brands().listHistories(brandAfterSecond.id, 'ASC');
      // histories may include earlier versions; find the first version we created in this test
      const firstHistory = histories2.find(h => h.version === baseVersion + 1);

      // Restore the first version creates a new version with restored content
      const restoreRes = await service('BrandingService').restore({ branding: 'default', versionId: firstHistory.id, ...(await counters()), actor: admin });
      expect(restoreRes.version).to.equal(baseVersion + 3);
      const brandAfterRestore = await brands().getBrand({ name: 'default' });
      expect(brandAfterRestore.variables['site-branding-area-background-color']).to.equal('#aabbcc');
      expect(brandAfterRestore.hash).to.equal(firstHash);
      expect(brandAfterRestore.css).to.include('--rb-site-branding-area-background-color: #aabbcc;');
    });
  });
});
