import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ReportingApi, ReportingPrincipal } from '../../reporting/types';
import type { ControllerRegistration } from '../../http/contracts';
import type { BoundControllerFactory } from '../../http/controllers';

export interface McpVisibility {
  readonly signal: AbortSignal;
  readonly enabled: boolean;
  brand(name: string): { readonly id: string; readonly name: string; readonly mcp: unknown; readonly mcpSetup?: unknown } | undefined;
}

export interface McpNativeHost extends McpVisibility {
  readonly reportingEnabled: boolean;
  readonly reporting: ReportingApi;
  readonly labels: Readonly<Record<string, string>>;
  resolvePrincipal(brand: string, userId: string): Promise<ReportingPrincipal>;
  oidcIds(username: string): Promise<readonly string[]>;
  linkedAccounts(id: string): Promise<readonly { type: string; username: string }[]>;
  audit(event: Record<string, unknown>): void;
}

export interface McpBrowserSession {
  readonly userId: string;
  readonly brandId: string;
  readonly loginUrl: string;
}

export interface McpControllerInput extends McpNativeHost {
  /** Verified original browser session after the host's exact route and tenant checks. */
  session(request: FastifyRequest): McpBrowserSession | undefined;
  renderSetup(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  /** Consume the host's one-shot grant for this exact pair of request and reply views. */
  dispatchResource(request: FastifyRequest, reply: FastifyReply): Promise<void>;
}

/** Held exclusively by the host. Register cleanup synchronously with the accepted request. */
export type McpResourceHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  branding: string,
  track: (cleanup: Promise<void>) => void
) => Promise<void>;

export interface McpNativeExports {
  showMcp(host: McpVisibility, name: string): boolean;
  bindMcpController(factory: ControllerRegistration, input: McpControllerInput): BoundControllerFactory;
  createMcpResource(host: McpNativeHost): McpResourceHandler;
}
