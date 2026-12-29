import type { ApiRequestInput } from './types';
import { ZodIssue, ZodType } from 'zod';

import { ApiFileConstraint, ApiRequestDefinition, ApiRouteDefinition } from './types';
import { getRequestFiles, isRecord } from './helpers';
import { buildRequestSourceInput, extractApiRequest } from './request-extraction';

export interface ApiValidationIssue {
  path: string;
  message: string;
}

export interface ApiValidationResult {
  valid: boolean;
  issues: ApiValidationIssue[];
  /** The strict schema output, including normalised fields such as trimmed reasons. */
  parsedBody?: unknown;
}

export interface ApiValidationOptions {
  files?: Record<string, unknown[]>;
}

export interface ApiRouteValidationOptions extends ApiValidationOptions {}

function formatIssuePath(path: (string | number)[]): string {
  if (!path.length) {
    return '';
  }
  return path.reduce<string>((acc, segment) => {
    if (typeof segment === 'number') {
      return `${acc}[${segment}]`;
    }
    return acc ? `${acc}.${segment}` : String(segment);
  }, '');
}

function addZodIssues(prefix: string, issues: ZodIssue[], output: ApiValidationIssue[]): void {
  for (const issue of issues) {
    const path = formatIssuePath(issue.path as (string | number)[]);
    output.push({
      path: path ? `${prefix}.${path}` : prefix,
      message: issue.message,
    });
  }
}

function validateSource(
  req: ApiRequestInput,
  request: ApiRequestDefinition,
  source: 'params' | 'query' | 'headers' | 'body',
  schema: ZodType | undefined,
  prefix: string,
  issues: ApiValidationIssue[]
): unknown {
  if (!schema) {
    return;
  }
  const value = buildRequestSourceInput(req, request, source, schema);
  const result = schema.safeParse(value);
  if (!result.success) {
    addZodIssues(prefix, result.error.issues, issues);
    return;
  }
  return result.data;
}

function validateFiles(
  files: Record<string, unknown[]>,
  constraints: Record<string, ApiFileConstraint>,
  issues: ApiValidationIssue[],
  maxBytesOverrides?: Record<string, number>
): void {
  for (const [name, constraint] of Object.entries(constraints)) {
    const uploaded = files[name] ?? [];
    if (constraint.required && uploaded.length === 0) {
      issues.push({ path: `files.${name}`, message: 'File is required' });
      continue;
    }
    if (!uploaded.length) {
      continue;
    }
    if (constraint.multiple !== true && uploaded.length > 1) {
      issues.push({ path: `files.${name}`, message: 'Only one file is allowed' });
      continue;
    }

    // A controller-supplied runtime maximum (operator-configured) takes
    // precedence over the static contract default, which is documentation.
    const override = maxBytesOverrides?.[name];
    const maxBytes = override != null && Number.isFinite(override) && override > 0 ? override : constraint.maxBytes;
    for (let index = 0; index < uploaded.length; index += 1) {
      const file = uploaded[index];
      if (!isRecord(file)) {
        continue;
      }
      const sizeValue = file.size ?? file.bytes;
      const size =
        typeof sizeValue === 'number' ? sizeValue : typeof sizeValue === 'string' ? Number(sizeValue) : undefined;
      if (maxBytes != null && typeof size === 'number' && Number.isFinite(size) && size > maxBytes) {
        issues.push({ path: `files.${name}[${index}]`, message: `File exceeds maxBytes ${maxBytes}` });
      }

      const contentType = [file.type, file.mimetype, file.mimeType, file.contentType].find(
        value => typeof value === 'string' && value.trim() !== ''
      ) as string | undefined;
      if (constraint.mimeTypes?.length && contentType && !constraint.mimeTypes.includes(contentType)) {
        issues.push({ path: `files.${name}[${index}]`, message: `Unsupported mime type ${contentType}` });
      }
    }
  }
}

function getHeaderValue(req: ApiRequestInput, name: string): string | string[] | undefined {
  const headers = req.headers as Record<string, string | string[] | undefined> | undefined;
  return headers == null
    ? undefined
    : Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}

function getBodyContentType(req: ApiRequestInput, contentTypes: string[]): string | undefined {
  const contentTypeHeader = getHeaderValue(req, 'content-type');
  const requestContentType =
    typeof contentTypeHeader === 'string' ? contentTypeHeader.split(';')[0]?.trim().toLowerCase() : undefined;
  if (!requestContentType) {
    return contentTypes[0];
  }

  return contentTypes.find(contentType => contentType.toLowerCase() === requestContentType) ?? contentTypes[0];
}

export function validateApiRequest(
  req: ApiRequestInput,
  request?: ApiRequestDefinition,
  options: ApiValidationOptions = {}
): ApiValidationResult {
  const issues: ApiValidationIssue[] = [];
  if (!request) {
    return { valid: true, issues };
  }

  validateSource(req, request, 'params', request.params, 'params', issues);
  validateSource(req, request, 'query', request.query, 'query', issues);
  validateSource(req, request, 'headers', request.headers, 'headers', issues);

  if (request.strictInput && !request.body) {
    // Skipper skips GET bodies. Check the HTTP framing even when req.body is empty.
    const length = getHeaderValue(req, 'content-length');
    const framed = getHeaderValue(req, 'transfer-encoding') != null ||
      (length != null && (typeof length !== 'string' || !/^0+$/.test(length)));
    if (framed || (req.body != null && (!isRecord(req.body) || Object.keys(req.body).length))) {
      issues.push({ path: 'body', message: 'Body is not allowed' });
    }
  }
  if (request.body?.required && buildRequestSourceInput(req, request, 'body') == null) {
    issues.push({ path: 'body', message: 'Body is required' });
  }
  let parsedBody: unknown;
  if (request.body?.content) {
    const contentTypes = Object.keys(request.body.content);
    const contentType = getBodyContentType(req, contentTypes);
    const schema = contentType ? request.body.content[contentType]?.schema : undefined;
    if (schema) {
      parsedBody = validateSource(req, request, 'body', schema, 'body', issues);
    }
  }

  const files = options.files ?? getRequestFiles(req);
  if (request.files && (options.files != null || Object.keys(files).length > 0)) {
    validateFiles(files, request.files, issues);
  }

  return { valid: issues.length === 0, issues, ...(request.strictInput ? { parsedBody } : {}) };
}

export interface ValidatedApiRequest {
  valid: true;
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  /** Present for contract-validated HTTP requests; optional for legacy in-process adapters. */
  headers?: Record<string, unknown>;
  body: unknown;
  files: Record<string, unknown[]>;
}

export interface InvalidApiRequest {
  valid: false;
  issues: ApiValidationIssue[];
}

export type ApiRouteRequestResult = ValidatedApiRequest | InvalidApiRequest;

export type ValidatedApiRouteRequest = Omit<ValidatedApiRequest, 'valid'>;

export function validateApiRouteRequest(
  req: ApiRequestInput,
  route: Pick<ApiRouteDefinition, 'request'>,
  options: ApiRouteValidationOptions = {}
): ApiRouteRequestResult {
  const validation = validateApiRequest(req, route.request, options);
  if (!validation.valid) {
    return { valid: false, issues: validation.issues };
  }
  const extracted = extractApiRequest(req, route.request);
  return {
    valid: true,
    params: extracted.params,
    query: extracted.query,
    headers: extracted.headers,
    body: route.request?.strictInput ? validation.parsedBody : extracted.body,
    files: options.files ?? extracted.files,
  };
}

export function validateApiRouteFiles(
  route: Pick<ApiRouteDefinition, 'request'>,
  files: Record<string, unknown[]>,
  options: { maxBytesOverrides?: Record<string, number> } = {}
): ApiValidationResult {
  const issues: ApiValidationIssue[] = [];
  if (route.request?.files) {
    validateFiles(files, route.request.files, issues, options.maxBytesOverrides);
  }
  return { valid: issues.length === 0, issues };
}

export function getValidatedApiRequest(req: ApiRequestInput): ValidatedApiRouteRequest {
  if (!req.apiRequest) {
    throw new Error(
      `Missing validated API request context for ${String(req.method).toUpperCase()} ${req.path ?? req.originalUrl}`
    );
  }
  return req.apiRequest;
}
