import type { Db } from 'mongodb';
import type { FigshareArticleScope } from '../../src/StorageService';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { RoleModel } from '../../src/model/storage/RoleModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { figshareArticleReference } from '../../src/services/figshare-v2/binding-identity';

function brand(name: string): BrandingModel {
  const result: BrandingModel = { id: `brand-${name}`, name, css: '', roles: [] };
  result.roles = ['Admin', 'Researcher'].map(role => ({
    id: `${name}-${role}`, name: role, branding: { ...result }, users: []
  }));
  return result;
}

function user(username: string, role: RoleModel, loginDisabled = false): UserModel {
  return Object.assign(new UserModel(), { username, id: `user-${username}`, type: 'local', roles: [role], loginDisabled });
}

/** Fresh identities for service and route tests. Record permissions are independent of Admin membership. */
export function figshareAdminIdentities() {
  const home = brand('north');
  const other = brand('south');
  const users = {
    admin: user('admin', home.roles[0]),
    viewer: user('viewer', home.roles[0]),
    researcher: user('researcher', home.roles[1]),
    disabled: user('disabled', home.roles[0], true)
  };
  return { home, other, users };
}

export const adminOids = {
  noRow: 'fa-no-row', other: 'fa-other', draft: 'fa-draft', publication: 'fa-publication',
  metadata: 'fa-metadata', observed: 'fa-observed', upload: 'fa-upload'
} as const;

export function articleReferenceLookup(db: Db) {
  return async (id: string, exceptOid: string, scopes: readonly FigshareArticleScope[]) =>
    !!await db.collection('records').findOne({
      redboxOid: { $ne: exceptOid },
      $or: scopes.map(scope => ({
        'metaMetadata.brandId': 'brandId' in scope ? scope.brandId : { $nin: scope.excludeBrandIds },
        ...figshareArticleReference(scope.path, id)
      }))
    }, { projection: { _id: 1 }, maxTimeMS: 5000 });
}
