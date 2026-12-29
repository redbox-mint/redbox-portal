const { current, service } = require('../../helpers/portalFixture.cjs');
import { firstValueFrom } from 'rxjs';
import { expect } from 'chai';
describe('The PathRulesService', function () {
  before(function (done) {
    done();
  });

  it('should return valid rules for /default/rdmp/home', async function () {
    var brand = service('BrandingService').getDefault();
    var rules = service('PathRulesService').getRulesFromPath('/default/rdmp/home', brand);
    expect(rules).to.have.lengthOf(1);
    await firstValueFrom(service('RolesService').getRolesWithBrand(brand));
    var guestRoles = [service('RolesService').getDefUnathenticatedRole(brand)];
    expect(service('PathRulesService').canRead(rules, guestRoles, brand.name)).to.be.true;
    expect(service('PathRulesService').canWrite(rules, guestRoles, brand.name)).to.be.false;
  });

  it('should return no rules for /default/rdmp/norules', function (done) {
    var brand = service('BrandingService').getDefault();
    var rules = service('PathRulesService').getRulesFromPath('/default/rdmp/norules', brand);
    expect(rules).to.be.null;
    done();
  });

  it('should return valid rules for /default/rdmp/admin/test', function (done) {
    var brand = service('BrandingService').getDefault();
    var rules = service('PathRulesService').getRulesFromPath('/default/rdmp/admin/test', brand);
    var adminRoles = [service('RolesService').getAdmin(brand)];
    expect(service('PathRulesService').canRead(rules, adminRoles, brand.name)).to.be.true;
    expect(service('PathRulesService').canWrite(rules, adminRoles, brand.name)).to.be.true;
    done();
  });

});
