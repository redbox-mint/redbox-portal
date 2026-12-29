import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { resolveStartupConfiguration } from '../../src/configuration';

const { reconcile }: {
  reconcile(root: string, inventory: { files: { file: string; generatedHeader: boolean; tracked: boolean; sha256: string }[] },
    apply?: boolean): Promise<{ file: string; state: string }[]>;
} = require('../../../../support/migrations/retire-v5-shims.cjs');

describe('offline generated-file migration', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-reconcile-'));
    await fs.mkdir(path.join(directory, 'api/services'), { recursive: true });
  });
  afterEach(async () => fs.rm(directory, { recursive: true, force: true }));

  describe('conservative generated-file reconciliation', () => {
    const file = 'api/services/ExampleService.js';
    const source = '// trusted generated output\n';
    function inventory() { return { files: [{ file, generatedHeader: true, tracked: false, sha256: createHash('sha256').update(source).digest('hex') }] }; }
    it('does not create a missing generated file', async () => {
      assert.deepEqual(await reconcile(directory, inventory(), true), [{ file, state: 'missing' }]);
      await assert.rejects(fs.access(path.join(directory, file)), { code: 'ENOENT' });
    });
    it('preserves differing content for manual migration', async () => {
      await fs.writeFile(path.join(directory, file), source + '// authored change\n');
      assert.deepEqual(await reconcile(directory, inventory(), true), [{ file, state: 'preserved' }]);
      assert.equal(await fs.readFile(path.join(directory, file), 'utf8'), source + '// authored change\n');
    });
    it('leaves identical file contents and timestamps unchanged during inspection', async () => {
      await fs.writeFile(path.join(directory, file), source);
      const time = new Date('2020-01-01T00:00:00Z');
      await fs.utimes(path.join(directory, file), time, time);
      assert.deepEqual(await reconcile(directory, inventory()), [{ file, state: 'exact' }]);
      assert.equal((await fs.stat(path.join(directory, file))).mtimeMs, time.getTime());
    });
  });

});

describe('owned configuration layers', () => {
  function resolve(core: Record<string, unknown>, config: Record<string, unknown>) {
    return resolveStartupConfiguration({
      schema: z.record(z.string(), z.unknown()),
      core: { source: 'core', values: core },
      extensions: { providers: [{ name: 'institution', root: '.', declaration: { apiVersion: 1, config } }] },
    });
  }

  it('replaces grants without inheriting flags and leaves both inputs independent', () => {
    const core = { auth: { rules: [{ path: '/admin', role: 'Admin', can_update: true }] } };
    const config = { auth: { rules: [{ path: '/admin', role: 'Reader', can_read: true }] } };
    const result = resolve(core, config);
    assert.deepEqual(result.auth, config.auth);
    assert.notEqual(result.auth, config.auth);
    config.auth.rules[0].role = 'Changed';
    assert.deepEqual(result.auth, { rules: [{ path: '/admin', role: 'Reader', can_read: true }] });
    assert.equal(core.auth.rules[0].can_update, true);
  });

  it('retains omitted grants and clears them on explicit empty replacement', () => {
    const auth = { rules: [{ path: '/reports', role: 'Reader' }] };
    assert.deepEqual(resolve({ auth }, { auth: { enabled: true } }).auth, { ...auth, enabled: true });
    assert.deepEqual(resolve({ auth }, { auth: { rules: [] } }).auth, { rules: [] });
  });

  it('rejects prototype keys inside job options', () => {
    const options = { ['__proto__']: { privileged: true } };
    assert.throws(() => resolve({}, { agendaQueue: { jobs: { audit: { options } } } }), /unsafe|invalid|forbidden/i);
    assert.equal(Object.hasOwn(Object.prototype, 'privileged'), false);
  });
});
