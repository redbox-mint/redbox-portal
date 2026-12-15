import { expect } from 'chai';
import { CacheService as CacheModule, getCacheEntryRepository } from '@researchdatabox/redbox-core';
import { firstValueFrom } from 'rxjs';

class CacheReader extends CacheModule.Services.Cache {
  close(): void {
    this.cache?.close();
  }
}

describe('The CacheService', function () {
  before(function (done) {
    CacheService.set('fresh', 'data');
    done();
  });

  it('should return non-null fresh data, null on non-existent data', function (done) {
     CacheService.get('fresh').subscribe(function(data) {
       expect(data).to.equal('data');
       CacheService.get('nothere').subscribe(function(nullData) {
         expect(nullData).to.be.null;
         done();
       });
     });
  });

  it('persists best-effort creates and updates for a separate cache instance', async function () {
    const repository = getCacheEntryRepository(sails);
    const name = 'p2-service-persistence';
    const readers: CacheReader[] = [];
    async function readPersisted(injected: boolean) {
      let selected = false;
      const reader = injected ? new CacheReader({
        entries: () => {
          selected = true;
          return repository;
        },
        config: sails.config,
        log: sails.log,
      }) : new CacheReader();
      readers.push(reader);
      await reader.bootstrap();
      const data = await firstValueFrom(reader.get(name));
      expect(selected).to.equal(injected);
      return data;
    }

    async function waitForData(expected: unknown) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const row = await repository.findByName(name);
        if (row && row.data === expected) return row;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Best-effort cache write did not complete during the test');
    }
    try {
      expect(CacheService.set(name, 'first')).to.equal(undefined);
      await waitForData('first');
      expect(await readPersisted(false)).to.equal('first');
      expect(await readPersisted(true)).to.equal('first');
      expect(CacheService.set(name, false)).to.equal(undefined);
      await waitForData(false);
      expect(await readPersisted(false)).to.equal(false);
      expect(await readPersisted(true)).to.equal(false);
      CacheService.set(name, null, 0);
      const row = await waitForData(null);
      expect(typeof row.id).to.equal('string');
      expect(typeof row.ts_added).to.equal('number');
    } finally {
      for (const reader of readers) reader.close();
      const row = await repository.findByName(name);
      if (row) await repository.deleteById(row.id);
    }
  });

});
