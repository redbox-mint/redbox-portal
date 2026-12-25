import { isEqual } from 'lodash';
import type { ApiRouteDefinition } from '@researchdatabox/redbox-core';
import type { Runtime } from './convert';
import { Blocked } from './bootstrap';
import { Config, lookup, object } from './static-config';
import type { Provider } from './code';

// Sails resolves policy identities independently of the shim filename's case.
export function policyLookup(core: Runtime) {
  const names = new Set(Object.keys(core.Policies).map(name => name.toLowerCase()));
  return (name: unknown) => typeof name === 'string' && names.has(name.toLowerCase());
}

// The config shim still needs the actual route table. The API shim provides
// the parallel contract used by request validation and documentation.
export function routeContracts(core: Runtime, config: Config, providers: Provider[]) {
  const routes: ApiRouteDefinition[] = [];
  if (!object(config.routes)) return routes;
  const hasPolicy = policyLookup(core);
  const paths = new Set(Object.keys(core.Config.routes).map(key => key.toLowerCase().replace(/^\w+ /, '')));
  for (const [pattern, target] of Object.entries(config.routes)) {
    const match = /^(get|post|put|patch|delete) (\/(?::branding\/:portal\/)?[a-zA-Z0-9_./-]+)$/i.exec(pattern);
    if (!match || paths.has(match[2].toLowerCase()) || /\/\.|\/\//.test(match[2]))
      throw new Blocked('UNRESOLVED_ROUTE');
    const [, verb, path] = match;
    paths.add(path.toLowerCase());
    const api = core.isApiRoutePath(path);
    // brandingAndPortal reads these two route parameters into a fresh session.
    // checkBrandingValid also expects the brand in the first URL segment.
    const branded = path.startsWith('/:branding/:portal/');
    if (api !== branded || (api && !path.startsWith('/:branding/:portal/api/')))
      throw new Blocked('ROUTE_BRANDING_REVIEW');
    const action =
      typeof target === 'string' ? target.split('.') : object(target) ? [target.controller, target.action] : [];
    const [owner, method] = action;
    if (
      action.length !== 2 ||
      typeof owner !== 'string' ||
      typeof method !== 'string' ||
      !providers.some(
        p =>
          p.kind === (api ? 'WebserviceControllers' : 'Controllers') &&
          owner === (api ? 'webservice/' : '') + p.name &&
          p.name.endsWith('Controller') &&
          p.methods.includes(method)
      )
    )
      throw new Blocked('UNRESOLVED_ROUTE');
    if (
      (object(target) &&
        Object.keys(target).some(key => !['controller', 'action', 'skipAssets', 'csrf'].includes(key))) ||
      (path.includes('.') && (!object(target) || target.skipAssets !== false)) ||
      (object(target) &&
        ((target.csrf !== undefined && target.csrf !== true) ||
          (target.skipAssets !== undefined && target.skipAssets !== false)))
    )
      throw new Blocked('ROUTE_OPTIONS_REVIEW');
    const policy = lookup(config, ['policies', owner, method]);
    const chain = Array.isArray(policy) ? policy : [policy];
    if (!chain.length || chain.some(name => !hasPolicy(name))) throw new Blocked('UNRESOLVED_ROUTE_POLICY');
    if (!api) continue;
    if (!object(target) || verb !== verb.toLowerCase()) throw new Blocked('API_ROUTE_REVIEW');
    const route = { method: verb, path, ...target } as unknown as ApiRouteDefinition;
    const { mergeContractApiPolicies } = require('@researchdatabox/redbox-core/dist/config/policies.config');
    const merged = mergeContractApiPolicies({}, [route]);
    if (!isEqual(merged[owner][method], policy)) throw new Blocked('CONTRACT_POLICY_REVIEW');
    routes.push(route);
  }
  if (routes.length) {
    core.ensureUniqueApiRoutes([...core.registerCoreApiRoutes(), ...routes], 'migrated routes');
    core.validateApiRouteConsistency(routes, config.routes);
  }
  return routes;
}
