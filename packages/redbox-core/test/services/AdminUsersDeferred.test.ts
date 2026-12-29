import { expect } from 'chai';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Services as RoleServices } from '../../src/identity/Roles';
import { createSinonStubLogger } from '../logger.test';
import { roleDescriptionBody, adminUsersApiRoutes } from '../../src/api-routes/groups/admin-users';

describe('Deferred admin users and roles', () => {
  let roles: RoleServices.Roles;
  let roleRows: any[];
  let brand: any;
  let config: any;
  let update: sinon.SinonStub;
  beforeEach(() => {
    roleRows = ['Admin', 'Librarians', 'Researcher', 'Guest'].map(name => ({ id: name, name, branding: 'b' }));
    brand = { id: 'b', name: 'brand', roles: roleRows };
    config = { active: ['local', 'oidc'], defaultRole: 'Guest', aaf: { defaultRole: 'Researcher' } };
    update = sinon.stub().resolves([roleRows[2]]);
    roles = new RoleServices.Roles({
      repository: { update } as any, auth: () => config, roles: () => roleRows,
      defaultBrand: () => brand, refreshBrand: sinon.stub(), loadBrands: () => of(brand),
      log: createSinonStubLogger(sinon),
    });
  });
  afterEach(() => sinon.restore());
  async function rejects(promise: Promise<unknown>, message: string) {
    try {
      await promise;
      expect.fail('Expected rejection');
    } catch (error) {
      expect((error as Error).message).to.include(message);
    }
  }

  it('exposes enabled methods and the top-level brand default without populated users', () => {
    expect(roles.getSignInMethods(brand)).to.deep.equal(['local', 'oidc']);
    roleRows[0].users = [{ password: 'secret', token: 'secret' }];
    const summary = roles.adminRoleSummary(brand, roleRows);
    expect(summary.find(role => role.isDefault)?.name).to.equal('Guest');
    expect(summary[0]).not.to.have.property('users');
    expect(summary[0].descriptionKey).to.equal('admin-roles-description-admin');
    config.defaultRole = 'Researcher';
    expect(roles.adminRoleSummary(brand, roleRows).find(role => role.isDefault)?.name).to.equal('Researcher');
  });

  it('preserves a custom description and supplies translation defaults for all built-ins', async () => {
    await roles.updateDescription(brand, 'Researcher', '  Custom plain text  ');
    expect(update.firstCall.args[1]).to.deep.equal({ id: 'Researcher', branding: 'b' });
    expect(update.firstCall.args[2]).to.deep.equal({ description: 'Custom plain text' });
    roleRows[2].description = 'Custom plain text';
    expect(roles.adminRoleSummary(brand, roleRows)[2].description).to.equal('Custom plain text');
    expect(roles.adminRoleSummary(brand, roleRows).every(item => item.descriptionKey)).to.equal(true);
    await roles.updateDescription(brand, 'Researcher', '');
    expect(update.lastCall.args[2]).to.deep.equal({ description: '' });
  });

  it('rejects excessive descriptions, non-text payloads and foreign roles', async () => {
    await rejects(roles.updateDescription(brand, 'Researcher', 'a'.repeat(501)), '500');
    await rejects(roles.updateDescription(brand, 'Researcher', {} as any), 'plain text');
    update.resolves([]);
    await rejects(roles.updateDescription(brand, 'foreign', 'description'), 'not found');
    expect(roleDescriptionBody.safeParse({ description: '\u0000' }).success).to.equal(false);
  });
  it('requires Admin and CSRF contracts for every new and changed session route', () => {
    for (const route of adminUsersApiRoutes) {
      expect(route.csrf).to.equal(true);
      expect(route.extensions?.['x-redbox-roles']).to.deep.equal(['Admin']);
    }
  });

});
