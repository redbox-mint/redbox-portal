import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigurationError, loadPortalConfiguration, portalSchema } from '../../src/configuration';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { record } from '../../src/config/record.config';

const env = { REDBOX_SESSION_SECRET: 'offline-test-session-fixture-only'.repeat(2) };
function extensions(config: Record<string, unknown>) {
  return { providers: [{ root: '.', name: 'fixture', declaration: { apiVersion: 1 as const, config } }] };
}
const load = (config: Record<string, unknown>) => loadPortalConfiguration({ env, extensions: extensions(config) });
const redacted = (error: unknown) =>
  error instanceof ConfigurationError && !error.stack?.includes('private-fixture') && !error.cause;

describe('Offline portal configuration', () => {
  it('loads current defaults through both installed aliases', async () => {
    const api: typeof import('../../src/configuration') = require('@researchdatabox/redbox-core/configuration');
    assert.equal(api, require('@researchdatabox/redbox-core/dist/configuration'));
    const result = await api.loadPortalConfiguration({ env });
    assert.deepEqual(result.record, record);
    assert.equal(result.appmode.bootstrapAlways, false);
    assert.equal(result.recordValidation.mode, 'shadow');
    assert.equal(result.recordSchema.enabled, false);
  });

  it('applies files over providers, then explicit environment and CLI inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'portal-'));
    try {
      const files = {
        application: join(dir, 'app.cjs'),
        environment: join(dir, 'env.mjs'),
        local: join(dir, 'local.cjs'),
      };
      await writeFile(files.application, 'module.exports={server:{port:101,hostname:"app.invalid"}}');
      await writeFile(
        files.environment,
        'export default {server:{port:102,hostname:"env.invalid"},logging:{level:"warn"}}'
      );
      await writeFile(files.local, 'module.exports={server:{port:103},logging:{level:"error"}}');
      const result = await loadPortalConfiguration({
        files,
        extensions: extensions({ server: { port: 100 } }),
        env: { ...env, REDBOX_PORT: '104', REDBOX_LOG_LEVEL: 'debug' },
        argv: ['--port=105'],
      });
      assert.equal(result.server.port, 105);
      assert.equal(result.server.hostname, 'env.invalid');
      assert.equal(result.logging.level, 'debug');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('completes Mongo sessions only after layering and redacts invalid values', async () => {
    await assert.rejects(loadPortalConfiguration(), redacted);
    await assert.rejects(loadPortalConfiguration({ env: { REDBOX_SESSION_SECRET: 'private-fixture' } }), redacted);
    await assert.rejects(load({ redboxSession: { mongoUrl: 'https://private-fixture.invalid' } }), redacted);
    const result = await load({ redboxSession: { cookie: { httpOnly: true } } });
    assert.equal(result.redboxSession.cookie?.httpOnly, true);
    assert.equal(result.redboxSession.secret, env.REDBOX_SESSION_SECRET);
  });

  it('does not execute getters or permit callbacks outside the approved positions', async () => {
    let reads = 0;
    const options = {
      get environment(): string {
        reads++;
        throw Error('private-fixture');
      },
    };
    await assert.rejects(loadPortalConfiguration(options), redacted);
    await assert.rejects(load({ appmode: options }), redacted);
    assert.equal(reads, 0);
    const hook = () => undefined;
    const result = await load({ dompurify: { hooks: { afterSanitizeAttributes: hook } } });
    assert.equal(result.dompurify.hooks.afterSanitizeAttributes, hook);
    assert(!Object.isFrozen(hook));
    await assert.rejects(load({ dompurify: { hooks: { other: hook } } }), redacted);
    await assert.rejects(
      load({ agendaQueue: { jobs: { other: { fnName: 'other.job', options: { backoff: hook } } } } }),
      redacted
    );
  });

  it('allocates fresh queue options and both backoffs on each load', async () => {
    const first = (await load({})).agendaQueue.jobs;
    const second = (await load({})).agendaQueue.jobs;
    assert.equal(Object.keys(first).length, 25);
    const names = ['RecordsService-ReconcilePostCommitSave', 'RecordsService-RecoverRecordAudit'];
    assert.deepEqual(
      Object.keys(first)
        .filter(name => typeof first[name].options?.backoff === 'function')
        .sort(),
      names
    );
    for (const name of names) {
      assert.notEqual(first[name].options, second[name].options);
      assert.notEqual(first[name].options?.backoff, second[name].options?.backoff);
    }
  });

  it('preserves feature names and validates refresh and vocabulary switches', async () => {
    const vocab = { bootstrapRvaImports: false, bootstrapFigshareImports: false };
    const result = await load({ vocab, appmode: { refreshConfiguredDefinitions: true, customNavigation: true } });
    assert.equal(result.appmode.customNavigation, true);
    assert.equal(result.appmode.refreshConfiguredDefinitions, true);
    assert.equal(result.vocab.bootstrapRvaImports, false);
    assert.equal(result.vocab.bootstrapFigshareImports, false);
    for (const key of Object.keys(vocab)) await assert.rejects(load({ vocab: { [key]: 'false' } }), redacted);
    await assert.rejects(load({ appmode: { refreshConfiguredDefinitions: 'true' } }), redacted);
  });

  it('keeps calendar, chunk and fractional background settings within consumer limits', async () => {
    const background = { retentionHours: 1.5, maxQueueMinutes: 0.25, maxRunMinutes: 0.5 };
    const result = await load({
      record: { calendarTimeZone: 'Australia/Adelaide', attachments: { maxChunkSize: 4096 }, export: { background } },
    });
    assert.equal(result.record.calendarTimeZone, 'Australia/Adelaide');
    assert.equal(result.record.attachments.maxChunkSize, 4096);
    assert.deepEqual(result.record.export.background, { diskName: 'exports', ...background });
    const schema = portalSchema.shape.record.shape;
    for (const invalid of [
      { writeAttempts: 11 },
      { maxConcurrentWrites: 1025 },
      { writeTimeoutMs: 2147483648 },
      { retryDelayMs: 0 },
    ])
      assert(!schema.auditing.safeParse({ ...record.auditing, ...invalid }).success);
    for (const invalid of [
      { maxRunMinutes: 36000 },
      { retentionHours: 1e-9 },
      { maxQueueMinutes: 0 },
      { diskName: '' },
    ])
      assert(!schema.export.safeParse({ ...record.export, background: invalid }).success);
    assert(!schema.attachments.safeParse({ ...record.attachments, maxChunkSize: 1.2 }).success);
  });

  it('preserves optional Figshare administration overrides and defaults to disabled', async () => {
    const publishing = async (figsharePublishing: Record<string, unknown>) =>
      (await load({ brandingConfigurationDefaults: { figsharePublishing } })).brandingConfigurationDefaults
        .figsharePublishing;

    assert.equal(new FigsharePublishing().administrationEnabled, false);
    assert.deepEqual(await publishing({}), {});
    for (const administrationEnabled of [true, false])
      assert.deepEqual(await publishing({ administrationEnabled }), { administrationEnabled });
    await assert.rejects(
      publishing({ administrationEnabled: 'private-fixture' }),
      error =>
        redacted(error) && error instanceof ConfigurationError && error.source === 'final portal domain configuration'
    );
  });

  it('retains partial Figshare overrides and owns immutable fixture data', async () => {
    const figsharePublishing = {
      enabled: true,
      connection: { timeoutMs: 800 },
      metadata: { title: { path: 'metadata.title' } },
    };
    const article = { id: 22 };
    const result = await load({
      brandingConfigurationDefaults: { figsharePublishing },
      figshareDev: { enabled: true, mode: 'fixture', fixtures: { article } },
    });
    const supplied = result.brandingConfigurationDefaults.figsharePublishing;
    assert.deepEqual(supplied, figsharePublishing);
    assert(Object.isFrozen(supplied?.connection));
    assert(Object.isFrozen(result.figshareDev.fixtures?.article));
    figsharePublishing.connection.timeoutMs = 900;
    article.id = 23;
    assert.equal(supplied?.connection?.timeoutMs, 800);
    assert.equal(result.figshareDev.fixtures?.article?.id, 22);
  });

  it('rejects malformed partial publishing settings and fixture collections', async () => {
    for (const figsharePublishing of [
      { connection: { timeoutMs: 'private-fixture' } },
      { metadata: { title: { kind: 'crosswalk' } } },
      { authors: { lookup: [{ matchBy: 'email' }] } },
    ])
      await assert.rejects(
        load({ brandingConfigurationDefaults: { figsharePublishing } }),
        error =>
          redacted(error) && error instanceof ConfigurationError && error.source === 'final portal domain configuration'
      );
    await assert.rejects(load({ figshareDev: { fixtures: { categories: 'private-fixture' } } }), redacted);
  });
});
