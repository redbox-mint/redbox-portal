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

import type { ILogger } from '@researchdatabox/sails-ng-common';
import { defer, firstValueFrom, from, last, mergeMap, Observable, of } from 'rxjs';
import type { IdentityRepositories } from '../persistence/identity/IdentityRepositories';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RoleModel } from '../model/storage/RoleModel';
import type { RoleAttributes } from '../persistence/rows';

export namespace Services {
  export interface AuthRoleConfig {
    name: string;
    [property: string]: unknown;
  }

  interface AuthBrandConfig {
    active?: string[];
    aaf?: { defaultRole?: string };
    defaultRole?: string;
  }

  type ConfigRoleResult = AuthRoleConfig | Record<string, AuthRoleConfig | Record<string, unknown>>;

  interface Input {
    repository: IdentityRepositories;
    log: ILogger;
    auth(brand: string): AuthBrandConfig;
    roles(): { name: string }[];
    defaultBrand(): BrandingModel;
    refreshBrand(id: string): Promise<unknown>;
    loadBrands(): Observable<BrandingModel>;
  }

  type Hooks = Pick<RoleOperations, 'getRoleWithName' | 'getRole' | 'getAdmin' | 'getConfigRole' |
    'getDefUnathenticatedRole' | 'getRolesWithBrand'> & { getConfigRoles(): AuthRoleConfig[] };

  /** Internal calls go through the live service so hook overrides participate. */
  export class RoleOperations {
    constructor(private readonly input: Input, private readonly hooks: Hooks = this) {
      this.getRolesWithBrand = this.getRolesWithBrand.bind(this);
    }

    public getSignInMethods(brand: BrandingModel): string[] {
      const auth = this.input.auth(brand.name);
      return Array.from(new Set((auth?.active ?? []).filter(method => ['local', 'aaf', 'oidc'].includes(method))));
    }

    public adminRoleSummary(brand: BrandingModel, roles: RoleModel[]) {
      const defaultRole = this.hooks.getDefUnathenticatedRole({ ...brand, roles });
      return roles.map(role => ({
        id: role.id, name: role.name, description: role.description || '',
        descriptionKey: ['Admin', 'Librarians', 'Researcher', 'Guest'].includes(role.name)
          ? `admin-roles-description-${role.name.toLowerCase()}` : null,
        isDefault: role.id === defaultRole?.id,
      }));
    }

    public async updateDescription(brand: BrandingModel, roleId: string, description: string): Promise<void> {
      if (typeof description !== 'string' || description.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) {
        throw new Error('Description must be plain text of at most 500 characters');
      }
      const [role] = await this.input.repository.update('role', { id: roleId, branding: brand.id }, { description: description.trim() });
      if (!role) throw new Error('Role not found in this brand');
    }

    public getRoleWithName = (roles: RoleModel[], roleName: string): RoleModel | undefined => {
      return roles?.find(role => role.name === roleName);
    }

    public getRole = (brand: BrandingModel, roleName: string): RoleModel | undefined => {
      return this.hooks.getRoleWithName(brand.roles, roleName);
    }

    public getRoleByName = (brand: BrandingModel, roleName: string): RoleModel | undefined => {
      return this.hooks.getRoleWithName(brand.roles, this.hooks.getConfigRole(roleName).name);
    }

    public getAdmin = (brand: BrandingModel): RoleModel | undefined => {
      return this.hooks.getRole(brand, this.hooks.getConfigRole('Admin').name);
    }

    public getAdminFromBrand = (brand: BrandingModel): RoleModel | undefined => {
      return this.hooks.getAdmin(brand);
    }

    public getAdminFromRoles = (roles: RoleModel[]): RoleModel | undefined => {
      return this.hooks.getRoleWithName(roles, this.hooks.getConfigRole('Admin').name);
    }

    public getDefAuthenticatedRole = (brand: BrandingModel): RoleModel | undefined => {
      const authConfig = this.input.auth(brand.name) ?? {};
      const defaultRole = authConfig.aaf?.defaultRole ?? 'Researcher';
      return this.hooks.getRoleWithName(brand.roles, this.hooks.getConfigRole(defaultRole).name);
    }

    public getNestedRoles = (role: string, brandRoles: RoleModel[]): Array<RoleModel | undefined> => {
      const hierarchy = ["Admin", "Maintainer", "Researcher", "Guest"];
      const roleIndex = hierarchy.indexOf(role);
      if (roleIndex === -1) {
        return [];
      }
      return hierarchy.slice(roleIndex).map((roleName: string) => this.hooks.getRoleWithName(brandRoles, roleName));
    }

    public getDefUnathenticatedRole = (brand: BrandingModel): RoleModel | undefined => {
      const authConfig = this.input.auth(brand.name) ?? {};
      const defaultRole = authConfig.defaultRole ?? 'Guest';
      return this.hooks.getRoleWithName(brand.roles, this.hooks.getConfigRole(defaultRole).name);
    }

    // Keep the service's RoleModel contract. Persistence returns plain rows with
    // unpopulated branding IDs, so preserve the exact fields and associations.
    public getRolesWithBrand(brand: BrandingModel): Observable<RoleModel[]>;
    public getRolesWithBrand(brand: BrandingModel): Observable<RoleAttributes[]> {
      let pending: Promise<RoleAttributes[]> | undefined;
      const list = async () => this.input.repository.list('role', { branding: brand.id }, { populate: ['users'] });
      return defer(() => pending ??= list());
    }

    public getRoleIds = (roles: RoleModel[], names: string[]) =>
      roles.filter(role => names.includes(role.name)).map(role => role.id);

    public async createRoleWithBrand(brand: BrandingModel, roleName: string) {
      const roles = await firstValueFrom(this.hooks.getRolesWithBrand(brand));
      if (roles.some(role => role.name === roleName)) return of(brand);

      const role = await this.input.repository.create('role', { name: roleName, branding: brand.id });
      const result = await this.input.repository.assignBrandRoles(brand.id, [role.id]);
      // Subsequent user mutations resolve names from the cached brand.
      await this.input.refreshBrand(brand.id);
      return result;
    }

    public bootstrap = (brand: BrandingModel) => {
      if (this.hooks.getAdmin(brand) != null) return of(brand);
      this.input.log.verbose('Creating default admin and other roles...');
      return from(this.hooks.getConfigRoles()).pipe(
        mergeMap(async config => {
          const role = await this.input.repository.create('role', { ...config });
          await this.input.repository.assignBrandRoles(this.input.defaultBrand().id, [role.id]);
        }),
        last(),
        mergeMap(() => this.input.loadBrands())
      );
    };

    public getConfigRole = (name: string): AuthRoleConfig =>
      this.input.roles().find(role => role.name === name) ?? { name };

    public getConfigRoles(): AuthRoleConfig[];
    public getConfigRoles(roleProp: string, customObj?: Record<string, unknown> | null): Array<Record<string, AuthRoleConfig | Record<string, unknown>>>;
    public getConfigRoles(roleProp?: string, customObj?: Record<string, unknown> | null): ConfigRoleResult[] {
      const roles = this.input.roles();
      if (!roleProp) return roles;
      return roles.map(role => customObj ? { [roleProp]: role, custom: customObj } : { [roleProp]: role });
    }
  }

  export class Roles extends RoleOperations {
    constructor(input: Input) {
      super(input);
    }
  }
}
