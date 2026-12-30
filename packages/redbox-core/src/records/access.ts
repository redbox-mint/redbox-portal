import { hasBrandRole } from '../BrandRoleAuthorization.js';
import type { RecordTypeWorkflowGuards } from '../config/recordtype.config.js';
import _ from 'lodash';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
type AnyRecord = Record<string, unknown>;
export type RecordRoleLookup = (brand: BrandingModel, name: string) => { id?: string | number } | null | undefined;
const brandRole: RecordRoleLookup = (brand, name) => brand.roles?.find(role => role.name == name);
function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : typeof value === 'string' ? [value] : undefined;
}
export function hasViewAccess(
  brand: unknown,
  user: AnyRecord,
  roles: object[],
  record: AnyRecord,
  getRole: RecordRoleLookup = brandRole
): boolean {
  const auth = record.authorization as AnyRecord | undefined;
  const editArr = auth ? auth.edit : record.authorization_edit;
  const editRolesArr = auth ? auth.editRoles : record.authorization_editRoles;
  const viewArr = auth ? auth.view : record.authorization_view;
  const viewRolesArr = auth ? auth.viewRoles : record.authorization_viewRoles;
  const uname = String(user.username ?? '');
  const brandObj = brand as BrandingModel;

  const combinedViewArr = _.union(asArray(viewArr) ?? [], asArray(editArr) ?? []);
  const combinedViewRolesArr = _.union(asArray(viewRolesArr) ?? [], asArray(editRolesArr) ?? []);

  const isInUserView = _.find(combinedViewArr, (username: unknown) => {
    return uname == username;
  });
  if (!_.isUndefined(isInUserView)) {
    return true;
  }
  const isInRoleView = _.find(combinedViewRolesArr, (roleName: unknown) => {
    const role = getRole(brandObj, String(roleName));
    return (
      role &&
      !_.isUndefined(
        _.find(roles, (r: AnyRecord) => {
          return role.id == r.id;
        })
      )
    );
  });
  return !_.isUndefined(isInRoleView);
}

export function hasEditAccess(
  brand: unknown,
  user: AnyRecord,
  roles: AnyRecord[],
  record: AnyRecord,
  getRole: RecordRoleLookup = brandRole
): boolean {
  const auth = record.authorization as AnyRecord | undefined;
  const editArr = auth ? auth.edit : record.authorization_edit;
  const editRolesArr = auth ? auth.editRoles : record.authorization_editRoles;
  const uname = String(user.username ?? '');
  const brandObj = brand as BrandingModel;

  const isInUserEdit = _.find(asArray(editArr), (username: unknown) => {
    return uname == username;
  });
  if (!_.isUndefined(isInUserEdit)) {
    return true;
  }
  const isInRoleEdit = _.find(asArray(editRolesArr), (roleName: unknown) => {
    const role = getRole(brandObj, String(roleName));
    return (
      role &&
      !_.isUndefined(
        _.find(roles, (r: AnyRecord) => {
          return role.id == r.id;
        })
      )
    );
  });
  return !_.isUndefined(isInRoleEdit);
}

export function hasTransitionRoleAuthorization(
  step: unknown,
  user: AnyRecord | null | undefined,
  brand: BrandingModel,
  lookup?: RecordRoleLookup
): boolean {
  const configured = _.get(step, 'config.authorization.transitionRoles') as unknown;
  // An empty transition list historically means unrestricted. A role name
  // alone on the actor cannot establish membership in the active brand.
  if (configured == null || (Array.isArray(configured) && configured.length === 0)) return true;
  return (
    Array.isArray(configured) &&
    hasBrandRole(
      brand,
      user,
      configured.filter(role => typeof role === 'string'),
      lookup
    )
  );
}

export function workflowRoleGrants(
  current: AnyRecord,
  configured: AnyRecord,
  managedRoles: readonly string[] | undefined,
  phase: 'initial' | 'transition'
) {
  const grants = (key: 'viewRoles' | 'editRoles') => {
    const existing = current[key];
    const roles = configured[key];
    // Preserve the legacy precedence of explicit record grants on unconfigured types.
    if (!managedRoles) return existing ?? _.cloneDeep(roles);
    if (phase === 'initial') return _.cloneDeep(roles);
    if (!Array.isArray(roles)) return existing;
    return _.union(
      roles.filter(role => managedRoles.includes(role)),
      Array.isArray(existing) ? existing.filter(role => !managedRoles.includes(role)) : []
    );
  };
  return { viewRoles: grants('viewRoles'), editRoles: grants('editRoles') };
}

export function workflowTransitionRule(guards: RecordTypeWorkflowGuards | undefined, source?: string, target?: string) {
  if (!guards?.transitions) return true;
  const rules = source && Object.hasOwn(guards.transitions, source) ? guards.transitions[source] : undefined;
  return rules && target && Object.hasOwn(rules, target) ? rules[target] : undefined;
}
