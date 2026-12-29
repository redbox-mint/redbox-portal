import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import {
  createDomainFixture,
  createQueryObject,
  installRepositoryFixtures,
  restoreRepositoryFixtures,
} from './testHelper';

const globals = ['sails', '_', 'StorageManagerService'];
const snapshot = () => globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
const repositories = () => [
  require('../../src/persistence/branding/runtime').getBrandingRepository,
  require('../../src/persistence/configuration/runtime').getConfigurationRepositories,
  require('../../src/persistence/reference/runtime').getReferenceRepositories,
];

describe('domain test support', () => {
  let saved: ReturnType<typeof snapshot>;
  beforeEach(() => {
    saved = snapshot();
  });
  afterEach(() => {
    restoreRepositoryFixtures();
    sinon.restore();
    globals.forEach((key, index) => {
      const descriptor = saved[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  });

  it('keeps domain inputs and repository installation independent of the host', () => {
    const original = repositories();
    const unexpected = () => {
      throw new Error('unexpected host access');
    };
    for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, get: unexpected });
    const before = snapshot();
    const first = createDomainFixture();
    const second = createDomainFixture();
    first.config.auth.roles[0].name = 'changed';
    first.collaborators.service = true;
    first.log.info('changed');
    assert.equal(second.config.auth.roles[0].name, 'Admin');
    assert.deepEqual(second.collaborators, {});
    assert(second.log.info.notCalled);
    assert.deepEqual(repositories(), original);
    installRepositoryFixtures();
    repositories().forEach((get, i) => {
      assert.notEqual(get, original[i]);
      assert(get());
    });
    restoreRepositoryFixtures();
    assert.deepEqual(repositories(), original);
    assert.deepEqual(snapshot(), before);
  });

  for (const present of [true, false]) {
    it(`preserves ${present ? 'accessors' : 'absence'} during repeated repository installation and cleanup`, () => {
      for (const key of globals) {
        if (present) Object.defineProperty(globalThis, key, { configurable: true, get: () => key });
        else Reflect.deleteProperty(globalThis, key);
      }
      const before = snapshot();
      const original = repositories();
      installRepositoryFixtures();
      assert.deepEqual(snapshot(), before);
      const installed = repositories();
      installed.forEach((get, index) => assert.notEqual(get, original[index]));
      installRepositoryFixtures();
      repositories().forEach((get, index) => assert.notEqual(get, installed[index]));
      assert.deepEqual(snapshot(), before);
      restoreRepositoryFixtures();
      assert.deepEqual(repositories(), original);
      restoreRepositoryFixtures();
      assert.deepEqual(snapshot(), before);
      assert.deepEqual(repositories(), original);
    });
  }

  it('rolls back partial repository setup without removing a foreign stub', () => {
    // A prior suite can restore the default sandbox before the next suite installs its own stub.
    installRepositoryFixtures();
    sinon.restore();
    const foreign = sinon.stub(require('../../src/persistence/configuration/runtime'), 'getConfigurationRepositories');
    const original = repositories();
    assert.throws(() => installRepositoryFixtures(), /already wrapped/);
    assert.deepEqual(snapshot(), saved);
    assert.deepEqual(repositories(), original);
    foreign.restore();
  });

  it('chains queries, executes callbacks and adopts transformed promises', async () => {
    const query = createQueryObject(3);
    assert.equal(query.where({}).sort('name').skip(0).limit(1).select('name').fetch(), query);
    const callback = sinon.spy();
    query.exec(callback);
    assert(callback.calledOnceWithExactly(null, 3));
    assert.equal(await query, 3);
    assert.equal(await query.then(async (n: number) => n * 2), 6);
    const error = new Error('query failed');
    const failed = createQueryObject(null, error);
    failed.exec(callback);
    assert(callback.calledWithExactly(error, null));
    await assert.rejects(
      async () => await failed,
      reason => reason === error
    );
    assert.equal(await failed.then(null, () => 42), 42);
    await new Promise<void>(resolve => setImmediate(resolve));
  });
});
