import path from 'node:path';
import { RouteContract } from './catalogue';
import { repositoryRoot } from './source';

interface Declaration {
  method: string;
  path: string;
  controller?: string;
  action?: string;
  policy?: string | string[];
}

interface Identity {
  method: string;
  path: string;
  reserved?: boolean;
}

export function routeContracts(owned: Identity[], manifest: Declaration[], resolve?: (route: Declaration) => string[]): RouteContract[] {
  if (!owned.length || !manifest.length) throw new Error('Empty Express route inventory');
  const actions = new Map<string, Declaration>();
  for (const route of manifest) {
    const mounted = route.path.replace(':key*', '*key').replace('datastream*', 'datastream{*tail}');
    actions.set(route.method + ' ' + mounted, route);
  }
  return owned.map(route => {
    const declaration = actions.get(route.method + ' ' + route.path);
    const policy = declaration?.policy;
    return {
      method: route.method.toUpperCase(),
      path: route.path,
      action: declaration?.action
        ? [declaration.controller, declaration.action].filter(Boolean).join('.')
        : route.reserved ? 'Host probe' : 'Host route',
      authorization: declaration?.controller && declaration.action && resolve
        ? resolve(declaration)
        : policy === undefined ? [] : [policy].flat(),
    };
  });
}

// Load the same offline inventories used for collision checks and REST coverage.
// Keep product modules out of the documentation compiler's rootDir.
export function expressRoutes(): RouteContract[] {
  const directory = path.join(repositoryRoot, 'packages/redbox-core/src/http/express');
  const { portalOwnedHttpRoutes } = require(path.join(directory, 'ownedRoutes.ts'));
  const { ownedHttpDeclarations } = require(path.join(directory, 'apiManifest.ts'));
  const { resolveEffectivePolicies } = require(path.join(directory, 'policies.ts'));
  const { policies } = require(path.join(directory, '../../config/policies.config.ts'));
  return routeContracts(
    portalOwnedHttpRoutes({ server: { rootContext: '' }, companion: { enabled: false, route: '' } }),
    ownedHttpDeclarations,
    route => resolveEffectivePolicies(route, policies).map((name: string | false) => name === false ? 'deny' : name)
  );
}
