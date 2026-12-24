import { createAgendaJobs } from '../../src/config/agendaQueueJobs';
import type { AgendaQueueOptions } from '../../src/config/agendaQueue.config';
import { agendaQueueDefaultOptions } from '../../src/config/agendaQueueDefaults';
import assert from 'node:assert/strict';
import { deploymentDefaults, deploymentSchema } from '../../src/configuration/deployment';
import { resolveStartupConfiguration } from '../../src/configuration/resolution';

describe('queue connection deadline configuration', () => {
  it('retains a supported connection deadline through strict configuration resolution', () => {
    const config = resolveStartupConfiguration({
      schema: deploymentSchema,
      core: deploymentDefaults('test'),
      application: { source: 'queue deadline', values: { agendaQueue: { options: { connectionTimeoutMs: 45000 } } } },
    });
    assert.equal(config.agendaQueue.options.connectionTimeoutMs, 45000);
  });

  for (const value of [0, -1, 1.5, 2147483648]) {
    it(`rejects the invalid connection deadline ${value}`, () => {
      assert.throws(() =>
        resolveStartupConfiguration({
          schema: deploymentSchema,
          core: deploymentDefaults('test'),
          application: {
            source: 'queue deadline',
            values: { agendaQueue: { options: { connectionTimeoutMs: value } } },
          },
        })
      );
    });
  }
});

describe('deployment queue compatibility', () => {
  const schema = deploymentSchema;
  const core = deploymentDefaults('test');
  it('retains the pure defaults and supports current Mongo transport limits', () => {
    assert.deepEqual(resolveStartupConfiguration({ schema, core }).agendaQueue, {
      options: agendaQueueDefaultOptions,
      jobs: {},
    });
    const options: AgendaQueueOptions = {
      mongoOptions: { socketTimeoutMS: 45000, waitQueueTimeoutMS: 9000 },
      drainTimeoutMs: 5000,
    };
    const result = resolveStartupConfiguration({
      schema,
      core,
      application: { source: 'app', values: { agendaQueue: { options } } },
    });
    assert.deepEqual(result.agendaQueue.options, { ...agendaQueueDefaultOptions, ...options });
  });
  it('retains all current jobs and both backoff functions only with explicit permission', () => {
    const jobs = createAgendaJobs();
    const application = { source: 'app', values: { agendaQueue: { jobs } } };
    assert.throws(() => resolveStartupConfiguration({ schema, core, application }), /executable/);
    const result = resolveStartupConfiguration({
      schema,
      core,
      application,
      executablePaths: ['agendaQueue.jobs.*.options.backoff'],
    });
    assert.equal(Object.keys(jobs).length, 25);
    assert.deepEqual(result.agendaQueue.jobs, jobs);
    const callbacks = Object.entries(jobs).filter(([, job]) => job.options?.backoff);
    assert.equal(callbacks.length, 2);
    for (const [name, job] of callbacks)
      assert.equal(result.agendaQueue.jobs[name].options?.backoff, job.options?.backoff);
    assert(!Object.isFrozen(jobs));
  });
});
