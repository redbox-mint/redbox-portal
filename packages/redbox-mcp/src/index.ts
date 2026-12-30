import { ReportingError, type CreateMcpAdapter } from '@researchdatabox/redbox-core';
import { resolveMcpConfig } from './config.js';
import { setupStatus } from './setup.js';
import { reportingMcpHandler } from './http.js';
import { McpAuthenticator } from './auth.js';

export { createReportingMcpServer } from './server.js';
export { reportingMcpHttpHandler } from './http.js';
export { McpAuthenticator, McpAuthError } from './auth.js';
export { mcp, mcpSetup, mcpConfigSchema, protectedResourceMetadata } from './config.js';
export type { McpConfig } from './config.js';
export type { McpIdentityResolver } from './auth.js';

const json = (status: number, data: unknown) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

/** One cache per portal. Only the transport configuration and remote key set survive a request. */
export const createMcpAdapter: CreateMcpAdapter = input => {
  const handlers = new Map<string, { configuration: string; handle: ReturnType<typeof reportingMcpHandler> }>();
  return {
    async handle(brand, request) {
      const settings = input.settings(brand);
      if (!settings) {
        handlers.delete(brand);
        return json(404, { error: 'NOT_FOUND' });
      }
      const parsed = resolveMcpConfig(settings.mcp, brand, true);
      if (!parsed.success || !input.reportingEnabled) return json(503, { error: 'MCP_UNAVAILABLE' });
      const configuration = JSON.stringify(parsed.data);
      let cached = handlers.get(brand);
      if (cached?.configuration !== configuration) {
        const auth = new McpAuthenticator(parsed.data, input.resolveUsername.bind(input));
        cached = {
          configuration,
          handle: reportingMcpHandler(parsed.data, input.reporting, auth, input.audit.bind(input)),
        };
        handlers.set(brand, cached);
      }
      return cached.handle(request);
    },
    async status(brand, userId, loginUrl) {
      try {
        return json(200, { data: await setupStatus(input, brand, userId, loginUrl) });
      } catch (error) {
        const code = error instanceof ReportingError ? error.code : 'UNAVAILABLE';
        return json(
          code === 'NOT_FOUND' ? 404 : code === 'AUTHENTICATION_REQUIRED' ? 401 : code === 'FORBIDDEN' ? 403 : 503,
          { error: code }
        );
      }
    },
  };
};
