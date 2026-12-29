import { NamedQueryParameterError } from '../../queries/namedQueryParameters';
import { assistanceHeaders, type QueryErrorTypes, sessionQueryCsrf, verifiedQueryCaller, queryRefusal, sendQueryRefusal } from './queryContext';
import { boundedJsonBytes, NAMED_QUERY_PREVIEW_LIMITS, NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview';
import type { GraphqlReportError } from '../../services/reports/graphql';
import type { FieldDescriptionError } from '../../services/FieldDescriptionsService';
import { userFromActor } from './actors';
import type { createExplorerLinks } from '../../services/named-query/explorer-links';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle';
import { ReportConfig } from '../../model/config/ReportConfig';
import type { RequestHandler, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import type { Services as NamedQueries } from '../../queries/NamedQueries';
import type { Services as Reports, ReportConfigDto } from '../../queries/Reports';
import type { HarvestHistory } from '../../queries/HarvestHistory';
import type { SiemReads } from '../../queries/SiemReads';
import { AuditReadError, type RecordAuditViews } from '../../queries/RecordAuditViews';
import type { SolrReads } from '../../queries/SolrReads';
import type { RecordTypes } from '../../recordTypes';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { ListAPIResponse } from '../../model/ListAPIResponse';
import { IntegrationAuditParams } from '../../IntegrationAuditParams';
import { IntegrationAuditStatus } from '../../model/storage/IntegrationAuditModel';
import { normalizeSiemConfiguration } from '../../configmodels/SiemConfiguration';
import { reportsApiRoutes, executeNamedQueryRoute } from '../../api-routes/groups/reports';
import { namedQueryApiRoutes } from '../../api-routes/groups/named-query';
import { harvestRunApiRoutes } from '../../api-routes/groups/harvest-runs';
import { siemApiRoutes } from '../../api-routes/groups/siem';
import { searchRecordsRoute } from '../../api-routes/groups/search';
import { integrationAuditApiRoutes } from '../../api-routes/groups/integration-audit';
import { normalizeSearchQuery } from '../../api-routes/groups/search-query';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { ApiRouteDefinition } from '../../api-routes/types';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { httpAction, singleHttpResult, recordHttpFailure } from './middleware';
import { apiVersion, sendApiData, sendApiErrors, sendApiValidationErrors } from './responses';
import type { createHttpCsrf } from './csrf';

const graphqlRows: typeof import('../../services/named-query/graphql-execution').GRAPHQL_NAMED_QUERY_ROWS = 25;
const reportReads = reportsApiRoutes.filter(
  r => ['listConfigs', 'getConfig', 'previewConfig', 'validateConfig', 'get', 'getResults', 'downloadCSV'].includes(r.action)
);
export const queryReadRoutes = [
  executeNamedQueryRoute,
  ...reportReads,
  ...reportReads.filter(r => r.controller !== 'ReportController' && r.action !== 'validateConfig').map(r => ({ ...r, path: r.path.replace('/api/', '/admin/'), controller: 'ReportController' })),
  ...namedQueryApiRoutes.filter(r => ['listQueries', 'getCollections', 'getQuery'].includes(r.action)),
  ...harvestRunApiRoutes.filter(r => ['listRuns', 'getRun', 'listRunEvents', 'getStatistics', 'listRunChunks'].includes(r.action)),
  ...siemApiRoutes.filter(r => r.method === 'get'),
  searchRecordsRoute,
  ...integrationAuditApiRoutes,
  ...[
    ['/record/viewAudit/:oid/audit', 'RecordAuditController', 'audit'],
    ['/record/viewAudit/:oid/permissions', 'RecordAuditController', 'permissions'],
    ['/record/viewAudit/:oid/integration-audit', 'RecordAuditController', 'integrationAudit'],
    ['/record/integrationStatus/:oid', 'RecordAuditController', 'integrationStatus'],
  ].map(([path, controller, action]) => ({
    method: 'get' as const,
    path: '/:branding/:portal' + path,
    controller,
    action:
      (
        {
          audit: 'getAuditData',
          permissions: 'getPermissionsData',
          integrationAudit: 'getIntegrationAuditData',
          integrationStatus: 'getIntegrationStatusData',
        } as Record<string, string>
      )[action] ?? action,
  })),
];
export interface QueryReadHttpInput {
  readonly queryErrors: QueryErrorTypes;
  readonly graphqlReportError: typeof GraphqlReportError;
  readonly fieldDescriptionError: typeof FieldDescriptionError;
  readonly explorerSources: ReturnType<typeof createExplorerLinks>['namedQueryExplorerSources'];
  readonly queries: Pick<
    NamedQueries.NamedQueryService,
    'list' | 'getSupportedCollections' | 'getNamedQueryConfig' | 'performNamedQueryFromConfig' | 'getUsage'
  >;
  readonly reportConfigError: typeof Reports.ReportConfigServiceError;
  readonly reports: Pick<
    Reports.Reports,
    'get' | 'getReportDto' | 'getResults' | 'getCSVResult' | 'listConfigs' | 'getConfig' | 'previewConfig' | 'validateConfig'
  >;
  readonly harvest: Pick<HarvestHistory, 'listRuns' | 'getRun' | 'runExists' | 'listRunEvents' | 'getStatistics' | 'listRunChunks'>;
  readonly siem: Pick<SiemReads, 'queryEvents' | 'getDeliveryStatus'>;
  readonly audit: Pick<
    RecordAuditViews,
    'audit' | 'permissions' | 'integrationAudit' | 'integrationStatus' | 'integrationLog'
  >;
  readonly search: Pick<SolrReads, 'searchFuzzy'>;
  readonly recordTypes: Pick<RecordTypes, 'get'>;
  readonly returnFields: string[];
  siemConfig(brandId: string): Promise<unknown>;
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
}
class QueryInputError extends Error {
  public readonly status = 400;
}
/** Only domain-owned validation/refusal errors carry public diagnostics. */
function queryFailure(error: unknown, reportConfigError: typeof Reports.ReportConfigServiceError): { status: number; message: string } {
  if (
    (error instanceof QueryInputError ||
      error instanceof AuditReadError ||
      reportConfigError && error instanceof reportConfigError) &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 500
  )
    return { status: error.status, message: error.message };
  return { status: 500, message: 'Internal server error' };
}
function integer(value: unknown, fallback: number, minimum = 1, maximum = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined || value === '') return fallback;
  // API contract validation normalizes integer query strings before dispatch.
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value)))
    throw new QueryInputError('Invalid pagination parameter.');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum)
    throw new QueryInputError('Invalid pagination parameter.');
  return parsed;
}
function date(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
    throw new QueryInputError('Invalid ' + field + ' parameter.');
  return new Date(value);
}
/** Routes invoke neutral read operations directly; no controller or comparison runtime is acquired. */
export function mountQueryReadRoutes(router: Router, input: QueryReadHttpInput): void {
  for (const route of queryReadRoutes) {
    const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
    router[route.method](
      route.path,
      ...policies,
      ...(route.method === 'post' ? [
        !route.path.includes('/api/') ? input.csrf.protect :
          route.action === 'previewConfig' ? sessionQueryCsrf(input.csrf) : input.csrf.apiProtect,
      ] : []),
      httpAction(async (req, res) => {
        const browserReport = route.controller === 'ReportController';
        const assistance = route.action === 'previewConfig' || route.action === 'validateConfig';
        try {
          let params: Record<string, unknown> = req.params;
          let query: Record<string, unknown> = req.query;
          let body: unknown = req.body;
          if ('request' in route) {
            const validated = validateApiRouteRequest(req, route as ApiRouteDefinition);
            if (!validated.valid) {
              sendApiValidationErrors(req, res, validated.issues);
              return;
            }
            params = validated.params;
            query = validated.query;
            body = validated.body;
          }
          // Reject structured values before they reach query paths, dates, or report templates.
          const scalar = (name: string, fallback = '') => {
            const value = params[name] ?? query[name] ?? fallback;
            if (typeof value !== 'string' || [...value].some(character => character.charCodeAt(0) < 32))
              throw new QueryInputError('Invalid parameter: ' + name);
            return value;
          };
          if (route.controller.includes('RecordAudit')) {
            for (const key of Object.keys(query)) scalar(key);
            integer(query.page, 1);
            integer(query.pageSize, 20);
          }
          const parameters = {
            param: (name: string) => route.action === 'previewConfig'
              ? req.query[name] as string | undefined
              : scalar(name) || undefined,
          };
          const { brand: snapshot, actor, portal } = requestContext(req);
          if (!actor) {
            sendApiErrors(req, res, 403, [{ detail: 'view-error-no-permissions' }]);
            return;
          }
          const brand = Object.assign(new BrandingModel(), snapshot);
          const user = userFromActor(actor);
          const caller = verifiedQueryCaller(req, brand, portal, { ...user });
          const scope = { brandId: String(brand.id), portal };
          let result: unknown;
          switch (route.action) {
            case 'listConfigs':
              result = await input.reports.listConfigs(brand);
              break;
            case 'getConfig':
              if (route.controller.includes('Siem')) {
                result = normalizeSiemConfiguration((await input.siemConfig(brand.id)) ?? {});
                break;
              }
              result = await input.reports.getConfig(brand, scalar('name'));
              if (!result) {
                if (browserReport) sendApiData(req, res, { status: false, message: 'Report not found' }, 404);
                else sendApiErrors(req, res, 404, [{ title: 'Report not found' }]);
                return;
              }
              break;
            case 'validateConfig':
              result = await input.reports.validateConfig(brand, portal, { brand, user }, body);
              break;
            case 'previewConfig':
              result = await input.reports.previewConfig(brand, body as ReportConfigDto, parameters, {
                portal, caller: { brand, user }, graphqlCaller: caller,
              });
              break;
            case 'get': {
              const report = await input.reports.get(brand, scalar('name'));
              if (!report) {
                sendApiErrors(req, res, 404, [{ title: 'Report not found' }]);
                return;
              }
              result = await input.reports.getReportDto(Object.assign(new ReportConfig(), report), brand);
              break;
            }
            case 'getResults': {
              const start = integer(query.start, 0, 0),
                rows = integer(query.rows, 10);
              const chronicle = RequestChronicleHelper.existing(req);
              chronicle?.addInfo({ reportName: scalar('name'), reportPagingStart: start, reportPagingRows: rows });
              try {
                const found = await input.reports.getResults(brand, scalar('name'), parameters, start, rows, user, caller);
                result = found ? { ...found, success: true } : { status: false, message: null };
                if (found)
                  chronicle?.addInfo({
                    reportResultPage: {
                      total: found.total,
                      pageNum: found.pageNum,
                      recordPerPage: found.recordsPerPage,
                      recordCount: found.records?.length ?? 0,
                      success: true,
                    },
                  });
              } catch (error) {
                if (error instanceof QueryInputError || (browserReport && error instanceof NamedQueryParameterError)) throw error;
                if ((input.graphqlReportError && error instanceof input.graphqlReportError) ||
                    queryRefusal(error, input.queryErrors, true)) throw error;
                recordHttpFailure(req, undefined, 'Report result query failed');
                result = { status: false, message: queryFailure(error, input.reportConfigError).message };
              }
              break;
            }
            case 'downloadCSV': {
              RequestChronicleHelper.existing(req)?.addInfo({ reportName: scalar('name') });
              const csv = await input.reports.getCSVResult(brand, scalar('name'), parameters, 0, undefined, user, caller);
              res
                .attachment(scalar('name') + '.csv')
                .type('text/csv')
                .send(csv);
              return;
            }
            case 'executeNamedQuery': {
              const config = await input.queries.getNamedQueryConfig(brand, scalar('queryName'));
              if (!config) {
                sendApiErrors(req, res, 400, [{ title: 'Named query not found' }]);
                return;
              }
              const graphql = config.source === 'graphql';
              result = await input.queries.performNamedQueryFromConfig(
                config,
                { ...query },
                brand,
                graphql ? Number(query.start || 0) : integer(query.start, 0, 0),
                graphql ? Number(query.rows || graphqlRows) : integer(query.rows, 10, 1, 100),
                user, undefined, caller
              );
              break;
            }
            case 'listQueries': {
              const queries = await input.explorerSources(scope, await input.queries.list(brand));
              const usage = await input.queries.getUsage(brand);
              result = queries.map(query => ({ ...query, usedBy: usage[query.name] ?? [] }));
              break;
            }
            case 'getCollections':
              result = input.queries.getSupportedCollections();
              break;
            case 'getQuery': {
              const saved = await input.queries.getNamedQueryConfig(brand, scalar('name'));
              if (!saved) {
                sendApiErrors(req, res, 404, [{ detail: `Named query '${scalar('name')}' not found` }]);
                return;
              }
              const usage = await input.queries.getUsage(brand);
              const [enriched] = await input.explorerSources(scope, [saved]);
              result = { ...enriched, usedBy: usage[scalar('name')] ?? [] };
              break;
            }
            case 'getStatistics':
              result = await input.harvest.getStatistics(brand);
              break;
            case 'listRunChunks':
            case 'listRuns':
            case 'listRunEvents': {
              const page = integer(query.page, 1);
              const pageSize = Math.min(integer(query.pageSize, 20), 100);
              const dateFrom = date(query.dateFrom, 'dateFrom');
              const dateTo = date(query.dateTo, 'dateTo');
              if (dateFrom && dateTo && dateFrom > dateTo) throw new QueryInputError('dateFrom must precede dateTo.');
              if (route.action !== 'listRuns' && !(await input.harvest.runExists(brand, scalar('id')))) {
                sendApiErrors(req, res, 404, [{ detail: 'Harvest run not found.' }]);
                return;
              }
              const args = { ...query, page, pageSize, dateFrom, dateTo };
              const found =
                route.action === 'listRuns'
                  ? await input.harvest.listRuns(brand, args)
                  : route.action === 'listRunChunks'
                    ? await input.harvest.listRunChunks(brand, scalar('id'), { page, pageSize })
                  : await input.harvest.listRunEvents(brand, scalar('id'), args);
              result = Object.assign(new ListAPIResponse(), {
                summary: { numFound: found.total, page, start: (page - 1) * pageSize },
                records: found.rows,
              });
              break;
            }
            case 'getRun':
              result = await input.harvest.getRun(brand, scalar('id'));
              if (!result) {
                sendApiErrors(req, res, 404, [{ detail: 'Harvest run not found.' }]);
                return;
              }
              break;
            case 'getEvents':
            case 'getDeliveryStatus': {
              const args: Record<string, unknown> = {
                brandId: brand.id,
                limit: integer(query.limit, 50, 1, 500),
                skip: integer(query.offset, 0, 0),
              };
              const fields =
                route.action === 'getEvents'
                  ? ['eventType', 'category', 'severity', 'deliveryState']
                  : ['eventId', 'destinationId', 'status'];
              for (const field of fields) if (query[field] !== undefined) args[field] = scalar(field);
              const start = date(query.startDate, 'startDate');
              const end = date(query.endDate, 'endDate');
              if (start && end && start > end) throw new QueryInputError('startDate must precede endDate.');
              const dateField = route.action === 'getEvents' ? 'occurredAt' : 'startedAt';
              if (start) args[dateField + 'Start'] = start.toISOString();
              if (end) args[dateField + 'End'] = end.toISOString();
              result =
                route.action === 'getEvents'
                  ? await input.siem.queryEvents(args)
                  : await input.siem.getDeliveryStatus(args);
              break;
            }
            case 'getAuditData':
              result = await input.audit.audit(
                brand,
                user,
                scalar('oid'),
                query,
                `${req.baseUrl}/${brand.name}/${portal}/api/records/audit/${encodeURIComponent(scalar('oid'))}`
              );
              break;
            case 'getPermissionsData':
              result = await input.audit.permissions(brand, user, scalar('oid'));
              break;
            case 'getIntegrationAuditData':
              result = await input.audit.integrationAudit(brand, user, scalar('oid'), query);
              break;
            case 'getIntegrationStatusData':
              result = await input.audit.integrationStatus(brand, user, scalar('oid'), query);
              break;
            case 'getAuditLog': {
              const params = Object.assign(new IntegrationAuditParams(), {
                oid: scalar('oid'),
                page: integer(query.page, 1),
                pageSize: integer(query.pageSize, 20),
                dateFrom: date(query.dateFrom, 'dateFrom'),
                dateTo: date(query.dateTo, 'dateTo'),
              });
              if (query.status !== undefined) {
                const status = scalar('status');
                if (!Object.values(IntegrationAuditStatus).includes(status as IntegrationAuditStatus))
                  throw new QueryInputError('Invalid status parameter.');
                params.status = status as IntegrationAuditStatus;
              }
              if (params.dateFrom && params.dateTo && params.dateFrom > params.dateTo)
                throw new QueryInputError('dateFrom must precede dateTo.');
              const found = await input.audit.integrationLog(brand, user, scalar('oid'), params);
              result = Object.assign(new ListAPIResponse(), {
                summary: { numFound: found.total, page: params.page },
                records: found.rows,
              });
              break;
            }
            case 'search': {
              const type = scalar('type');
              const core = type
                ? (await singleHttpResult(input.recordTypes.get(brand, type)))?.searchCore
                : scalar('core', 'default');
              if (type && !core) throw new QueryInputError('Record Type provided is not valid');
              const normalized = normalizeSearchQuery(query);
              const entries = (name: string) =>
                Object.entries(normalized[name] as Record<string, unknown>).map(([name, value]) => {
                  if (
                    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
                    (value != null && typeof value !== 'string' && typeof value !== 'number')
                  )
                    throw new QueryInputError('Invalid search field');
                  return { name, value: value as string | number | null };
                });
              result = await input.search.searchFuzzy(
                core,
                type,
                scalar('workflow'),
                scalar('searchStr'),
                entries('exactNames'),
                entries('facetNames'),
                brand,
                user,
                user.roles,
                input.returnFields
              );
              break;
            }
            default:
              throw new Error('Unbound query read: ' + route.action);
          }
          // The SIEM controller shares getConfig's name with report configuration.
          if (assistance) {
            const limit = NAMED_QUERY_PREVIEW_LIMITS.responseBytes;
            if (!browserReport && boundedJsonBytes({ data: result }, limit) > limit) throw new NamedQueryAssistanceError('RESPONSE_LIMIT', 413);
            res.set(assistanceHeaders).json(apiVersion(req) === '2.0' ? { data: result, meta: {} } : result);
            return;
          }
          sendApiData(req, res, result);
        } catch (error) {
          if (browserReport && error instanceof NamedQueryParameterError &&
              ['getResults', 'downloadCSV', 'previewConfig'].includes(route.action)) {
            // Only expose the two parameter diagnostics produced by the database query parser.
            const safe = /^[A-Za-z0-9_.-]{1,128} (?:must be a valid JSON object|contains an unsafe query parameter)$/.test(error.message);
            return sendQueryRefusal(req, res, 400, { detail: safe ? error.message : 'invalid-query-params' });
          }
          if (browserReport) recordHttpFailure(req, undefined, 'Report request failed');
          const execution = route.action === 'executeNamedQuery';
          if (execution || assistance || route.action === 'getResults' || route.action === 'downloadCSV') {
            const failure = !execution && input.graphqlReportError && error instanceof input.graphqlReportError
              ? error : queryRefusal(error, input.queryErrors, !execution);
            if (failure && !execution && !assistance && !(error instanceof Error && 'status' in error))
              return sendApiData(req, res, { status: false, message: failure.code });
            if (failure) return sendQueryRefusal(req, res, failure.status, { code: failure.code });
          }
          if (assistance) {
            if (error instanceof NamedQueryAssistanceError)
              return sendQueryRefusal(req, res, error.status, { code: error.code });
            if (input.fieldDescriptionError && error instanceof input.fieldDescriptionError)
              return sendQueryRefusal(req, res, error.code === 'FORBIDDEN' ? 403 : 400, { code: error.code });
            if (input.reportConfigError && error instanceof input.reportConfigError)
              return sendQueryRefusal(req, res, error.status, { code: 'INVALID_REPORT' });
            return sendQueryRefusal(req, res, 500, { code: 'ASSISTANCE_UNAVAILABLE' });
          }
          const { status, message } = queryFailure(error, input.reportConfigError);
          if (browserReport)
            sendApiData(req, res, { status: false, message }, route.action === 'downloadCSV' ? 200 : status);
          else sendApiErrors(req, res, status, [{ detail: message }]);
        }
      })
    );
  }
}
