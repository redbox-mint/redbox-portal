const { current } = require('../../helpers/portalFixture.cjs');
import { expect } from 'chai';
import { firstValueFrom } from 'rxjs';
import { randomUUID } from 'node:crypto';

describe('The CacheService', function () {
  let writer: any;
  const fresh = 'fresh-' + randomUUID();
  const name = 'p2-service-persistence-' + randomUUID();
  before(async function () {
    writer = current().cacheReader();
    await writer.bootstrap();
    writer.set(fresh, 'data');
  });

  after(async function () {
    await writer?.close();
    const repository = current().cacheEntries();
    const removed = await Promise.allSettled([fresh, name].map(async key => {
      const row = await repository.findByName(key);
      if (row) await repository.deleteById(row.id);
    }));
    if (removed.some(result => result.status === 'rejected')) throw new Error('Cache cleanup failed');
  });

  it('should return non-null fresh data, null on non-existent data', function (done) {
     writer.get(fresh).subscribe(function(data) {
       expect(data).to.equal('data');
       writer.get('nothere').subscribe(function(nullData) {
         expect(nullData).to.be.null;
         done();
       });
     });
  });

  it('persists best-effort creates and updates for a separate cache instance', async function () {
    const repository = current().cacheEntries();
    const readers: any[] = [];
    async function readPersisted(injected: boolean) {
      let selected = false;
      const reader = current().cacheReader(injected ? () => {
        selected = true;
        return repository;
      } : undefined);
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
      expect(writer.set(name, 'first')).to.equal(undefined);
      await waitForData('first');
      expect(await readPersisted(false)).to.equal('first');
      expect(await readPersisted(true)).to.equal('first');
      expect(writer.set(name, false)).to.equal(undefined);
      await waitForData(false);
      expect(await readPersisted(false)).to.equal(false);
      expect(await readPersisted(true)).to.equal(false);
      writer.set(name, null, 0);
      const row = await waitForData(null);
      expect(typeof row.id).to.equal('string');
      expect(typeof row.ts_added).to.equal('number');
    } finally {
      const closed = await Promise.allSettled(readers.map(reader => reader.close()));
      if (closed.some(result => result.status === 'rejected')) throw new Error('Cache reader close failed');
    }
  });
});
