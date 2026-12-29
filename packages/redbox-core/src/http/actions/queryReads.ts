import { assertNamedQueryParameterSafe, NamedQueryParameterError } from '../../queries/namedQueryParameters';
import { boundedJsonBytes, NAMED_QUERY_PREVIEW_LIMITS, NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview';
import type { GraphqlReportError } from '../../services/reports/graphql';
import type { FieldDescriptionError } from '../../services/FieldDescriptionsService';
import { userFromActor } from '../actors';
import type { createExplorerLinks } from '../../services/named-query/explorer-links';
import { ReportConfig } from '../../model/config/ReportConfig';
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
import { normalizeSearchQuery } from '../../api-routes/groups/search-query';
import { GraphqlNamedQueryInputError } from '../../services/named-query/graphql-input';
import type { GraphqlNamedQueryExecutionError } from '../../services/named-query/graphql-execution';
import type { GraphqlNamedQueryValidationError } from '../../services/named-query/graphql-validation';
import { safeApiVersion as apiVersion, apiNoCacheHeaders } from '../apiResponses';
import { referenceData, referenceErrors, referenceValue as singleHttpResult, jsonResult, type ReferenceResult } from './reference';
import type { ReadFacts } from './readFacts';
import type { ValidatedApiRouteRequest } from '../../api-routes/validation';
import { create as attachment } from 'content-disposition';

const assistanceHeaders = { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' };
export function refusal(req: ReadFacts, status: number, error: { code?: string; detail?: string }) {
  const title = error.code;
  return jsonResult(apiVersion(req) === '2.0'
    ? { errors: [{ ...error, ...(title ? { title } : {}), status: String(status) }], meta: {} }
    : { message: title ?? error.detail }, status, assistanceHeaders);
}

interface QueryErrorTypes {
  execution: typeof GraphqlNamedQueryExecutionError;
  validation: typeof GraphqlNamedQueryValidationError;
}

function queryRefusal(error: unknown, types: QueryErrorTypes, report = false) {
  if (error instanceof GraphqlNamedQueryInputError) return { status: report ? 422 : 400, code: error.code };
  if (types && error instanceof types.validation) return { status: 422, code: error.code };
  if (types && error instanceof types.execution) return { status: error.status, code: error.code };
  if (!report && error instanceof NamedQueryParameterError) return { status: error.status, code: 'invalid-query-params' };
  return undefined;
}

const graphqlRows: typeof import('../../services/named-query/graphql-execution').GRAPHQL_NAMED_QUERY_ROWS = 25;
export interface QueryReadInput {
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
  readonly rootContext?: string;
}
class QueryInputError extends Error {
  public readonly status = 400;
}
/** Only domain-owned validation/refusal errors carry public diagnostics. */
function queryFailure(error: unknown, reportConfigError?: typeof Reports.ReportConfigServiceError): { status: number; message: string } {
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
type ReportErrors = Pick<QueryReadInput, 'queryErrors' | 'graphqlReportError' | 'fieldDescriptionError' | 'reportConfigError'>;
export type ApiReportReadInput = ReportErrors & {
  readonly reports: Pick<QueryReadInput['reports'], 'listConfigs' | 'getConfig' | 'previewConfig' | 'validateConfig'>;
  readonly queries: Pick<QueryReadInput['queries'], 'getNamedQueryConfig' | 'performNamedQueryFromConfig'>;
};
export type ReportReadInput = ReportErrors & {
  readonly reports: Omit<QueryReadInput['reports'], 'validateConfig'>;
};
export type ApiNamedQueryReadInput = Pick<QueryReadInput, 'explorerSources'> & {
  readonly queries: Omit<QueryReadInput['queries'], 'performNamedQueryFromConfig'>;
};
export type ApiHarvestRunReadInput = Pick<QueryReadInput, 'harvest'>;
export type ApiSiemReadInput = Pick<QueryReadInput, 'siem' | 'siemConfig'>;
export type ApiSearchReadInput = Pick<QueryReadInput, 'search' | 'recordTypes' | 'returnFields'>;
export type ApiIntegrationAuditReadInput = {
  readonly audit: Pick<QueryReadInput['audit'], 'integrationLog'>;
};
export type RecordAuditReadInput = Pick<QueryReadInput, 'rootContext'> & {
  readonly audit: Omit<QueryReadInput['audit'], 'integrationLog'>;
};

// The controller discriminates the two getConfig actions. Each action can only
// reach ports supplied by its own controller, even in a combined read/write binding.
type Target<C extends string, A extends string, I> = {
  readonly controller: C;
  readonly action: A;
  readonly input: I;
};
export type QueryTarget =
  | Target<'webservice/ReportController', 'executeNamedQuery' | 'listConfigs' | 'previewConfig' | 'getConfig' | 'validateConfig', ApiReportReadInput>
  | Target<'ReportController', 'listConfigs' | 'previewConfig' | 'getConfig' | 'get' | 'getResults' | 'downloadCSV', ReportReadInput>
  | Target<'webservice/NamedQueryController', 'listQueries' | 'getCollections' | 'getQuery', ApiNamedQueryReadInput>
  | Target<'webservice/HarvestRunController', 'listRuns' | 'getRun' | 'listRunEvents' | 'getStatistics' | 'listRunChunks', ApiHarvestRunReadInput>
  | Target<'webservice/SiemController', 'getConfig' | 'getEvents' | 'getDeliveryStatus', ApiSiemReadInput>
  | Target<'webservice/SearchController', 'search', ApiSearchReadInput>
  | Target<'webservice/IntegrationAuditController', 'getAuditLog', ApiIntegrationAuditReadInput>
  | Target<'RecordAuditController', 'getAuditData' | 'getPermissionsData' | 'getIntegrationAuditData' | 'getIntegrationStatusData', RecordAuditReadInput>;

export async function queryRead(req: ReadFacts, valid: ValidatedApiRouteRequest,
  route: QueryTarget): Promise<ReferenceResult> {
  const { params, query, body } = valid;
  const browserReport = route.controller === 'ReportController';
  const assistance = route.action === 'previewConfig' || route.action === 'validateConfig';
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
    param: (name: string) => {
      if (route.action === 'previewConfig') {
        const value = req.query[name];
        if (value == null || typeof value === 'string') return value;
        throw new NamedQueryParameterError('invalid-query-params');
      }
      assertNamedQueryParameterSafe(name, { type: 'string' }, params[name] ?? query[name]);
      return scalar(name) || undefined;
    },
  };
  const { brand: snapshot, actor, portal } = req.context;
  if (!actor) {
    return referenceErrors(req, 403, [{ detail: 'view-error-no-permissions' }]);
  }
  const brand = Object.assign(new BrandingModel(), snapshot);
  const user = userFromActor(actor);
  const caller = req.verifiedCaller(brand, portal, { ...user });
  const scope = { brandId: String(brand.id), portal };
  let result: unknown;
  switch (route.action) {
    case 'listConfigs':
      result = await route.input.reports.listConfigs(brand);
      break;
    case 'getConfig':
      if (route.controller === 'webservice/SiemController') {
        result = normalizeSiemConfiguration((await route.input.siemConfig(brand.id)) ?? {});
        break;
      }
      result = await route.input.reports.getConfig(brand, scalar('name'));
      if (!result) {
        if (browserReport) return { ...referenceData(req, { status: false, message: 'Report not found' }), status: 404 };
        else return referenceErrors(req, 404, [{ title: 'Report not found' }]);
      }
      break;
    case 'validateConfig':
      result = await route.input.reports.validateConfig(brand, portal, { brand, user }, body);
      break;
    case 'previewConfig':
      result = await route.input.reports.previewConfig(brand, body as ReportConfigDto, parameters, {
        portal, caller: { brand, user }, graphqlCaller: caller,
      });
      break;
    case 'get': {
      const report = await route.input.reports.get(brand, scalar('name'));
      if (!report) {
        return referenceErrors(req, 404, [{ title: 'Report not found' }]);
      }
      result = await route.input.reports.getReportDto(Object.assign(new ReportConfig(), report), brand);
      break;
    }
    case 'getResults': {
      const start = integer(query.start, 0, 0),
        rows = integer(query.rows, 10);

      req.observe?.({ reportName: scalar('name'), reportPagingStart: start, reportPagingRows: rows });
      try {
        const found = await route.input.reports.getResults(brand, scalar('name'), parameters, start, rows, user, caller);
        result = found ? { ...found, success: true } : { status: false, message: null };
        if (found)
          req.observe?.({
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
        if ((route.input.graphqlReportError && error instanceof route.input.graphqlReportError) ||
            queryRefusal(error, route.input.queryErrors, true)) throw error;
        req.recordFailure?.();
        result = { status: false, message: queryFailure(error, route.input.reportConfigError).message };
      }
      break;
    }
    case 'downloadCSV': {
      req.observe?.({ reportName: scalar('name') });
      const csv = await route.input.reports.getCSVResult(brand, scalar('name'), parameters, 0, undefined, user, caller);
      return { kind: 'text', status: 200, body: csv, headers: {
        'Content-Disposition': attachment(scalar('name') + '.csv'), 'Content-Type': 'text/csv; charset=utf-8',
      } };
    }
    case 'executeNamedQuery': {
      const config = await route.input.queries.getNamedQueryConfig(brand, scalar('queryName'));
      if (!config) {
        return referenceErrors(req, 400, [{ title: 'Named query not found' }]);
      }
      const graphql = config.source === 'graphql';
      result = await route.input.queries.performNamedQueryFromConfig(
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
      const queries = await route.input.explorerSources(scope, await route.input.queries.list(brand));
      const usage = await route.input.queries.getUsage(brand);
      result = queries.map(query => ({ ...query, usedBy: usage[query.name] ?? [] }));
      break;
    }
    case 'getCollections':
      result = route.input.queries.getSupportedCollections();
      break;
    case 'getQuery': {
      const saved = await route.input.queries.getNamedQueryConfig(brand, scalar('name'));
      if (!saved) {
        return referenceErrors(req, 404, [{ detail: `Named query '${scalar('name')}' not found` }]);
      }
      const usage = await route.input.queries.getUsage(brand);
      const [enriched] = await route.input.explorerSources(scope, [saved]);
      result = { ...enriched, usedBy: usage[scalar('name')] ?? [] };
      break;
    }
    case 'getStatistics':
      result = await route.input.harvest.getStatistics(brand);
      break;
    case 'listRunChunks':
    case 'listRuns':
    case 'listRunEvents': {
      const page = integer(query.page, 1);
      const pageSize = Math.min(integer(query.pageSize, 20), 100);
      const dateFrom = date(query.dateFrom, 'dateFrom');
      const dateTo = date(query.dateTo, 'dateTo');
      if (dateFrom && dateTo && dateFrom > dateTo) throw new QueryInputError('dateFrom must precede dateTo.');
      if (route.action !== 'listRuns' && !(await route.input.harvest.runExists(brand, scalar('id')))) {
        return referenceErrors(req, 404, [{ detail: 'Harvest run not found.' }]);
      }
      const args = { ...query, page, pageSize, dateFrom, dateTo };
      const found =
        route.action === 'listRuns'
          ? await route.input.harvest.listRuns(brand, args)
          : route.action === 'listRunChunks'
            ? await route.input.harvest.listRunChunks(brand, scalar('id'), { page, pageSize })
          : await route.input.harvest.listRunEvents(brand, scalar('id'), args);
      result = Object.assign(new ListAPIResponse(), {
        summary: { numFound: found.total, page, start: (page - 1) * pageSize },
        records: found.rows,
      });
      break;
    }
    case 'getRun':
      result = await route.input.harvest.getRun(brand, scalar('id'));
      if (!result) {
        return referenceErrors(req, 404, [{ detail: 'Harvest run not found.' }]);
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
          ? await route.input.siem.queryEvents(args)
          : await route.input.siem.getDeliveryStatus(args);
      break;
    }
    case 'getAuditData':
      result = await route.input.audit.audit(
        brand,
        user,
        scalar('oid'),
        query,
        `${req.baseUrl || route.input.rootContext || ''}/${brand.name}/${portal}/api/records/audit/${encodeURIComponent(scalar('oid'))}`
      );
      break;
    case 'getPermissionsData':
      result = await route.input.audit.permissions(brand, user, scalar('oid'));
      break;
    case 'getIntegrationAuditData':
      result = await route.input.audit.integrationAudit(brand, user, scalar('oid'), query);
      break;
    case 'getIntegrationStatusData':
      result = await route.input.audit.integrationStatus(brand, user, scalar('oid'), query);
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
      const found = await route.input.audit.integrationLog(brand, user, scalar('oid'), params);
      result = Object.assign(new ListAPIResponse(), {
        summary: { numFound: found.total, page: params.page },
        records: found.rows,
      });
      break;
    }
    case 'search': {
      const type = scalar('type');
      const core = type
        ? (await singleHttpResult(route.input.recordTypes.get(brand, type)))?.searchCore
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
      result = await route.input.search.searchFuzzy(
        core,
        type,
        scalar('workflow'),
        scalar('searchStr'),
        entries('exactNames'),
        entries('facetNames'),
        brand,
        user,
        user.roles,
        route.input.returnFields
      );
      break;
    }
    default:
      throw new Error('Unbound query read');
  }
  if (assistance) {
    const limit = NAMED_QUERY_PREVIEW_LIMITS.responseBytes;
    if (!browserReport && boundedJsonBytes({ data: result }, limit) > limit) throw new NamedQueryAssistanceError('RESPONSE_LIMIT', 413);
    return referenceData(req, result, assistanceHeaders);
  }
  return referenceData(req, result);
}

export function queryReadFailure(req: ReadFacts, error: unknown, route: QueryTarget): ReferenceResult {
  if (route.controller !== 'ReportController' && route.controller !== 'webservice/ReportController') {
    const { status, message } = queryFailure(error);
    return referenceErrors(req, status, [{ detail: message }]);
  }
  const input = route.input;
  const browserReport = route.controller === 'ReportController';
  const assistance = route.action === 'previewConfig' || route.action === 'validateConfig';
  if (browserReport && error instanceof NamedQueryParameterError &&
      ['getResults', 'downloadCSV', 'previewConfig'].includes(route.action)) {
    // Only expose the two parameter diagnostics produced by the database query parser.
    const safe = /^[A-Za-z0-9_.-]{1,128} (?:must be a valid JSON object|contains an unsafe query parameter)$/.test(error.message);
    return refusal(req, 400, { detail: safe ? error.message : 'invalid-query-params' });
  }
  if (browserReport) req.recordFailure?.();
  const execution = route.action === 'executeNamedQuery';
  if (execution || assistance || route.action === 'getResults' || route.action === 'downloadCSV') {
    const failure = !execution && input.graphqlReportError && error instanceof input.graphqlReportError
      ? error : queryRefusal(error, input.queryErrors, !execution);
    if (failure && !execution && !assistance && !(error instanceof Error && 'status' in error))
      return referenceData(req, { status: false, message: failure.code });
    if (failure) return refusal(req, failure.status, { code: failure.code });
  }
  if (assistance) {
    if (error instanceof NamedQueryAssistanceError)
      return refusal(req, error.status, { code: error.code });
    if (input.fieldDescriptionError && error instanceof input.fieldDescriptionError)
      return refusal(req, error.code === 'FORBIDDEN' ? 403 : 400, { code: error.code });
    if (input.reportConfigError && error instanceof input.reportConfigError)
      return refusal(req, error.status, { code: 'INVALID_REPORT' });
    return refusal(req, 500, { code: 'ASSISTANCE_UNAVAILABLE' });
  }
  const { status, message } = queryFailure(error, input.reportConfigError);
  if (browserReport)
    return { ...referenceData(req, { status: false, message }), status: route.action === 'downloadCSV' ? 200 : status };
  return referenceErrors(req, status, [{ detail: message }]);
}
