import type { ExportJobRequest } from '@researchdatabox/sails-ng-common';
import { cancelExportJobRoute } from '../../api-routes/groups/export';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { ExportServiceError, type BackgroundExports, type ExportRequestContext } from '../../exports/BackgroundExports';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { userFromActor } from '../actors';
import type { HttpRequestContext } from '../context';
import type { ApiRequestInput } from '../../api-routes/types';

export type JobAction = 'createJob' | 'listJobs' | 'getJob' | 'deleteJob' | 'cancelJob' | 'downloadJob';
export interface ExportJobsInput {
  rootContext: string;
  service: Pick<BackgroundExports, 'createJob' | 'listJobs' | 'getJob' | 'deleteJob' | 'cancelJob' | 'openDownload'>;
  translate(key: string, brand: string, language: string): string;
}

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

export function exportAccess({ actor, brand }: HttpRequestContext, browser: boolean, action: string) {
  if (!actor || !browser || !actor.roles.some(role =>
    role.brandId === brand.id && (action !== 'cancelJob' || role.name === 'Admin'))) return actor ? 403 : 401;
}
export interface JobFacts extends ApiRequestInput {
  context: HttpRequestContext;
  params: Record<string, unknown>;
  path: string;
  language: unknown;
  v2: boolean;
}
export function exportFailure(error: unknown, v2: boolean, translate: (key: string) => string) {
  const known = error instanceof ExportServiceError && [400, 401, 403, 404, 409, 410, 503].includes(error.status);
  const code = known ? error.code : 'export-request-failed';
  const detail = known ? error.message : 'The export request could not be completed. Please try again.';
  const status = known ? error.status : 500;
  if (!v2) return { status, body: { message: code, details: detail } };
  let translated = detail;
  try { translated = translate(detail); } catch { /* Keep safe detail. */ }
  return { status, body: { errors: [{ code, detail: translated }], meta: {} } };
}
export async function job(req: JobFacts, input: ExportJobsInput, action: string,
  download: (context: ExportRequestContext, id: string) => Promise<void>) {
  const { actor, brand, portal } = req.context;
  if (!actor) throw new Error('Missing export actor');
  const context = { brand: Object.assign(new BrandingModel(), brand), portal, user: userFromActor(actor) };
  const language = typeof req.language === 'string' ? req.language : 'en';
  const translate = (key: string) => input.translate(key, context.brand.name, language);
  const send = (data: unknown, status = 200, location?: string) =>
    ({ status, json: status === 204 ? undefined : JSON.stringify(req.v2 ? { data, meta: {} } : data), location });
  const id = String(req.params.id);
  try {
    switch (action) {
      case 'createJob': {
        const body = creation(req.body);
        const filename = translate(body.recType + '-title') + ' - Exported Records.csv';
        const job = await input.service.createJob(context, body, filename);
        const scope = encodeURIComponent(String(req.params.branding)) + '/' + encodeURIComponent(portal);
        return send(job, 202, input.rootContext + '/' + scope + '/export/jobs/' + encodeURIComponent(job.id));
      }
      case 'listJobs': return send(await input.service.listJobs(context));
      case 'getJob': return send(await input.service.getJob(context, id));
      case 'deleteJob':
        await input.service.deleteJob(context, id);
        return send(undefined, 204);
      case 'cancelJob':
        if (!validateApiRouteRequest(req, cancelExportJobRoute).valid ||
            (req.body === undefined && (req.headers?.['transfer-encoding'] || Number(req.headers?.['content-length']) > 0)) ||
            (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
              Object.keys(req.body).some(key => key !== '_csrf'))))
          throw new ExportServiceError(400, 'export-invalid-request', 'Invalid cancellation request.');
        return send(await input.service.cancelJob(context, id));
      case 'downloadJob': return await download(context, id);
      default: throw new Error('Unbound export job action');
    }
  } catch (error) {
    const failure = exportFailure(error, req.v2, translate);
    return { status: failure.status, json: JSON.stringify(failure.body), location: undefined };
  }
}
