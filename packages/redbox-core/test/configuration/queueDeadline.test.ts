import assert from 'node:assert/strict';
import { deploymentDefaults, deploymentSchema } from '../../src/configuration/deployment.js';
import { resolveStartupConfiguration } from '../../src/configuration/resolution.js';

describe('queue connection deadline configuration', () => {
  it('retains a supported connection deadline through strict configuration resolution', () => {
    const config = resolveStartupConfiguration({
      schema: deploymentSchema,
      core: deploymentDefaults('test'),
      application: { source: 'queue deadline', values: { agendaQueue: { options: { connectionTimeoutMs: 45000 } } } },
    });
    assert.equal(config.agendaQueue.options.connectionTimeoutMs, 45000);
  });

  it('bounds audit storage socket inactivity and permits independent queue socket and checkout limits', () => {
    const mongoOptions = { socketTimeoutMS: 40000, waitQueueTimeoutMS: 12000 };
    const config = resolveStartupConfiguration({
      schema: deploymentSchema,
      core: deploymentDefaults('test'),
      application: { source: 'queue limits', values: { agendaQueue: { options: { mongoOptions } } } },
    });
    assert.deepEqual(config.agendaQueue.options.mongoOptions, mongoOptions);
    for (const name of ['mongodb', 'redboxStorage'] as const)
      assert.equal(config.datastores[name]!.socketTimeoutMS, 120000);
    for (const key of Object.keys(mongoOptions)) {
      assert.throws(() =>
        resolveStartupConfiguration({
          schema: deploymentSchema,
          core: deploymentDefaults('test'),
          application: { source: 'queue limits', values: { agendaQueue: { options: { mongoOptions: { [key]: 0 } } } } },
        })
      );
    }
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
