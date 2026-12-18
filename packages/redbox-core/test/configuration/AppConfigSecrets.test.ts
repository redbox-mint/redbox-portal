import { strict as assert } from 'node:assert';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import * as sinon from 'sinon';
import { AppConfigSecrets, type AppConfigSecretsInput } from '../../src/configuration';
import { AppConfigSecrets as LegacySecrets } from '../../src/services/AppConfigSecrets';

describe('Application secret stores', function () {
  const config = { provider: 'aws-secrets-manager' as const, region: 'ap-southeast-2', namePrefix: 'offline' };
  const ref = { $appConfigSecret: { provider: config.provider, arn: 'arn:offline:field' } };
  const sandbox = sinon.createSandbox();
  let ambient: PropertyDescriptor | undefined;
  let send: sinon.SinonStub;
  let destroy: sinon.SinonStub;
  let input: AppConfigSecretsInput;
  let logError: sinon.SinonStub;
  const stores = new Set<AppConfigSecrets>();

  function own(store: AppConfigSecrets) {
    stores.add(store);
    return store;
  }

  beforeEach(function () {
    ambient = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Reflect.deleteProperty(globalThis, 'sails');
    send = sandbox.stub(SecretsManagerClient.prototype, 'send');
    destroy = sandbox.stub(SecretsManagerClient.prototype, 'destroy');
    logError = sandbox.stub();
    input = {
      leases() {
        throw new Error('Unexpected repository access');
      },
      log: { error: logError, warn: sandbox.stub() },
    };
  });

  afterEach(function () {
    for (const store of stores) store.close();
    stores.clear();
    sandbox.restore();
    if (ambient) Object.defineProperty(globalThis, 'sails', ambient);
    else Reflect.deleteProperty(globalThis, 'sails');
  });

  it('isolates cached reads and destroys only the closing store’s client', async function () {
    const first = own(new AppConfigSecrets(config, input));
    const second = own(new AppConfigSecrets(config, input));
    send.onFirstCall().resolves({ SecretString: 'first' });
    send.onSecondCall().resolves({ SecretString: 'second' });
    assert.equal(await first.resolve(ref), 'first');
    assert.equal(await second.resolve(ref), 'second');
    assert.notEqual(send.thisValues[0], send.thisValues[1]);
    first.close();
    stores.delete(first);
    assert.equal(destroy.callCount, 1);
    assert.equal(destroy.firstCall.thisValue, send.thisValues[0]);
    assert.equal(await second.resolve(ref), 'second');
    assert.equal(send.callCount, 2);
    assert.equal(first['values'].size, 0);
  });

  it('redacts a coalesced failure without Sails and retries the failed read', async function () {
    assert.equal('sails' in globalThis, false);
    const store = own(new AppConfigSecrets(config, input));
    send.onFirstCall().rejects(new Error('private detail'));
    send.onSecondCall().resolves({ SecretString: 'retry' });
    await Promise.all(
      [store.resolve(ref), store.resolve(ref)].map(read =>
        assert.rejects(read, { message: 'Unable to resolve AppConfig secret in AWS Secrets Manager' })
      )
    );
    sinon.assert.calledWithExactly(
      logError,
      'AppConfig Secrets Manager resolve failed (SDKError). Check AWS permissions, KMS and connectivity.'
    );
    assert.equal(await store.resolve(ref), 'retry');
    assert.equal(send.callCount, 2);
  });

  it('fences a rejected token before dispatch and clears freshness metadata on close', async function () {
    const publishToken = sandbox.stub().resolves(false);
    const release = sandbox.stub().resolves(false);
    const repository = {
      acquire: sandbox.stub().resolves(),
      inspect: sandbox.stub().resolves({ expiresAt: Date.now() + 120000, cacheToken: 'previous' }),
      renew: sandbox.stub().resolves(true),
      publishToken,
      release,
    };
    const store = own(new AppConfigSecrets(config, { ...input, leases: () => repository }));
    send.resolves({ SecretString: JSON.stringify({ format: 'redbox-appconfig-v1', values: {} }) });
    await assert.rejects(store.storeBundle('brand', new Map([['field', 'changed']])), /lease was lost/);
    const [name, owner] = repository.acquire.firstCall.args;
    sinon.assert.calledOnceWithExactly(publishToken, name, owner, sinon.match.number, sinon.match.string);
    sinon.assert.calledOnceWithExactly(release, name, owner);
    sinon.assert.calledWithExactly(logError, 'AppConfig secret write lease ownership changed before release.');
    assert.equal(send.callCount, 1);
    assert.ok(send.firstCall.args[0] instanceof GetSecretValueCommand);
    assert.equal(store['bundleTokens'].get(name), 'previous');
    store.close();
    stores.delete(store);
    assert.equal(store['bundleTokens'].size, 0);
  });

  it('constructs the legacy adapter before Sails and uses the logger available at failure', async function () {
    const store = own(new LegacySecrets(config));
    const error = sandbox.stub();
    Object.defineProperty(globalThis, 'sails', { configurable: true, value: { log: { error } } });
    send.rejects(new Error('private detail'));
    await assert.rejects(store.resolve(ref), /AWS Secrets Manager/);
    sinon.assert.calledOnceWithExactly(
      error,
      'AppConfig Secrets Manager resolve failed (SDKError). Check AWS permissions, KMS and connectivity.'
    );
  });
});
