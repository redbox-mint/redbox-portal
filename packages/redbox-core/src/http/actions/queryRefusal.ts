import { safeApiVersion, apiNoCacheHeaders } from '../apiResponses';
import { jsonResult, type ReferenceRequest } from './reference';

export const assistanceHeaders = { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' };

export function queryRefusalBody(
  req: ReferenceRequest, status: number,
  error: { code?: string; detail?: string; title?: string },
  meta: Record<string, unknown> = {}
) {
  const title = error.title ?? error.code;
  return safeApiVersion(req) === '2.0'
    ? { errors: [{ ...error, ...(!error.detail && title ? { title } : {}), status: String(status) }], meta }
    : { message: title ?? error.detail, ...(title && error.detail ? { details: error.detail } : {}) };
}

export function refuseQuery(
  req: ReferenceRequest, status: number, error: { code?: string; detail?: string },
  meta: Record<string, unknown> = {}
) {
  return jsonResult(queryRefusalBody(req, status, error, meta), status, assistanceHeaders);
}
