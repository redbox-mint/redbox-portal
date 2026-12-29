import assert from 'node:assert/strict';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { loadStartupConfiguration } from '../../src/configuration/loading';
import { ConfigurationError, portalDefaults, portalSchema, resolveStartupConfiguration } from '../../src/configuration';
import { resolveExtensions, type ExtensionProvider } from '../../src/extensions';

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
          'agendaQueue.jobs.RecordsService-RecoverRecordAudit.options.backoff',
          'agendaQueue.jobs.RecordsService-ReconcilePostCommitSave.options.backoff',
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
    const extensions = resolveExtensions(
      [
        { name: 'low', root: '.', declaration: { apiVersion: 1, config: { server: { port: 2 } } } },
        { name: 'high', root: '.', declaration: { apiVersion: 1, config: { server: { port: 3 } } } },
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
  it('merges declared workflows after provider config and before higher providers and application layers', () => {
    const workflowSchema = schema.extend({ workflow: z.record(z.string(), z.record(z.string(), z.unknown())) });
    const workflows = { review: { draft: { form: 'declared' } } };
    const low = {
      name: 'low',
      root: '.',
      declaration: {
        apiVersion: 1 as const,
        config: { workflow: { review: { draft: { form: 'config' }, published: { form: 'published' } } } },
        workflows,
      },
    };
    const resolve = (
      providers: readonly ExtensionProvider[] = [low],
      application?: { source: string; values: Record<string, unknown> }
    ) =>
      resolveStartupConfiguration({
        schema: workflowSchema,
        core: { ...core, values: { ...core.values, workflow: {} } },
        executablePaths,
        extensions: resolveExtensions(providers, providers.some(provider => provider.name === 'high') ? ['high'] : []),
        application,
      });
    assert.deepEqual(resolve().workflow.review, { draft: { form: 'declared' }, published: { form: 'published' } });
    const higher = {
      ...low,
      name: 'high',
      declaration: { apiVersion: 1 as const, workflows: { review: { draft: { form: 'high' } } } },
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
      { cwd: __dirname + '/../..', stdio: 'pipe' }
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

describe('configuration data boundaries', () => {
  const dataSchema = z.object({ data: z.unknown() });
  const snapshot = (data: unknown) =>
    resolveStartupConfiguration({ schema: dataSchema, core: { source: 'fixture', values: { data } } });
  const redacted = (error: unknown) =>
    error instanceof ConfigurationError && !String(error.stack).includes('private-value') && !error.cause;

  it('owns repeated references and nested arrays without freezing the caller or schema defaults', () => {
    const shared = { value: 1 };
    const data = { toString: [shared], hasOwnProperty: shared };
    const result = snapshot(data).data as typeof data;
    shared.value = 2;
    assert.equal(result.hasOwnProperty.value, 1);
    assert(Object.isFrozen(result.toString) && Object.isFrozen(result.toString[0]));
    assert(!Object.isFrozen(data.toString));
    const transformed = resolveStartupConfiguration({
      schema: z.object({}).transform(() => ({ shared })),
      core: { source: 'core', values: {} },
    });
    assert(Object.isFrozen(transformed.shared));
    assert(!Object.isFrozen(shared));
  });

  it('rejects accessors, cycles, sparse arrays and non-data values even under unknown schemas', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const sparse = [1];
    sparse.length = 2;
    const unreadable = Object.defineProperty({}, 'nested', {
      enumerable: true,
      get() {
        throw Error('private-value');
      },
    });
    for (const data of [cycle, sparse, unreadable, new Date(), new Map(), Symbol(), 1n, NaN, { [Symbol()]: true }])
      assert.throws(() => snapshot(data), redacted);
  });

  it('rejects reserved names in nested records, named jobs and mapped paths before parsing', () => {
    for (const key of ['__proto__', 'prototype', 'constructor']) {
      assert.throws(() => snapshot([{ [key]: true }]), redacted);
      assert.throws(
        () =>
          resolveStartupConfiguration({
            schema,
            core,
            executablePaths,
            local: { source: 'local', values: { agendaQueue: { jobs: [{ name: key, fnName: 'run' }] } } },
          }),
        redacted
      );
    }
    let calls = 0;
    for (const path of [
      [],
      [''],
      ['server', ' '],
      ['__proto__', 'x'],
      ['server', 'constructor'],
      ['prototype'],
      Array<string>(1),
    ]) {
      const input = {
        path,
        parse() {
          calls++;
          return 1;
        },
      };
      assert.throws(
        () =>
          resolveStartupConfiguration({
            schema,
            core,
            executablePaths,
            env: { REDBOX_X: 'private-value' },
            environmentInputs: { REDBOX_X: input },
          }),
        redacted
      );
      assert.throws(
        () =>
          resolveStartupConfiguration({
            schema,
            core,
            executablePaths,
            argv: ['--x=private-value'],
            commandLineInputs: { x: input },
          }),
        redacted
      );
    }
    assert.equal(calls, 0);
  });

  it('requires own input bindings and rejects malformed or unsupported flags', () => {
    const inherited = Object.create({ REDBOX_PORT: { path: ['server', 'port'], parse: Number } });
    assert.throws(
      () =>
        resolveStartupConfiguration({
          schema,
          core,
          executablePaths,
          env: { REDBOX_PORT: '2' },
          environmentInputs: inherited,
        }),
      redacted
    );
    for (const flag of ['--toString=private-value', '--__proto__=private-value', '--port', '--=private-value', '-- =1'])
      assert.throws(() => resolveStartupConfiguration({ schema, core, executablePaths, argv: [flag] }), redacted);
  });

  it('validates each layer even when the next one replaces its invalid value', () => {
    assert.throws(
      () =>
        resolveStartupConfiguration({
          schema,
          core,
          executablePaths,
          application: { source: 'app', values: { server: { port: -1 } } },
          local: { source: 'local', values: { server: { port: 5 } } },
        }),
      (error: unknown) => error instanceof ConfigurationError && error.source === 'app' && error.path === 'server.port'
    );
  });

  it('merges workflows and jobs in provider order before application overrides', () => {
    const extensions = resolveExtensions(
      ['high', 'low'].map(name => ({
        name,
        root: '.',
        declaration: {
          apiVersion: 1 as const,
          workflows: { shared: { owner: name, [name]: true } },
          jobs: { old: { fnName: name } },
        },
      })),
      ['high']
    );
    const result = resolveStartupConfiguration({
      schema: schema.extend({ workflow: z.unknown().optional() }),
      core,
      extensions,
      executablePaths,
      application: { source: 'app', values: { workflow: { shared: { app: true } } } },
    });
    assert.deepEqual(result.workflow, { shared: { owner: 'high', high: true, low: true, app: true } });
    assert.equal(result.agendaQueue.jobs.old.fnName, 'high');
  });
});
