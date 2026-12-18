import assert from 'node:assert/strict';
import { Router } from 'express';
import type { Server } from 'node:http';
import {
  bindExtensionFactory,
  bindExtensionWork,
  type ExtensionBindings,
  composeExtensionApplication,
  resolveExtensions,
  type ExtensionProvider,
} from '../../src/extensions';

describe('owned extension composition', () => {
  it('never constructs the discarded factory and isolates winner instances across applications', async () => {
    let discarded = 0,
      created = 0;
    const closed: number[] = [];
    const providers: ExtensionProvider[] = [
      {
        name: 'core',
        root: '.',
        declaration: {
          apiVersion: 1,
          modules: [
            {
              name: 'sample',
              create: () => {
                discarded++;
                throw new Error('discarded');
              },
            },
          ],
        },
      },
      {
        name: 'hook',
        root: '.',
        declaration: {
          apiVersion: 1,
          modules: [
            {
              name: 'sample',
              replaces: true,
              create: (input: { label: number }) => {
                created++;
                return {
                  initialize: async () => {},
                  close: async () => {
                    closed.push(input.label);
                  },
                };
              },
            },
          ],
        },
      },
    ];
    const resolved = resolveExtensions(providers);
    const compositions = [1, 2].map(label =>
      composeExtensionApplication({ config: {}, log: console }, resolved, {
        module: item => bindExtensionFactory(item.declaration, { label }),
      })
    );
    assert.equal(created, 0);
    await Promise.all(
      compositions.map(async item => {
        await Promise.all([item.application.initialize(), item.application.initialize()]);
        await item.application.activate();
      })
    );
    assert.equal(discarded, 0);
    assert.equal(created, 2);
    await compositions[0].application.stop();
    assert.equal(compositions[1].application.status().ready, true);
    await compositions[1].application.stop();
    assert.deepEqual(closed, [1, 2]);
  });
  function fixture(failPrepare = false) {
    const events: string[] = [];
    const server = {} as Server;
    let failClose = !failPrepare;
    const record = (name: string) => async () => {
      events.push(name);
    };
    const resolved = resolveExtensions([
      {
        name: 'core',
        root: '.',
        declaration: {
          apiVersion: 1,
          modules: [{ name: 'storage', create: () => ({ initialize: record('storage'), close: record('release') }) }],
          bootstrap: [{ name: 'seed', requires: ['storage'], run: record('seed') }],
        },
      },
      {
        name: 'hook',
        root: '.',
        declaration: {
          apiVersion: 1,
          bootstrap: [{ name: 'extension', requires: ['storage'], run: record('extension') }],
          integrations: [
            {
              name: 'native',
              requires: ['storage'],
              create: () => ({
                initialize: record('init'),
                prepare: async attached => {
                  assert.equal(attached, server);
                  events.push('prepare');
                  if (failPrepare) throw Error('prepare failed');
                },
                activate: record('activate'),
                quiesce: () => {
                  events.push('quiet');
                },
                drain: record('drain'),
                close: async () => {
                  events.push('close');
                  if (failClose) {
                    failClose = false;
                    throw Error('retry');
                  }
                },
              }),
            },
          ],
        },
      },
    ]);
    const bindings: ExtensionBindings = {
      module: item => bindExtensionFactory(item.declaration, undefined),
      integration: item => bindExtensionFactory(item.declaration, undefined),
      work: item => bindExtensionWork(item.declaration, undefined),
    };
    const compose = (selected = bindings) =>
      composeExtensionApplication({ config: {}, log: console }, resolved, selected, {
        preparePersistence: record('persistence'),
        coreBootstrap: [{ name: 'first', run: record('first') }],
        postBootstrap: [{ name: 'last', run: record('last') }],
      });
    return { events, server, bindings, compose };
  }

  it('shares preparation and retries retained integration cleanup after quiescence and drain', async () => {
    const { compose, events, server } = fixture();
    const { application, prepare } = compose();
    const router = Router();
    await assert.rejects(prepare(router, server), /initialize/);
    assert.deepEqual([...events], []);
    await application.initialize();
    assert.deepEqual(events, ['persistence', 'storage', 'init', 'first', 'seed', 'extension', 'last']);
    const attempt = prepare(router, server);
    assert.equal(attempt, prepare(router, server));
    await attempt;
    assert.equal(application.status().ready, false);
    await application.activate();
    assert.equal(application.status().ready, true);
    await assert.rejects(application.stop());
    assert.equal(application.status().cleanupPending, true);
    await application.stop();
    assert.equal(application.status().cleanupPending, false);
    assert.deepEqual(events.slice(7, 9), ['prepare', 'activate']);
    assert(events.indexOf('quiet') > events.indexOf('activate'));
    assert(events.indexOf('quiet') < events.indexOf('drain'));
    assert(events.indexOf('drain') < events.indexOf('close'));
    assert.equal(events.filter(event => event === 'close').length, 2);
    assert.equal(events.filter(event => event === 'release').length, 1);
  });
  it('blocks activation after failed preparation and leaves cleanup to the caller', async () => {
    const { compose, events, server } = fixture(true);
    const { application, prepare } = compose();
    await application.initialize();
    try {
      await assert.rejects(prepare(Router(), server), /prepare failed/);
      await assert.rejects(application.activate());
      assert.equal(application.status().ready, false);
      assert(!events.includes('activate'));
      assert(!events.includes('close'));
    } finally {
      await application.stop();
    }
    assert(events.includes('close'));
  });
  for (const key of ['module', 'integration', 'work'] as const) {
    it('rejects absent or invalid ' + key + ' bindings before persistence', () => {
      const { compose, bindings, events } = fixture();
      assert.throws(() => compose({ ...bindings, [key]: undefined }), /bind/);
      assert.throws(() => compose({ ...bindings, [key]: () => null }), /function/);
      assert.deepEqual([...events], []);
    });
  }
});
