import { brandingFixtures } from '../helpers/serviceRepositories.js';
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import crypto from 'crypto';
import * as sinon from 'sinon';
import { Services } from '../../src/services/BrandingLogoService.js';
import { createDomainFixture } from './testHelper.js';

describe('BrandingLogoService', function () {
  let service: Services.BrandingLogo;
  let fixture: any;
  let mockPrimaryDisk: any;
  let sanitizer: any;

  beforeEach(function () {
    fixture = createDomainFixture();

    mockPrimaryDisk = {
      put: sinon.stub().resolves(),
      getBytes: sinon.stub().resolves(Buffer.from('stored-binary')),
      delete: sinon.stub().resolves(),
    };

    repositoryFixtures.BrandingConfig = {
      findOne: sinon.stub(),
      update: sinon.stub(),
    };

    sanitizer = {
      sanitize: sinon.stub(),
    };

    service = new Services.BrandingLogo({
      repository: brandingFixtures(),
      disk: () => mockPrimaryDisk,
      legacyDatabase: async () => null,
      sanitize: (...args) => sanitizer.sanitize(...args),
      get config() {
        return fixture.config.branding ?? {};
      },
      log: fixture.log,
    });
  });

  afterEach(function () {
    delete repositoryFixtures.BrandingConfig;
    delete repositoryFixtures.BrandingConfigHistory;
    sinon.restore();
  });

  it('only prunes expired unreferenced immutable images across listing pages', async function () {
    const prefix = 'branding-images/brand1/logo/';
    const [active, draft, history, recent, orphan] = ['1', '2', '3', '4', '5'].map(id => prefix + id + '.png');
    repositoryFixtures.BrandingConfig.findOne.resolves({
      id: 'brand1',
      logo: { storageKey: active },
      draftImages: { logo: { storageKey: draft } },
    });
    repositoryFixtures.BrandingConfigHistory = {
      find: sinon.stub().resolves([{ images: { logo: { storageKey: history } } }]),
    };
    mockPrimaryDisk.listAll = sinon.stub();
    mockPrimaryDisk.listAll.onFirstCall().resolves({ objects: [active, draft, history], paginationToken: 'next' });
    mockPrimaryDisk.listAll
      .onSecondCall()
      .resolves({ objects: [{ key: orphan }, recent, 'default/rdmp/images/logo.png'] });
    mockPrimaryDisk.getMetaData = sinon.stub().resolves({ lastModified: new Date(1) });
    mockPrimaryDisk.getMetaData.withArgs(recent).resolves({ lastModified: new Date(995) });
    expect(await service.reconcileAssets({ now: 1000, graceMs: 10 })).to.deep.equal({ deleted: 1, failures: 0 });
    expect(mockPrimaryDisk.delete.calledOnceWithExactly(orphan)).to.equal(true);
    expect(mockPrimaryDisk.listAll.secondCall.args[1].paginationToken).to.equal('next');
  });

  describe('sanitizeAndValidate', function () {
    it('should error on empty buffer', async function () {
      const result = await service.sanitizeAndValidate(Buffer.from(''), 'image/png');
      expect(result.ok).to.be.false;
      expect(result.errors).to.include('empty');
    });

    it('should error on unsupported type', async function () {
      const result = await service.sanitizeAndValidate(Buffer.from('data'), 'application/pdf');
      expect(result.ok).to.be.false;
      expect(result.errors).to.include('unsupported-type');
    });

    it('should validate valid png', async function () {
      const result = await service.sanitizeAndValidate(Buffer.from('fake-image-data'), 'image/png');
      expect(result.ok).to.be.true;
      expect(result.finalContentType).to.equal('image/png');
    });

    it('should sanitize svg', async function () {
      sanitizer.sanitize.resolves({ safe: true, sanitized: '<svg>safe</svg>', warnings: [] });
      const result = await service.sanitizeAndValidate(Buffer.from('<svg>bad</svg>'), 'image/svg+xml');
      expect(result.ok).to.be.true;
      expect(result.sanitizedBuffer!.toString()).to.equal('<svg>safe</svg>');
    });
  });

  describe('putLogo', function () {
    it('should throw if brand not found', async function () {
      repositoryFixtures.BrandingConfig.findOne.resolves(null);
      try {
        await service.putLogo({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.from('data'),
          contentType: 'image/png',
        });
        expect.fail('Should have thrown');
      } catch (e: unknown) {
        expect(e instanceof Error ? e.message : String(e)).to.equal('branding-not-found');
      }
    });

    it('should store logo and update config', async function () {
      const brand = { id: 'brand1' };
      repositoryFixtures.BrandingConfig.findOne.resolves(brand);
      repositoryFixtures.BrandingConfig.update.resolves([]);

      const result = await service.putLogo({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('data'),
        contentType: 'image/png',
      });

      expect(result.contentType).to.equal('image/png');
      expect(result.storageKey).to.equal('brand/portal/images/logo.png');
      expect(mockPrimaryDisk.put.calledOnce).to.be.true;
      expect(mockPrimaryDisk.put.firstCall.args[0]).to.equal('brand/portal/images/logo.png');
      expect(mockPrimaryDisk.put.firstCall.args[2]).to.deep.equal({ contentType: 'image/png' });
      expect(repositoryFixtures.BrandingConfig.update.calledOnce).to.be.true;
      expect(repositoryFixtures.BrandingConfig.update.firstCall.args[1].logo).to.include({
        gridFsId: 'brand/portal/images/logo.png',
        storageKey: 'brand/portal/images/logo.png',
        contentType: 'image/png',
      });

      // Should be cached
      const cached = service.getBinary(result.gridFsId);
      expect(cached).to.not.be.null;
    });

    it('should read logo bytes from the primary disk and cache them', async function () {
      const firstRead = await service.getBinaryAsync('brand/portal/images/logo.png');
      const secondRead = await service.getBinaryAsync('brand/portal/images/logo.png');

      expect(firstRead?.toString()).to.equal('stored-binary');
      expect(secondRead?.toString()).to.equal('stored-binary');
      expect(mockPrimaryDisk.getBytes.calledOnce).to.be.true;
    });

    it('should reload a cached binary when the expected hash changes', async function () {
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

    it('should not serve storage bytes that do not match the expected hash', async function () {
      const expectedHash = crypto.createHash('sha256').update('new-binary').digest('hex');
      mockPrimaryDisk.getBytes.resolves(Buffer.from('old-binary'));

      const result = await service.getBinaryAsync('brand/portal/images/favicon.png', expectedHash);

      expect(result).to.be.null;
      expect(
        fixture.log.warn.calledWith(
          'BrandingLogoService.getBinaryAsync hash mismatch for brand/portal/images/favicon.png'
        )
      ).to.be.true;
    });

    it('should retry current favicon metadata when a superseded object disappears', async function () {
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

  describe('putFavicon', function () {
    it('should throw if brand not found', async function () {
      repositoryFixtures.BrandingConfig.findOne.resolves(null);
      try {
        await service.putFavicon({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.from('data'),
          contentType: 'image/png',
        });
        expect.fail('Should have thrown');
      } catch (e: unknown) {
        expect(e instanceof Error ? e.message : String(e)).to.equal('branding-not-found');
      }
    });

    it('should store a PNG favicon and update config', async function () {
      const brand = { id: 'brand1' };
      repositoryFixtures.BrandingConfig.findOne.resolves(brand);
      repositoryFixtures.BrandingConfig.update.resolves([]);

      const result = await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('data'),
        contentType: 'image/png',
      });
      const expectedHash = crypto.createHash('sha256').update('data').digest('hex');

      expect(result.contentType).to.equal('image/png');
      expect(result.storageKey).to.match(
        new RegExp(`^brand/portal/images/favicon-${expectedHash}-[0-9a-f-]{36}\\.png$`)
      );
      expect(mockPrimaryDisk.put.firstCall.args[0]).to.equal(result.storageKey);
      expect(repositoryFixtures.BrandingConfig.update.firstCall.args[1].favicon).to.include({
        storageKey: result.storageKey,
        contentType: 'image/png',
      });
    });

    it('should use distinct storage keys when identical favicon bytes are uploaded again', async function () {
      repositoryFixtures.BrandingConfig.findOne.resolves({ id: 'brand1' });
      repositoryFixtures.BrandingConfig.update.resolves([]);

      const first = await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('same-data'),
        contentType: 'image/png',
      });
      const second = await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('same-data'),
        contentType: 'image/png',
      });

      expect(first.hash).to.equal(second.hash);
      expect(first.storageKey).to.not.equal(second.storageKey);
    });

    it('should clean up a superseded favicon after the reader cache TTL', async function () {
      const clock = sinon.useFakeTimers();
      const previousStorageKey = 'brand/portal/images/favicon-previous.png';
      repositoryFixtures.BrandingConfig.findOne.onFirstCall().resolves({
        id: 'brand1',
        favicon: { storageKey: previousStorageKey },
      });
      repositoryFixtures.BrandingConfig.findOne.onSecondCall().resolves({
        id: 'brand1',
        favicon: { storageKey: 'brand/portal/images/favicon-current.png' },
      });
      repositoryFixtures.BrandingConfig.update.resolves([]);

      await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('replacement'),
        contentType: 'image/png',
      });

      expect(repositoryFixtures.BrandingConfig.update.calledOnce).to.be.true;
      expect(mockPrimaryDisk.delete.called).to.be.false;

      await clock.tickAsync(24 * 60 * 60 * 1000);
      expect(mockPrimaryDisk.delete.calledOnceWithExactly(previousStorageKey)).to.be.true;
      expect(service.getBinary(previousStorageKey)?.toString()).to.equal('stored-binary');
    });

    it('should not delete a superseded favicon that becomes active again before cleanup', async function () {
      const clock = sinon.useFakeTimers();
      const previousStorageKey = 'brand/portal/images/favicon-previous.png';
      repositoryFixtures.BrandingConfig.findOne.resolves({
        id: 'brand1',
        favicon: { storageKey: previousStorageKey },
      });
      repositoryFixtures.BrandingConfig.update.resolves([]);

      await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('replacement'),
        contentType: 'image/png',
      });
      await clock.tickAsync(24 * 60 * 60 * 1000);

      expect(repositoryFixtures.BrandingConfig.findOne.calledTwice).to.be.true;
      expect(mockPrimaryDisk.delete.called).to.be.false;
    });

    it('should log deferred cleanup failures without failing the completed upload', async function () {
      const clock = sinon.useFakeTimers();
      const previousStorageKey = 'brand/portal/images/favicon-previous.png';
      repositoryFixtures.BrandingConfig.findOne.onFirstCall().resolves({
        id: 'brand1',
        favicon: { storageKey: previousStorageKey },
      });
      repositoryFixtures.BrandingConfig.findOne.onSecondCall().rejects(new Error('database unavailable'));
      repositoryFixtures.BrandingConfig.update.resolves([]);

      await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('replacement'),
        contentType: 'image/png',
      });
      await clock.tickAsync(24 * 60 * 60 * 1000);

      expect(
        fixture.log.warn.calledWith(`BrandingLogoService failed to remove superseded favicon ${previousStorageKey}:`)
      ).to.be.true;
    });

    it('should accept an ICO favicon', async function () {
      const brand = { id: 'brand1' };
      repositoryFixtures.BrandingConfig.findOne.resolves(brand);
      repositoryFixtures.BrandingConfig.update.resolves([]);

      const result = await service.putFavicon({
        branding: 'brand',
        portal: 'portal',
        fileBuffer: Buffer.from('icodata'),
        contentType: 'image/x-icon',
      });
      const expectedHash = crypto.createHash('sha256').update('icodata').digest('hex');

      expect(result.contentType).to.equal('image/x-icon');
      expect(result.storageKey).to.match(
        new RegExp(`^brand/portal/images/favicon-${expectedHash}-[0-9a-f-]{36}\\.ico$`)
      );
    });

    it('should remove the unreferenced object when its metadata update fails', async function () {
      const previousStorageKey = 'brand/portal/images/favicon-previous.png';
      repositoryFixtures.BrandingConfig.findOne.resolves({
        id: 'brand1',
        favicon: { storageKey: previousStorageKey, sha256: 'previous' },
      });
      repositoryFixtures.BrandingConfig.update.rejects(new Error('database unavailable'));

      try {
        await service.putFavicon({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.from('replacement'),
          contentType: 'image/png',
        });
        expect.fail('Should have thrown');
      } catch (error: unknown) {
        expect(error instanceof Error ? error.message : String(error)).to.equal('database unavailable');
      }

      expect(mockPrimaryDisk.put.calledOnce).to.be.true;
      expect(mockPrimaryDisk.put.firstCall.args[0]).to.not.equal(previousStorageKey);
      expect(mockPrimaryDisk.delete.calledOnceWithExactly(mockPrimaryDisk.put.firstCall.args[0])).to.be.true;
    });

    it('should preserve the metadata error when unreferenced object cleanup also fails', async function () {
      repositoryFixtures.BrandingConfig.findOne.resolves({ id: 'brand1' });
      repositoryFixtures.BrandingConfig.update.rejects(new Error('database unavailable'));
      mockPrimaryDisk.delete.rejects(new Error('storage unavailable'));

      try {
        await service.putFavicon({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.from('replacement'),
          contentType: 'image/png',
        });
        expect.fail('Should have thrown');
      } catch (error: unknown) {
        expect(error instanceof Error ? error.message : String(error)).to.equal('database unavailable');
      }

      expect(fixture.log.warn.calledWith(sinon.match('BrandingLogoService failed to remove unreferenced favicon'))).to
        .be.true;
    });

    it('should reject an unsupported favicon content type', async function () {
      const brand = { id: 'brand1' };
      repositoryFixtures.BrandingConfig.findOne.resolves(brand);
      try {
        await service.putFavicon({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.from('data'),
          contentType: 'image/jpeg',
        });
        expect.fail('Should have thrown');
      } catch (e: unknown) {
        expect(e instanceof Error ? e.message : String(e)).to.match(/favicon-invalid: .*unsupported-type/);
      }
    });

    it('should reject an oversized favicon', async function () {
      const brand = { id: 'brand1' };
      repositoryFixtures.BrandingConfig.findOne.resolves(brand);
      fixture.config.branding = { faviconMaxBytes: 10 };
      try {
        await service.putFavicon({
          branding: 'brand',
          portal: 'portal',
          fileBuffer: Buffer.alloc(20, 0),
          contentType: 'image/png',
        });
        expect.fail('Should have thrown');
      } catch (e: unknown) {
        expect(e instanceof Error ? e.message : String(e)).to.match(/favicon-invalid: .*too-large/);
      }
    });
  });
});
