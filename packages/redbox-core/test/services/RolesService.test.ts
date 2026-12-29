import { expect } from 'chai';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Services } from '../../src/identity/Roles';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { createSinonStubLogger } from '../logger.test';

describe('RolesService', function() {
  let RolesService: any;
  let repository: { list: sinon.SinonStub; create: sinon.SinonStub; assignBrandRoles: sinon.SinonStub };
  let refreshBrand: sinon.SinonStub;
  beforeEach(() => {
    const brand = Object.assign(new BrandingModel(), { id: 'brand-1' });
    repository = { list: sinon.stub().resolves([]), create: sinon.stub(), assignBrandRoles: sinon.stub().resolves() };
    refreshBrand = sinon.stub().resolves();
    RolesService = new Services.Roles({
      repository: {
        ...repository, one: sinon.stub(), update: sinon.stub(), remove: sinon.stub(),
        findOrCreateWorkspace: sinon.stub(), memberships: sinon.stub(), changeMembership: sinon.stub(),
        addMemberships: sinon.stub(), removeMemberships: sinon.stub(), replaceMemberships: sinon.stub(),
        verifyPassword: sinon.stub(), findByApiTokenHash: sinon.stub(),
      },
      log: createSinonStubLogger(sinon),
      auth: () => ({ aaf: { defaultRole: 'Researcher' }, defaultRole: 'Guest' }),
      roles: () => ['Admin', 'Maintainer', 'Researcher', 'Guest'].map(name => ({ name })),
      defaultBrand: () => brand, refreshBrand, loadBrands: () => of(brand),
    });
  });
  afterEach(() => sinon.restore());

  describe('getRoleWithName', function() {
    it('should find role by name', function() {
      const roles = [{ name: 'Admin' }, { name: 'Guest' }];
      const result = RolesService.getRoleWithName(roles, 'Admin');
      expect(result).to.deep.equal({ name: 'Admin' });
    });
  });

  describe('getRole', function() {
    it('should find role from brand', function() {
      const brand = { roles: [{ name: 'Admin' }] };
      const result = RolesService.getRole(brand, 'Admin');
      expect(result).to.deep.equal({ name: 'Admin' });
    });
  });

  describe('getRoleByName', function() {
    it('should find role by name using config', function() {
      const brand = { roles: [{ name: 'Admin' }] };
      const result = RolesService.getRoleByName(brand, 'Admin');
      expect(result).to.deep.equal({ name: 'Admin' });
    });
  });

  describe('getAdmin', function() {
    it('should return admin role', function() {
      const brand = { roles: [{ name: 'Admin' }] };
      const result = RolesService.getAdmin(brand);
      expect(result).to.deep.equal({ name: 'Admin' });
    });
  });

  describe('getAdminFromRoles', function() {
    it('should return admin from roles array', function() {
      const roles = [{ name: 'Admin' }];
      const result = RolesService.getAdminFromRoles(roles);
      expect(result).to.deep.equal({ name: 'Admin' });
    });
  });

  describe('getDefAuthenticatedRole', function() {
    it('should return default authenticated role', function() {
      const brand = { id: 'brand-1', name: 'default', roles: [{ name: 'Researcher' }] };
      const result = RolesService.getDefAuthenticatedRole(brand);
      expect(result.name).to.equal('Researcher');
    });
  });

  describe('getDefUnathenticatedRole', function() {
    it('should return default unauthenticated role', function() {
      const brand = { id: 'brand-1', name: 'default', roles: [{ name: 'Guest' }] };
      const result = RolesService.getDefUnathenticatedRole(brand);
      expect(result.name).to.equal('Guest');
    });
  });

  describe('getNestedRoles', function() {
    it('should return nested roles for Admin', function() {
      const brandRoles = [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }];
      const result = RolesService.getNestedRoles('Admin', brandRoles);
      // Should include all 4
      expect(result).to.have.length(4);
    });

    it('should return nested roles for Researcher', function() {
      const brandRoles = [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }];
      const result = RolesService.getNestedRoles('Researcher', brandRoles);
      // Researcher + Guest
      expect(result).to.have.length(2);
    });
  });

  describe('getRolesWithBrand', function() {
    it('should return observable of roles', async function() {
      const brand = { id: 'brand-1' };
      repository.list.resolves([{ id: 'role-1' }]);

      const result = await RolesService.getRolesWithBrand(brand).toPromise();

      sinon.assert.calledOnceWithExactly(repository.list, 'role', { branding: 'brand-1' }, { populate: ['users'] });
      expect(result).to.have.length(1);
    });
  });

  describe('getRoleIds', function() {
    it('should return ids of matching roles', function() {
      const fromRoles = [{ id: '1', name: 'Admin' }, { id: '2', name: 'Guest' }];
      const roleNames = ['Admin'];

      const result = RolesService.getRoleIds(fromRoles, roleNames);

      expect(result).to.deep.equal(['1']);
    });
  });

  describe('createRoleWithBrand', function() {
    it('should create role if not exists', async function() {
      const brand = { id: 'brand-1' };

      // getRolesWithBrand returns empty
      sinon.stub(RolesService, 'getRolesWithBrand').returns(of([]));

      repository.create.resolves({ id: 'new-role' });

      await RolesService.createRoleWithBrand(brand, 'NewRole');

      expect(repository.create.called).to.be.true;
      sinon.assert.calledOnceWithExactly(repository.assignBrandRoles, brand.id, ['new-role']);
      sinon.assert.calledOnceWithExactly(refreshBrand, brand.id);
    });

    it('should skip creation if role exists', async function() {
      const brand = { id: 'brand-1' };

      sinon.stub(RolesService, 'getRolesWithBrand').returns(of([{ name: 'ExistingRole' }]));

      await RolesService.createRoleWithBrand(brand, 'ExistingRole');

      expect(repository.create.called).to.be.false;
      sinon.assert.notCalled(repository.assignBrandRoles);
    });
  });

  describe('getConfigRoles', function() {
    it('should return config roles', function() {
      const result = (RolesService as any).getConfigRoles();
      expect(result).to.have.length(4);
    });

    it('should format roles with prop', function() {
      const result = (RolesService as any).getConfigRoles('role');
      expect(result[0]).to.have.property('role');
    });
  });

  describe('bootstrap', function() {
    it('should bootstrap roles if admin missing', async function() {
      const defBrand = { id: 'brand-1', roles: [] };
      sinon.stub(RolesService, 'getAdmin').returns(null);
      sinon.stub(RolesService, 'getConfigRoles').returns([{ name: 'Admin' }]);
      repository.create.resolves({ id: 'role-admin' });

      await RolesService.bootstrap(defBrand).toPromise();

      expect(repository.create.called).to.be.true;
    });

    it('should skip bootstrap if admin exists', async function() {
      const defBrand = { id: 'brand-1', roles: [{ name: 'Admin' }] };
      sinon.stub(RolesService, 'getAdmin').returns({ name: 'Admin' });

      await RolesService.bootstrap(defBrand).toPromise();

      expect(repository.create.called).to.be.false;
      sinon.assert.notCalled(repository.assignBrandRoles);
    });
  });

  describe('exports', function() {
    it('should export all public methods', function() {
      const exported = RolesService;

      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('getRole');
      expect(exported).to.have.property('getAdmin');
      expect(exported).to.have.property('getRoleIds');
      expect(exported).to.have.property('getRolesWithBrand');
      expect(exported).to.have.property('getAdminFromRoles');
      expect(exported).to.have.property('getRoleWithName');
      expect(exported).to.have.property('getRoleByName');
      expect(exported).to.have.property('getDefAuthenticatedRole');
      expect(exported).to.have.property('getDefUnathenticatedRole');
      expect(exported).to.have.property('getNestedRoles');
      expect(exported).to.have.property('createRoleWithBrand');
    });
  });
});
