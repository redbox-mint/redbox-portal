import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;

import * as sinon from 'sinon';
import type { CacheEntryRepository } from '../../src/persistence/cache/CacheEntryRepository';
import { firstValueFrom } from 'rxjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isEmpty } from 'lodash';
import { Services } from '../../src/services/CacheService';

function repository() {
  return {
    expirePreviews: sinon.stub().resolves(),
    consumePartyTicket: sinon.stub().resolves(false),
    releaseSourceClaim: sinon.stub().resolves(),
    findByName: sinon.stub().resolves(null),
    create: sinon.stub().resolves(),
    updateByName: sinon.stub().resolves(),
    deleteById: sinon.stub().resolves(),
  } satisfies CacheEntryRepository;
}

describe('CacheService', function() {
  let mockRepository: ReturnType<typeof repository>;
  let log: ReturnType<typeof createSinonStubLogger>;
  let config: { appPath: string; custom_cache: { cacheExpiry: number; checkPeriod: number } };
  let cacheService: any;

  before(async function() {
    expect = (await import('chai')).expect;
  });

  beforeEach(function() {
    mockRepository = repository();
    log = createSinonStubLogger(sinon);
    config = { appPath: '/app', custom_cache: { cacheExpiry: 3600, checkPeriod: 600 } };
    cacheService = new Services.Cache({ config, log, entries: () => mockRepository });
  });

  afterEach(function() {
    try {
      cacheService.cache?.close?.();
    } finally {
      sinon.restore();
    }
  });

  describe('bootstrap', function() {
    it('should initialize the cache with config options', async function() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-bootstrap-'));
      config.appPath = root;
      try {
        await cacheService.bootstrap();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }

      // Should have called log.verbose with cache options
      expect(log.verbose.called).to.be.true;
    });
  });

  it('resolves the hashed initial stylesheet once and falls back when absent', async function() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-initial-'));
    config.appPath = root;
    config.custom_cache.checkPeriod = 0;
    try {
      await cacheService.bootstrap();
      expect(cacheService.getAdminInitialStylesheet()).to.equal('');
      const styles = path.join(root, '.tmp/public/default/default/styles');
      fs.mkdirSync(styles, { recursive: true });
      fs.writeFileSync(path.join(styles, 'admin-initial.min.css'), 'stable');
      const versioned = 'admin-initial.012345abcdef.min.css';
      fs.writeFileSync(path.join(styles, versioned), 'versioned');
      await cacheService.bootstrap();
      expect(cacheService.exports().getAdminInitialStylesheet()).to.equal(versioned);
      fs.rmSync(styles, { recursive: true });
      expect(cacheService.getAdminInitialStylesheet()).to.equal(versioned);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  describe('get', function() {
    it('should return cached data from local cache when available', function(done) {
      // Set up the cache first
      cacheService.cache = {
        get: sinon.stub().returns({ data: 'cached-value' }),
        set: sinon.stub()
      };

      cacheService.get('test-key').subscribe({
        next: (result: any) => {
          expect(result).to.deep.equal({ data: 'cached-value' });
          done();
        },
        error: done
      });
    });

    it('should query database when local cache misses', function(done) {
      const mockDbData = {
        id: 'test-id',
        name: 'test-key',
        data: { value: 'from-db' },
        ts_added: Math.floor(Date.now() / 1000) // Not expired
      };

      cacheService.cache = {
        get: sinon.stub().returns(undefined),
        set: sinon.stub()
      };

      mockRepository.findByName.resolves(mockDbData);

      cacheService.get('test-key').subscribe({
        next: (result: any) => {
          expect(result).to.deep.equal({ value: 'from-db' });
          done();
        },
        error: done
      });
    });

    it('should return null when database entry is expired', async function() {
      const expiredDbData = {
        id: 'test-id',
        name: 'test-key',
        data: { value: 'expired' },
        ts_added: Math.floor(Date.now() / 1000) - 7200 // Expired (2 hours ago)
      };

      const cacheExpiry = 3600; // 1 hour
      const now = Math.floor(Date.now() / 1000);
      const isExpired = (now - expiredDbData.ts_added) > cacheExpiry;

      expect(isExpired).to.be.true;
      mockRepository.findByName.resolves(expiredDbData);
      cacheService.cache = { get: sinon.stub(), set: sinon.stub() };
      expect(await firstValueFrom(cacheService.get('test-key'))).to.equal(null);
      sinon.assert.calledOnceWithExactly(mockRepository.findByName, 'test-key');
      sinon.assert.notCalled(cacheService.cache.set);
    });

    it('should return null when no database entry exists', async function() {
      // Test that empty data is handled correctly
      const emptyDbData = null;
      mockRepository.findByName.resolves(emptyDbData);

      expect(isEmpty(emptyDbData)).to.be.true;
      cacheService.cache = { get: sinon.stub(), set: sinon.stub() };
      expect(await firstValueFrom(cacheService.get('test-key'))).to.equal(null);
      sinon.assert.calledOnceWithExactly(mockRepository.findByName, 'test-key');
      sinon.assert.notCalled(cacheService.cache.set);
    });
  });

  describe('set', function() {
    it('should update local cache', async function() {
      const mockLocalCache = {
        get: sinon.stub().returns(undefined),
        set: sinon.stub()
      };
      cacheService.cache = mockLocalCache;

      // Mock database operations to not throw
      mockRepository.findByName.resolves(null);

      cacheService.set('test-key', { value: 'test-data' });

      expect(mockLocalCache.set.calledWith('test-key', { value: 'test-data' })).to.be.true;
      await new Promise<void>(resolve => setImmediate(resolve));
      sinon.assert.calledOnce(mockRepository.create);
    });
  });

  describe('getNgAppFileHash', function() {
    it('should return empty hash when app not in hash map', function() {
      cacheService.ngFileAppHash = {};

      const result = cacheService.getNgAppFileHash('unknown-app', 'main');

      expect(result).to.be.undefined;
    });

    it('should return hash with prefix and suffix when available', function() {
      cacheService.ngFileAppHash = {
        'my-app': {
          main: 'abc123'
        }
      };

      const result = cacheService.getNgAppFileHash('my-app', 'main', 'pre-', '-suf');

      expect(result).to.equal('pre-abc123-suf');
    });

    it('should return hash with prefix/suffix when insertEvenOnEmpty is true and hash is empty', function() {
      cacheService.ngFileAppHash = {
        'my-app': {
          main: ''
        }
      };

      const result = cacheService.getNgAppFileHash('my-app', 'main', 'pre-', '-suf', true);

      expect(result).to.equal('pre--suf');
    });
  });

  describe('exports', function() {
    it('should export bootstrap, get, set, and getNgAppFileHash methods', function() {
      const exported = cacheService.exports();

      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('set');
      expect(exported).to.have.property('getNgAppFileHash');
    });
  });
});
