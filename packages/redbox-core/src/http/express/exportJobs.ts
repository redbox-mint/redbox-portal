import { destroyExportSource } from '../../exports/destroyExportSource';
import { finished } from 'node:stream/promises';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { ExportJobRequest } from '@researchdatabox/sails-ng-common';
import { cancelExportJobRoute } from '../../api-routes/groups/export';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PoliciesConfig } from '../../config/policies.config';
import { ExportServiceError, type BackgroundExports, type ExportRequestContext } from '../../exports/BackgroundExports';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { browserSession, userFromActor } from './actors';
import { httpAction } from './action';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiVersion } from './responses';

const controller = 'ExportController';
const jobs = '/:branding/:portal/export/jobs';
export const exportJobRoutes = [
  { method: 'post', path: jobs, controller, action: 'createJob', csrf: true },
  { method: 'get', path: jobs, controller, action: 'listJobs' },
  { method: 'get', path: jobs + '/:id', controller, action: 'getJob' },
  { method: 'delete', path: jobs + '/:id', controller, action: 'deleteJob', csrf: true },
  cancelExportJobRoute,
  { method: 'get', path: jobs + '/:id/download', controller, action: 'downloadJob' },
] as const;

interface Inputs {
  rootContext: string;
  service: Pick<BackgroundExports, 'createJob' | 'listJobs' | 'getJob' | 'deleteJob' | 'cancelJob' | 'openDownload'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
  translate(key: string, brand: string, language: string): string;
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

function creation(body: unknown): ExportJobRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !('format' in body) || body.format !== 'csv' || !('recType' in body) ||
      typeof body.recType !== 'string' || !body.recType || body.recType.length > 200 ||
      ('before' in body && typeof body.before !== 'string') || ('after' in body && typeof body.after !== 'string'))
    throw new ExportServiceError(400, 'export-invalid-request', 'Select a record type, CSV format, and valid date bounds.');
  return {
    format: 'csv', recType: body.recType,
    ...('before' in body && typeof body.before === 'string' ? { before: body.before } : {}),
    ...('after' in body && typeof body.after === 'string' ? { after: body.after } : {}),
  };
}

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
        const { actor, brand } = requestContext(req);
        if (!actor || !browserSession(req, actor) || !actor.roles.some(role =>
          role.brandId === brand.id && (route !== cancelExportJobRoute || role.name === 'Admin'))) {
          res.status(actor ? 403 : 401).end();
          return;
        }
        next();
      }),
      ...(route.method === 'get' ? [] : [input.csrf.protect]),
      httpAction(async (req, res) => {
        if (closed(req, res)) return;
        const { actor, brand, portal } = requestContext(req);
        const context = { brand: Object.assign(new BrandingModel(), brand), portal, user: userFromActor(actor!) };
        const language = Reflect.get(req.session, 'langCode');
        const translate = (key: string) => input.translate(key, context.brand.name, typeof language === 'string' ? language : 'en');
        const v2 = apiVersion(req) === '2.0';
        const send = (data: unknown, status = 200) => {
          if (!closed(req, res)) res.status(status).json(v2 ? { data, meta: {} } : data);
        };
        const id = String(req.params.id);
        try {
          switch (route.action) {
            case 'createJob': {
              const body = creation(req.body);
              const filename = translate(body.recType + '-title') + ' - Exported Records.csv';
              const job = await input.service.createJob(context, body, filename);
              if (closed(req, res)) return;
              const scope = encodeURIComponent(String(req.params.branding)) + '/' + encodeURIComponent(portal);
              res.set('Location', input.rootContext + '/' + scope + '/export/jobs/' + encodeURIComponent(job.id));
              return send(job, 202);
            }
            case 'listJobs': return send(await input.service.listJobs(context));
            case 'getJob': return send(await input.service.getJob(context, id));
            case 'deleteJob':
              await input.service.deleteJob(context, id);
              if (!closed(req, res)) res.status(204).end();
              return;
            case 'cancelJob':
              if (!validateApiRouteRequest(req, cancelExportJobRoute).valid ||
                  (req.body === undefined && (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0)) ||
                  (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
                    Object.keys(req.body).some(key => key !== '_csrf'))))
                throw new ExportServiceError(400, 'export-invalid-request', 'Invalid cancellation request.');
              return send(await input.service.cancelJob(context, id));
            case 'downloadJob': return await download(req, res, input.service, context, id);
          }
        } catch (error) {
          if (closed(req, res)) return;
          if (res.headersSent) {
            res.destroy();
            return;
          }
          for (const header of ['Content-Disposition', 'Content-Length', 'Content-Type', 'Location']) res.removeHeader(header);
          const known = error instanceof ExportServiceError && [400, 401, 403, 404, 409, 410, 503].includes(error.status);
          const code = known ? error.code : 'export-request-failed';
          const detail = known ? error.message : 'The export request could not be completed. Please try again.';
          res.status(known ? error.status : 500);
          if (v2) {
            let translated = detail;
            try { translated = translate(detail); } catch { /* Keep the safe original detail. */ }
            res.json({ errors: [{ code, detail: translated }], meta: {} });
          } else res.json({ message: code, details: detail });
        }
      }));
  }
}
