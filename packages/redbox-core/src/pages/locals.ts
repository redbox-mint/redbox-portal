import { static_assets } from '../config/static_assets.config';
import { clientConfiguration } from './clientConfiguration';
import * as _ from 'lodash';

/** The explicit, request-scoped template API, shared by the portal hosts. */
export interface PageLocalsInput {
  root: string;
  origin: string;
  brand: { name?: string; hash?: string };
  portal: string;
  typeface: { regularUrl: string } | null;
  faviconUrl: string;
  settings: Record<string, unknown>;
  config: Record<string, unknown>;
  t(key: string, context?: Record<string, unknown>): string;
  param(name: string): unknown;
  bundleHash(app: string, prefix: string, before?: string, after?: string, evenEmpty?: boolean): string;
  pathRules?: Pick<import('../authorization/PathRules').PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  adminStylesheet?: string;
  hasRole(name: string): boolean;
}
export function pageLocals(
  input: PageLocalsInput,
  locals: Record<string, unknown>
) {
  const templateHelpers: Pick<_.LoDashStatic, 'get' | 'isUndefined' | 'cloneDeep' | 'merge'> = _;
  const { pathRules } = input;
  const name = input.brand.name ?? '';
  const base = input.root + '/' + name + '/' + input.portal;
  return {
    pageClientConfiguration: clientConfiguration({ ...input.config, appUrl: input.origin }, name, input.portal, String(locals.lang)),
    TranslationService: { t: input.t, tInter: input.t },
    BrandingService: {
      getRootContext: () => input.root,
      getBrandAndPortalPath: () => base,
      getBrandNameFromReq: () => name,
      getPortalFromReq: () => input.portal,
      getBrand: () => input.brand,
      getFaviconUrl: () => input.faviconUrl,
      hasActiveCustomTypeface: () => !!input.typeface,
      getActiveTypefaceFontInfo: () => input.typeface,
    },
    CacheService: {
      getNgAppFileHash: input.bundleHash,
      getAdminInitialStylesheet: () => input.adminStylesheet ?? '',
    },
    PathRulesService: pathRules && {
      getRulesFromPath: (path: string, brand: { id?: string }) =>
        pathRules.getRulesFromPath(input.root && path.startsWith(input.root + '/') ? path.slice(input.root.length) : path, brand),
      canRead: pathRules.canRead.bind(pathRules),
    },
    NamedQueryEditorService: {
      canCreate: (brand: { id: string }, portal: string, user?: { username?: string; roles?: { id: string }[] }) => {
        if (!pathRules || !brand.id || portal !== input.portal || !user?.username || !Array.isArray(user.roles)) return false;
        const rules = pathRules.getRulesFromPath(base.slice(input.root.length) + '/api/named-query', brand);
        return !!rules?.length && pathRules.canWrite(rules, user.roles, name);
      },
    },
    page: {
      ...input, base, reportBrand: input.brand,
      config: { static_assets, appmode: {}, ...input.config },
      settingsFor: (brand: string, portal: string) =>
        brand === name && portal === input.portal ? input.settings : {},
    },
    _: templateHelpers,
    hasAdminRole: () => input.hasRole('Admin'),
    hasRole: (_req: unknown, name: string) => input.hasRole(name),
    displayValue: (name: string, fallback: unknown = '') => _.get(locals, name, fallback),
  };
}
