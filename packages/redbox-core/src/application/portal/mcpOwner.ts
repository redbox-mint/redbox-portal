import type { Request, RequestHandler, Response } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { parse, type Token } from 'path-to-regexp';
import type { ExtensionRoute, ResolvedExtensions } from '../../extensions';
import type { ReportingApi, ReportingPrincipal } from '../../reporting/types';

export const mcpProvider = '@researchdatabox/redbox-mcp';
const handlers = ['mcpSetup', 'mcpStatus', 'mcpResource'] as const;
type Name = typeof handlers[number];
export const setupAccess = ['nocache', 'brandingandportal', 'browseractor', 'checkauth'] as const;
const admin = '/:branding/:portal/admin/mcp';
const routes: ExtensionRoute[] = [
  { name: 'mcpSetup', method: 'get', path: admin, handler: 'mcpSetup', access: setupAccess },
  { name: 'mcpStatus', method: 'get', path: admin + '/status', handler: 'mcpStatus', access: setupAccess },
];
for (const method of ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'] as const)
  routes.push({ name: 'mcpResource_' + method, method, path: '/:branding/mcp', handler: 'mcpResource', access: 'public' });
for (const method of ['get', 'options'] as const)
  routes.push({ name: 'mcpMetadata_' + method, method, path: '/.well-known/oauth-protected-resource/:branding/mcp',
    handler: 'mcpResource', access: 'public' });

export interface McpHost {
  readonly signal: AbortSignal;
  readonly enabled: boolean;
  readonly reportingEnabled: boolean;
  readonly reporting: ReportingApi;
  readonly labels: Readonly<Record<string, string>>;
  brand(name: string): { id: string; name: string; mcp: unknown; mcpSetup?: unknown } | undefined;
  resolvePrincipal(brand: string, userId: string): Promise<ReportingPrincipal>;
  oidcIds(username: string): Promise<readonly string[]>;
  linkedAccounts(id: string): Promise<readonly { type: string; username: string }[]>;
  session(req: Request): { userId: string; brandId: string; loginUrl: string } | undefined;
  signIn(req: Request, res: Response): Promise<void>;
  renderSetup(req: Request, res: Response): Promise<void>;
  audit(event: Record<string, unknown>): void;
}
export interface McpPlan {
  enabled: boolean;
  show(host: McpHost, name: string): boolean;
  create(host: McpHost): Record<Name, RequestHandler>;
}

function requireOwner(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid or conflicting MCP extension ownership.');
}

// A foreign route may use different parameter names, static tenant segments,
// optional groups or a wildcard. Compare possible segment shapes as well as names.
function shapes(tokens: Token[]): string[] {
  let alternatives = [''];
  for (const token of tokens) {
    const parts = token.type === 'group' ? ['', ...shapes(token.tokens)] :
      [token.type === 'text' ? token.value.toLowerCase() : token.type === 'wildcard' ? '*' : ':'];
    alternatives = alternatives.flatMap(prefix => parts.map(part => prefix + part));
    requireOwner(alternatives.length <= 256);
  }
  return alternatives;
}
function overlaps(path: string) {
  return shapes(parse(path).tokens).some(shape => {
    const parts = shape.replace(/\/+$/, '').split('/');
    return routes.some(route => {
      const target = route.path.split('/');
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (part.includes('*')) return true;
        if (i >= target.length) return false;
        if (!part.includes(':') && !target[i]!.startsWith(':') && part !== target[i]) return false;
      }
      return parts.length === target.length;
    });
  });
}

export function parseMcpEnabled(flag: unknown): boolean {
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('RBPORTAL_MCP_ENABLED must be true or false.');
  return flag === 'true';
}

export function selectMcp(resolved: ResolvedExtensions, entries: ReadonlyMap<string, Record<string, unknown>>,
  flag: unknown): McpPlan | undefined {
  const enabled = parseMcpEnabled(flag);
  const owners = resolved.providers.filter(p => p.name === mcpProvider);
  const reserved = (name: string) => handlers.some(h => h === name);
  for (const p of resolved.providers) {
    if (p.name === mcpProvider) continue;
    for (const h of p.declaration.handlers ?? []) requireOwner(!reserved(h.name));
    for (const r of p.declaration.routes ?? []) {
      requireOwner(!reserved(r.handler) && !routes.some(t => t.name === r.name));
      if (owners.length) requireOwner(!overlaps(r.path));
    }
    for (const m of p.declaration.middleware ?? []) requireOwner(!reserved(m.handler));
  }
  for (const h of resolved.handlers) requireOwner(!reserved(h.declaration.name) || h.provider === mcpProvider);
  for (const r of resolved.routes) requireOwner(!reserved(r.declaration.handler) || r.provider === mcpProvider);
  for (const m of resolved.middleware) requireOwner(!reserved(m.declaration.handler));
  if (!owners.length) {
    requireOwner(!entries.has(mcpProvider) && !resolved.handlers.some(h => h.provider === mcpProvider) &&
      !resolved.routes.some(r => r.provider === mcpProvider));
    return;
  }
  const declaration = owners[0]!.declaration;
  const show = entries.get(mcpProvider)?.showMcp;
  requireOwner(owners.length === 1 && typeof show === 'function' && declaration.apiVersion === 1 &&
    Object.keys(declaration).every(k => ['apiVersion', 'routes', 'handlers'].includes(k)) &&
    declaration.handlers?.length === 3 && declaration.routes?.length === routes.length);
  const bound = resolved.handlers.filter(h => h.provider === mcpProvider);
  const selected = resolved.routes.filter(r => r.provider === mcpProvider);
  requireOwner(bound.length === handlers.length && selected.length === routes.length);
  for (const name of handlers) {
    const h = bound.find(item => item.declaration.name === name)?.declaration;
    requireOwner(h && declaration.handlers.includes(h) && typeof h.create === 'function' &&
      Object.keys(h).every(k => k === 'name' || k === 'create'));
  }
  for (const route of routes) {
    const found = selected.find(item => item.declaration.name === route.name)?.declaration;
    requireOwner(found && declaration.routes.includes(found) && isDeepStrictEqual(found, route));
  }
  return {
    enabled,
    show: show as McpPlan['show'],
    create(host) {
      const result = {} as Record<Name, RequestHandler>;
      for (const name of handlers) {
        const factory = bound.find(item => item.declaration.name === name)!.declaration;
        const create = factory.create as (input: McpHost) => RequestHandler;
        result[name] = create(host);
        requireOwner(typeof result[name] === 'function');
      }
      return result;
    },
  };
}
