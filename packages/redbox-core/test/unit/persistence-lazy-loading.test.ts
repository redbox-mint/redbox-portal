import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sourcePath } from '../support/source-paths.js';

describe('lazy persistence module resolution', function () {
  let directory: string;

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'redbox-core-only-'));
    await cp(sourcePath(import.meta.dirname, '../../dist'), join(directory, 'dist'), { recursive: true });
    const manifest = sourcePath(import.meta.dirname, '../../package.json');
    const load = createRequire(manifest);
    const { dependencies } = JSON.parse(await readFile(manifest, 'utf8'));
    for (const name of Object.keys(dependencies)) {
      const installed = load.resolve
        .paths(name)
        ?.map(root => join(root, name))
        .find(existsSync);
      if (!installed) continue;
      const target = join(directory, 'node_modules', name);
      await mkdir(dirname(target), { recursive: true });
      await symlink(installed, target, 'junction');
    }
  });

  after(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  function run(source: string) {
    execFileSync(process.execPath, ['--unhandled-rejections=strict', '--no-global-search-paths', '-e', source], {
      cwd: directory,
      stdio: 'pipe',
    });
  }

  it('throws synchronously when the public preflight or storage bridge module is absent', async () => {
    const groups = [
      'migration',
      'reference',
      'configuration',
      'progress',
      'harvest',
      'siem',
      'figshare',
      'storage',
      'vocabulary',
      'branding',
      'identity',
    ];
    const files = [
      ...groups.map(group => `${group}/preflight.js`),
      'prisma/catalog.js',
      'prisma/modelFilter.js',
      'prisma/recordOperations.js',
      'storage/PrismaRecordRevisionMaintenance.js',
    ].map(path => join(directory, 'dist/persistence', path));
    const withheld: string[] = [];
    try {
      for (const file of files) {
        await rename(file, file + '.withheld');
        withheld.push(file);
      }
      run(String.raw`
        const assert = require('node:assert/strict');
        const runtimePath = require.resolve('./dist/persistence/runtime.js');
        const storagePath = require.resolve('./dist/persistence/storage/prismaAdapter.js');
        const runtime = require(runtimePath);
        const storage = require(storagePath);

        function expectMissing(invoke, requester, specifier) {
          assert.throws(() => invoke({}), error => {
            assert.equal(error.code, 'MODULE_NOT_FOUND');
            assert.equal(error.message.split('\n')[0], "Cannot find module '" + specifier + "'");
            assert.equal(error.requireStack[0], requester);
            return true;
          });
        }

        const preflights = Object.keys(runtime).filter(
          name => /^(inspect|ensure).*Persistence(?:Index(?:es)?)?$/.test(name)
        );
        assert.equal(preflights.length, 21);
        for (const name of preflights) {
          const group = /^(?:inspect|ensure)(.*)Persistence/.exec(name)[1].toLowerCase();
          expectMissing(runtime[name], runtimePath, './' + group + '/preflight');
        }
        const adapters = {
          persistenceCollections: '../prisma/catalog',
          persistenceCollectionIndexes: '../prisma/catalog',
          prismaModelFilter: '../prisma/modelFilter',
          prismaRecordFieldOperations: '../prisma/recordOperations',
          prismaRecordValues: '../prisma/recordOperations',
          prismaRecordSnapshot: '../prisma/recordOperations',
          prismaRecordRevisionBatches: './PrismaRecordRevisionMaintenance',
        };
        for (const [name, specifier] of Object.entries(adapters)) expectMissing(storage[name], storagePath, specifier);
      `);
    } finally {
      for (const file of withheld) await rename(file + '.withheld', file);
    }
  });

  it('rejects maintenance with the extension entry error on a core-only install', () => {
    run(String.raw`
      const assert = require('node:assert/strict');
      const entry = require.resolve('./dist/persistence/maintenance.js');
      const { prepareSelectedPersistenceIndexes } = require(entry);
      assert.rejects(
        prepareSelectedPersistenceIndexes({ config: {}, log: {} }, 'inspect'),
        error => {
          assert.equal(error.code, 'MODULE_NOT_FOUND');
          assert.equal(error.message.split('\n')[0],
            "Cannot find module '@researchdatabox/sails-hook-redbox-storage-mongo/extension'");
          assert.equal(error.requireStack[0], entry);
          return true;
        }
      ).catch(error => { console.error(error); process.exitCode = 1; });
    `);
  });
});
