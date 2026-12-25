import type { RequestHandler } from '@researchdatabox/redbox-core/extensions';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { registerRedboxExtension, type McpHost } from '../src/extension';

export function fixture(overrides: Partial<McpHost>) {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected host call'); };
  const host: McpHost = {
    signal: new AbortController().signal, enabled: true, reportingEnabled: true,
    labels: {}, brand: () => undefined, session: () => undefined,
    reporting: { execute: unexpected, getReportingSchema: unexpected },
    oidcIds: unexpected, resolvePrincipal: unexpected, linkedAccounts: async () => [],
    signIn: async (_req, res) => { res.status(302); },
    renderSetup: async (_req, res) => { res.status(200); },
    audit() {},
    ...overrides,
  };
  const handlers = new Map(registerRedboxExtension().handlers!.map(item =>
    [item.name, (item.create as (host: McpHost) => RequestHandler)(host)] as const));
  function invoke(name: string, req: unknown, res: unknown) {
    return handlers.get(name)!(req as Parameters<RequestHandler>[0], res as Parameters<RequestHandler>[1],
      () => { throw new Error('Unexpected fallthrough'); });
  }
  function resource(req: IncomingMessage, res: ServerResponse, branding?: string) {
    const response = Object.assign(res, {
      status(code: number) { res.statusCode = code; return res; },
      json(value: unknown) { res.end(JSON.stringify(value)); },
    });
    return invoke('mcpResource', Object.assign(req, { params: { branding } }), response);
  }
  async function request(action: 'page' | 'status' | 'resource', req: object) {
    let status = 0;
    let body = '';
    const res = {
      setHeader() {},
      status(code: number) { status = code; return this; },
      json(value: unknown) { status ||= 200; body = JSON.stringify(value); },
    };
    await invoke({ page: 'mcpSetup', status: 'mcpStatus', resource: 'mcpResource' }[action], req, res);
    return { status, ...(body ? JSON.parse(body) : {}) };
  }
  return { host, resource, request };
}
