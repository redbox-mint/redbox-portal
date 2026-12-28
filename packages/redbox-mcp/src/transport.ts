import type { IncomingMessage, ServerResponse } from 'node:http';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { reportingSchemaInput } from '@researchdatabox/redbox-core/dist/reporting/query';
import type { ReportingApi } from '@researchdatabox/redbox-core/dist/reporting/types';
import { McpAuthenticator, McpAuthError } from './authenticator';
import { metadataUrl, protectedResourceMetadata, type McpConfig } from './settings';
import { createReportingMcpServer } from './server';

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function body(req: IncomingMessage & { body?: unknown }, maximum: number): Promise<unknown> {
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > maximum) throw new Error('LIMIT');
    return req.body;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  // Preserve the request/socket when a limit aborts iteration so the caller can send its 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maximum) throw new Error('LIMIT');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
interface RequestSession {
  connect(): Promise<void>;
  dispatch(req: IncomingMessage, res: ServerResponse, parsed: unknown): Promise<void>;
  close(): Promise<void>;
}

function requestSession(...args: Parameters<typeof createReportingMcpServer>): RequestSession {
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createReportingMcpServer(...args);
  return {
    async connect() { await server.connect(transport); },
    async dispatch(req, res, parsed) { await transport.handleRequest(req, res, parsed); },
    async close() { await server.close(); },
  };
}

/** One authenticated principal and MCP server per HTTP request; no identity-bearing session cache. */
export function reportingMcpHttpHandler(
  config: McpConfig,
  reporting: ReportingApi,
  auth: Pick<McpAuthenticator, 'authenticate'>,
  audit: (event: Record<string, unknown>) => void = () => {},
  createSession: typeof requestSession = requestSession
) {
  const resource = new URL(config.resourceUrl);
  const metadataPath = new URL(metadataUrl(config)).pathname;
  const allowedOrigins = new Set([resource.origin, ...config.allowedOrigins]);
  // SDK v2 also sends body-derived method/name headers during protocol negotiation.
  // This stateless POST endpoint does not support session deletion or SSE resumption.
  const requestHeaders = ['accept', 'authorization', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name'];
  return async (
    req: IncomingMessage & { body?: unknown },
    res: ServerResponse,
    lifetime?: { track(cleanup: Promise<void>): void }
  ): Promise<void> => {
    if (res.destroyed || res.closed || res.writableEnded || req.aborted) return;
    const path = new URL(req.url ?? '/', config.resourceUrl).pathname;
    const isResource = path === resource.pathname;
    const isMetadata = path === metadataPath;
    if (isResource || isMetadata) {
      const vary = res.getHeader('Vary');
      res.setHeader('Vary', vary ? `${Array.isArray(vary) ? vary.join(', ') : vary}, Origin` : 'Origin');
    }
    if (
      req.headers.host !== resource.host ||
      (req.headers.origin !== undefined && !allowedOrigins.has(req.headers.origin))
    ) {
      json(res, 403, { error: 'invalid_origin' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && (isResource || isMetadata)) {
      if (req.method === 'OPTIONS') {
        const method = isResource ? 'POST' : 'GET';
        const headers = isResource ? requestHeaders : ['accept', 'mcp-protocol-version'];
        const requestedHeaders = req.headers['access-control-request-headers'];
        if (
          req.headers['access-control-request-method'] !== method ||
          (requestedHeaders !== undefined &&
            (typeof requestedHeaders !== 'string' ||
              requestedHeaders.split(',').some(header => !headers.includes(header.trim().toLowerCase()))))
        ) {
          json(res, 403, { error: 'invalid_preflight' });
          return;
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', method);
        res.setHeader('Access-Control-Allow-Headers', headers.join(', '));
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      // Set these before authentication/body/SDK handling so error responses are readable too.
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    }
    if (isMetadata && req.method === 'GET') {
      json(res, 200, protectedResourceMetadata(config));
      return;
    }
    if (path !== resource.pathname) {
      json(res, 404, { error: 'not_found' });
      return;
    }
    const started = Date.now();
    let ended = false;
    let session: RequestSession | undefined;
    // Retain cleanup before the response can finish or disconnect. The host
    // separately tracks the action, which may outlive a disconnected session.
    const cleanup = lifetime?.track ? Promise.withResolvers<void>() : undefined;
    if (cleanup) lifetime?.track(cleanup.promise);
    const release = () => {
      if (ended) return;
      ended = true;
      const current = session;
      session = undefined;
      if (!current) return cleanup?.resolve();
      void Promise.resolve().then(() => current.close()).catch(() => {
        // Never let a failed close or an unavailable audit sink escape the response event.
        try { audit({ event: 'mcp-request', success: false, code: 'close_failed' }); } catch { /* terminal */ }
      }).finally(() => cleanup?.resolve());
    };
    const disconnected = () => ended || res.destroyed || res.closed || res.writableEnded || req.aborted;
    const flushing = () => res.writableEnded && !res.writableFinished && !res.destroyed && !res.closed && !ended;
    // Dispatch may return before response bytes flush. Finish or disconnect owns successful cleanup.
    res.once('close', release);
    res.once('finish', release);
    res.once('error', () => {
      release();
      if (!res.destroyed) res.destroy();
    });
    try {
      const principal = await auth.authenticate(req.headers.authorization);
      if (disconnected()) return;
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        json(res, 405, { error: 'method_not_allowed' });
        return;
      }
      let parsed: unknown;
      try {
        parsed = await body(req, config.maxRequestBytes);
      } catch (error) {
        if (disconnected()) return;
        audit({
          event: 'mcp-request',
          userId: principal.user.id,
          brandId: principal.brand.id,
          success: false,
          code: 'invalid_request',
          durationMs: Date.now() - started,
        });
        json(res, error instanceof Error && error.message === 'LIMIT' ? 413 : 400, { error: 'invalid_request' });
        return;
      }
      if (disconnected()) return;
      let dispatched = false;
      session = createSession(
        {
          execute: (...args) => {
            dispatched = true;
            return reporting.execute(...args);
          },
          getReportingSchema: (...args) => {
            dispatched = true;
            return reporting.getReportingSchema(...args);
          },
        },
        async () => principal
      );
      // SDK input validation can reject a call before ReportingService runs. Audit those failures too.
      res.once('finish', () => {
        if (dispatched || !parsed || typeof parsed !== 'object' || Reflect.get(parsed, 'method') !== 'tools/call')
          return;
        const params = Reflect.get(parsed, 'params');
        const name = params && typeof params === 'object' ? Reflect.get(params, 'name') : undefined;
        const operations: Record<string, string> = {
          get_reporting_schema: 'schema',
          count_records: 'count',
          group_records: 'group',
          time_series: 'time_series',
          search_records: 'search',
          list_records: 'records',
          get_record: 'get_record',
        };
        const tool = typeof name === 'string' && Object.hasOwn(operations, name) ? name : undefined;
        const args = params && typeof params === 'object' ? Reflect.get(params, 'arguments') : undefined;
        const schema = reportingSchemaInput.safeParse({
          recordType: args && typeof args === 'object' ? Reflect.get(args, 'recordType') : undefined,
        });
        audit({
          event: 'reporting',
          channel: 'mcp',
          userId: principal.user.id,
          brandId: principal.brand.id,
          tool,
          recordType: schema.success ? schema.data.recordType : undefined,
          fields: [],
          operation: tool ? operations[tool] : 'invalid',
          durationMs: Date.now() - started,
          resultCount: 0,
          success: false,
          code: 'INVALID_QUERY',
        });
      });
      await session.connect();
      if (disconnected()) {
        if (!flushing()) release();
        return;
      }
      await session.dispatch(req, res, parsed);
    } catch (error) {
      // A pending end still owns its bytes. A partial failed stream cannot be rewritten as JSON.
      if (flushing()) return;
      const gone = disconnected();
      release();
      if (gone) return;
      if (res.headersSent) {
        res.destroy();
      } else if (error instanceof McpAuthError) {
        res.setHeader(
          'WWW-Authenticate',
          `Bearer resource_metadata="${metadataUrl(config)}", scope="${config.scope}", error="${error.code}"`
        );
        json(res, error.code === 'insufficient_scope' ? 403 : 401, { error: error.code });
      } else json(res, 503, { error: 'unavailable' });
      audit({
        event: 'mcp-auth',
        success: false,
        code: error instanceof McpAuthError ? error.code : 'unavailable',
        durationMs: Date.now() - started,
      });
    }
  };
}
