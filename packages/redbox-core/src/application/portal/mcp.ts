import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Services } from '../../identity/Users.js';
import { firstValueFrom } from 'rxjs';
import { requestContext } from '../../http/context.js';
import { defineController } from '../../http/controllers.js';
import type { ApiRouteSource } from '../../http/fastify/routes.js';
import type { PortalApplicationContext } from './application.js';
import type { CreateMcpAdapter, McpAdapter } from './mcpAdapter.js';
import { portalReporting, resolveReportingPrincipal, resolveReportingUsername } from './reporting.js';

function settings(portal: PortalApplicationContext, brand: string) {
  if (!portal.config.mcp.enabled || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(brand)) return;
  const ref = portal.data.reference;
  if (ref.branding.get().getBrand(brand)?.name !== brand) return;
  const { mcp, mcpSetup } = ref.appConfigs.get().getAppConfigurationForBrand(brand);
  if (mcp?.enabled === true && mcp.brand === brand) return { mcp, mcpSetup };
  return undefined;
}

export function portalMcpEnabled(portal: PortalApplicationContext, brand: string): boolean {
  return !!settings(portal, brand);
}

// Load after core initialization to keep the optional package out of the core build graph.
async function loadAdapter(portal: PortalApplicationContext): Promise<McpAdapter> {
  const name = '@researchdatabox/redbox-mcp';
  const { createMcpAdapter }: { createMcpAdapter: CreateMcpAdapter } = await import(name);
  return createMcpAdapter({
    settings: brand => settings(portal, brand),
    reporting: portalReporting(portal),
    reportingEnabled: portal.config.reporting.enabled,
    resolveUsername: (username, brand) => resolveReportingUsername(portal, username, brand),
    resolvePrincipal: (brand, id) => resolveReportingPrincipal(portal, brand, id),
    linkedAccounts: async id => {
      const users: Pick<Services.Users, 'getLinkedAccounts'> = portal.data.users.get();
      return (await firstValueFrom(users.getLinkedAccounts(id))).linkedAccounts;
    },
    recordTypes: Object.fromEntries(
      Object.entries(portal.config.recordtype)
        .filter(([, type]) => type.reporting?.enabled === true)
        .map(([key, type]) => [key, type.labels?.namePlural || type.labels?.name || key])
    ),
    audit: event => portal.log.info(event),
  });
}

export class McpController {
  private adapter?: Promise<McpAdapter>;
  constructor(private readonly portal: PortalApplicationContext) {}

  private async respond(brand: string, reply: FastifyReply, action: (adapter: McpAdapter) => Promise<Response>) {
    reply.header('Cache-Control', 'no-store');
    if (!portalMcpEnabled(this.portal, brand)) return reply.code(404).send();
    try {
      const response = await action(await (this.adapter ??= loadAdapter(this.portal)));
      const body = response.body ? Buffer.from(await response.arrayBuffer()) : undefined;
      response.headers.forEach((value, name) => reply.header(name, value));
      return reply.code(response.status).send(body);
    } catch {
      return reply.code(503).send({ error: 'MCP_UNAVAILABLE' });
    }
  }

  async handle(request: FastifyRequest, reply: FastifyReply) {
    const { branding } = request.params as { branding: string };
    return this.respond(branding, reply, adapter =>
      adapter.handle(branding, {
        method: request.method,
        url: request.url.slice(this.portal.config.server.rootContext.length),
        headers: request.headers,
        body: request.body,
      })
    );
  }

  async status(request: FastifyRequest, reply: FastifyReply) {
    const { brand, actor, portal } = requestContext(request);
    if (!actor || !request.session?.get('passport')?.user || request.headers.authorization !== undefined)
      return reply.code(401).send();
    const name = brand.name!;
    const login = `${this.portal.config.server.rootContext}/${name}/${portal}/user/login`;
    return this.respond(name, reply, adapter => adapter.status(name, actor.id, login));
  }
}

export const mcpController = defineController({
  name: 'McpController',
  actions: ['handle', 'status'],
  create: (portal: PortalApplicationContext) => new McpController(portal),
});

export const mcpRoutes: readonly ApiRouteSource[] = [
  ...['/:branding/mcp', '/.well-known/oauth-protected-resource/:branding/mcp'].map(path => ({
    method: 'all' as const,
    path,
    controller: mcpController.name,
    action: 'handle',
    csrf: false,
  })),
  { method: 'get', path: '/:branding/:portal/admin/mcp/status', controller: mcpController.name, action: 'status' },
];
