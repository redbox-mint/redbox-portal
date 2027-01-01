import { stubModule } from '../support/native-module-stubs.js';
import assert from 'node:assert/strict';
import type { FastifyRequest } from 'fastify';
import sinon from 'sinon';
import { HttpIdentity } from '../../src/authentication/HttpIdentity.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import * as brandingPersistence from '../../src/persistence/branding/runtime.js';
import * as identityPersistence from '../../src/persistence/identity/runtime.js';
import { createDefaultPortalHost } from '../../src/application/portal/index.js';
import * as nativeHost from '../../src/application/portal/host.js';
import { nativeBindingFixture } from './nativeBindingFixture.js';

describe('default portal host wiring', function () {
  this.timeout(30000);

  it('binds authentication, login and policies to the selected portal and acquires repositories lazily', async () => {
    const fixture = await nativeBindingFixture();
    const sandbox = sinon.createSandbox();
    try {
      const { portal } = fixture;
      const { data, owner } = portal;
      const { reference } = data;
      const brand = Object.assign(new BrandingModel(), { name: 'default', id: 'brand-default' });
      const role = { id: 'guest-role' };
      const accounts = {} as ReturnType<typeof data.accounts.get>;
      const auth = { local: { usernameField: 'loginName', postLoginRedir: '/welcome' } };
      sandbox.stub(reference.branding, 'get').returns({
        getDefault: () => brand,
        getBrand: (name: string) => (name === brand.name ? brand : undefined),
      } as ReturnType<typeof reference.branding.get>);
      sandbox.stub(reference.appConfigs, 'get').returns({
        getAppConfigurationForBrand: () => ({ auth }),
      } as unknown as ReturnType<typeof reference.appConfigs.get>);
      sandbox.stub(data.accounts, 'get').returns(accounts);
      const defaultRole = sandbox.stub().returns(role);
      sandbox.stub(reference.roles, 'get').returns({
        getDefUnathenticatedRole: defaultRole,
      } as unknown as ReturnType<typeof reference.roles.get>);
      const getIdentity = stubModule(identityPersistence, 'getIdentityRepositories', sandbox).returns({} as never);
      const getBrand = sandbox.stub().resolves(brand);
      const getBranding = stubModule(brandingPersistence, 'getBrandingRepository', sandbox).returns({
        getBrand,
      } as never);
      const assemble = stubModule(nativeHost, 'createPortalFastifyHost', sandbox).resolves();

      await createDefaultPortalHost(portal);
      sinon.assert.notCalled(getIdentity);
      sinon.assert.notCalled(getBranding);
      const [selected, { authentication, login, policies }] = assemble.firstCall.args;
      assert.equal(selected, portal);
      assert.equal(policies.pathRules, reference.pathRules);

      const bindings = authentication();
      assert(bindings.identity instanceof HttpIdentity);
      assert.equal(authentication().identity, bindings.identity);
      assert.equal(bindings.accounts, accounts);
      assert.equal(bindings.config, auth);
      assert.equal(bindings.brand({ params: { branding: 'default' }, session: {} } as FastifyRequest), brand);
      sinon.assert.calledOnceWithExactly(getIdentity, owner);

      assert.deepEqual(login.credentialFields, ['loginName', 'password']);
      assert.equal(login.brandId('default'), brand.id);
      assert.equal(login.validContext('default', 'rdmp'), true);
      assert.equal(login.validContext('missing', 'rdmp'), false);
      assert.equal(login.validContext('default', 'missing'), false);
      assert.equal(login.postLoginPath('default', 'rdmp'), '/default/rdmp/welcome');

      const lookup = { name: 'default' };
      assert.equal(await policies.branding.getBrand(lookup, true), brand);
      sinon.assert.calledOnceWithExactly(getBranding, owner);
      sinon.assert.calledOnceWithExactly(getBrand, lookup, true);
      assert.equal(policies.defaultUnauthenticatedRole({ id: brand.id, name: brand.name }), role);
      assert(defaultRole.firstCall.args[0] instanceof BrandingModel);
      assert.equal(defaultRole.firstCall.args[0].id, brand.id);
    } finally {
      sandbox.restore();
      await fixture.close();
    }
  });
});
