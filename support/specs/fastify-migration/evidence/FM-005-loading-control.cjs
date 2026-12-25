const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const filename = path.resolve('packages/redbox-core/test/extensions/loading.test.ts');
const local = createRequire(filename);
const ts = local('typescript');
const real = local('../../src/extensions/loading');
const strict = require('node:assert/strict');
const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const targets = new Map([
  ['normalizes CommonJS, ESM default objects and default registration functions', ['cjs-hook', 'esm-default', 'esm-function']],
  ['loads Node conditional fallthrough and pattern exports through the actual host',
    ['nested', 'unknown', 'sync', 'addons', 'masked', 'capture', 'trailing', 'query', 'dotted', 'versioned', 'unicode']],
]);

(async () => {
  for (const mode of ['actual', 'empty', 'wrong-identities', 'truncated', 'duplicate']) {
    let calls;
    let discoveries;
    let delivered;
    const assertion = new Proxy(strict, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== 'function') return value;
        return (...args) => {
          const call = { key, args };
          calls.push(call);
          try {
            return value(...args);
          } catch (error) {
            call.error = error;
            throw error;
          }
        };
      },
    });
    const loading = {
      ...real,
      async discoverInstalledExtensions(root) {
        discoveries++;
        const result = await real.discoverInstalledExtensions(root);
        let extensions = result.extensions;
        if (mode === 'empty') extensions = [];
        if (mode === 'wrong-identities') extensions = extensions.map(e => ({ ...e, name: 'unexpected-' + e.name }));
        if (mode === 'truncated') extensions = extensions.slice(1);
        if (mode === 'duplicate') extensions = [extensions[0], ...extensions.slice(0, -1)];
        delivered = extensions.map(e => e.name).sort();
        return { ...result, extensions };
      },
    };
    const tests = [],
      before = [],
      after = [];
    vm.runInNewContext(
      js,
      {
        exports: {},
        require: name =>
          name === 'node:assert/strict' ? assertion : name === '../../src/extensions/loading' ? loading : local(name),
        describe: (_name, fn) => fn(),
        it: (name, fn) => {
          if (targets.has(name)) tests.push({ name, fn });
        },
        beforeEach: fn => before.push(fn),
        afterEach: fn => after.push(fn),
        console,
        __dirname: path.dirname(filename),
      },
      { filename }
    );
    strict.deepEqual(tests.map(test => test.name).sort(), [...targets.keys()].sort());
    for (const test of tests) {
      const expected = [...targets.get(test.name)].sort();
      calls = [];
      discoveries = 0;
      delivered = undefined;
      let failure;
      try {
        for (const fn of before) await fn();
        calls = [];
        try {
          await test.fn();
        } catch (error) {
          if (mode === 'actual') throw error;
          failure = error;
        }
      } finally {
        for (const fn of after) await fn();
      }
      strict.equal(discoveries, 1);
      const countFailure = mode === 'empty' || mode === 'truncated';
      const size = mode === 'empty' ? 0 : mode === 'truncated' ? expected.length - 1 : expected.length;
      strict.equal(calls.length, mode === 'actual' ? expected.length + 2 : countFailure ? 1 : 2);
      strict.equal(calls[0].key, 'equal');
      strict.deepEqual(calls[0].args, [size, expected.length, 'discovered fixture count']);
      if (!countFailure) {
        const names = calls[1];
        strict.equal(names.key, 'deepEqual');
        strict.equal(names.args[2], 'discovered fixture names');
        strict.deepEqual(Array.from(names.args[0]), delivered);
        strict.deepEqual(Array.from(names.args[1]), expected);
      }
      if (mode !== 'actual') {
        strict.ok(failure instanceof strict.AssertionError);
        strict.equal(failure, calls.at(-1).error);
        strict.equal(failure.operator, countFailure ? 'strictEqual' : 'deepStrictEqual');
      } else {
        strict.deepEqual(delivered, expected);
        strict.ok(calls.every(call => !call.error));
        const rejected = calls.slice(2).filter(call => call.key === 'rejects').length;
        strict.equal(rejected, expected.includes('masked') ? 2 : 0);
        strict.ok(calls.slice(2).every(call => call.key === 'equal' || call.key === 'rejects'));
      }
      console.log(JSON.stringify({ mode, name: test.name, checks: calls.length, failed: Boolean(failure) }));
    }
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
