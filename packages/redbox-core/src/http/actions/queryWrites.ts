import type { GraphqlReportError } from '../../services/reports/owned';
import type { GraphqlNamedQueryValidationError } from '../../services/named-query/graphql-validation';
import type { SavedGridError } from '../../services/SavedGridService';
import { NamedQueryDefinitionError } from '../../services/named-query/definition';
import { NamedQueryInUseError } from '../../services/named-query/usage';
import { userFromActor } from '../actors';
import { NamedQueryUpdateConfirmationError, NamedQueryUpdateConflictError } from '../../services/named-query/owned-review';
import { PersistenceError } from '../../persistence/errors';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as NamedQueries } from '../../queries/NamedQueries';
import type { Services as Reports } from '../../queries/Reports';
import type { ReportConfigDto } from '../../queries/Reports';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import {
  referenceData,
  referenceErrors,
  referenceValidationErrors,
  type ReferenceRequest,
  type ReferenceResult,
} from './reference';
import { administratorRefusal } from '../actors';
import type { ApiRouteDefinition } from '../../api-routes/types';

import type { ReadFacts } from './readFacts';
import { refuseQuery } from './queryRefusal';

export interface QueryWriteInput {
  readonly validationError: typeof GraphqlNamedQueryValidationError;
  readonly savedGridError: typeof SavedGridError;
  readonly queries: Pick<NamedQueries.NamedQueryService, 'create' | 'update' | 'delete'>;
  canCreate(brand: BrandingModel, portal: string, user: Record<string, unknown>): boolean;
  readonly graphqlReportError: typeof GraphqlReportError;
  readonly reportConfigError: typeof Reports.ReportConfigServiceError;
  readonly reports: Pick<Reports.Reports, 'createConfig' | 'updateConfig' | 'deleteConfig'>;
  audit(
    actor: { id: string; username: string },
    action: string,
    context: { brandId: string; name: string }
  ): Promise<unknown>;
  readonly log: ILogger;
}
export type NamedWrite = Omit<QueryWriteInput, 'graphqlReportError' | 'reports' | 'reportConfigError'>;
export type ReportWrite = Pick<QueryWriteInput, 'graphqlReportError' | 'reports' | 'reportConfigError' | 'audit' | 'log'>;

export function queryWritePrelude(req: ReferenceRequest): ReferenceResult | undefined {
  const refusal = administratorRefusal(req.context.actor, req.context.brand.id);
  if (refusal) return referenceErrors(req, refusal.status, [{ detail: refusal.detail }]);
}
export function queryWriteFailure(
  input: NamedWrite | ReportWrite, req: ReadFacts, error: unknown, named: boolean
): ReferenceResult {
  const name = req.params.name ?? (req.body && typeof req.body === 'object' ? Reflect.get(req.body, 'name') : undefined);
  if (named && 'queries' in input) {
    if (input.savedGridError && error instanceof input.savedGridError)
      return refuseQuery(req, error.status, { code: error.code });
    if (error instanceof NamedQueryUpdateConfirmationError || error instanceof NamedQueryUpdateConflictError)
      return refuseQuery(req, 409, { code: error.code, detail: error.message },
        error instanceof NamedQueryUpdateConfirmationError ? { review: error.review } : {});
    if (input.validationError && error instanceof input.validationError) {
      const [diagnostic] = error.diagnostics;
      const detail = diagnostic
        ? `${diagnostic.field.slice(0, 256)}: ${diagnostic.reason.slice(0, 512)}`
        : 'Repair the GraphQL named query definition using current schema assistance.';
      return refuseQuery(req, 400, { code: error.code, detail }, { diagnostics: error.diagnostics });
    }
    if (error instanceof NamedQueryInUseError)
      return refuseQuery(req, 409, { detail: error.message }, { usedBy: error.consumers });
    if (error instanceof NamedQueryDefinitionError)
      return refuseQuery(req, 400, { detail: error.message });
  }
  if (!named && 'graphqlReportError' in input && error instanceof input.graphqlReportError)
    return refuseQuery(req, error.status, { code: error.code });
  input.log.error('Definition mutation failed');
  const message = error instanceof Error ? error.message : '';
  const invalidTarget =
    named && error instanceof PersistenceError && error.code === 'named-query-compatibility';
  const status = invalidTarget
    ? 400
    : 'reportConfigError' in input && input.reportConfigError && error instanceof input.reportConfigError
      ? error.status
      : named && message === `Named query '${name}' not found`
        ? 404
        : named && message === `Named query '${name}' already exists`
          ? 409
          : 500;
  return referenceErrors(req, status, [
    {
      detail: invalidTarget
        ? 'Unsupported named-query collection or expression.'
        : 'reportConfigError' in input && input.reportConfigError && error instanceof input.reportConfigError || status !== 500
          ? message
          : 'Definition mutation failed.',
    },
  ]);
}

export async function write(
  input: NamedWrite | ReportWrite, req: ReadFacts, contract: Pick<ApiRouteDefinition, 'request'>, action: string
): Promise<ReferenceResult> {
  const { actor, portal, brand: snapshot } = req.context;
  const refusal = queryWritePrelude(req);
  if (refusal) return refusal;
  if (!actor) return referenceErrors(req, 401, [{ detail: 'Authentication required' }]);
  const validated = validateApiRouteRequest(req, contract);
  if (!validated.valid) return referenceValidationErrors(req, validated.issues);
  const brand = Object.assign(new BrandingModel(), snapshot);
  const body = validated.body;
  const bodyName: unknown = body && typeof body === 'object' ? Reflect.get(body, 'name') : undefined;
  const named = ['createQuery', 'updateQuery', 'deleteQuery'].includes(action);
  const name = validated.params.name ?? bodyName;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(name) ||
      (action === 'createQuery' && name.length > 120) ||
      (named && (name === 'collections' || (bodyName !== undefined && bodyName !== name))))
    return referenceErrors(req, 400, [{ detail: 'Invalid or reserved definition name' }]);
  let result: unknown;
  if (named) {
    if (!('queries' in input)) throw new Error('Missing named query writes');
    const caller = req.verifiedCaller(brand, portal, { ...userFromActor(actor) });
    if (action === 'createQuery') {
      if (!caller || !input.canCreate(brand, portal, caller.user))
        return referenceErrors(req, 403, [{ detail: 'Forbidden' }]);
      await input.queries.create(brand, name, body, caller);
    } else if (action === 'updateQuery') {
      const token = req.headers?.['x-redbox-named-query-confirmation'];
      await input.queries.update(brand, name, body, caller, typeof token === 'string' && token || undefined);
    } else await input.queries.delete(brand, name);
    result = { name };
  } else {
    if (!('reports' in input)) throw new Error('Missing report writes');
    if (action === 'createConfig') result = await input.reports.createConfig(brand, body as ReportConfigDto);
    else if (action === 'updateConfig') result = await input.reports.updateConfig(brand, name, body as ReportConfigDto);
    else if (action === 'deleteConfig') result = await input.reports.deleteConfig(brand, name);
    else throw new Error('Unsupported report operation');
  }
  await input.audit(actor, action, { brandId: brand.id, name });
  return { ...referenceData(req, result), status: action.startsWith('create') ? 201 : 200 };
}
