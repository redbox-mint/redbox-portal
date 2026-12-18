import { expect } from 'chai';
import * as sinon from 'sinon';
import { ApplicationRuntime } from '../src/application';
import { ApiRouteDefinition, getMergedApiRoutes } from '../src/api-routes';
import type { BootstrapDataConfig } from '../src/config/bootstrap.config';
import { createDomainFixture } from './services/testHelper';

describe('owned bootstrap ordering', function () {
  const applications: ApplicationRuntime[] = [];
  afterEach(async () => {
    for (const app of applications.splice(0)) await app.stop();
    sinon.restore();
  });
  it('awaits module initialization before taking the route snapshot', async function () {
    const route: ApiRouteDefinition = {
      method: 'get',
      path: '/:branding/:portal/api/hooks/late',
      controller: 'hook/LateController',
      action: 'show',
      summary: 'Late hook route',
    };
    const bootstrap: BootstrapDataConfig = { bootstrapDataPath: 'owned-seeds' };
    const config = { bootstrap, apiRoutesHooks: [] as Array<() => ApiRouteDefinition[]> };
    let routes = getMergedApiRoutes(config);
    const init = sinon.stub().callsFake(async () => {
      await Promise.resolve();
      expect(routes).not.to.include(route);
      config.apiRoutesHooks = [() => [route]];
    });
    const app = new ApplicationRuntime(
      createDomainFixture({ config }),
      [{ name: 'late-routes', create: () => ({ initialize: init, close: async () => {} }) }],
      {
        postBootstrap: [
          {
            name: 'route-snapshot',
            run: async () => {
              routes = getMergedApiRoutes(config);
            },
          },
        ],
      }
    );
    applications.push(app);
    await app.initialize();
    const resolved = routes.find(candidate => candidate === route);
    expect(init.calledOnce).to.equal(true);
    expect(resolved?.path).to.equal(route.path);
    expect(resolved?.controller).to.equal(route.controller);
    expect(resolved?.action).to.equal(route.action);
    expect(getMergedApiRoutes({})).not.to.include(route);
    expect(() => getMergedApiRoutes({ ...config, routes: {} })).to.throw('API route consistency check failed');
  });

  it('defers record-schema validation to the post-storage readiness gate', async function () {
    let finishStorage!: () => void;
    const pending = new Promise<void>(resolve => {
      finishStorage = resolve;
    });
    const storageInit = sinon.stub().returns(pending);
    const recordSchemaInit = sinon.stub().resolves();
    const app = new ApplicationRuntime(
      createDomainFixture(),
      [{ name: 'storage', create: () => ({ initialize: storageInit, close: async () => {} }) }],
      { postBootstrap: [{ name: 'record-schema', run: recordSchemaInit }] }
    );
    applications.push(app);
    const startup = app.initialize();
    await new Promise<void>(resolve => setImmediate(resolve));
    try {
      expect(storageInit.calledOnce).to.equal(true);
      expect(recordSchemaInit.notCalled).to.equal(true);
    } finally {
      finishStorage();
    }
    await startup;
    expect(recordSchemaInit.calledOnce).to.equal(true);
  });

  it('rolls storage back before reporting schema failure and skips publication', async () => {
    const failure = new Error('configured form compilation failed');
    const close = sinon.stub().resolves();
    const publish = sinon.stub().resolves();
    const app = new ApplicationRuntime(
      createDomainFixture(),
      [{ name: 'storage', create: () => ({ initialize: async () => {}, close }) }],
      {
        postBootstrap: [
          {
            name: 'record-schema',
            run: async () => {
              throw failure;
            },
          },
          { name: 'route-snapshot', run: publish },
        ],
      }
    );
    applications.push(app);
    const error = await app.initialize().catch(reason => reason);
    expect(error).to.equal(failure);
    expect(app.status().failure?.stage).to.equal('postBootstrap:record-schema');
    expect(app.status().persistence.resources).to.deep.equal([]);
    expect(close.calledOnce).to.equal(true);
    expect(publish.notCalled).to.equal(true);
    await app.stop();
    expect(close.calledOnce).to.equal(true);
  });

  it('keeps application initialization pending until record-schema startup finishes after storage readiness', async function () {
    const events: string[] = [];
    let finishPins!: () => void;
    const pinWrite = new Promise<void>(resolve => {
      finishPins = resolve;
    });
    const app = new ApplicationRuntime(createDomainFixture(), [], {
      coreBootstrap: [
        {
          name: 'storage-ready',
          run: async () => {
            events.push('storage-ready');
          },
        },
      ],
      postBootstrap: [
        {
          name: 'record-schema',
          run: async () => {
            events.push('record-schema-started');
            await pinWrite;
            events.push('record-schema-finished');
          },
        },
        {
          name: 'ready',
          run: async () => {
            events.push('ready');
          },
        },
      ],
    });
    try {
      let settled = false;
      const startup = app.initialize().then(() => {
        settled = true;
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).to.deep.equal(['storage-ready', 'record-schema-started']);
      expect(settled).to.equal(false);
      expect(app.status().ready).to.equal(false);
      finishPins();
      await startup;
      expect(events).to.deep.equal(['storage-ready', 'record-schema-started', 'record-schema-finished', 'ready']);
    } finally {
      finishPins();
      await app.stop();
    }
  });
});
