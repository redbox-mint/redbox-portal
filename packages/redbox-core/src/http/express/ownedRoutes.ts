import { emailTemplateRoutes } from './emailTemplates';
import { savedGridRoutes } from './savedGrids';
import { hostProbes } from './hostProbes';
import { createHash } from 'node:crypto';
import { canonicalHttpRoutePath, type OwnedHttpRoute } from '../../extensions/resolution';
import { ownedHttpDeclarations } from './apiManifest';
import { authenticationRoutes } from './login';
import { csrfTokenRoute } from './csrf';
import { appConfigFormReadRoute } from './configuration';
import { pageRoutes, pageRootRoute } from './pages';
import { formVocabularyRoutes } from './formVocabulary';
import { configuredActionRoutes } from './configuredActions';
import { resumableUploadRoutes } from './resumableUploads';
import { progressOperationRoutes, progressSocketGrantRoute } from './progressOperations';
import { brandingDeliveryRoutes, fontDeliveryRoute, dynamicAssetRoutes } from './pageAssets';

import { datastreamReadRoutes } from './datastreamReads';
import { datastreamWriteRoutes } from './datastreamWrites';

export interface DeclaredHttpOwner {
  readonly reserved?: boolean;
  readonly method: string;
  readonly path: string;
  readonly controller?: string;
  readonly action?: string;
  readonly policy?: import('../../api-routes/types').ApiRouteDefinition['policy'];
}
export interface HttpOwnerDeclaration {
  readonly route: DeclaredHttpOwner;
  readonly csrf: 'none' | 'apiProtect' | 'protect';
  readonly actorRequired: boolean;
  readonly headFallsThrough?: boolean;
  readonly implicitHead?: false;
  readonly rawTarget?: boolean;
  /** A prepared raw integration owns dispatch outside the native router. */
  readonly selected?: boolean;
  /** Raw protocol owners enforce their canonical Origin before protocol dispatch. */
  readonly canonicalOrigin?: string;
}
type OwnershipConfiguration = {
  readonly server: { readonly rootContext: string };
  readonly companion: { readonly enabled: boolean; readonly route: string };
};

/** Concrete declarations used by both extension reservation and the native
 * pre-static boundary. Protocol implementations may remain unselected. */
export function portalHttpOwnerDeclarations(
  config: OwnershipConfiguration,
  protocols: readonly HttpOwnerDeclaration[] = []
): readonly HttpOwnerDeclaration[] {
  const owner = (
    route: DeclaredHttpOwner,
    csrf: HttpOwnerDeclaration['csrf'] = 'none',
    actorRequired = false
  ): HttpOwnerDeclaration => ({ route, csrf, actorRequired });
  return [
    ...ownedHttpDeclarations.map(route => ({
      ...owner(
        route,
        datastreamWriteRoutes.some(item => item === route) ? 'apiProtect' : 'none',
        [...datastreamReadRoutes, ...datastreamWriteRoutes].some(item => item === route)
      ),
      // These GET handlers explicitly continue to the following TUS ALL owner
      // on HEAD, after their policy chain. Keep both boundaries in the table.
      headFallsThrough: 'headBehavior' in route && route.headBehavior === 'fallthrough',
    })),
    ...savedGridRoutes.map(route => owner(route, 'none', true)),
    ...emailTemplateRoutes.map(route => owner(route, route.method === 'get' ? 'none' : 'protect', true)),
    ...authenticationRoutes.map(route => owner(route)),
    owner(csrfTokenRoute),
    owner(appConfigFormReadRoute),
    owner(pageRootRoute),
    ...pageRoutes.map(route => owner(route)),
    ...formVocabularyRoutes.map(route => owner(route)),
    ...configuredActionRoutes.map(route => owner(route)),
    ...resumableUploadRoutes.map(route => owner(route, 'apiProtect', true)),
    ...progressOperationRoutes.map(route => owner(route, route.method === 'get' ? 'none' : 'apiProtect', true)),
    owner(progressSocketGrantRoute, 'apiProtect', true),
    ...brandingDeliveryRoutes.map(route => owner(route)),
    owner(fontDeliveryRoute),
    ...dynamicAssetRoutes.map(route => owner(route)),
    ...protocols,
    ...(config.companion.enabled
      ? [config.companion.route, config.companion.route + '/*companionPath'].map(path => owner({ method: 'all', path }))
      : []),
    ...(config.server.rootContext
      ? []
      : Object.values(hostProbes).map(path => ({ ...owner({ method: 'get', path, reserved: true }), implicitHead: false as const }))),
  ];
}

/** Offline identities of concrete portal routes, including implicit HEAD handling.
 * Static delivery and the final page fallback intentionally leave room for new routes.
 */
export function portalOwnedHttpRoutes(config: OwnershipConfiguration): readonly OwnedHttpRoute[] {
  const declarations = portalHttpOwnerDeclarations(config).map(owner => owner.route);
  const routes = new Map<string, OwnedHttpRoute>();
  const separateHeads = new Set<string>();
  for (const route of declarations) {
    // The API reference retains these legacy spellings; use the paths mounted by the host.
    // API1 extensions already use the optional Companion reservation's identity
    // and path. Preserve that offline contract while native ownership uses the
    // supported exact-mount plus required-descendant spelling above.
    const path =
      route.path === config.companion.route + '/*companionPath'
        ? config.companion.route + '/{*companionPath}'
        : route.path.replace(':key*', '*key').replace('datastream*', 'datastream{*tail}');
    const pattern = canonicalHttpRoutePath(path);
    // An explicit HEAD or all-method handler owns HEAD independently of GET.
    // This also covers GET attachment reads that fall through to resumable uploads.
    if (route.method === 'head' || route.method === 'all') separateHeads.add('get ' + pattern);
    const methods =
      route.method === 'all'
        ? ['get', 'head', 'post', 'put', 'patch', 'delete', 'options']
        : route.method === 'get'
          ? ['get', 'head']
          : [route.method];
    for (const method of methods) {
      const key = method + ' ' + pattern;
      routes.set(key, {
        name: `core-http-${method}-${createHash('sha256').update(pattern).digest('hex').slice(0, 16)}`,
        method,
        path,
        ...(route.reserved ? { reserved: true as const } : {}),
      });
    }
  }
  for (const key of separateHeads) {
    const get = routes.get(key);
    if (get) routes.set(key, { ...get, separateHead: true });
  }
  return [...routes.values()];
}
