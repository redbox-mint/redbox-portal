const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { reconcile } = require('../../support/migrations/retire-v5-shims.cjs');

test('retirement inspects first, preserves edits and symlinks, and removes only exact output', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-shims-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'api/services'), { recursive: true });
  const source = '// generated\nmodule.exports = {};\n';
  const sha256 = createHash('sha256').update(source).digest('hex');
  const files = ['Exact', 'Edited', 'Linked', 'Missing'].map(name => ({
    file: `api/services/${name}.js`, generatedHeader: true, tracked: false, sha256,
  }));
  await fs.writeFile(path.join(root, files[0].file), source);
  await fs.writeFile(path.join(root, files[1].file), source + '// institution edit\n');
  await fs.symlink('Exact.js', path.join(root, files[2].file));
  assert.deepEqual((await reconcile(root, { files })).map(row => row.state), ['exact', 'preserved', 'preserved', 'missing']);
  assert.equal(await fs.readFile(path.join(root, files[0].file), 'utf8'), source);
  assert.deepEqual((await reconcile(root, { files }, true)).map(row => row.state), ['removed', 'preserved', 'preserved', 'missing']);
  assert.match(await fs.readFile(path.join(root, files[1].file), 'utf8'), /institution edit/);
  await assert.rejects(reconcile(root, { files: [{ ...files[0], file: 'api/../owned.js' }] }, true), /manifest path/);
});

test('rejects the entire malformed batch before touching an earlier exact shim', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-shim-validation-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'config'));
  const source = '// disposable shim\n';
  const file = 'config/models.js';
  const target = path.join(root, file);
  const first = { file, generatedHeader: true, tracked: false, sha256: createHash('sha256').update(source).digest('hex') };
  const next = { ...first, file: 'api/controllers/webservice/Example.js' };
  const missingTracked = { ...next };
  delete missingTracked.tracked;
  const missingHeader = { ...next };
  delete missingHeader.generatedHeader;
  await fs.writeFile(target, source);
  const invalid = [
    null, {}, missingTracked, missingHeader, Object.create(next),
    ...[0, 1, null, 'false', undefined].map(tracked => ({ ...next, tracked })),
    ...[0, 1, null, 'true', undefined].map(generatedHeader => ({ ...next, generatedHeader })),
    ...['', 'a'.repeat(63), 'A'.repeat(64), [first.sha256], null].map(sha256 => ({ ...next, sha256 })),
    ...['api/services/../services/x.js', 'api/services/./x.js', 'api/services//x.js',
      'api/services/.js', 'api/services/x.js/', 'api/services/x.json', 'api/services/x.ts',
      'api/services/x.js.bak', 'api/services/x.js\n', 'api/services/x\\y.js', 'api/hooks/x.js',
      '/config/local.js', 'config/sub/local.js', 'config/local.cjs', ['config/alias.js']]
      .map(file => ({ ...next, file })),
    first, { ...first, tracked: true }, { ...first, file: 'config/Models.js' },
  ];
  for (const entry of invalid) {
    await assert.rejects(reconcile(root, { files: [first, entry] }, true), /Invalid|Duplicate/);
    assert.equal(await fs.readFile(target, 'utf8'), source);
  }
  for (const manifest of [null, { entries: [first] }, { files: {} }]) {
    await assert.rejects(reconcile(root, manifest, true), /Invalid/);
  }
  assert.equal(await fs.readFile(target, 'utf8'), source);
});

test('skips tracked and authored files, preserves linked parents and accepts nested JS', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-shim-scope-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = '// disposable shim\n';
  const sha256 = createHash('sha256').update(source).digest('hex');
  const entry = file => ({ file, generatedHeader: true, tracked: false, sha256 });
  const files = [
    { ...entry('config/orm.js'), tracked: true },
    { ...entry('api/models/Institution.js'), generatedHeader: false },
    entry('api/controllers/webservice/Read-v2.js'),
    entry('api/services/linked/Example.js'),
  ];
  for (const file of [...files.slice(0, 3).map(item => item.file), 'private/Example.js']) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, source);
  }
  await fs.mkdir(path.join(root, 'api/services'));
  await fs.symlink(path.join(root, 'private'), path.join(root, 'api/services/linked'), 'dir');
  const states = async apply => (await reconcile(root, { files }, apply)).map(row => row.state);
  assert.deepEqual(await states(undefined), ['exact', 'preserved']);
  assert.deepEqual(await states('false'), ['exact', 'preserved']);
  assert.deepEqual(await states(true), ['removed', 'preserved']);
  for (const file of ['config/orm.js', 'api/models/Institution.js', 'private/Example.js']) {
    assert.equal(await fs.readFile(path.join(root, file), 'utf8'), source);
  }
});
