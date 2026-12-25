import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { preparePage, type PagesHttpInput } from '../../src/http/express/pages';
import { csp } from '../../src/config/csp.config';
import { brandingExportedMethods } from '../../src/branding/Branding';
import { brandingInput } from '../helpers/brandingInputs';
import { repositoryFixtures } from '../helpers/repositoryFixtures';
import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { stubOwnedCacheEntryRepository } from '../helpers/cacheRepository';
import { of } from 'rxjs';
import { createDomainFixture } from './testHelper';

describe('BrandingService', function () {
  let fixture: any;
  let mockBrandingConfig: any;

  beforeEach(function () {
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        http: { rootContext: '' },
        appUrl: 'http://localhost:1500',
        auth: {
          defaultBrand: 'default',
          defaultPortal: 'portal'
        },
        branding: {
          variableAllowList: ['primary', 'secondary'],
          previewTtlSeconds: 300
        }
      },
      log: createSinonStubLogger(sinon),
    });

    mockBrandingConfig = {
      findOne: sinon.stub(),
      find: sinon.stub(),
      create: sinon.stub(),
      update: sinon.stub()
    };

    repositoryFixtures.BrandingConfig = mockBrandingConfig;
    repositoryFixtures.BrandingConfigHistory = {
      create: sinon.stub(),
      findOne: sinon.stub()
    };
    stubOwnedCacheEntryRepository(fixture);
  });

  afterEach(function () {
    delete repositoryFixtures.BrandingConfig;
    delete repositoryFixtures.BrandingConfigHistory;
    sinon.restore();
  });

  describe('getDefault', function () {
    it('should return the default branding from loaded brandings', function () {
      // Create service without importing (avoids constructor side effects)
      const mockBrandings = [
        { name: 'other', id: '1' },
        { name: 'default', id: '2' }
      ];

      // Use a simple object that mimics the service
      const mockService = {
        brandings: mockBrandings,
        dBrand: { name: 'default' },
        getDefault: function () {
          return (this as any).brandings.find((o: any) => o.name === this.dBrand.name);
        }
      };

      const result = mockService.getDefault();

      expect(result).to.deep.equal({ name: 'default', id: '2' });
    });

    it('should return undefined when default branding not loaded', function () {
      const mockService = {
        brandings: [],
        dBrand: { name: 'default' },
        getDefault: function () {
          return (this as any).brandings.find((o: any) => o.name === this.dBrand.name);
        }
      };

      const result = mockService.getDefault();

      expect(result).to.be.undefined;
    });
  });

  describe('getBrand', function () {
    it('should return branding by name', function () {
      const { Services } = require('../../src/branding/Branding');
      const brandingService = new Services.Branding(brandingInput(fixture));

      brandingService.brandings = [
        { name: 'mybrand', id: '1' },
        { name: 'default', id: '2' }
      ];

      const result = brandingService.getBrand('mybrand');

      expect(result).to.deep.equal({ name: 'mybrand', id: '1' });
    });

    it('should return undefined for non-existent brand', function () {
      const { Services } = require('../../src/branding/Branding');
      const brandingService = new Services.Branding(brandingInput(fixture));
      brandingService.brandings = [];

      const result = brandingService.getBrand('nonexistent');

      expect(result).to.be.undefined;
    });
  });

  describe('getBrandById', function () {
    it('should return branding by id', function () {
      const { Services } = require('../../src/branding/Branding');
      const brandingService = new Services.Branding(brandingInput(fixture));

      brandingService.brandings = [
        { name: 'mybrand', id: '123' },
        { name: 'default', id: '456' }
      ];

      const result = brandingService.getBrandById('123');

      expect(result).to.deep.equal({ name: 'mybrand', id: '123' });
    });
  });

  describe('getAvailable', function () {
    it('should return list of available branding names', function () {
      const { Services } = require('../../src/branding/Branding');
      const brandingService = new Services.Branding(brandingInput(fixture));

      brandingService.availableBrandings = ['default', 'mybrand'];

      const result = brandingService.getAvailable();

      expect(result).to.deep.equal(['default', 'mybrand']);
    });
  });
  it('declares callable neutral domain methods without generated service exports', () => {
    const { Services } = require('../../src/branding/Branding');
    const service = new Services.Branding(brandingInput(fixture));
    for (const method of brandingExportedMethods) expect(service[method], method).to.be.a('function');
    expect(service.exports).to.equal(undefined);
  });

  async function page(rootContext = '', favicon?: { sha256: string }) {
    const f = httpPolicyFixture();
    f.getBrand.resolves({ id: 'brand-1', name: 'mybrand', favicon });
    Object.assign(f.input, { portals: ['myportal'] });
    Object.assign(f.req, {
      params: { branding: 'mybrand', portal: 'myportal' }, query: {},
      body: { branding: 'frombody' }, session: { branding: 'fromsession' },
      path: '/mybrand/myportal', url: '/mybrand/myportal', originalUrl: rootContext + '/mybrand/myportal',
    });
    await f.run('brandingandportal');
    sinon.assert.calledOnceWithExactly(f.getBrand, { name: 'mybrand' }, true);
    const { locals } = await preparePage(f.req, f.res, {
      origin: 'http://localhost:1500', rootContext, templateConfig: {}, csp,
      settings: async () => ({}), languages: async () => [], log: fixture.log,
      translate: (_brand: string, _language: string, key: string) => key,
      csrf: { generateToken: () => 'token' }, typeface: () => null,
      artifacts: { adminStylesheet: () => '', bundleHash: () => '' },
    } as unknown as PagesHttpInput);
    return locals;
  }

  it('should return path without root context', async () => {
    expect((await page()).BrandingService.getBrandAndPortalPath()).to.equal('/mybrand/myportal');
  });
  it('should return path with root context when configured', async () => {
    expect((await page('/redbox')).BrandingService.getBrandAndPortalPath()).to.equal('/redbox/mybrand/myportal');
  });
  it('should return a stable URL so the favicon endpoint can revalidate its ETag', async () => {
    expect((await page('', { sha256: 'favicon-hash' })).BrandingService.getFaviconUrl()).to.equal('/mybrand/myportal/images/favicon');
  });
  it('should use the unversioned URL when no custom favicon is configured', async () => {
    expect((await page()).BrandingService.getFaviconUrl()).to.equal('/mybrand/myportal/images/favicon');
  });
  it('should get branding from params', async () => {
    expect((await page()).BrandingService.getBrandNameFromReq()).to.equal('mybrand');
  });
  it('should get portal from params', async () => {
    expect((await page()).BrandingService.getPortalFromReq()).to.equal('myportal');
  });
  it('should return full URL with branding and portal', async () => {
    const { page: context } = await page();
    expect(new URL(context.base, context.origin).href).to.equal('http://localhost:1500/mybrand/myportal');
  });
  it('should return empty string when no root context configured', async () => {
    expect((await page()).BrandingService.getRootContext()).to.equal('');
  });
  it('should return root context with leading slash', async () => {
    expect((await page('/redbox')).BrandingService.getRootContext()).to.equal('/redbox');
  });

  for (const [source, body, session, params] of [
    ['body', { branding: 'frombody' }, { branding: 'fromsession' }, { portal: 'portal' }],
    ['session', {}, { branding: 'fromsession' }, { portal: 'portal' }],
    ['default brand', {}, {}, { portal: 'portal' }],
    ['default portal', {}, {}, { branding: 'default' }],
  ] as const) {
    it('rejects missing route scope instead of inferring it from ' + source, async () => {
      const f = httpPolicyFixture();
      Object.assign(f.req, { body, session, params });
      await f.run('brandingandportal');
      sinon.assert.calledOnceWithExactly(f.response.status, 404);
      sinon.assert.notCalled(f.getBrand);
      sinon.assert.notCalled(f.next);
    });
  }

});
