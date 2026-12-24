import type { Request, Response } from 'express';
import { hasVerifiedBearer } from './authentication';
import type { ReadCaller } from '../../record-graphql/read-record';
import type { GraphqlNamedQueryExecutionError } from '../../services/named-query/graphql-execution';
import type { GraphqlNamedQueryValidationError } from '../../services/named-query/graphql-validation';
import { GraphqlNamedQueryInputError } from '../../services/named-query/graphql-input';
import { NamedQueryParameterError } from '../../queries/namedQueryParameters';
import { apiNoCacheHeaders, apiVersion } from './responses';

// Only the composition root loads the query engine. Never trust a thrown object's code alone.
export interface QueryErrorTypes {
  execution: typeof GraphqlNamedQueryExecutionError;
  validation: typeof GraphqlNamedQueryValidationError;
}

export function verifiedQueryCaller(
  req: Request,
  brand: ReadCaller['brand'],
  portal: string,
  user: ReadCaller['user'] & { roles: object[] }
): ReadCaller | undefined {
  if ((!req.isAuthenticated?.() && !hasVerifiedBearer(req, user.id, user.username)) ||
      !brand.id || !brand.name || !portal.trim() ||
      typeof user.username !== 'string' || !user.username.trim()) return undefined;
  if (req.user && Reflect.get(req.user, 'id') !== user.id) return undefined;
  if (req.session?.portal !== undefined && req.session.portal !== portal) return undefined;
  return { brand, portal, user, roles: user.roles };
}

export function queryRefusal(error: unknown, types: QueryErrorTypes, report = false) {
  if (error instanceof GraphqlNamedQueryInputError) return { status: report ? 422 : 400, code: error.code };
  if (types && error instanceof types.validation) return { status: 422, code: error.code };
  if (types && error instanceof types.execution) return { status: error.status, code: error.code };
  if (!report && error instanceof NamedQueryParameterError) return { status: error.status, code: 'invalid-query-params' };
  return undefined;
}

export const assistanceHeaders = { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' };

// Domain refusals use a code as the legacy message and reserve metadata for v2.
export function queryRefusalBody(
  req: Request, status: number,
  error: { code?: string; detail?: string; title?: string },
  meta: Record<string, unknown> = {}
) {
  const title = error.title ?? error.code;
  return apiVersion(req) === '2.0'
    ? { errors: [{ ...error, ...(!error.detail && title ? { title } : {}), status: String(status) }], meta }
    : { message: title ?? error.detail, ...(title && error.detail ? { details: error.detail } : {}) };
}

export function sendQueryRefusal(
  req: Request, res: Response, status: number,
  error: { code?: string; detail?: string; title?: string },
  meta: Record<string, unknown> = {}
): void {
  res.set(assistanceHeaders).status(status).json(queryRefusalBody(req, status, error, meta));
}
