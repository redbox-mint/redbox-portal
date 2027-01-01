import type { IncomingHttpHeaders } from 'node:http';
import type { ReportingApi, ReportingPrincipal } from '../../reporting/types.js';

/** Runtime boundary for the optional ESM reporting transport. No Fastify instance or persistence owner crosses it. */
export interface McpAdapterInput {
  settings(brand: string): { mcp: unknown; mcpSetup?: unknown } | undefined;
  reporting: ReportingApi;
  reportingEnabled: boolean;
  resolveUsername(username: string, brand: string): Promise<ReportingPrincipal>;
  resolvePrincipal(brand: string, id: string): Promise<ReportingPrincipal>;
  linkedAccounts(id: string): Promise<readonly { type: string; username: string }[]>;
  recordTypes: Readonly<Record<string, string>>;
  audit(event: Record<string, unknown>): void;
}

export interface McpAdapter {
  handle(
    brand: string,
    request: {
      method: string;
      url: string;
      headers: IncomingHttpHeaders;
      body?: unknown;
    }
  ): Promise<Response>;
  status(brand: string, userId: string, loginUrl: string): Promise<Response>;
}
export type CreateMcpAdapter = (input: McpAdapterInput) => McpAdapter;
