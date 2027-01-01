import { create as attachment } from 'content-disposition';
import { z } from '../../api-routes/zod-openapi.js';
import type { ValidatedApiRouteRequest } from '../../api-routes/validation.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { ExportServiceError, type Exports, type ExportRequestContext } from '../../records/Exports.js';
import { administratorRefusal, userFromActor } from '../actors.js';
import { referenceData, referenceErrors, type ReferenceRequest, type ReferenceResult } from './reference.js';

export interface ExportJobInput {
  readonly exports: Pick<Exports, 'createJob' | 'listJobs' | 'getJob' | 'deleteJob' | 'cancelJob' | 'openDownload'>;
  translate(key: string, brand: string): string;
}
export type ExportJobAction = 'createJob' | 'listJobs' | 'getJob' | 'deleteJob' | 'cancelJob' | 'downloadJob';
const headers = { 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' };
const createRequest = z.object({
  format: z.literal('csv'),
  recType: z.string(),
  before: z.string().optional(),
  after: z.string().optional(),
});

export function exportFailure(request: ReferenceRequest, error: unknown): ReferenceResult {
  request.recordFailure?.();
  const known = error instanceof ExportServiceError;
  return {
    ...referenceErrors(request, known ? error.status : 500, [
      {
        code: known ? error.code : 'export-request-failed',
        detail: known ? error.message : 'The export request could not be completed. Please try again.',
      },
    ]),
    headers,
  };
}

export async function exportJob(
  input: ExportJobInput,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest,
  action: ExportJobAction,
  path: string
): Promise<ReferenceResult> {
  const { actor, brand, portal } = request.context;
  if (!actor?.id || !actor.username) {
    throw new ExportServiceError(401, 'export-authentication-required', 'Sign in to prepare or download exports.');
  }
  if (!brand.id || !portal) throw new ExportServiceError(404, 'export-not-found', 'Export not found.');
  const context: ExportRequestContext = {
    brand: Object.assign(new BrandingModel(), brand),
    portal,
    user: userFromActor(actor),
  };
  if (action === 'createJob') {
    const parsed = createRequest.safeParse(request.body);
    if (!parsed.success)
      throw new ExportServiceError(
        400,
        'export-invalid-request',
        'Select a record type, CSV format, and valid date bounds.'
      );
    const filename = input.translate(parsed.data.recType + '-title', context.brand.name) + ' - Exported Records.csv';
    const job = await input.exports.createJob(context, parsed.data, filename);
    return {
      ...referenceData(request, job, {
        ...headers,
        Location: path.replace(/\/$/, '') + '/' + encodeURIComponent(job.id),
      }),
      status: 202,
    };
  }
  if (action === 'listJobs') return referenceData(request, await input.exports.listJobs(context), headers);
  const id = valid.params.id ?? request.params.id;
  if (typeof id !== 'string' || !id) throw new ExportServiceError(404, 'export-not-found', 'Export not found.');
  switch (action) {
    case 'getJob':
      return referenceData(request, await input.exports.getJob(context, id), headers);
    case 'cancelJob':
      if (administratorRefusal(actor, brand.id))
        throw new ExportServiceError(
          403,
          'export-access-denied',
          'Administrator permission is required to cancel exports.'
        );
      return referenceData(request, await input.exports.cancelJob(context, id), headers);
    case 'deleteJob':
      await input.exports.deleteJob(context, id);
      return { kind: 'empty', status: 204, headers, body: undefined };
    case 'downloadJob': {
      const artifact = await input.exports.openDownload(context, id);
      try {
        return {
          kind: 'stream',
          status: 200,
          headers: {
            ...headers,
            'Content-Disposition': attachment(artifact.filename),
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Length': String(artifact.byteLength),
          },
          body: artifact.stream,
        };
      } catch (error) {
        artifact.stream.destroy();
        throw error;
      }
    }
  }
}
