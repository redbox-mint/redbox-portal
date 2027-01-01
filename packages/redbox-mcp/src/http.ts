import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { reportingSchemaInput, type McpAdapter, type ReportingApi } from '@researchdatabox/redbox-core';
import { McpAuthenticator, McpAuthError } from './auth.js';
import { metadataUrl, protectedResourceMetadata, type McpConfig } from './config.js';
import { createReportingMcpServer } from './server.js';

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
/** One authenticated principal and MCP server per HTTP request; no identity-bearing session cache. */
export function reportingMcpHandler(
  config: McpConfig,
  reporting: ReportingApi,
  auth: McpAuthenticator,
  audit: (event: Record<string, unknown>) => void = () => {}
) {
  const resource = new URL(config.resourceUrl);
  const metadataPath = new URL(metadataUrl(config)).pathname;
  const allowedOrigins = new Set([resource.origin, ...config.allowedOrigins]);
  // SDK v2 also sends body-derived method/name headers during protocol negotiation.
  // This stateless POST endpoint does not support session deletion or SSE resumption.
  const protocolHeaders = ['accept', 'authorization', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name'];
  return async (req: Parameters<McpAdapter['handle']>[1], readBody?: () => Promise<unknown>): Promise<Response> => {
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    const json = (status: number, value: unknown) => Response.json(value, { status, headers });
    const path = new URL(req.url ?? '/', config.resourceUrl).pathname;
    const isResource = path === resource.pathname;
    const isMetadata = path === metadataPath;
    if (isResource || isMetadata) headers.set('Vary', 'Origin');
    if (
      req.headers.host !== resource.host ||
      (req.headers.origin !== undefined && !allowedOrigins.has(req.headers.origin))
    ) {
      return json(403, { error: 'invalid_origin' });
    }
    const origin = req.headers.origin;
    if (origin && (isResource || isMetadata)) {
      if (req.method === 'OPTIONS') {
        const method = isResource ? 'POST' : 'GET';
        const allowedHeaders = isResource ? protocolHeaders : ['accept', 'mcp-protocol-version'];
        const requestedHeaders = req.headers['access-control-request-headers'];
        if (
          req.headers['access-control-request-method'] !== method ||
          (requestedHeaders !== undefined &&
            (typeof requestedHeaders !== 'string' ||
              requestedHeaders.split(',').some(header => !allowedHeaders.includes(header.trim().toLowerCase()))))
        ) {
          return json(403, { error: 'invalid_preflight' });
        }
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Methods', method);
        headers.set('Access-Control-Allow-Headers', allowedHeaders.join(', '));
        return new Response(null, { status: 204, headers });
      }
      // Set these before authentication/body/SDK handling so error responses are readable too.
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    }
    if (isMetadata && req.method === 'GET') {
      return json(200, protectedResourceMetadata(config));
    }
    if (path !== resource.pathname) {
      return json(404, { error: 'not_found' });
    }
    const started = Date.now();
    try {
      const principal = await auth.authenticate(req.headers.authorization);
      if (req.method !== 'POST') {
        headers.set('Allow', 'POST');
        return json(405, { error: 'method_not_allowed' });
      }
      let parsed: unknown;
      try {
        if (readBody) parsed = await readBody();
        else {
          if (req.body === undefined) throw new Error('BODY');
          if (Buffer.byteLength(JSON.stringify(req.body)) > config.maxRequestBytes) throw new Error('LIMIT');
          parsed = req.body;
        }
      } catch (error) {
        audit({
          event: 'mcp-request',
          userId: principal.user.id,
          brandId: principal.brand.id,
          success: false,
          code: 'invalid_request',
          durationMs: Date.now() - started,
        });
        return json(error instanceof Error && error.message === 'LIMIT' ? 413 : 400, { error: 'invalid_request' });
      }
      let dispatched = false;
      const server = createReportingMcpServer(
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
      const auditRejection = () => {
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
      };
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await server.connect(transport);
        const requestHeaders = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (value !== undefined) requestHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        const response = await transport.handleRequest(
          new Request(config.resourceUrl, {
            method: 'POST',
            headers: requestHeaders,
          }),
          { parsedBody: parsed }
        );
        response.headers.forEach((value, name) => headers.set(name, value));
        return new Response(response.body, { status: response.status, headers });
      } finally {
        auditRejection();
        await server.close();
      }
    } catch (error) {
      audit({
        event: 'mcp-auth',
        success: false,
        code: error instanceof McpAuthError ? error.code : 'unavailable',
        durationMs: Date.now() - started,
      });
      if (error instanceof McpAuthError) {
        headers.set(
          'WWW-Authenticate',
          `Bearer resource_metadata="${metadataUrl(config)}", scope="${config.scope}", error="${error.code}"`
        );
        return json(error.code === 'insufficient_scope' ? 403 : 401, { error: error.code });
      }
      return json(503, { error: 'unavailable' });
    }
  };
}

/** Standalone Node HTTP adapter. The portal uses its own parser and reply lifecycle. */
export function reportingMcpHttpHandler(...args: Parameters<typeof reportingMcpHandler>) {
  const handle = reportingMcpHandler(...args);
  return async (req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> => {
    const response = await handle({ method: req.method ?? '', url: req.url ?? '/', headers: req.headers }, () =>
      body(req, args[0].maxRequestBytes)
    );
    const vary = res.getHeader('Vary');
    if (vary && response.headers.has('Vary'))
      response.headers.set('Vary', `${String(vary)}, ${response.headers.get('Vary')}`);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  };
}
