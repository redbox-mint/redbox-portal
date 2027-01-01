import { sourceDirectory } from '../support/source-paths.js';
import assert from 'node:assert/strict';
import zod = require('zod');
import z = zod.z;
import { portalSchema, portalDefaults } from '../../src/configuration/portal.js';
import { execFileSync } from 'node:child_process';
import { loadStartupConfiguration } from '../../src/configuration/loading.js';
import { ConfigurationError, resolveStartupConfiguration } from '../../src/configuration/index.js';
import { resolveExtensionData, type ExtensionDataProvider } from '../../src/extensions/resolution.js';

const schema = z
  .object({
    server: z
      .object({
        port: z.number().int().min(0).max(65535),
        tags: z.array(z.string()),
        optional: z.string().nullable().optional(),
      })
      .strict(),
    brandingConfigurationDefaults: z.object({ menu: z.array(z.string()) }).strict(),
    agendaQueue: z
      .object({
        jobs: z.record(
          z.string(),
          z
            .object({
              fnName: z.string(),
              options: z
                .object({ concurrency: z.number().positive().optional(), lockLimit: z.number().optional() })
                .strict()
                .optional(),
            })
            .strict()
        ),
      })
      .strict(),
    transform: z.custom<(value: string) => string>(value => typeof value === 'function'),
  })
  .strict();
const transform = (value: string) => value.toUpperCase();
const core = {
  source: 'core',
  values: {
    server: { port: 1, tags: ['a', 'b'] },
    brandingConfigurationDefaults: { menu: ['a', 'b'] },
    agendaQueue: { jobs: { old: { fnName: 'old', options: { concurrency: 1 } } } },
    transform,
  },
};
const executablePaths = ['transform'];
describe('Startup configuration', () => {
  it('accepts PDF source path prefixes and the empty value used for the current-brand default', () => {
    const pdfgen = {
      token: '',
      appUrlOverride: '',
      pdfPrefix: 'pdf',
      readinessStrategy: 'networkIdle',
      readinessTimeout: 60000,
      networkIdleTime: 2000,
      waitForSelector: '',
      waitForFunction: '',
      enableChromeLogging: false,
      maxRetries: 2,
      retryDelayMs: 5000,
      retryBackoffMultiplier: 2,
    };
    for (const sourceUrlBase of ['', '/institution/research/record/view', '/institution/research/record/render?oid=']) {
      const config = resolveStartupConfiguration({
        schema: portalSchema,
        core: portalDefaults(),
        executablePaths: [
          'dompurify.hooks.afterSanitizeAttributes',
          'dompurify.hooks.beforeSanitizeElements',
          'dompurify.hooks.afterSanitizeElements',
        ],
        application: { source: 'institution PDF settings', values: { pdfgen: { ...pdfgen, sourceUrlBase } } },
      });
      assert.equal(config.pdfgen?.sourceUrlBase, sourceUrlBase);
    }
    assert.throws(() => portalSchema.shape.pdfgen.parse({ ...pdfgen, sourceUrlBase: 123 }), /string/);
  });
  it('accepts explicit IdP logout origins and refuses URLs with paths or credentials', () => {
    const defaults = portalDefaults().values;
    for (const origin of ['https://identity.example.invalid', 'http://localhost:28080']) {
      const result = portalSchema.shape.auth.parse({ ...(defaults.auth as object), logoutOrigins: [origin] });
      assert.deepEqual(result.logoutOrigins, [origin]);
    }
    for (const origin of [
      'https://identity.example.invalid/path',
      'https://user:password@identity.example.invalid',
      'javascript:alert(1)',
    ]) {
      assert.equal(
        portalSchema.shape.auth.safeParse({ ...(defaults.auth as object), logoutOrigins: [origin] }).success,
        false
      );
    }
  });
  it('resolves every layer in order with typed env and CLI inputs, retaining functions', () => {
    const extensions = resolveExtensionData(
      [
        { name: 'low', root: '.', declaration: { config: { server: { port: 2 } } } },
        { name: 'high', root: '.', declaration: { config: { server: { port: 3 } } } },
      ],
      ['high']
    );
    const bindings = { PORT: { path: ['server', 'port'], parse: Number } };
    const resolve = (extra = {}) =>
      resolveStartupConfiguration({
        schema,
        core,
        extensions,
        executablePaths,
        application: { source: 'application', values: { server: { port: 4 } } },
        environment: { source: 'production', values: { server: { port: 5 } } },
        local: { source: 'local', values: { server: { port: 6 } } },
        ...extra,
      });
    assert.equal(resolveStartupConfiguration({ schema, core, executablePaths }).server.port, 1);
    assert.equal(resolveStartupConfiguration({ schema, core, executablePaths, extensions }).server.port, 3);
    assert.equal(resolve({ environment: undefined, local: undefined }).server.port, 4);
    assert.equal(resolve({ local: undefined }).server.port, 5);
    assert.equal(resolve().server.port, 6);
    assert.equal(resolve({ local: { source: 'local', values: { server: { port: undefined } } } }).server.port, 5);
    assert.equal(
      resolve({ env: { REDBOX_PORT: '7', PATH: '/ignore' }, environmentInputs: { REDBOX_PORT: bindings.PORT } }).server
        .port,
      7
    );
    const config = resolve({
      env: { REDBOX_PORT: '7' },
      environmentInputs: { REDBOX_PORT: bindings.PORT },
      argv: ['--port=8'],
      commandLineInputs: { port: bindings.PORT },
    });
    assert.equal(config.server.port, 8);
    assert.equal(config.transform, transform);
    assert.equal(config.transform('ok'), 'OK');
    assert(Object.isFrozen(config.server.tags));
    assert(!Object.isFrozen(core.values.server));
  });
  it('retains enumerable named fields and their sibling settings across overrides', () => {
    const resolved = resolveStartupConfiguration({
      schema: z.object({ fields: z.record(z.string(), z.object({ label: z.string(), order: z.number() })) }),
      core: {
        source: 'core',
        values: { fields: { title: { label: 'Title', order: 1 }, status: { label: 'Status', order: 2 } } },
      },
      application: { source: 'application', values: { fields: { title: { label: 'Project' } } } },
      local: { source: 'local', values: { fields: { title: { order: 3 } } } },
    });
    assert.deepEqual(Object.entries(resolved.fields), [
      ['title', { label: 'Project', order: 3 }],
      ['status', { label: 'Status', order: 2 }],
    ]);
    assert(Object.isFrozen(resolved.fields.title));
  });
  it('merges declared workflows after provider config and before higher providers and application layers', () => {
    const workflowSchema = schema.extend({ workflow: z.record(z.string(), z.record(z.string(), z.unknown())) });
    const workflows = { review: { draft: { form: 'declared' } } };
    const low = {
      name: 'low',
      root: '.',
      declaration: {
        config: { workflow: { review: { draft: { form: 'config' }, published: { form: 'published' } } } },
        workflows,
      },
    };
    const resolve = (
      providers: readonly ExtensionDataProvider[] = [low],
      application?: { source: string; values: Record<string, unknown> }
    ) =>
      resolveStartupConfiguration({
        schema: workflowSchema,
        core: { ...core, values: { ...core.values, workflow: {} } },
        executablePaths,
        extensions: resolveExtensionData(
          providers,
          providers.some(provider => provider.name === 'high') ? ['high'] : []
        ),
        application,
      });
    assert.deepEqual(resolve().workflow.review, { draft: { form: 'declared' }, published: { form: 'published' } });
    const higher = {
      ...low,
      name: 'high',
      declaration: { workflows: { review: { draft: { form: 'high' } } } },
    };
    assert.deepEqual(resolve([low, higher]).workflow.review.draft, { form: 'high' });
    assert.deepEqual(
      resolve([low], { source: 'application', values: { workflow: { review: { draft: { form: 'app' } } } } }).workflow
        .review.draft,
      { form: 'app' }
    );
    assert.equal(workflows.review.draft.form, 'declared');
    assert(!Object.isFrozen(workflows));
  });

  it('replaces ordinary and branded arrays, merges jobs by name and preserves inputs', () => {
    const values = {
      server: { tags: ['x'], optional: null },
      brandingConfigurationDefaults: { menu: ['x'] },
      agendaQueue: {
        jobs: [
          { name: 'old', options: { lockLimit: 2 } },
          { name: 'new', fnName: 'new' },
        ],
      },
    };
    const config = resolveStartupConfiguration({
      schema,
      core,
      executablePaths,
      application: { source: 'app', values },
    });
    assert.deepEqual(config.server.tags, ['x']);
    assert.equal(config.server.optional, null);
    assert.deepEqual(config.brandingConfigurationDefaults.menu, ['x']);
    assert.deepEqual(config.agendaQueue.jobs.old, { fnName: 'old', options: { concurrency: 1, lockLimit: 2 } });
    assert.equal(config.agendaQueue.jobs.new.fnName, 'new');
    assert.equal(values.agendaQueue.jobs[0].name, 'old');
  });
  it('replaces literal siblings at hook priority without changing shared declarations', () => {
    const shared = { _dontMerge: ['queries'], queries: { high: true } };
    const config = { vocab: shared, other: shared };
    const extensions = resolveExtensionData(
      [
        { name: 'high', root: '.', declaration: { config } },
        { name: 'low', root: '.', declaration: { config: { vocab: { queries: { low: true } } } } },
      ],
      ['high']
    );
    const options = {
      schema: z.looseObject({}),
      core: {
        source: 'core',
        values: { vocab: { queries: { core: true }, keep: true }, other: { queries: { core: true } } },
      },
      extensions,
      application: { source: 'app', values: { vocab: { queries: { app: true } } } },
    };
    for (let i = 0; i < 2; i++) {
      const result = resolveStartupConfiguration(options);
      assert.deepEqual(result, {
        vocab: { keep: true, queries: { high: true, app: true } },
        other: { queries: { high: true } },
      });
    }
    assert.deepEqual(shared, { _dontMerge: ['queries'], queries: { high: true } });
    assert(!Object.isFrozen(shared.queries));
  });
  it('consumes only literal sibling names and leaves absent and undefined values alone', () => {
    const result = resolveStartupConfiguration({
      schema: z.looseObject({}),
      core: {
        source: 'core',
        values: { 'a.b': { old: true }, a: { b: true }, missing: 1, keep: 2, nested: { old: true }, entries: [1, 2] },
      },
      application: {
        source: 'app',
        values: {
          _dontMerge: ['a.b', 'missing', 'keep', 321],
          'a.b': {},
          keep: undefined,
          nested: { _dontMerge: 'old', next: true },
          entries: [{ _dontMerge: ['options'], options: { _dontMerge: [], value: null } }],
        },
      },
    });
    assert.deepEqual(result, {
      'a.b': {},
      a: { b: true },
      missing: 1,
      keep: 2,
      nested: { old: true, next: true },
      entries: [{ options: { value: null } }],
    });
  });
  it('replaces Agenda jobs, one named job or its options without changing array rules', () => {
    const resolve = (agendaQueue: Record<string, unknown>) =>
      resolveStartupConfiguration({
        schema,
        core,
        executablePaths,
        application: { source: 'app', values: { agendaQueue } },
      }).agendaQueue.jobs;
    assert.deepEqual(resolve({ _dontMerge: ['jobs'], jobs: [{ name: 'new', fnName: 'next' }] }), {
      new: { fnName: 'next' },
    });
    assert.deepEqual(resolve({ jobs: { _dontMerge: ['old'], old: { fnName: 'next' } } }), { old: { fnName: 'next' } });
    assert.deepEqual(resolve({ jobs: [{ name: 'old', _dontMerge: ['options'], options: { lockLimit: 2 } }] }), {
      old: { fnName: 'old', options: { lockLimit: 2 } },
    });
    assert.throws(
      () => resolve({ jobs: { _dontMerge: ['old'], old: {} } }),
      error =>
        error instanceof ConfigurationError && error.source === 'app' && error.path === 'agendaQueue.jobs.old.fnName'
    );
  });
  it('rejects unknown keys, unsafe values and unapproved functions with source/path and no values', () => {
    for (const values of [
      { server: { port: 'credential-value' } },
      { unknown: 'credential-value' },
      { server: { tags: transform } },
      JSON.parse('{"__proto__":{"polluted":true}}'),
    ]) {
      assert.throws(
        () => resolveStartupConfiguration({ schema, core, executablePaths, local: { source: 'local', values } }),
        error => {
          assert(error instanceof ConfigurationError);
          assert.equal(error.source, 'local');
          assert(!error.message.includes('credential-value'));
          return true;
        }
      );
    }
    assert.throws(
      () => resolveStartupConfiguration({ schema, core, executablePaths, env: { sails_unknown: 'secret' } }),
      /unsupported input/
    );
    assert.throws(
      () => resolveStartupConfiguration({ schema, core, executablePaths, argv: ['--port=1', '--port=2'] }),
      /unique/
    );
    assert.throws(
      () =>
        resolveStartupConfiguration({
          schema,
          core,
          executablePaths,
          local: { source: 'local', values: { agendaQueue: { jobs: [{ name: 'same' }, { name: 'same' }] } } },
        }),
      /duplicate job/
    );
  });
});

describe('extension authorization rules', () => {
  const grant = { path: '/shared', role: 'Admin', can_update: true };
  const read = { path: '/shared', role: 'Admin', can_read: true };
  const guest = { path: '/public', role: 'Guest', can_read: true };
  const core = { source: 'core', values: { auth: { rules: [grant], roles: ['Admin', 'Guest'] } } };
  const schema = z.object({ auth: z.object({ rules: z.array(z.json()), roles: z.array(z.string()) }) });
  const resolve = (auth: Record<string, unknown>[], application?: Record<string, unknown>) =>
    resolveStartupConfiguration({
      schema,
      core,
      extensions: {
        providers: auth.map((settings, i) => ({ name: 'hook-' + i, declaration: { config: { auth: settings } } })),
      },
      application: application && { source: 'application', values: { auth: application } },
    }).auth;

  it('preserves core and hook ordering and removes only structurally identical grants', () => {
    const branded = { ...read, branding: 'institution' };
    const reordered = { can_read: true, role: 'Admin', path: '/shared' };
    const role = { ...read, role: 'Researcher' };
    const first = { rules: [read, reordered, branded] };
    const second = { rules: [grant, guest, role, { ...read, can_update: false }], roles: ['Guest'] };
    const expected = [grant, read, branded, guest, role, { ...read, can_update: false }];
    for (let i = 0; i < 2; i++) {
      const result = resolve([first, second]);
      assert.deepEqual(result.rules, expected);
      assert.deepEqual(result.roles, ['Guest']);
      assert.notEqual(result.rules[1], read);
    }
    assert(!Object.isFrozen(read));
    assert.deepEqual(first.rules, [read, reordered, branded]);
  });

  it('keeps explicit replacements verbatim, appends later hook grants, and ignores missing siblings', () => {
    const replacement = { _dontMerge: ['rules'], rules: [read, read] };
    assert.deepEqual(resolve([replacement]).rules, [read, read]);
    assert.deepEqual(resolve([replacement, { rules: [guest] }]).rules, [read, guest]);
    assert.deepEqual(resolve([{ rules: [guest] }, { _dontMerge: ['rules'] }]).rules, [grant, guest]);
    assert.deepEqual(resolve([{ rules: [guest] }, { _dontMerge: ['rules'], rules: [] }]).rules, []);
    assert.deepEqual(replacement._dontMerge, ['rules']);
  });

  it('strips nested directives on the owned rule and retains explicit application policy overrides', () => {
    const rule = { ...read, _dontMerge: ['can_update'] };
    assert.deepEqual(resolve([{ rules: [rule] }]).rules, [grant, read]);
    assert.deepEqual(rule._dontMerge, ['can_update']);
    assert.deepEqual(resolve([{ rules: [read] }], { rules: [guest] }).rules, [guest]);
    assert.deepEqual(resolve([{ rules: [read] }], { rules: [] }).rules, []);
  });
});

describe('offline awaited configuration loading', () => {
  it('imports the compiled public surface without Sails, clients or listeners', () => {
    execFileSync(
      process.execPath,
      [
        '-e',
        String.raw`
      const assert = require('node:assert/strict');
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function(name, ...args) { assert(!/^sails(?:\/|$)/.test(name)); return load.call(this, name, ...args); };
      const net = require('node:net');
      net.Socket.prototype.connect = net.Server.prototype.listen = () => { throw Error('offline config acquired a resource'); };
      assert.equal(global.sails, undefined);
      const before = process.listenerCount('SIGTERM');
      require('./dist/configuration');
      assert.equal(process.listenerCount('SIGTERM'), before);
      assert(!Object.keys(require.cache).some(p => /\/redbox-core\/(?:dist\/)?(?:compat\/|CoreBase\.js$|dist\/index\.js$)/.test(p)));
    `,
      ],
      { cwd: sourceDirectory(import.meta.dirname) + '/../..', stdio: 'pipe' }
    );
  });
  it('awaits native ESM top-level work and CommonJS files without acquiring resources', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const directory = await mkdtemp(path.join(tmpdir(), 'redbox-config-'));
    try {
      await writeFile(
        path.join(directory, 'app.mjs'),
        'await new Promise(r=>setTimeout(r,10)); export default {server:{port:12}};'
      );
      await writeFile(path.join(directory, 'local.cjs'), 'module.exports={server:{tags:["local"]}};');
      const config = await loadStartupConfiguration({
        schema,
        core,
        executablePaths,
        files: { application: path.join(directory, 'app.mjs'), local: path.join(directory, 'local.cjs') },
      });
      assert.equal(config.server.port, 12);
      assert.deepEqual(config.server.tags, ['local']);
      await assert.rejects(
        loadStartupConfiguration({
          schema,
          core,
          executablePaths,
          files: { application: path.join(directory, 'missing.mjs') },
        }),
        /application file at root/
      );
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
