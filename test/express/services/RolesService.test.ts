const { current, service } = require('../../helpers/portalFixture.cjs');
import { firstValueFrom } from 'rxjs';
import { expect } from 'chai';
describe('The RolesService', function () {
  before(function (done) {
    done();
  });

  it('should return an admin role', function (done) {
    var brand = service('BrandingService').getDefault();
    expect(service('RolesService').getAdmin(brand)).to.have.property('name', 'Admin');
    done();
  });

  it('should return roles for a brand, have default unauthenticated roles', async function () {
    var brand = service('BrandingService').getDefault();
    await firstValueFrom(service('RolesService').getRolesWithBrand(brand));
    expect(service('RolesService').getDefUnathenticatedRole(brand)).to.have.property('name', 'Guest');
  });

});
