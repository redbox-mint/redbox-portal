import assert from 'node:assert/strict';
import sinon from 'sinon';
import { AppConfigs } from '../../src/configuration/AppConfigs.js';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry.js';
import { configurationFixtures } from '../helpers/serviceRepositories.js';
import { createDomainFixture } from './testHelper.js';
import { configurationHttp } from '../helpers/configurationHttp.js';

describe('Admin configuration actions', function () {
  this.timeout(90000);
  it('uses the route brand for drafts, limits connection tests and resets only a registered override', async () => {
    const fixture = createDomainFixture();
    const repository = configurationFixtures();
    const saved = { enabled: true, domainsAaf: ['uni.example'] };
    const list = sinon.stub(repository.appConfigs, 'listForBrand').resolves([]);
    const remove = sinon.stub(repository.appConfigs, 'removeForBrandAndKey').resolves();
    const settings = new AppConfigs({
      repository,
      models: new ConfigModelRegistry(),
      config: {},
      log: fixture.log,
      availableBrands: () => ['default'],
      getBrand: () => {
        throw new Error('Unexpected brand lookup');
      },
    });
    settings.brandingAppConfigMap.default = { authorizedDomainsEmails: saved } as any;
    const prefix = '/default/rdmp/admin/appconfig/';
    await configurationHttp(settings, fixture.log, async request => {
      const test = (body: object) => request('POST', prefix + 'authorizedDomainsEmails/test', body);
      const email = { provider: 'aaf', email: 'Author@UNI.example' };
      assert.deepEqual(await test(email), {
        status: 200,
        body: { allowed: true, reason: 'allowed-domain', matchedRule: 'uni.example' },
      });
      assert.equal(
        (await test({ ...email, draft: { enabled: 'true', domainsAaf: ['different.example'] } })).body.allowed,
        false
      );
      assert.equal((await test({ ...email, provider: 'unrecognised' })).status, 400);
      assert.deepEqual(settings.brandingAppConfigMap.default.authorizedDomainsEmails, saved);
      const probe = () =>
        request('POST', prefix + 'figsharePublishing/test-connection', { draft: { connection: { baseUrl: '' } } });
      assert.equal((await probe()).body.status, 'misconfigured');
      assert.equal((await probe()).status, 429);
      assert.equal((await request('POST', prefix + 'unregistered/reset', {})).status, 400);
      assert.equal(
        (await request('POST', prefix + 'authorizedDomainsEmails/reset', { branding: 'other' })).status,
        400
      );
      assert.equal(remove.called, false);
      assert.deepEqual(await request('POST', prefix + 'authorizedDomainsEmails/reset', {}), {
        status: 200,
        body: { reset: false },
      });
      assert.equal(remove.calledOnceWithExactly(list.firstCall.args[0], 'authorizedDomainsEmails'), true);
    });
  });
});
