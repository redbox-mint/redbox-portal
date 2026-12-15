// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import type { Observable } from 'rxjs';
import { Services as services } from '../CoreService';
import { Services as identity } from '../identity/Roles';
import { getIdentityRepositories } from '../persistence/runtime';
import type { BrandingModel } from '../model/storage/BrandingModel';

export namespace Services {
  export class Roles extends services.Core.Service {

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'getRole',
      'getAdmin',
      'getAdminFromBrand',
      'getRoleIds',
      'getRolesWithBrand',
      'getAdminFromRoles',
      'getRoleWithName',
      'getRoleByName',
      'getDefAuthenticatedRole',
      'getDefUnathenticatedRole',
      'getNestedRoles',
      'createRoleWithBrand',
      'updateDescription',
      'adminRoleSummary',
      'getSignInMethods'
    ];

    // The loader constructs this adapter before the host and repositories exist.
    private readonly operations: identity.RoleOperations = new identity.RoleOperations({
      get repository() { return getIdentityRepositories(); },
      get log() { return sails.log; },
      auth: name => ConfigService.getBrand(name, 'auth') ?? {},
      roles: () => sails.config.auth.roles ?? [],
      defaultBrand: () => branding().getDefault(),
      refreshBrand: id => BrandingService.refreshBrandingCache(id),
      loadBrands: () => branding().loadAvailableBrands(),
    }, {
      getAdmin: brand => this.getAdmin(brand),
      getRole: (brand, name) => this.getRole(brand, name),
      getRoleWithName: (roles, name) => this.getRoleWithName(roles, name),
      getDefUnathenticatedRole: brand => this.getDefUnathenticatedRole(brand),
      getRolesWithBrand: brand => this.getRolesWithBrand(brand),
      getConfigRole: name => this.getConfigRole(name),
      getConfigRoles: () => this.getConfigRoles(),
    });

    public bootstrap = this.operations.bootstrap;
    public getRole = this.operations.getRole;
    public getAdmin = this.operations.getAdmin;
    public getAdminFromBrand = this.operations.getAdminFromBrand;
    public getRoleIds = this.operations.getRoleIds;
    public getRolesWithBrand = this.operations.getRolesWithBrand;
    public getAdminFromRoles = this.operations.getAdminFromRoles;
    public getRoleWithName = this.operations.getRoleWithName;
    public getRoleByName = this.operations.getRoleByName;
    public getDefAuthenticatedRole = this.operations.getDefAuthenticatedRole;
    public getDefUnathenticatedRole = this.operations.getDefUnathenticatedRole;
    public getNestedRoles = this.operations.getNestedRoles;

    public async createRoleWithBrand(brand: BrandingModel, roleName: string): Promise<BrandingModel | Observable<BrandingModel>> {
      // Assignment completes without a value. Return the brand after the shared cache refresh.
      return (await this.operations.createRoleWithBrand(brand, roleName)) ?? brand;
    }

    public updateDescription(brand: BrandingModel, roleId: string, description: string) {
      return this.operations.updateDescription(brand, roleId, description);
    }

    public adminRoleSummary(brand: BrandingModel, roles: BrandingModel['roles']) {
      return this.operations.adminRoleSummary(brand, roles);
    }

    public getSignInMethods(brand: BrandingModel) {
      return this.operations.getSignInMethods(brand);
    }

    protected getConfigRole = this.operations.getConfigRole;

    protected getConfigRoles(): identity.AuthRoleConfig[];
    protected getConfigRoles(roleProp: string, customObj?: Record<string, unknown> | null): ReturnType<identity.RoleOperations['getConfigRoles']>;
    protected getConfigRoles(roleProp?: string, customObj?: Record<string, unknown> | null) {
      return roleProp ? this.operations.getConfigRoles(roleProp, customObj) : this.operations.getConfigRoles();
    }
  }
}

interface BrandingHooks {
  getDefault(): BrandingModel;
  loadAvailableBrands(): Observable<BrandingModel>;
}

function hasBrandingHooks(value: object): value is BrandingHooks {
  return 'getDefault' in value && typeof value.getDefault === 'function' &&
    'loadAvailableBrands' in value && typeof value.loadAvailableBrands === 'function';
}

function branding() {
  const service = sails.services.brandingservice;
  if (!hasBrandingHooks(service)) throw new Error('Branding service unavailable');
  return service;
}

declare global {
  let RolesService: Services.Roles;
}
