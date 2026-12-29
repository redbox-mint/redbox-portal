import assert from 'node:assert/strict';
import { Services as Brands } from '../../src/branding/Branding';
import { brandingInput } from '../helpers/brandingInputs';
import { repositoryFixtures } from '../helpers/repositoryFixtures';
let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import crypto from 'crypto';
import * as sinon from 'sinon';
import { Services } from '../../src/branding/BrandingLogo';
import { createDomainFixture } from './testHelper';

describe('BrandingLogoService', function() {
  let service: Services.BrandingLogo;
  let fixture: any;
  let mockPrimaryDisk: any;
  let sanitizer: any;

  beforeEach(function() {
    fixture = createDomainFixture();

    mockPrimaryDisk = {
      put: sinon.stub().resolves(),
      getBytes: sinon.stub().resolves(Buffer.from('stored-binary')),
      delete: sinon.stub().resolves(),
    };


    repositoryFixtures.BrandingConfig = {
      findOne: sinon.stub(),
      update: sinon.stub()
    };

    sanitizer = {
      sanitize: sinon.stub()
    };

    const input = brandingInput(fixture, mockPrimaryDisk);
    service = new Services.BrandingLogo({ repository: input.repository,
      uploadImage: request => new Brands.Branding({ ...input, logo: service }).uploadImage(request), disk: () => mockPrimaryDisk,
      legacyDatabase: async () => null, sanitize: (...args) => sanitizer.sanitize(...args),
      get config() { return fixture.config.branding ?? {}; }, log: fixture.log });
  });

  afterEach(function() {
    delete repositoryFixtures.BrandingConfigHistory;
    delete repositoryFixtures.BrandingConfig;
    sinon.restore();
  });

  describe('sanitizeAndValidate', function() {
    it('should error on empty buffer', async function() {
      const result = await service.sanitizeAndValidate(Buffer.from(''), 'image/png');
      expect(result.ok).to.be.false;
      expect(result.errors).to.include('empty');
    });

    it('should error on unsupported type', async function() {
      const result = await service.sanitizeAndValidate(Buffer.from('data'), 'application/pdf');
      expect(result.ok).to.be.false;
      expect(result.errors).to.include('unsupported-type');
    });

    it('should validate valid png', async function() {
      const result = await service.sanitizeAndValidate(Buffer.from('fake-image-data'), 'image/png');
      expect(result.ok).to.be.true;
      expect(result.finalContentType).to.equal('image/png');
    });

    it('should sanitize svg', async function() {
      sanitizer.sanitize.resolves({ safe: true, sanitized: '<svg>safe</svg>', warnings: [] });
      const result = await service.sanitizeAndValidate(Buffer.from('<svg>bad</svg>'), 'image/svg+xml');
      expect(result.ok).to.be.true;
      expect(result.sanitizedBuffer!.toString()).to.equal('<svg>safe</svg>');
    });
  });

  describe('putLogo', function() {
    it('should read logo bytes from the primary disk and cache them', async function() {
      const firstRead = await service.getBinaryAsync('brand/portal/images/logo.png');
      const secondRead = await service.getBinaryAsync('brand/portal/images/logo.png');

      expect(firstRead?.toString()).to.equal('stored-binary');
      expect(secondRead?.toString()).to.equal('stored-binary');
      expect(mockPrimaryDisk.getBytes.calledOnce).to.be.true;
    });

    it('should reload a cached binary when the expected hash changes', async function() {
      const oldBinary = Buffer.from('old-binary');
      const newBinary = Buffer.from('new-binary');
      const oldHash = crypto.createHash('sha256').update(oldBinary).digest('hex');
      const newHash = crypto.createHash('sha256').update(newBinary).digest('hex');
      mockPrimaryDisk.getBytes.onFirstCall().resolves(oldBinary);
      mockPrimaryDisk.getBytes.onSecondCall().resolves(newBinary);

      const firstRead = await service.getBinaryAsync('brand/portal/images/favicon.png', oldHash);
      const secondRead = await service.getBinaryAsync('brand/portal/images/favicon.png', newHash);

      expect(firstRead?.toString()).to.equal('old-binary');
      expect(secondRead?.toString()).to.equal('new-binary');
      expect(mockPrimaryDisk.getBytes.calledTwice).to.be.true;
    });

    it('should not serve storage bytes that do not match the expected hash', async function() {
      const expectedHash = crypto.createHash('sha256').update('new-binary').digest('hex');
      mockPrimaryDisk.getBytes.resolves(Buffer.from('old-binary'));

      const result = await service.getBinaryAsync('brand/portal/images/favicon.png', expectedHash);

      expect(result).to.be.null;
      expect(fixture.log.warn.calledWith(
        'BrandingLogoService.getBinaryAsync hash mismatch for brand/portal/images/favicon.png'
      )).to.be.true;
    });

    it('should retry current favicon metadata when a superseded object disappears', async function() {
      const oldBuffer = Buffer.from('old-binary');
      const currentBuffer = Buffer.from('current-binary');
      const oldHash = crypto.createHash('sha256').update(oldBuffer).digest('hex');
      const currentHash = crypto.createHash('sha256').update(currentBuffer).digest('hex');
      repositoryFixtures.BrandingConfig.findOne.onFirstCall().resolves({
        favicon: { storageKey: 'favicon-old.png', sha256: oldHash },
      });
      repositoryFixtures.BrandingConfig.findOne.onSecondCall().resolves({
        favicon: { storageKey: 'favicon-current.png', sha256: currentHash, contentType: 'image/png' },
      });
      mockPrimaryDisk.getBytes.onFirstCall().rejects({ code: 'ENOENT' });
      mockPrimaryDisk.getBytes.onSecondCall().resolves(currentBuffer);

      const result = await service.getCurrentFaviconBinary('brand');

      expect(result?.buffer.toString()).to.equal('current-binary');
      expect(result?.favicon.storageKey).to.equal('favicon-current.png');
      expect(repositoryFixtures.BrandingConfig.findOne.calledTwice).to.be.true;
    });
  });


  describe('immutable draft uploads', () => {
    const request = { branding: 'brand', portal: 'portal', fileBuffer: Buffer.from('data'),
      contentType: 'image/png', expectedDraftRevision: 0 };
    let brand: any;
    beforeEach(() => {
      brand = { id: 'brand1', name: 'brand', draftRevision: 0 };
      repositoryFixtures.BrandingConfig.findOne.callsFake(async () => brand);
      repositoryFixtures.BrandingConfig.updateOne = (where: any) => ({ set: async (patch: any) => {
        if (where.draftRevision !== brand.draftRevision) return undefined;
        brand = { ...brand, ...patch };
        return brand;
      } });
      repositoryFixtures.BrandingConfigHistory = { find: sinon.stub().resolves([]) };
    });

    for (const kind of ['logo', 'favicon'] as const) {
      const put = () => kind === 'logo' ? service.putLogo(request) : service.putFavicon(request);
      it(`rejects a missing brand before storing a ${kind}`, async () => {
        brand = null;
        await assert.rejects(put(), { code: 'branding-not-found' });
        assert.equal(mockPrimaryDisk.put.callCount, 0);
      });
      it(`stages ${kind} bytes without overwriting active metadata`, async () => {
        const result = await put();
        assert.match(result.storageKey, new RegExp('^branding-images/brand1/' + kind + '/[a-f0-9-]+[.]png$'));
        assert.equal(result.hash, crypto.createHash('sha256').update(request.fileBuffer).digest('hex'));
        assert.equal(result.state.draft.revision, 1);
        assert.equal(result.state.draft.images[kind]?.storageKey, result.storageKey);
        assert.equal(result.state.active.images[kind], null);
        assert.equal(mockPrimaryDisk.put.firstCall.args[0], result.storageKey);
        assert.deepEqual(mockPrimaryDisk.put.firstCall.args[1], request.fileBuffer);
        assert.equal(brand[kind], undefined);
      });
    }
    it('uses distinct keys for identical favicon revisions', async () => {
      const first = await service.putFavicon(request);
      const second = await service.putFavicon({ ...request, expectedDraftRevision: 1 });
      assert.notEqual(first.storageKey, second.storageKey);
      assert.equal(first.hash, second.hash);
      assert.deepEqual(brand.imageCleanup, [first.storageKey]);
      assert.equal(mockPrimaryDisk.delete.callCount, 0);
    });
    it('rejects a concurrent revision without deleting potentially referenced bytes', async () => {
      const results = await Promise.allSettled([service.putFavicon(request), service.putFavicon(request)]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      const failure = results.find(result => result.status === 'rejected');
      assert.equal(failure?.reason.code, 'branding-conflict');
      assert.equal(mockPrimaryDisk.delete.callCount, 0);
    });
    it('accepts ICO favicons', async () => {
      const result = await service.putFavicon({ ...request, contentType: 'image/x-icon' });
      assert.match(result.storageKey, /[.]ico$/);
      assert.equal(result.contentType, 'image/x-icon');
    });
    it('rejects unsupported favicon types before storage', async () => {
      await assert.rejects(service.putFavicon({ ...request, contentType: 'image/jpeg' }), /unsupported-type/);
      assert.equal(mockPrimaryDisk.put.callCount, 0);
    });
    it('rejects oversized favicons before storage', async () => {
      fixture.config.branding = { faviconMaxBytes: 1 };
      await assert.rejects(service.putFavicon(request), /too-large/);
      assert.equal(mockPrimaryDisk.put.callCount, 0);
    });

    async function abandoned() {
      const failure = new Error('ambiguous update');
      repositoryFixtures.BrandingConfig.updateOne = () => ({ set: sinon.stub().rejects(failure) });
      await assert.rejects(service.putFavicon(request), error => error === failure);
      assert.equal(mockPrimaryDisk.delete.callCount, 0);
      const key = mockPrimaryDisk.put.firstCall.args[0];
      mockPrimaryDisk.listAll = sinon.stub().resolves({ objects: [key] });
      mockPrimaryDisk.getMetaData = sinon.stub().resolves({ lastModified: new Date(0) });
      return key;
    }
    it('only reclaims failed uploads after the grace period', async () => {
      const key = await abandoned();
      assert.equal((await service.reconcileAssets({ now: 9, graceMs: 10 })).deleted, 0);
      assert.equal((await service.reconcileAssets({ now: 10, graceMs: 10 })).deleted, 1);
      assert.deepEqual(mockPrimaryDisk.delete.firstCall.args, [key]);
    });
    it('rechecks live, draft and history references after an ambiguous write', async () => {
      const favicon = { storageKey: await abandoned() };
      for (const state of [{ favicon }, { draftImages: { favicon } }, {}]) {
        brand = state;
        if (!Object.keys(state).length) repositoryFixtures.BrandingConfigHistory.find.resolves([{ images: { favicon } }]);
        assert.deepEqual(await service.reconcileAssets(), { deleted: 0, failures: 0 });
      }
      assert.equal(mockPrimaryDisk.delete.callCount, 0);
    });
    it('reports a failed reference check without attempting deletion', async () => {
      await abandoned();
      repositoryFixtures.BrandingConfig.findOne.rejects(new Error('read failed'));
      assert.deepEqual(await service.reconcileAssets(), { deleted: 0, failures: 1 });
      assert.equal(mockPrimaryDisk.delete.callCount, 0);
      assert.equal(fixture.log.warn.called, true);
    });
    it('reports cleanup failures independently of the original write error', async () => {
      await abandoned();
      mockPrimaryDisk.delete.rejects(new Error('delete failed'));
      assert.deepEqual(await service.reconcileAssets(), { deleted: 0, failures: 1 });
      assert.equal(fixture.log.warn.called, true);
    });
  });

    it('stores immutable brand-scoped logo bytes without changing published metadata', async function () {
      const image = await service.storeDraftImage('brand1', 'logo', Buffer.from('data'), 'image/png');
      expect(image.storageKey).to.match(/^branding-images\/brand1\/logo\/[a-f0-9-]+\.png$/);
      expect(mockPrimaryDisk.put.firstCall.args[0]).to.equal(image.storageKey);
      expect(repositoryFixtures.BrandingConfig.update.called).to.be.false;
    });
    it('uses distinct immutable keys and retains PNG/ICO support', async function () {
      const first = await service.storeDraftImage('brand1', 'favicon', Buffer.from('data'), 'image/png');
      const second = await service.storeDraftImage('brand1', 'favicon', Buffer.from('data'), 'image/png');
      const ico = await service.storeDraftImage('brand1', 'favicon', Buffer.from('ico'), 'image/x-icon');
      expect(first.sha256).to.equal(second.sha256);
      expect(first.storageKey).to.not.equal(second.storageKey);
      expect(ico.storageKey).to.match(/\.ico$/);
      expect(repositoryFixtures.BrandingConfig.update.called).to.be.false;
      expect(mockPrimaryDisk.delete.called).to.be.false;
    });
    it('keeps favicon type and size limits', async function () {
      fixture.config.branding = { faviconMaxBytes: 10 };
      for (const [bytes, type, error] of [
        [Buffer.from('data'), 'image/jpeg', 'unsupported-type'],
        [Buffer.alloc(20), 'image/png', 'too-large'],
      ] as const) {
        let failure: any;
        try {
          await service.storeDraftImage('brand1', 'favicon', bytes, type);
        } catch (e) {
          failure = e;
        }
        expect(failure.message).to.contain(error);
      }
      expect(mockPrimaryDisk.put.called).to.be.false;
    });
    it('keeps SVG sanitisation for both image kinds', async function () {
      sanitizer.sanitize.resolves({ safe: true, sanitized: '<svg>safe</svg>', warnings: [] });
      for (const kind of ['logo', 'favicon'] as const) {
        await service.storeDraftImage('brand1', kind, Buffer.from('<svg>bad</svg>'), 'image/svg+xml');
      }
      expect(mockPrimaryDisk.put.firstCall.args[1].toString()).to.equal('<svg>safe</svg>');
    });
  it('reconciles only old unreferenced images and preserves active, draft and history references', async function () {
    const keys = ['active', 'draft', 'history', 'orphan', 'young'].map(
      (_, index) => `branding-images/brand1/logo/${index + 1}.png`
    );
    mockPrimaryDisk.listAll = sinon.stub().resolves({ objects: keys.map(key => ({ key })) });
    mockPrimaryDisk.getMetaData = async (key: string) => ({ lastModified: new Date(key === keys[4] ? 950 : 0) });
    repositoryFixtures.BrandingConfig.findOne.resolves({
      logo: { storageKey: keys[0] },
      draftImages: { favicon: { storageKey: keys[1] } },
    });
    repositoryFixtures.BrandingConfigHistory = {
      find: sinon.stub().resolves([{ images: { logo: { storageKey: keys[2] } } }]),
    };
    const result = await service.reconcileAssets({ now: 1000, graceMs: 100 });
    expect(result.deleted).to.equal(1);
    expect(mockPrimaryDisk.delete.calledOnceWithExactly(keys[3])).to.equal(true);
  });

  for (const [kind, limit] of [['logo', 100], ['favicon', 50]] as const) {
    it(`enforces the configured ${kind} byte limit before storing`, async () => {
      fixture.config.branding = { logoMaxBytes: 100, faviconMaxBytes: 50 };
      await assert.rejects(service.storeDraftImage('brand1', kind, Buffer.alloc(limit + 1), 'image/png'), /too-large/);
      sinon.assert.notCalled(mockPrimaryDisk.put);
      await service.storeDraftImage('brand1', kind, Buffer.alloc(limit), 'image/png');
      sinon.assert.calledOnce(mockPrimaryDisk.put);
    });
  }
});
