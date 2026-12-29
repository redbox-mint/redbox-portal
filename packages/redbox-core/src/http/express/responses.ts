import { APIErrorResponse } from '../../model/APIErrorResponse';
import type { Request, Response } from 'express';
import type { ApiValidationIssue } from '../../api-routes/validation';

import { apiNoCacheHeaders, apiVersion, validationApiVersion } from '../apiResponses';

export { apiNoCacheHeaders, apiVersion, validationApiVersion };

export function sendApiData(req: Request, res: Response, data: unknown, status = 200): void {
  res
    .set(apiNoCacheHeaders)
    .status(status)
    .json(apiVersion(req) === '2.0' ? { data, meta: {} } : data);
}
// Raw JSON endpoints can supply their own translated authorization response.
export const denialResponses = new WeakMap<Request, () => void>();

export function sendApiErrors(
  req: Request,
  res: Response,
  status: number,
  errors: readonly { title?: string; detail?: string; code?: string }[],
  version = apiVersion(req)
): void {
  const only = errors[0] ?? {};
  const body =
    version === '2.0'
      ? { errors, meta: {} }
      : {
          message:
            errors.length === 1
              ? only.title || only.detail || 'An error occurred'
              : errors.map(error => error.detail || error.title || 'An error occurred').join(' | '),
          details: errors.length === 1 && only.title && only.detail ? only.detail : '',
        };
  res.set(apiNoCacheHeaders).status(status).json(body);
}

export function sendApiValidationErrors(req: Request, res: Response, issues: readonly ApiValidationIssue[]): void {
  sendApiErrors(
    req,
    res,
    400,
    issues.map(issue => ({ title: issue.path, detail: issue.message })),
    validationApiVersion(req)
  );
}

// A single display error takes precedence over the controller's data and v1 payloads.
export function sendFormDisplayError(
  req: Request,
  res: Response,
  status: number,
  display: { code: string; detail?: string } | { title: string },
  translate: (key: string) => string,
): void {
  res.set(apiNoCacheHeaders).status(status);
  if (apiVersion(req) === '1.0') {
    res.json(new APIErrorResponse('code' in display ? display.code : display.title));
    return;
  }
  const error = 'title' in display
    ? { title: translate(display.title) }
    : display.detail
      ? { code: display.code, detail: translate(display.detail) }
      : { code: display.code, title: translate(display.code) };
  res.json({ errors: [error], meta: {} });
}
