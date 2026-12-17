import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { figshareIndexes } from '../../src/persistence/figshare/preflight';

describe('persistence index deployment fixture', () => {
  it('keeps a packable fixture identical to the generated-hook template', () => {
    const root = resolve(__dirname, '../../../..');
    const fixture = resolve(root, 'support/resources/mongodb-persistence-indexes.js');
    const template = resolve(
      root,
      'packages/redbox-dev-tools/templates/hook-archetype/standard/support/mongodb-persistence-indexes.js.hbs'
    );
    assert(lstatSync(fixture).isFile(), 'npm pack omits symbolic links; deployment fixtures must be regular files');
    assert.deepEqual(readFileSync(fixture), readFileSync(template));
  });

  it('keeps the deployment fixture packable and uses the owned core maintenance entrypoint', () => {
    const root = resolve(__dirname, '../../../..');
    const fixture = resolve(root, 'support/resources/mongodb-persistence-indexes.js');
    const packageRoot = resolve(root, 'packages/redbox-core');
    const metadata = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
    const command = resolve(packageRoot, 'bin/persistence-indexes.cjs');
    assert(metadata.files.includes('bin'));
    assert(lstatSync(command).isFile());
    execFileSync(process.execPath, ['--check', command]);
    assert(lstatSync(fixture).isFile(), 'npm pack omits symbolic links; deployment fixtures must be regular files');
    execFileSync(process.execPath, ['--check', fixture]);
  });

  it('deploys the sync indexes in core and state-specific preview expiry in storage', () => {
    const fixture = resolve(__dirname, '../../../../support/resources/mongodb-persistence-indexes.js');
    const indexes = new Map<string, unknown>();
    const db = {
      getSiblingDB: (database: string) => ({
        getCollection: (collection: string) => ({
          createIndex(keys: object, options: { name: string }) {
            if (!['figsharesync', 'figshareadminpreview'].includes(collection)) return;
            const id = [database, collection, options.name].join('/');
            assert(!indexes.has(id), id);
            indexes.set(id, structuredClone({ keys, ...options }));
          },
        }),
      }),
    };
    runInNewContext(readFileSync(fixture, 'utf8'), { db });
    const collation = { locale: 'simple' };
    assert.equal(indexes.size, figshareIndexes.length + 3);
    for (const { name, keys, unique = false, partialFilter } of figshareIndexes) {
      assert.deepEqual(indexes.get('redbox-portal/figsharesync/' + name), {
        keys, name, unique, collation, ...(partialFilter && { partialFilterExpression: partialFilter }),
      });
    }
    for (const [field, expireAfterSeconds, state] of [
      ['expiresAt', 0, 'ready'],
      ['claimedAt', 86400, 'applying'],
      ['retainUntil', 0, { $in: ['applied', 'rejected', 'cancelled', 'expired'] }],
    ] as const) {
      const name = field + '_1';
      assert.deepEqual(indexes.get('redbox-storage/figshareadminpreview/' + name), {
        keys: { [field]: 1 }, name, collation, expireAfterSeconds, partialFilterExpression: { state },
      });
    }
  });
});
