import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { figshareIndexes } from '../../src/persistence/figshare/preflight';

describe('persistence index command', () => {
  const command = resolve(__dirname, '../../bin/persistence-indexes.cjs');
  const cwd = resolve(__dirname, 'deployment');
  const source = readFileSync(command, 'utf8');

  async function invoke(args: string[], outcome: 'ready' | 'blocked' | 'failure' = 'ready', env: Record<string, string> = {}) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const calls: unknown[] = [];
    const imports: string[] = [];
    const cli = { argv: [process.execPath, command, ...args], cwd: () => cwd, env, exitCode: 0 };
    await runInNewContext(source, {
      process: cli,
      console: { log: (line: string) => stdout.push(line), error: (line: string) => stderr.push(line) },
      require(name: string) {
        imports.push(name);
        if (name === 'node:path') return { resolve };
        assert.equal(name, '../dist/maintenance/indexes');
        return {
          async runIndexMaintenance(options: { mode: string }) {
            calls.push(structuredClone(options));
            if (outcome === 'failure') throw new Error('private-mongo-connection');
            return { mode: options.mode, ready: outcome === 'ready', groups: [], persistence: { pools: 0 } };
          },
        };
      },
    });
    return { stdout, stderr, calls, imports, code: cli.exitCode };
  }

  it('inspects by default and forwards the complete native report', async () => {
    const result = await invoke([]);
    assert.deepEqual(result.imports, ['node:path', '../dist/maintenance/indexes']);
    assert.deepEqual(result.calls, [{ appPath: cwd, mode: 'inspect', environment: 'development', files: {}, env: {} }]);
    assert.equal(result.code, 0);
    assert.deepEqual(result.stderr, []);
    assert.equal(result.stdout.length, 1);
    assert.deepEqual(JSON.parse(result.stdout[0]), {
      mode: 'inspect', ready: true, groups: [], persistence: { pools: 0 },
    });
  });

  it('resolves operational files against the final app directory and requires explicit ensure', async () => {
    const appPath = resolve(cwd, 'portal');
    const result = await invoke([
      '--config', 'deployment.cjs', '--environment-config', 'stage.mjs', '--local-config', 'local.json',
      '--app', appPath, '--environment', 'stage', '--ensure',
    ], 'blocked', { NODE_ENV: 'production' });
    assert.deepEqual(result.calls, [{
      appPath, mode: 'ensure', environment: 'stage', env: { NODE_ENV: 'production' },
      files: {
        application: resolve(appPath, 'deployment.cjs'),
        environment: resolve(appPath, 'stage.mjs'),
        local: resolve(appPath, 'local.json'),
      },
    }]);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout[0]).ready, false);
    assert.match(result.stderr.join(' '), /stop writers/);
  });

  it('handles help and invalid options before loading maintenance', async () => {
    const help = await invoke(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout[0], /--environment-config/);
    assert.deepEqual(help.imports, ['node:path']);
    for (const args of [
      ['--inspect', '--ensure'], ['--ensure', '--ensure'], ['--config'], ['--app', '--ensure'],
      ['--environment', 'a', '--environment', 'b'], ['--local-config', 'a', '--local-config', 'b'],
      ['--unknown'], ['mode'],
    ]) {
      const result = await invoke(args);
      assert.equal(result.code, 2);
      assert.deepEqual(result.stdout, []);
      assert.deepEqual(result.stderr, help.stdout);
      assert.deepEqual(result.imports, ['node:path']);
    }
  });

  it('honours NODE_ENV and redacts operational failures', async () => {
    const result = await invoke(['--inspect'], 'failure', { NODE_ENV: 'production' });
    assert.deepEqual(result.calls, [{ appPath: cwd, mode: 'inspect', environment: 'production', files: {}, env: { NODE_ENV: 'production' } }]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr[0], /preparation failed/);
    assert.doesNotMatch(result.stderr.join(' '), /private-mongo-connection/);
  });

  const selectors = {
    REDBOX_APPLICATION_CONFIG: 'base.cjs',
    REDBOX_ENVIRONMENT_CONFIG: 'env.mjs',
    REDBOX_LOCAL_CONFIG: 'local.cjs',
  };

  it('consumes portal selectors without leaking them into deployment inputs', async () => {
    const appPath = resolve(cwd, 'portal');
    const env = { NODE_ENV: 'production', REDBOX_AGENDA_COLLECTION: 'jobs', OTHER: 'retained' };
    const input = { ...selectors, ...env };
    const result = await invoke(['--ensure', '--app', appPath], 'ready', input);
    assert.equal(result.code, 0);
    assert.deepEqual(result.calls, [{
      appPath, mode: 'ensure', environment: 'production', env,
      files: {
        application: resolve(appPath, 'base.cjs'),
        environment: resolve(appPath, 'env.mjs'),
        local: resolve(appPath, 'local.cjs'),
      },
    }]);
    assert.deepEqual(input, { ...selectors, ...env });
  });

  it('overrides only the selected layer and preserves absolute file targets', async () => {
    const appPath = resolve(cwd, 'other');
    const absolute = resolve(cwd, 'shared.cjs');
    for (const [flag, key] of [
      ['--config', 'application'], ['--environment-config', 'environment'], ['--local-config', 'local'],
    ] as const) {
      const result = await invoke([flag, 'replacement.cjs', '--app', appPath], 'ready', {
        ...selectors, REDBOX_LOCAL_CONFIG: absolute,
      });
      assert.equal(result.code, 0);
      assert.deepEqual(result.calls, [{
        appPath, mode: 'inspect', environment: 'development', env: {},
        files: {
          application: resolve(appPath, 'base.cjs'), environment: resolve(appPath, 'env.mjs'), local: absolute,
          [key]: resolve(appPath, 'replacement.cjs'),
        },
      }]);
    }
  });

  it('rejects blank selected paths before ensure and redacts failed file loads', async () => {
    for (const key of Object.keys(selectors)) {
      for (const invalid of ['', '   ']) {
        const result = await invoke(['--ensure'], 'ready', { ...selectors, [key]: invalid });
        assert.equal(result.code, 1);
        assert.deepEqual(result.calls, []);
        assert.deepEqual(result.imports, ['node:path']);
        assert.deepEqual(result.stdout, []);
        assert.match(result.stderr[0], /preparation failed/);
      }
      const failed = await invoke(['--ensure'], 'failure', { ...selectors, [key]: 'private-selector.cjs' });
      assert.equal(failed.code, 1);
      assert.equal(failed.calls.length, 1);
      assert.deepEqual(failed.stdout, []);
      assert.doesNotMatch(failed.stderr.join(' '), /private-selector|private-mongo/);
    }
  });
});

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
