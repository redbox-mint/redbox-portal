import assert from 'node:assert/strict';
import { ConfigurationError, loadPortalConfiguration } from '../../src/configuration';

const execute = 'GenerationRunService-Execute';
function load(config: Record<string, unknown>, inputs: Record<string, string> = {}) {
  return loadPortalConfiguration({
    env: { REDBOX_SESSION_SECRET: 'offline-session-secret-for-generation-only', ...inputs },
    extensions: { providers: [{ name: 'fixture', root: '.', declaration: { apiVersion: 1, config } }] },
  });
}

describe('native generation configuration', () => {
  it('isolates queue options and schedules across applications', async () => {
    const defaults = await load({});
    const selected = await load({ generation: { queue: { concurrency: 3 } } }, {
      REDBOX_GENERATION_ENABLED: 'true',
      REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_REF: 'key-reference',
      REDBOX_GENERATION_QUEUE_CONCURRENCY: '4',
      REDBOX_GENERATION_QUEUE_LOCK_LIFETIME_MS: '54321',
    });
    assert.equal(defaults.generation.enabled, false);
    assert.equal(selected.generation.enabled, true);
    assert(Object.isFrozen(selected.generation.queue));
    assert.notEqual(defaults.generation.adapters, selected.generation.adapters);
    assert.deepEqual(defaults.agendaQueue.jobs[execute].options, { concurrency: 2, lockLimit: 2, lockLifetime: 120000 });
    assert.deepEqual(selected.agendaQueue.jobs[execute].options, { concurrency: 4, lockLimit: 4, lockLifetime: 54321 });
    assert.equal(Object.keys(selected.agendaQueue.jobs).length, 25);
    assert.equal(selected.agendaQueue.jobs['GenerationRunService-ExpireArtifacts'].schedule?.intervalOrSchedule, '15 minutes');
  });

  it('preserves explicit Agenda options including values equal to the defaults', async () => {
    const selected = await load({
      agendaQueue: { jobs: { [execute]: { options: { concurrency: 2, lockLifetime: 5000 } } } },
      generation: { queue: { concurrency: 9, lockLifetimeMs: 7000 } },
    });
    assert.deepEqual(selected.agendaQueue.jobs[execute].options, { concurrency: 2, lockLimit: 9, lockLifetime: 5000 });
  });

  it('rejects malformed layers, unsafe values and invalid combined limits privately', async () => {
    const safe = (error: unknown) => error instanceof ConfigurationError && !error.cause && !error.stack?.includes('private-value');
    for (const generation of [
      { enabled: true }, { enabled: true, artifacts: { encryptionKeyRef: ' ' } }, { adapters: [] },
      { provider: { maxRetries: -1 } }, { context: { maxTotalBytes: 1 } }, { polling: { minMs: 11000 } },
      { queue: { concurrency: 1.5 } }, { queue: { lockLifetimeMs: 0 } }, { queue: { cleanupJobName: 'private-value' } },
      { artifacts: { diagnosticRetentionDays: 31 } }, { documents: { maxFiles: 0 } },
      { unknown: 'private-value' }, { enabled: () => 'private-value' },
    ]) await assert.rejects(load({ generation }), safe);
    await assert.rejects(load({}, { REDBOX_GENERATION_ENABLED: 'private-value' }), safe);
    await assert.rejects(load({}, { sails__generation_enabled: 'true' }), safe);
    await assert.rejects(load({ generation: { queue: { concurrency: 0 } } }, { REDBOX_GENERATION_QUEUE_CONCURRENCY: '3' }), safe);
  });
});
