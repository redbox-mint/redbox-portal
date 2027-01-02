describe('The PathRulesService', function () {
  before(function (done) {
    done();
  });

  it('should return valid rules for /default/rdmp/home', function (done) {
    var brand = BrandingService.getDefault();
    var rules = PathRulesService.getRulesFromPath('/default/rdmp/home', brand);
    expect(rules).to.have.lengthOf(1);
    RolesService.getRolesWithBrand(brand).subscribe(function(roles) {
      var guestRoles = [RolesService.getDefUnathenticatedRole(brand)];
      expect(PathRulesService.canRead(rules, guestRoles, brand.name)).to.be.true;
      expect(PathRulesService.canWrite(rules, guestRoles, brand.name)).to.be.false;
      done();
    });
  });

  it('should return no rules for /default/rdmp/norules', function (done) {
    var brand = BrandingService.getDefault();
    var rules = PathRulesService.getRulesFromPath('/default/rdmp/norules', brand);
    expect(rules).to.be.null;
    done();
  });

  it('should return valid rules for /default/rdmp/admin/test', function (done) {
    var brand = BrandingService.getDefault();
    var rules = PathRulesService.getRulesFromPath('/default/rdmp/admin/test', brand);
    var adminRoles = [RolesService.getAdmin(brand)];
    expect(PathRulesService.canRead(rules, adminRoles, brand.name)).to.be.true;
    expect(PathRulesService.canWrite(rules, adminRoles, brand.name)).to.be.true;
    done();
  });

  it('should enforce identical rules regardless of portal characters, case, or trailing slashes', function (done) {
    var brand = BrandingService.getDefault();
    var adminRoles = [RolesService.getAdmin(brand)];
    var guestRoles = [RolesService.getDefUnathenticatedRole(brand)];
    var portals = ['rdmp', 'other-portal', 'rdmp.v2', 'portal+1', 'portal@org', 'portal;v=1', 'portal%2e1'];

    portals.forEach(function (portal) {
      var adminPaths = [
        '/default/' + portal + '/admin/users/get',
        '/default/' + portal + '/ADMIN/users/get/',
        '/default/' + portal + '/api/records/list'
      ];
      adminPaths.forEach(function (path) {
        var rules = PathRulesService.getRulesFromPath(path, brand);
        expect(rules, 'Expected rules for ' + path).to.be.an('array').and.not.be.empty;
        expect(PathRulesService.canRead(rules, guestRoles, brand.name)).to.be.false;
        expect(PathRulesService.canRead(rules, adminRoles, brand.name)).to.be.true;
      });

      var homeRules = PathRulesService.getRulesFromPath('/default/' + portal + '/HOME/', brand);
      expect(homeRules).to.be.an('array').and.not.be.empty;
      expect(PathRulesService.canRead(homeRules, guestRoles, brand.name)).to.be.true;
    });
    done();
  });

  it('should reject invalid paths safely via normalizeRequestPath', function (done) {
    expect(PathRulesService.normalizeRequestPath('')).to.be.null;
    expect(PathRulesService.normalizeRequestPath('default/rdmp/admin')).to.be.null;
    expect(PathRulesService.normalizeRequestPath('/default/rdmp/admin\0')).to.be.null;
    expect(PathRulesService.normalizeRequestPath('/default/rdmp.v2/ADMIN/')).to.equal('/default/rdmp.v2/admin');
    done();
  });

});
