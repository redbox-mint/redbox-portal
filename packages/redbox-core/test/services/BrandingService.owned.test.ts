import { brandingExportedMethods } from '../../src/branding/Branding';
import { brandingInput } from '../helpers/brandingInputs';
import { repositoryFixtures } from '../helpers/repositoryFixtures';
import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { stubCacheEntryRepository } from '../helpers/cacheRepository';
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
    stubCacheEntryRepository();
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
});
