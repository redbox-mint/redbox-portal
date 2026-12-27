import { destroyExportSource } from '../../exports/destroyExportSource';
import { finished } from 'node:stream/promises';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import type { ExportRequestContext } from '../../exports/BackgroundExports';
import { browserSession } from './actors';
import { exportAccess, job, type ExportJobsInput } from '../actions/exportJobs';
import { exportJobRoutes } from '../mutationRoutes';
export { exportJobRoutes };
import { httpAction } from './action';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiVersion } from './responses';

interface Inputs extends ExportJobsInput {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

// Install before parsing so parser, authentication and CSRF failures are private too.
// Their shared response helpers set different cache directives on other routes.
export const exportJobHeaders: RequestHandler = (req, res, next) => {
  if (/^\/[^/]+\/[^/]+\/export\/jobs(?:\/[^/]+(?:\/(?:cancel|download))?)?\/?$/i.test(req.path)) {
    const set = res.setHeader.bind(res);
    res.setHeader = (name, value) => set(name, name.toLowerCase() === 'cache-control' ? 'private, no-store' : value);
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' });
  }
  next();
};

function closed(req: Request, res: Response) {
  return req.aborted || res.destroyed || res.writableEnded;
}

async function download(req: Request, res: Response, service: Inputs['service'], context: ExportRequestContext, id: string) {
  const { stream, filename, byteLength } = await service.openDownload(context, id);
  const cancellation = new AbortController();
  const complete = finished(stream, { cleanup: true, writable: false, signal: cancellation.signal })
    .then(() => true, () => false);
  let remaining = byteLength;
  let stopped = false;
  const observeDestroyError = () => {};
  stream.on('error', observeDestroyError);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    // An idle source can suppress close. Release finished independently,
    // retaining an error observer for asynchronous destruction below.
    cancellation.abort();
    try {
      stream.pause();
    } catch {
      // Destruction still runs in the request's finally block.
    }
  };
  const resume = () => {
    if (stopped || closed(req, res)) return;
    try {
      stream.resume();
    } catch {
      stop();
    }
  };
  const write = (chunk: unknown) => {
    if (stopped) return;
    try {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      if (closed(req, res) || !(bytes instanceof Uint8Array) || bytes.byteLength > remaining) {
        stop();
        return;
      }
      if (!bytes.byteLength) return;
      remaining -= bytes.byteLength;
      if (!res.write(bytes)) {
        stream.pause();
        res.once('drain', resume);
      }
    } catch {
      stop();
    }
  };
  req.once('aborted', stop);
  res.once('close', stop);
  res.once('error', stop);
  try {
    if (!Number.isSafeInteger(byteLength) || byteLength < 0 || closed(req, res)) stop();
    else {
      res.attachment(filename).set('Content-Type', 'text/csv; charset=utf-8').set('Content-Length', String(byteLength));
      stream.on('data', write);
      resume();
    }
    if (!(await complete) || stopped || remaining !== 0) throw new Error('Invalid export transfer');
    if (!closed(req, res)) res.end();
  } catch {
    throw new Error('Export transfer failed.');
  } finally {
    stream.off('data', write);
    req.off('aborted', stop);
    res.off('close', stop);
    res.off('error', stop);
    res.off('drain', resume);
    try {
      stop();
      await destroyExportSource(stream);
    } finally {
      stream.off('error', observeDestroyError);
      await complete;
    }
  }
}

export function mountExportJobs(router: Router, input: Inputs): void {
  const bindings = exportJobRoutes.map(route => {
    const names = resolveEffectivePolicies(route, input.policyConfiguration);
    for (const name of names)
      if (name !== false && !Object.hasOwn(input.policies, name)) throw new Error('Unbound export policy.');
    return { route, chain: bindHttpPolicies(names, input.policies) };
  });
  for (const { route, chain } of bindings) {
    router[route.method](route.path, ...chain,
      httpAction(async (req, res, next) => {
        if (closed(req, res)) return;
        const context = requestContext(req);
        const refused = exportAccess(context, !!context.actor && browserSession(req, context.actor), route.action);
        if (refused) {
          res.status(refused).end();
          return;
        }
        next();
      }),
      ...(route.method === 'get' ? [] : [input.csrf.protect]),
      httpAction(async (req, res) => {
        if (closed(req, res)) return;
        const result = await job({
          context: requestContext(req), params: req.params, query: req.query, headers: req.headers,
          body: req.body, path: req.originalUrl.split('?')[0], language: Reflect.get(req.session, 'langCode'),
          v2: apiVersion(req) === '2.0',
        }, input, route.action, (context, id) => download(req, res, input.service, context, id));
        if (!result || closed(req, res)) return;
        if (res.headersSent) return void res.destroy();
        if (result.status >= 400)
          for (const header of ['Content-Disposition', 'Content-Length', 'Content-Type', 'Location']) res.removeHeader(header);
        if (result.location) res.set('Location', result.location);
        if (result.status === 204) return void res.status(204).end();
        res.status(result.status).type('application/json; charset=utf-8')
          .send(result.json === undefined ? undefined : Buffer.from(result.json));
      }));
  }
}
