import { AppConfigSecrets } from '@researchdatabox/redbox-core/configuration';
import { AppConfigSecrets as SailsSecrets } from '@researchdatabox/redbox-core/dist/services/AppConfigSecrets';
import assert from 'node:assert/strict';
import { getConfigurationRepositories } from '@researchdatabox/redbox-core';

describe('Q best-effort synchronization and secret lease failures', () => {
  it('returns the committed entry and reloads even when the following bundle write fails', async () => {
    const repositories = getConfigurationRepositories(sails);
    const original = repositories.bundles.createBundle;
    const reload = require('sinon').stub(TranslationService, 'reloadResources');
    const brand = BrandingService.getDefault();
    const namespace = `q-failed-sync-${Date.now()}`;
    repositories.bundles.createBundle = async () => {
      throw new Error('Injected bundle synchronization failure');
    };
    try {
      const saved = await I18nEntriesService.setEntry(brand, 'en', namespace, 'retained', '');
      assert(saved?.id);
      assert.equal(reload.callCount, 1);
      assert.equal((await repositories.translations.findByUid(`${brand.id}:en:${namespace}:retained`))?.value, '');
      assert.equal(await repositories.bundles.findByUid(`${brand.id}:en:${namespace}`), null);
    } finally {
      repositories.bundles.createBundle = original;
      reload.restore();
      await repositories.translations.removeByUid(`${brand.id}:en:${namespace}:retained`);
    }
  });

  for (const injected of [false, true]) {
    const title = injected
      ? 'rejects a stale owner using the injected secret lease repository'
      : 'rejects a stale secret owner before another AWS or database write';
    it(title, async () => {
      const { createRequire } = require('node:module');
      const coreRequire = createRequire(require.resolve('@researchdatabox/redbox-core'));
      const { SecretsManagerClient } = coreRequire('@aws-sdk/client-secrets-manager');
      const sinon = require('sinon');
      const send = sinon.stub(SecretsManagerClient.prototype, 'send');
      const leases = getConfigurationRepositories(sails).secretLeases;
      const config = {
        provider: 'aws-secrets-manager',
        region: 'ap-southeast-2',
        namePrefix: 'q-integration',
      } as const;
      const selected = sinon.spy(() => leases);
      const store = injected
        ? new AppConfigSecrets(config, { leases: selected, log: sails.log })
        : new SailsSecrets(config);
      let name: string | undefined;
      try {
        await assert.rejects(
          store.withBundleSave(`q-stale-${Date.now()}`, async lease => {
            name = lease.name;
            assert.equal(lease.repository, leases);
            if (injected) assert(selected.called);
            assert.equal((await leases.inspect(name))?.owner, lease.owner);
            // Expire this test-owned lease, then let a different owner acquire it.
            assert(await leases.release(lease.name, lease.owner));
            await leases.acquire(lease.name, 'replacement', Date.now(), Date.now() + 120000);
            await store.checkBundleSave(lease);
          }),
          /lost|aborted/
        );
        assert.equal((await leases.inspect(name!))?.owner, 'replacement');
        assert.equal(send.callCount, 0);
      } finally {
        send.restore();
        store.close();
        if (name) await leases.release(name, 'replacement');
      }
    });
  }
});
