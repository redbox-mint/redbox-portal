import { savedGridContext } from './savedGrids.js';
import { SavedGridError, savedGridId, savedGridListOptions } from '../../services/SavedGridService.js';
import { GraphqlReportError } from '../../services/reports/graphql.js';
import {
  GraphqlNamedQueryExecutionError,
  GRAPHQL_NAMED_QUERY_ROWS,
} from '../../services/named-query/graphql-execution.js';
import { GraphqlNamedQueryInputError } from '../../services/named-query/graphql-input.js';
import { GraphqlNamedQueryValidationError, graphqlDiagnostic } from '../../services/named-query/graphql-validation.js';
import { NamedQueryDefinitionError } from '../../services/named-query/definition.js';
import {
  NamedQueryUpdateConflictError,
  NamedQueryUpdateConfirmationError,
} from '../../services/named-query/update-review.js';
import { userFromActor } from '../actors.js';
import type { NamedQueryEditor } from '../../queries/NamedQueryEditor.js';
import type { NamedQueryPreviewRequest } from '@researchdatabox/sails-ng-common';
import {
  boundedJsonBytes,
  NamedQueryAssistanceError,
  NAMED_QUERY_PREVIEW_LIMITS,
} from '../../utilities/NamedQueryPreview.js';
import { FieldDescriptionError } from '../../recordSchema/FieldDescriptions.js';
import { assertNamedQueryParameterSafe, NamedQueryParameterError } from '../../queries/namedQueryParameters.js';
import { ReportConfig } from '../../model/config/ReportConfig.js';
import type { Services as NamedQueries } from '../../queries/NamedQueries.js';
import { Services as Reports, type ReportConfigDto } from '../../queries/Reports.js';
import type { HarvestHistory } from '../../queries/HarvestHistory.js';
import type { SiemReads } from '../../queries/SiemReads.js';
import { AuditReadError, type RecordAuditViews } from '../../queries/RecordAuditViews.js';
import type { SolrReads } from '../../queries/SolrReads.js';
import type { RecordTypes } from '../../recordTypes/index.js';
import { UserModel } from '../../model/storage/UserModel.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { ListAPIResponse } from '../../model/ListAPIResponse.js';
import { IntegrationAuditParams } from '../../IntegrationAuditParams.js';
import { IntegrationAuditStatus } from '../../model/storage/IntegrationAuditModel.js';
import { normalizeSiemConfiguration } from '../../configmodels/SiemConfiguration.js';
import { normalizeSearchQuery } from '../../api-routes/groups/search-query.js';
import {
  referenceData,
  referenceErrors,
  referenceValue as singleHttpResult,
  type ReferenceRequest,
  type ReferenceResult,
} from './reference.js';
import type { ValidatedApiRouteRequest } from '../../api-routes/validation.js';
import { create as attachment } from 'content-disposition';
export interface QueryReadInput {
  readonly editor: NamedQueryEditor;
  readonly rootContext: string;
  readonly queries: Pick<
    NamedQueries.NamedQueryService,
    | 'reviewUpdate'
    | 'list'
    | 'getUsage'
    | 'getSupportedCollections'
    | 'getNamedQueryConfig'
    | 'performNamedQueryFromConfig'
  >;
  readonly reports: Pick<
    Reports.Reports,
    | 'get'
    | 'getReportDto'
    | 'getResults'
    | 'getCSVResult'
    | 'listConfigs'
    | 'getConfig'
    | 'previewConfig'
    | 'validateConfig'
    | 'describeQuery'
  >;
  readonly harvest: Pick<
    HarvestHistory,
    'getStatistics' | 'listRuns' | 'getRun' | 'runExists' | 'listRunEvents' | 'listRunChunks'
  >;
  readonly siem: Pick<SiemReads, 'queryEvents' | 'getDeliveryStatus'>;
  readonly audit: Pick<
    RecordAuditViews,
    'audit' | 'permissions' | 'integrationAudit' | 'integrationStatus' | 'integrationLog'
  >;
  readonly search: Pick<SolrReads, 'searchFuzzy'>;
  readonly recordTypes: Pick<RecordTypes, 'get'>;
  readonly returnFields: string[];
  siemConfig(brandId: string): Promise<unknown>;
}
class QueryInputError extends Error {
  public readonly status = 400;
}
/** The retained adapter returns this request-level refusal before report failures. */
class QueryActorRequiredError extends Error {}
export function namedQueryRequestCaller(request: ReferenceRequest) {
  const actor = requireQueryActor(request);
  const user = userFromActor(actor);
  return {
    brand: Object.assign(new BrandingModel(), request.context.brand),
    portal: request.context.portal,
    user: { ...user },
    roles: user.roles,
  };
}

export function namedQueryError(
  request: ReferenceRequest,
  error: unknown,
  saving = false
): ReferenceResult | undefined {
  let status: number;
  let detail: string;
  let meta: Record<string, unknown> | undefined;
  if (error instanceof NamedQueryUpdateConflictError || error instanceof NamedQueryUpdateConfirmationError) {
    status = 409;
    detail = error.message;
    if (error instanceof NamedQueryUpdateConfirmationError) meta = { review: error.review };
  } else if (error instanceof GraphqlNamedQueryValidationError || error instanceof GraphqlNamedQueryInputError) {
    status = error instanceof GraphqlNamedQueryInputError || saving ? 400 : 422;
    const diagnostics =
      error instanceof GraphqlNamedQueryValidationError
        ? error.diagnostics
        : [graphqlDiagnostic(error.code, error.field, 'Provide a value that satisfies the declared input type.')];
    meta = { diagnostics };
    const first = diagnostics[0];
    detail = first ? first.field.slice(0, 256) + ': ' + first.reason.slice(0, 512) : error.code;
  } else if (error instanceof NamedQueryDefinitionError) {
    status = 400;
    detail = error.code;
  } else if (
    error instanceof GraphqlNamedQueryExecutionError ||
    error instanceof GraphqlReportError ||
    error instanceof SavedGridError
  ) {
    status = error.status;
    detail = error.code;
  } else return undefined;
  const response = referenceErrors(request, status, [{ code: error.code, detail }]);
  return meta && response.body && typeof response.body === 'object' && 'meta' in response.body
    ? { ...response, body: { ...response.body, meta } }
    : response;
}
function requireQueryActor(request: ReferenceRequest) {
  const actor = request.context.actor;
  if (!actor) throw new QueryActorRequiredError();
  return actor;
}
/** Only domain-owned validation/refusal errors carry public diagnostics. */
function queryFailure(error: unknown): { status: number; message: string } {
  if (
    (error instanceof NamedQueryParameterError ||
      error instanceof QueryInputError ||
      error instanceof AuditReadError ||
      error instanceof Reports.ReportConfigServiceError) &&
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

export function queryReadFailure(
  request: ReferenceRequest,
  error: unknown,
  browserReport = false,
  download = false
): ReferenceResult {
  const refusal = namedQueryError(request, error);
  if (refusal) {
    if (browserReport && (error instanceof GraphqlReportError || error instanceof GraphqlNamedQueryExecutionError)) {
      request.recordFailure?.();
      return { ...referenceData(request, { status: false, message: error.code }), status: refusal.status };
    }
    return refusal;
  }
  if (error instanceof QueryActorRequiredError)
    return referenceErrors(request, 403, [{ detail: 'view-error-no-permissions' }]);
  if (browserReport) request.recordFailure?.();
  const { status, message } = queryFailure(error);
  return browserReport
    ? {
        ...referenceData(request, { status: false, message }),
        status: download && !(error instanceof NamedQueryParameterError) ? 200 : status,
      }
    : referenceErrors(request, status, [{ detail: message }]);
}
// The preview posts a report definition and sends its filter values in the
// query string. A filter called "title" must never inherit the report title.
const reportDefinitionFields = new Set<string>([
  'name',
  'title',
  'reportSource',
  'databaseQuery',
  'solrQuery',
  'filter',
  'columns',
  'readOnly',
  'readOnlyReason',
  'canEdit',
  'canDelete',
  'canPreview',
] satisfies (keyof ReportConfigDto)[]);

function prepare(request: ReferenceRequest, valid: ValidatedApiRouteRequest, preview = false, recordAudit = false) {
  const query = valid.query,
    body = valid.body;
  // Reject structured values before they reach query paths, dates, or report templates.
  const scalar = (name: string, fallback = '', predicate = false) => {
    // Legacy custom filters retain path > body > query precedence.
    const previewBody =
      preview && !reportDefinitionFields.has(name) && body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)[name]
        : undefined;
    const value = request.params[name] ?? previewBody ?? query[name] ?? fallback;
    if (predicate) assertNamedQueryParameterSafe(name, { type: 'string' }, value);
    if (typeof value !== 'string' || [...value].some(character => character.charCodeAt(0) < 32))
      throw new QueryInputError('Invalid parameter: ' + name);
    return value;
  };
  if (recordAudit) {
    for (const key of Object.keys(query)) scalar(key);
    integer(query.page, 1);
    integer(query.pageSize, 20);
  }
  const parameters = { param: (name: string) => scalar(name, '', true) || undefined };
  const { brand: snapshot, portal } = request.context;
  const actor = requireQueryActor(request);
  const brand = Object.assign(new BrandingModel(), snapshot);
  const user = Object.assign(new UserModel(), {
    ...actor,
    type: actor.type ?? '',
    name: actor.name ?? '',
    email: actor.email ?? '',
    roles: actor.roles.map(r => ({
      id: r.id,
      branding: Object.assign(new BrandingModel(), { id: r.brandId }),
      name: r.name ?? '',
      users: [],
    })),
  });

  return { query, body, scalar, parameters, brand, user, portal };
}

export async function listConfigs(
  input: Pick<QueryReadInput, 'reports'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { brand } = prepare(request, valid, false, false);
  let result: unknown;
  result = await input.reports.listConfigs(brand);

  return referenceData(request, result);
}

export async function getConfig(
  input: Pick<QueryReadInput, 'reports'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest,
  browserReport = false
): Promise<ReferenceResult> {
  const { scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;
  result = await input.reports.getConfig(brand, scalar('name'));
  if (!result) {
    if (browserReport)
      return { ...referenceData(request, { status: false, message: 'Report not found' }), status: 404 };
    else return referenceErrors(request, 404, [{ title: 'Report not found' }]);
  }

  return referenceData(request, result);
}

type EditorAction =
  | 'savedExplorations'
  | 'prepareSavedExploration'
  | 'preparePromotion'
  | 'reviewUpdate'
  | 'graphqlSchema'
  | 'schemaTargets'
  | 'describeFields'
  | 'describeSaved'
  | 'validateDraft'
  | 'previewDraft'
  | 'describeDraft'
  | 'validateConfig'
  | 'describeQuery'
  | 'previewConfig';

export async function assist(
  input: Pick<QueryReadInput, 'editor' | 'reports'> & Partial<Pick<QueryReadInput, 'queries'>>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest,
  action: EditorAction
): Promise<ReferenceResult> {
  const { body, parameters, brand, portal, user, scalar } = prepare(request, valid, action === 'previewConfig');
  const caller = { brand, user: { ...user } };
  const recordType = scalar('recordType');
  const stage = scalar('stage');
  const guidance = recordType ? { recordType, ...(stage ? { stage } : {}) } : undefined;
  const editor = input.editor;
  const draft = body as NamedQueryPreviewRequest;
  const run = () => {
    switch (action) {
      case 'graphqlSchema':
        return editor.graphqlSchema(brand, portal, caller);
      case 'reviewUpdate': {
        if (!input.queries) throw new NamedQueryAssistanceError('FORBIDDEN', 403);
        return input.queries.reviewUpdate(brand, scalar('name'), draft.definition, namedQueryRequestCaller(request));
      }
      case 'preparePromotion':
        return editor.preparePromotion(
          (body as { exploration?: unknown })?.exploration,
          savedGridContext(request).caller
        );
      case 'prepareSavedExploration':
        return editor.prepareSavedExploration(body, savedGridContext(request).caller);
      case 'savedExplorations': {
        const { caller: viewer } = savedGridContext(request);
        const { q, mode, after } = valid.query;
        const options = savedGridListOptions.safeParse({ q, mode });
        if (!options.success || (after !== undefined && !savedGridId.safeParse(after).success))
          throw new SavedGridError(400, 'invalid-definition');
        return editor.savedExplorations(viewer, typeof after === 'string' ? after : undefined, options.data);
      }
      case 'schemaTargets':
        return editor.schemaTargets(brand, caller);
      case 'describeFields':
        return editor.describeFields(brand, portal, caller, { collectionName: scalar('collectionName'), ...guidance });
      case 'describeSaved':
        return editor.describeSaved(brand, portal, caller, scalar('name'), guidance);
      case 'validateDraft':
        return editor.validateDraft(brand, portal, caller, draft);
      case 'previewDraft':
        return editor.previewDraft(brand, portal, caller, draft);
      case 'describeDraft':
        return editor.describeDraft(brand, portal, caller, draft);
      case 'describeQuery':
        return input.reports.describeQuery(
          brand,
          portal,
          caller,
          scalar('name'),
          scalar('property'),
          scalar('multivalue') === 'true',
          guidance,
          editor
        );
      case 'validateConfig':
        return input.reports.validateConfig(brand, portal, caller, body, editor);
      case 'previewConfig':
        return input.reports.previewConfig(
          brand,
          body as ReportConfigDto,
          parameters,
          { portal, caller, graphqlCaller: namedQueryRequestCaller(request) },
          editor
        );
    }
  };
  const result = await run();
  const limit = NAMED_QUERY_PREVIEW_LIMITS.responseBytes;
  if (boundedJsonBytes({ data: result, meta: {} }, limit) > limit)
    throw new NamedQueryAssistanceError('RESPONSE_LIMIT', 413);
  return referenceData(request, result, { 'Cache-Control': 'no-store' });
}

export function assistanceFailure(request: ReferenceRequest, error: unknown): ReferenceResult {
  const known = error instanceof NamedQueryAssistanceError || error instanceof FieldDescriptionError;
  const result = known
    ? referenceErrors(
        request,
        error instanceof NamedQueryAssistanceError ? error.status : error.code === 'FORBIDDEN' ? 403 : 400,
        [{ code: error.code, detail: error.code }]
      )
    : queryReadFailure(request, error);
  return { ...result, headers: { ...result.headers, 'Cache-Control': 'no-store' } };
}

export async function get(
  input: Pick<QueryReadInput, 'reports'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;

  const report = await input.reports.get(brand, scalar('name'));
  if (!report) {
    return referenceErrors(request, 404, [{ title: 'Report not found' }]);
  }
  result = await input.reports.getReportDto(Object.assign(new ReportConfig(), report), brand);

  return referenceData(request, result);
}

export async function getResults(
  input: Pick<QueryReadInput, 'reports'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, parameters, brand, user } = prepare(request, valid, false, false);
  let result: unknown;

  const start = integer(query.start, 0, 0),
    rows = integer(query.rows, 10);
  const chronicle = { addInfo: request.observe };
  chronicle?.addInfo?.({ reportName: scalar('name'), reportPagingStart: start, reportPagingRows: rows });
  try {
    const found = await input.reports.getResults(
      brand,
      scalar('name'),
      parameters,
      start,
      rows,
      user,
      namedQueryRequestCaller(request)
    );
    result = found ? { ...found, success: true } : { status: false, message: null };
    if (found)
      chronicle?.addInfo?.({
        reportResultPage: {
          total: found.total,
          pageNum: found.pageNum,
          recordPerPage: found.recordsPerPage,
          recordCount: found.records?.length ?? 0,
          success: true,
        },
      });
  } catch (error) {
    if (
      error instanceof QueryInputError ||
      error instanceof NamedQueryParameterError ||
      namedQueryError(request, error)
    )
      throw error;
    request.recordFailure?.();
    result = { status: false, message: queryFailure(error).message };
  }

  return referenceData(request, result);
}

export async function downloadCSV(
  input: { reports: Pick<QueryReadInput['reports'], 'getCSVResult'> },
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { scalar, parameters, brand, portal, user } = prepare(request, valid, false, false);
  request.observe?.({ reportName: scalar('name') });
  // The route policies have already resolved the brand and portal. CSV links
  // must use that context even if a query parameter has the same name.
  const csv = await input.reports.getCSVResult(
    brand,
    scalar('name'),
    {
      param(name) {
        if (name === 'branding') return brand.name;
        if (name === 'portal') return portal;
        return parameters.param(name);
      },
    },
    undefined,
    undefined,
    user,
    namedQueryRequestCaller(request)
  );
  return {
    kind: 'text',
    status: 200,
    headers: { 'Content-Disposition': attachment(scalar('name') + '.csv'), 'Content-Type': 'text/csv; charset=utf-8' },
    body: csv,
  };
}

export async function executeNamedQuery(
  input: Pick<QueryReadInput, 'queries'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;

  const config = await input.queries.getNamedQueryConfig(brand, scalar('queryName'));
  if (!config) {
    return referenceErrors(request, 400, [{ title: 'Named query not found' }]);
  }
  const caller = namedQueryRequestCaller(request);
  result = await input.queries.performNamedQueryFromConfig(
    config,
    { ...query },
    brand,
    integer(query.start, 0, 0),
    config.source === 'graphql' ? integer(query.rows, GRAPHQL_NAMED_QUERY_ROWS) : integer(query.rows, 10, 1, 100),
    caller.user,
    undefined,
    caller
  );

  return referenceData(request, result);
}

export async function listQueries(
  input: Pick<QueryReadInput, 'queries' | 'editor'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { brand } = prepare(request, valid, false, false);
  const [queries, usage] = await Promise.all([input.queries.list(brand), input.queries.getUsage(brand)]);
  const decorated = await input.editor.withSources(brand, request.context.portal, queries);
  return referenceData(
    request,
    decorated.map(query => ({ ...query, usedBy: usage[query.name ?? ''] ?? [] }))
  );
}

export async function getCollections(
  input: Pick<QueryReadInput, 'queries'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const {} = prepare(request, valid, false, false);
  let result: unknown;
  result = input.queries.getSupportedCollections();

  return referenceData(request, result);
}

export async function getQuery(
  input: Pick<QueryReadInput, 'queries' | 'editor'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query: _query, scalar, brand } = prepare(request, valid, false, false);
  const result = await input.queries.getNamedQueryConfig(brand, scalar('name'));
  if (!result) {
    return referenceErrors(request, 404, [{ detail: `Named query '${scalar('name')}' not found` }]);
  }

  const usage = await input.queries.getUsage(brand);
  const [decorated] = await input.editor.withSources(brand, request.context.portal, [result]);
  return referenceData(request, { ...decorated, usedBy: usage[scalar('name')] ?? [] });
}

async function queryListRuns(
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest,
  resource: 'runs' | 'events' | 'chunks'
): Promise<ReferenceResult> {
  const { query, scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;

  const page = integer(query.page, 1);
  const pageSize = Math.min(integer(query.pageSize, 20), 100);
  const dateFrom = date(query.dateFrom, 'dateFrom');
  const dateTo = date(query.dateTo, 'dateTo');
  if (dateFrom && dateTo && dateFrom > dateTo) throw new QueryInputError('dateFrom must precede dateTo.');
  if (resource !== 'runs' && !(await input.harvest.runExists(brand, scalar('id')))) {
    return referenceErrors(request, 404, [{ detail: 'Harvest run not found.' }]);
  }
  const args = { ...query, page, pageSize, dateFrom, dateTo };
  const found =
    resource === 'runs'
      ? await input.harvest.listRuns(brand, args)
      : resource === 'chunks'
        ? await input.harvest.listRunChunks(brand, scalar('id'), { page, pageSize })
        : await input.harvest.listRunEvents(brand, scalar('id'), args);
  result = Object.assign(new ListAPIResponse(), {
    summary: { numFound: found.total, page, start: (page - 1) * pageSize },
    records: found.rows,
  });

  return referenceData(request, result);
}
export const listRuns = (
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
) => queryListRuns(input, request, valid, 'runs');
export const listRunEvents = (
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
) => queryListRuns(input, request, valid, 'events');

export const listRunChunks = (
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
) => queryListRuns(input, request, valid, 'chunks');

export async function getStatistics(
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { brand } = prepare(request, valid, false, false);
  return referenceData(request, await input.harvest.getStatistics(brand));
}

export async function getRun(
  input: Pick<QueryReadInput, 'harvest'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;
  result = await input.harvest.getRun(brand, scalar('id'));
  if (!result) {
    return referenceErrors(request, 404, [{ detail: 'Harvest run not found.' }]);
  }

  return referenceData(request, result);
}

async function queryGetEvents(
  input: Pick<QueryReadInput, 'siem'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest,
  delivery = false
): Promise<ReferenceResult> {
  const { query, scalar, brand } = prepare(request, valid, false, false);
  let result: unknown;

  const args: Record<string, unknown> = {
    brandId: brand.id,
    limit: integer(query.limit, 50, 1, 500),
    skip: integer(query.offset, 0, 0),
  };
  const fields = !delivery
    ? ['eventType', 'category', 'severity', 'deliveryState']
    : ['eventId', 'destinationId', 'status'];
  for (const field of fields) if (query[field] !== undefined) args[field] = scalar(field);
  const start = date(query.startDate, 'startDate');
  const end = date(query.endDate, 'endDate');
  if (start && end && start > end) throw new QueryInputError('startDate must precede endDate.');
  const dateField = !delivery ? 'occurredAt' : 'startedAt';
  if (start) args[dateField + 'Start'] = start.toISOString();
  if (end) args[dateField + 'End'] = end.toISOString();
  result = !delivery ? await input.siem.queryEvents(args) : await input.siem.getDeliveryStatus(args);

  return referenceData(request, result);
}
export const getEvents = (
  input: Pick<QueryReadInput, 'siem'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
) => queryGetEvents(input, request, valid, false);
export const getDeliveryStatus = (
  input: Pick<QueryReadInput, 'siem'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
) => queryGetEvents(input, request, valid, true);

export function rawRecordAuditUrl(rootContext: string, brand: string, portal: string, oid: string): string {
  const root = rootContext.split('/').filter(Boolean);
  return (
    '/' +
    [
      ...root,
      encodeURIComponent(brand),
      encodeURIComponent(portal),
      'api',
      'records',
      'audit',
      encodeURIComponent(oid),
    ].join('/')
  );
}

export async function getAuditData(
  input: Pick<QueryReadInput, 'audit' | 'rootContext'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand, user, portal } = prepare(request, valid, false, true);
  const oid = scalar('oid');
  const url = rawRecordAuditUrl(input.rootContext, brand.name, portal, oid);
  return referenceData(request, await input.audit.audit(brand, user, oid, query, url));
}

export async function getPermissionsData(
  input: Pick<QueryReadInput, 'audit'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { scalar, brand, user } = prepare(request, valid, false, true);
  let result: unknown;
  result = await input.audit.permissions(brand, user, scalar('oid'));

  return referenceData(request, result);
}

export async function getIntegrationAuditData(
  input: Pick<QueryReadInput, 'audit'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand, user } = prepare(request, valid, false, true);
  let result: unknown;
  result = await input.audit.integrationAudit(brand, user, scalar('oid'), query);

  return referenceData(request, result);
}

export async function getIntegrationStatusData(
  input: Pick<QueryReadInput, 'audit'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand, user } = prepare(request, valid, false, true);
  let result: unknown;
  result = await input.audit.integrationStatus(brand, user, scalar('oid'), query);

  return referenceData(request, result);
}

export async function getAuditLog(
  input: Pick<QueryReadInput, 'audit'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand, user } = prepare(request, valid, false, false);
  let result: unknown;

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

  return referenceData(request, result);
}

export async function search(
  input: Pick<QueryReadInput, 'recordTypes' | 'returnFields' | 'search'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { query, scalar, brand, user } = prepare(request, valid, false, false);
  let result: unknown;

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

  return referenceData(request, result);
}

export async function getSiemConfig(
  input: Pick<QueryReadInput, 'siemConfig'>,
  request: ReferenceRequest,
  valid: ValidatedApiRouteRequest
): Promise<ReferenceResult> {
  const { brand } = prepare(request, valid);
  return referenceData(request, normalizeSiemConfiguration((await input.siemConfig(brand.id)) ?? {}));
}
