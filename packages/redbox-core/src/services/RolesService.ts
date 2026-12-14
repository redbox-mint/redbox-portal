import { getIdentityRepositories } from '../persistence/runtime';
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

import { Observable, of, from, firstValueFrom } from 'rxjs';
import { mergeMap as flatMap, last, first } from 'rxjs/operators';
import { Services as services } from '../CoreService';
import { BrandingModel } from '../model/storage/BrandingModel';
import { RoleModel } from '../model/storage/RoleModel';



export namespace Services {
  interface AuthRoleConfig {
    name: string;
    [key: string]: unknown;
  }

  interface AuthBrandConfig {
    aaf?: { defaultRole?: string };
    defaultRole?: string;
  }

  type ConfigRoleResult = AuthRoleConfig | Record<string, AuthRoleConfig | Record<string, unknown>>;

  /**
   * Roles services
   *
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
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

    public getSignInMethods(brand: BrandingModel): string[] {
      const auth = ConfigService.getBrand(brand.name, 'auth') as { active?: string[] };
      return _.uniq((auth?.active ?? []).filter(method => ['local', 'aaf', 'oidc'].includes(method)));
    }

    public adminRoleSummary(brand: BrandingModel, roles: RoleModel[]) {
      const defaultRole = this.getDefUnathenticatedRole({ ...brand, roles });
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
      const [role] = await getIdentityRepositories().update('role', { id: roleId, branding: brand.id }, { description: description.trim() });
      if (!role) throw new Error('Role not found in this brand');
    }

    public getRoleWithName = (roles: RoleModel[], roleName: string): RoleModel | undefined => {
      return _.find(roles, (o: RoleModel) => { return o.name == roleName });
    }

    public getRole = (brand: BrandingModel, roleName: string): RoleModel | undefined => {
      return this.getRoleWithName(brand.roles, roleName);
    }

    public getRoleByName = (brand: BrandingModel, roleName: string): RoleModel | undefined => {
      return this.getRoleWithName(brand.roles, this.getConfigRole(roleName).name);
    }

    public getAdmin = (brand: BrandingModel): RoleModel | undefined => {
      return this.getRole(brand, this.getConfigRole('Admin').name);
    }

    public getAdminFromBrand = (brand: BrandingModel): RoleModel | undefined => {
      return this.getAdmin(brand);
    }

    public getAdminFromRoles = (roles: RoleModel[]): RoleModel | undefined => {
      return this.getRoleWithName(roles, this.getConfigRole('Admin').name);
    }

    public getDefAuthenticatedRole = (brand: BrandingModel): RoleModel | undefined => {
      const authConfig = (ConfigService.getBrand(brand.name, 'auth') as AuthBrandConfig) ?? {};
      const defaultRole = authConfig.aaf?.defaultRole ?? 'Researcher';
      sails.log.verbose(this.getRoleWithName(brand.roles, this.getConfigRole(defaultRole).name));
      return this.getRoleWithName(brand.roles, this.getConfigRole(defaultRole).name);
    }

    public getNestedRoles = (role: string, brandRoles: RoleModel[]): Array<RoleModel | undefined> => {
      const hierarchy = ["Admin", "Maintainer", "Researcher", "Guest"];
      const roleIndex = hierarchy.indexOf(role);
      if (roleIndex === -1) {
        return [];
      }
      return hierarchy.slice(roleIndex).map((roleName: string) => this.getRoleWithName(brandRoles, roleName));
    }

    public getDefUnathenticatedRole = (brand: BrandingModel): RoleModel | undefined => {
      const authConfig = (ConfigService.getBrand(brand.name, 'auth') as AuthBrandConfig) ?? {};
      const defaultRole = authConfig.defaultRole ?? 'Guest';
      return this.getRoleWithName(brand.roles, this.getConfigRole(defaultRole).name);
    }

    public getRolesWithBrand = (brand: BrandingModel): Observable<RoleModel[]> => {
      return super.getObservable<RoleModel[]>(() => getIdentityRepositories().list('role', { branding: brand.id }, {populate: ['users']}));
    }

    public getRoleIds = (fromRoles: RoleModel[], roleNames: string[]) => {
      sails.log.verbose("Getting id of role names...");
      return _.map(_.filter(fromRoles, (role: RoleModel) => { return _.includes(roleNames, role.name) }), 'id');
    }

    public async createRoleWithBrand(brand: BrandingModel, roleName: string) {
      const roleConfig =
      {
        name: roleName,
        branding: brand.id
      };
      sails.log.verbose('createRoleWithBrand - brand.id ' + brand.id);
      const rolesResp: { roles: RoleModel[] } = { roles: [] };
      const rolesRespPromise = await firstValueFrom(this.getRolesWithBrand(brand).pipe(flatMap((roles: RoleModel[]) => {
        _.map(roles, (role: RoleModel) => {
          rolesResp.roles.push(role);
        });
        return of(rolesResp);
      }), first()));

      sails.log.verbose(rolesRespPromise);
      const roleToCreate = _.find(rolesRespPromise.roles, ['name', roleName]);
      if (_.isUndefined(roleToCreate)) {
        sails.log.verbose('createRoleWithBrand - roleConfig ' + JSON.stringify(roleConfig));
        const newRole = await getIdentityRepositories().create('role', roleConfig);
        sails.log.verbose("createRoleWithBrand - adding role to brand " + newRole.id);
        const q = () => getIdentityRepositories().assignBrandRoles(brand.id, [newRole.id]);
        const result = await firstValueFrom(super.getObservable<BrandingModel>(q, 'exec', 'simplecb'));
        // Subsequent user mutations resolve role names from the cached brand.
        // Publish the new role there before acknowledging its creation.
        await BrandingService.refreshBrandingCache(brand.id);
        return result;
      } else {
        sails.log.verbose('createRoleWithBrand - role ' + roleName + ' exists');
        return of(brand);
      }
    }

    public bootstrap = (defBrand: BrandingModel) => {
      const adminRole = this.getAdmin(defBrand);
      if (adminRole == null) {
        sails.log.verbose("Creating default admin, and other roles...");
        return from(this.getConfigRoles())
                         .pipe(flatMap((roleConfig: AuthRoleConfig) => {
                           return super.getObservable<RoleModel>(() => getIdentityRepositories().create('role', roleConfig))
                                       .pipe(flatMap((newRole: RoleModel) => {
                                         sails.log.verbose("Adding role to brand:" + newRole.id);
                                         const brand:BrandingModel = sails.services.brandingservice.getDefault() as unknown as BrandingModel;
                                         // START Sails 1.0 upgrade
                                         // brand.roles.add(newRole.id);
                                         const q = () => getIdentityRepositories().assignBrandRoles(brand.id, [newRole.id]);
                                         // return super.getObservable(brand, 'save', 'simplecb');
                                         return super.getObservable<BrandingModel>(q, 'exec', 'simplecb');
                                         // END Sails 1.0 upgrade
                                       }));
                         }),
                         last(),
                         flatMap((_brand: BrandingModel) => {
                           return sails.services.brandingservice.loadAvailableBrands() as unknown as Observable<BrandingModel>;
                         }));
      } else {
        sails.log.verbose("Admin role exists.");
        return of(defBrand);
      }
    }

    protected getConfigRole = (roleName: string): AuthRoleConfig => {
      const rolesConfig = sails.config.auth.roles as AuthRoleConfig[];
      return (_.find(rolesConfig, (o: AuthRoleConfig) => { return o.name == roleName }) ?? { name: roleName }) as AuthRoleConfig;
    }

    protected getConfigRoles(): AuthRoleConfig[];
    protected getConfigRoles(roleProp: string, customObj?: Record<string, unknown> | null): Array<Record<string, AuthRoleConfig | Record<string, unknown>>>;
    protected getConfigRoles(roleProp: string | null = null, customObj: Record<string, unknown> | null = null): ConfigRoleResult[] {
      const rolesConfig = sails.config.auth.roles as AuthRoleConfig[];
      let retVal: ConfigRoleResult[] = rolesConfig;
      if (roleProp) {
        retVal = []
        _.map(rolesConfig, (o: AuthRoleConfig) => {
          const newObj: Record<string, AuthRoleConfig | Record<string, unknown>> = {};
          newObj[roleProp] = o;
          if (customObj) {
            newObj['custom'] = customObj;
          }
          retVal.push(newObj);
        });
      }
      sails.log.verbose(retVal);
      return retVal;
    }
  }
}

declare global {
  let RolesService: Services.Roles;
}
