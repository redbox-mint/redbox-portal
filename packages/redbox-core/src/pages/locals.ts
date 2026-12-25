import { static_assets } from '../config/static_assets.config';
import { clientConfiguration } from './clientConfiguration';
import * as _ from 'lodash';

/** The explicit, request-scoped template API, used by the Express host. */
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
  const name = input.brand.name ?? '';
  const base = input.root + '/' + name + '/' + input.portal;
  return {
    sails: {
      config: {
        static_assets,
        appmode: {},
        ...input.config,
        appUrl: input.origin,
      brandingAware: (brand: string) => brand === name ? input.settings : {},
      },
    },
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
    PathRulesService: input.pathRules && {
      getRulesFromPath: (path: string, brand: { id?: string }) =>
        input.pathRules!.getRulesFromPath(input.root && path.startsWith(input.root + '/') ? path.slice(input.root.length) : path, brand),
      canRead: input.pathRules.canRead.bind(input.pathRules),
    },
    NamedQueryEditorService: {
      canCreate: (brand: { id: string }, portal: string, user?: { username?: string; roles?: { id: string }[] }) => {
        if (!brand.id || portal !== input.portal || !user?.username || !Array.isArray(user.roles)) return false;
        const rules = input.pathRules?.getRulesFromPath(base.slice(input.root.length) + '/api/named-query', brand);
        return !!rules?.length && input.pathRules!.canWrite(rules, user.roles, name);
      },
    },
    page: { ...input, base, reportBrand: input.brand, config: { static_assets, appmode: {}, ...input.config } },
    _: _ as Pick<_.LoDashStatic, 'get' | 'isUndefined' | 'cloneDeep' | 'merge'>,
    hasAdminRole: () => input.hasRole('Admin'),
    hasRole: (_req: unknown, name: string) => input.hasRole(name),
    displayValue: (name: string, fallback: unknown = '') => _.get(locals, name, fallback),
  };
}
