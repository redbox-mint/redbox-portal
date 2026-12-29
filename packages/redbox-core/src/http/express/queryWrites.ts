import { verifiedQueryCaller, sendQueryRefusal, sessionQueryCsrf } from './queryContext';
import type { GraphqlNamedQueryValidationError } from '../../services/named-query/graphql-validation';
import type { GraphqlReportError } from '../../services/reports/owned';
import type { SavedGridError } from '../../services/SavedGridService';
import { NamedQueryDefinitionError } from '../../services/named-query/definition';
import { NamedQueryInUseError } from '../../services/named-query/usage';
import { userFromActor } from './actors';
import { NamedQueryUpdateConfirmationError, NamedQueryUpdateConflictError } from '../../services/named-query/owned-review';
import { PersistenceError } from '../../persistence/errors';
import type { RequestHandler, Router } from 'express';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as NamedQueries } from '../../queries/NamedQueries';
import type { Services as Reports } from '../../queries/Reports';
import type { NamedQueryDefinition } from '../../config/namedQuery.config';
import type { ReportConfigDto } from '../../queries/Reports';
import { namedQueryApiRoutes } from '../../api-routes/groups/named-query';
import { reportsApiRoutes } from '../../api-routes/groups/reports';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { sendApiData, sendApiErrors, sendApiValidationErrors } from './responses';

const reportWrites = reportsApiRoutes.filter(route =>
  ['createConfig', 'updateConfig', 'deleteConfig'].includes(route.action)
);
export const queryWriteRoutes = [
  ...namedQueryApiRoutes.filter(route => ['createQuery', 'updateQuery', 'deleteQuery'].includes(route.action)),
  ...reportWrites,
  ...reportWrites.map(route => ({
    ...route,
    path: route.path.replace('/api/', '/admin/'),
    controller: 'ReportController',
  })),
];
export interface QueryWriteHttpInput {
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
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
  readonly policyConfiguration: PoliciesConfig;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly log: ILogger;
}
/** Metadata mutations reuse the SR-033 modules and retain their tenant-qualified repository keys. */
export function mountQueryWriteRoutes(router: Router, input: QueryWriteHttpInput): void {
  for (const route of queryWriteRoutes) {
    const browser = route.controller === 'ReportController';
    router[route.method](
      route.path,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      browser ? input.csrf.protect : sessionQueryCsrf(input.csrf, true),
      httpAction(async (req, res) => {
        const { actor, portal, brand: snapshot } = requestContext(req);
        if (!actor) {
          sendApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
          return;
        }
        if (!actor.roles.some(role => role.brandId === snapshot.id && role.name === 'Admin')) {
          sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
          return;
        }
        const validated = validateApiRouteRequest(req, route);
        if (!validated.valid) {
          sendApiValidationErrors(req, res, validated.issues);
          return;
        }
        const brand = Object.assign(new BrandingModel(), snapshot);
        const body = validated.body as Record<string, unknown> | undefined;
        const named = ['createQuery', 'updateQuery', 'deleteQuery'].includes(route.action);
        const name = (validated.params.name ?? body?.name) as string | undefined;
        if (
          typeof name !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(name) ||
          (route.action === 'createQuery' && name.length > 120) ||
          (named && name === 'collections') ||
          (named && body?.name !== undefined && body.name !== name)
        ) {
          sendApiErrors(req, res, 400, [{ detail: 'Invalid or reserved definition name' }]);
          return;
        }
        try {
          let result: unknown;
          if (named) {
            const user = userFromActor(actor);
            const caller = verifiedQueryCaller(req, brand, portal, { ...user });
            if (route.action === 'createQuery' && (!caller || !input.canCreate(brand, portal, caller.user))) {
              sendApiErrors(req, res, 403, [{ detail: 'Forbidden' }]);
              return;
            }
            if (route.action === 'createQuery')
              await input.queries.create(brand, name, body as unknown as NamedQueryDefinition, caller);
            else if (route.action === 'updateQuery')
              await input.queries.update(brand, name, body as unknown as NamedQueryDefinition, caller, req.get('X-ReDBox-Named-Query-Confirmation') || undefined);
            else if (route.action === 'deleteQuery') await input.queries.delete(brand, name);
            else throw new Error('Unsupported named query operation');
            result = { name };
          } else if (route.action === 'createConfig')
            result = await input.reports.createConfig(brand, body as unknown as ReportConfigDto);
          else if (route.action === 'updateConfig')
            result = await input.reports.updateConfig(brand, name, body as unknown as ReportConfigDto);
          else if (route.action === 'deleteConfig') result = await input.reports.deleteConfig(brand, name);
          else throw new Error('Unsupported report operation');
          await input.audit(actor, route.action, { brandId: brand.id, name });
          const status = route.action.startsWith('create') ? 201 : 200;
          sendApiData(req, res, result, status);
        } catch (error) {
          if (named) {
            if (input.savedGridError && error instanceof input.savedGridError)
              return sendQueryRefusal(req, res, error.status, { code: error.code });
            if (error instanceof NamedQueryUpdateConfirmationError || error instanceof NamedQueryUpdateConflictError)
              return sendQueryRefusal(req, res, 409, { code: error.code, detail: error.message },
                error instanceof NamedQueryUpdateConfirmationError ? { review: error.review } : {});
            if (input.validationError && error instanceof input.validationError) {
              const [diagnostic] = error.diagnostics;
              const detail = diagnostic
                ? `${diagnostic.field.slice(0, 256)}: ${diagnostic.reason.slice(0, 512)}`
                : 'Repair the GraphQL named query definition using current schema assistance.';
              return sendQueryRefusal(req, res, 400, { code: error.code, detail }, { diagnostics: error.diagnostics });
            }
            if (error instanceof NamedQueryInUseError)
              return sendQueryRefusal(req, res, 409, { detail: error.message }, { usedBy: error.consumers });
            if (error instanceof NamedQueryDefinitionError)
              return sendQueryRefusal(req, res, 400, { detail: error.message });
          }
          if (!named && error instanceof input.graphqlReportError)
            return sendQueryRefusal(req, res, error.status, { code: error.code });
          input.log.error('Definition mutation failed');
          const message = error instanceof Error ? error.message : '';
          const invalidTarget =
            named && error instanceof PersistenceError && error.code === 'named-query-compatibility';
          const status = invalidTarget
            ? 400
            : input.reportConfigError && error instanceof input.reportConfigError
              ? error.status
              : named && message === `Named query '${name}' not found`
                ? 404
                : named && message === `Named query '${name}' already exists`
                  ? 409
                  : 500;
          sendApiErrors(req, res, status, [
            {
              detail: invalidTarget
                ? 'Unsupported named-query collection or expression.'
                : input.reportConfigError && error instanceof input.reportConfigError || status !== 500
                  ? message
                  : 'Definition mutation failed.',
            },
          ]);
        }
      })
    );
  }
}
