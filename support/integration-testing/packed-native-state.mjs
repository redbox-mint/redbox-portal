import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import core, { Config } from '@researchdatabox/redbox-core';
import { ApplicationRuntime } from '@researchdatabox/redbox-core/application';
import { loadExtensionModule } from '@researchdatabox/redbox-core/extensions';
import { createPortalFastifyApplication } from '@researchdatabox/redbox-core/portal';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

test('native packages share their API across both Node loaders', async () => {
  for (const name of [
    '@researchdatabox/redbox-core',
    '@researchdatabox/sails-hook-redbox-storage-mongo',
    '@researchdatabox/sails-hook-redbox-pdfgen',
    'redbox-hook-dev',
    '@researchdatabox/redbox-dev-tools',
  ]) {
    const manifest = require(name + '/package.json');
    assert.equal(manifest.type, 'module');
    for (const [key, target] of Object.entries(manifest.exports)) {
      if (key.includes('*') || !target?.require?.types || !target?.import?.types) continue;
      const specifier = name + (key === '.' ? '' : key.slice(1));
      const required = require(specifier);
      const { default: imported, ...named } = await import(specifier);
      delete named['module.exports'];
      assert.equal(required, imported, specifier);
      assert.deepEqual(Object.keys(required).sort(), Object.keys(named).sort(), specifier);
      for (const [member, value] of Object.entries(named)) assert.equal(value, required[member], specifier);
    }
  }
  for (const specifier of ['@researchdatabox/redbox-core', '@researchdatabox/redbox-core/portal']) {
    assert.equal(Object.prototype.toString.call(require(specifier)), '[object Module]', specifier);
  }
});

test('a legacy hook and the native portal share core configuration and exports', async () => {
  const name = 'redbox-hook-fm039-legacy';
  const legacy = require(name);
  const parentURL = pathToFileURL(path.join(import.meta.dirname, 'package.json')).href;
  const loaded = await loadExtensionModule({
    name,
    root: path.dirname(require.resolve(name + '/package.json')),
    specifier: name,
    parentURL,
  });
  assert.equal(legacy, loaded.default);
  assert.equal(legacy.createPortal, createPortalFastifyApplication);
  assert.equal(legacy.configuration, Config);
  assert.equal(legacy.legacyConfiguration, Config);
  assert.equal(core.Config, Config);
  const flag = Symbol('packed core config');
  legacy.configuration.log[flag] = true;
  try {
    assert.equal(Config.log[flag], true);
    const { modules } = loaded.registerRedboxExtension();
    assert.deepEqual(modules, [legacy.legacyModule]);
    const app = new ApplicationRuntime({ config: {}, log: { warn() {} } }, modules);
    await app.initialize();
    await app.activate();
    assert.deepEqual(legacy.lifecycleCounts(), { starts: 1, stops: 0 });
    await app.stop();
    assert.deepEqual(legacy.lifecycleCounts(), { starts: 1, stops: 1 });
  } finally {
    delete Config.log[flag];
  }
});

test('core uses the same Lodash and Luxon instances as CommonJS callers', async () => {
  const lodash = require('lodash');
  const luxon = require('luxon');
  const { isEmpty } = lodash;
  const { now, defaultZone } = luxon.Settings;
  let lodashCalls = 0;
  lodash.isEmpty = value => {
    lodashCalls++;
    return isEmpty(value);
  };
  luxon.Settings.now = () => Date.UTC(2024, 0, 1);
  luxon.Settings.defaultZone = 'Australia/Brisbane';
  try {
    const stream = new core.ExportJSONTransformer('test', '', '');
    stream.end();
    let text = '';
    for await (const chunk of stream) text += chunk;
    assert.equal(JSON.parse(text).dateGenerated, '2024-01-01T10:00:00.000+10:00');
    assert.equal(lodashCalls, 2);
  } finally {
    lodash.isEmpty = isEmpty;
    luxon.Settings.now = now;
    luxon.Settings.defaultZone = defaultZone;
  }
});

test('core uses the Axios adapter configured by CommonJS callers', async () => {
  const axios = require('axios');
  const adapter = axios.defaults.adapter;
  axios.defaults.adapter = async request => {
    assert.equal(request.url, 'http://fixture.invalid:8983/solr/redbox/select');
    return { data: { response: { numFound: 0, docs: [] } }, status: 200 };
  };
  try {
    const { SolrSearchService } = require('@researchdatabox/redbox-core/dist/services').SolrSearchService.Services;
    const solr = new SolrSearchService({
      config: { cores: { default: { options: { host: 'fixture.invalid', port: 8983, core: 'redbox' } } } },
      log: { debug() {} },
    });
    const result = await solr.searchAdvanced('default', 'test', new URLSearchParams('q=*:*'));
    assert.deepEqual(result, { response: { numFound: 0, docs: [] } });
  } finally {
    axios.defaults.adapter = adapter;
  }
});

test('PDF background work uses the CommonJS Effect 3 runner', async () => {
  const name = '@researchdatabox/sails-hook-redbox-pdfgen';
  const { Effect } = createRequire(require.resolve(name + '/package.json'))('effect');
  const { runFork } = Effect;
  let calls = 0;
  Effect.runFork = (...args) => {
    calls++;
    return runFork(...args);
  };
  const {
    Services: { PDF },
  } = await import(name);
  const work = [];
  const pdf = new PDF({
    config: { appUrl: 'https://example.invalid' },
    log: { error() {}, warn() {}, debug() {}, verbose() {} },
    runAcceptedWork: operation => {
      const promise = operation();
      work.push(promise);
      return promise;
    },
    brandById: () => ({ name: 'default' }),
    optionsForBrand: () => ({ maxRetries: 0 }),
  });
  try {
    await pdf.activate();
    pdf.createPDF('offline-pdf-probe', { metaMetadata: { brandId: '1' } }, {}, null).subscribe();
    await Promise.all(work);
    assert.equal(work.length, 1);
    assert.equal(calls, 1);
  } finally {
    Effect.runFork = runFork;
    await pdf.close();
  }
});

test('Prisma identity hashes through the CommonJS bcryptjs instance', async () => {
  const manifest = require.resolve('@researchdatabox/redbox-core/package.json');
  const bcrypt = createRequire(manifest)('bcryptjs');
  const { genSalt } = bcrypt;
  let calls = 0;
  bcrypt.genSalt = (...args) => {
    calls++;
    return genSalt(...args);
  };
  try {
    const file = path.join(path.dirname(manifest), 'dist/persistence/identity/PrismaIdentityRepositories.js');
    const { prismaIdentityRepositories } = await import(pathToFileURL(file));
    let password;
    const repos = prismaIdentityRepositories(
      {
        orm: {
          user: {
            create: async row => {
              password = row.password;
              return row;
            },
          },
        },
      },
      async () => {},
      async () => {}
    );
    const input = 'synthetic-probe-password';
    await repos.create('user', {
      id: '000000000000000000000001',
      username: 'offline-probe',
      name: 'Offline Probe',
      type: 'local',
      email: 'offline@example.invalid',
      password: input,
    });
    assert.equal(await bcrypt.compare(input, password), true);
    assert.equal(calls, 1);
  } finally {
    bcrypt.genSalt = genSalt;
  }
});

test('both core sanitizers instantiate the CommonJS DOMPurify factory', () => {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    import path from 'node:path';

    const require = createRequire(import.meta.url);
    const manifest = require.resolve('@researchdatabox/redbox-core/package.json');
    const fromCore = createRequire(manifest);
    const factory = fromCore('dompurify');
    let calls = 0;
    fromCore.cache[fromCore.resolve('dompurify')].exports = (...args) => {
      calls++;
      return factory(...args);
    };
    const dist = pathToFileURL(path.join(path.dirname(manifest), 'dist') + '/');
    const { Services: { DomSanitizer } } = await import(new URL('forms/DomSanitizer.js', dist));
    const sanitizer = new DomSanitizer({ config: {}, log: {} });
    assert.equal(sanitizer.getPurifier().sanitize('<strong>test</strong>'), '<strong>test</strong>');
    await sanitizer.close();
    const { sanitizeTranslationHtml } = await import(new URL('utilities/TranslationHtml.js', dist));
    assert.equal(sanitizeTranslationHtml('<strong>test</strong>'), '<strong>test</strong>');
    assert.equal(calls, 2);
  `,
    ],
    { timeout: 30000, stdio: 'inherit' }
  );
});
