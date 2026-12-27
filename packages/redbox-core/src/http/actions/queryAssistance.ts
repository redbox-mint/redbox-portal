import type { NamedQueryPreviewRequest } from '@researchdatabox/sails-ng-common';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PathRules } from '../../authorization/PathRules';
import type { RecordGraphqlDisabledError } from '../../record-graphql/RecordGraphql';
import { PersistenceError } from '../../persistence/errors';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { Services as Editors } from '../../queries/NamedQueryEditor';
import type { Services as Queries } from '../../queries/NamedQueries';
import type { Services as Reports } from '../../queries/Reports';
import type { FieldDescriptionError } from '../../queries/FieldDescriptions';
import type { SavedGridError } from '../../queries/savedGrid';
import type { GraphqlReportError } from '../../services/reports/owned';
import type { graphqlDiagnostic } from '../../services/named-query/owned-validation';
import { GraphqlNamedQueryInputError } from '../../services/named-query/graphql-input';
import { NamedQueryDefinitionError } from '../../services/named-query/definition';
import {
  boundedJsonBytes, checkDraftBudget, NAMED_QUERY_PREVIEW_LIMITS as limits, NamedQueryAssistanceError,
} from '../../utilities/NamedQueryPreview';
import { userFromActor } from '../actors';
import type { ApiRouteDefinition } from '../../api-routes/types';
import type { ReadFacts } from './readFacts';
import type { QueryReadInput } from './queryReads';
import { jsonResult, type ReferenceResult } from './reference';
import { safeApiVersion } from '../apiResponses';
import { assistanceHeaders, queryRefusalBody, refuseQuery } from './queryRefusal';

export interface AssistanceInput extends Pick<QueryReadInput, 'queryErrors'> {
  editor: Pick<Editors.NamedQueryEditor, 'graphqlSchema' | 'schemaTargets' | 'describeFields' |
    'validateDraft' | 'describeDraft' | 'previewDraft' | 'describeSaved'>;
  queries: Pick<Queries.NamedQueryService, 'reviewUpdate'>;
  reports: Pick<Reports.Reports, 'describeQuery'>;
  rootContext?: string;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  graphqlDiagnostic: typeof graphqlDiagnostic;
  fieldDescriptionError: typeof FieldDescriptionError;
  graphqlDisabled: typeof RecordGraphqlDisabledError;
  graphqlReportError: typeof GraphqlReportError;
  reportConfigError: typeof Reports.ReportConfigServiceError;
  savedGridError: typeof SavedGridError;
}

export type NamedAssistance = Omit<AssistanceInput, 'reports' | 'reportConfigError' | 'graphqlReportError'>;
export type ReportAssistance = Omit<AssistanceInput, 'editor' | 'queries' | 'savedGridError' | 'graphqlDiagnostic'>;
type Assistance = NamedAssistance | ReportAssistance;

function failure(req: ReadFacts, input: Assistance, action: string, error: unknown) {
  const report = action === 'describeQuery';
  const review = action === 'reviewUpdate';
  const refuse = (status: number, code: string) => refuseQuery(req, status, { code });
  if (error instanceof input.graphqlDisabled) return refuse(503, error.code);
  if (review && error instanceof PersistenceError && error.code === 'named-query-compatibility')
    return refuse(400, 'INVALID_COLLECTION');
  if (error instanceof NamedQueryAssistanceError || error instanceof input.queryErrors.execution ||
      (report && 'reports' in input && error instanceof input.graphqlReportError) || (review && 'savedGridError' in input && error instanceof input.savedGridError))
    return refuse(error.status, error.code);
  if (error instanceof input.fieldDescriptionError) return refuse(error.code === 'FORBIDDEN' ? 403 : 400, error.code);
  if (report && 'reports' in input && error instanceof input.reportConfigError) return refuse(error.status, 'INVALID_REPORT');
  if (error instanceof GraphqlNamedQueryInputError || error instanceof input.queryErrors.validation) {
    if (report || !('graphqlDiagnostic' in input)) return refuse(422, error.code);
    const invalidInput = error instanceof GraphqlNamedQueryInputError;
    const diagnostics = invalidInput
      ? [input.graphqlDiagnostic(error.code, error.field, 'Provide a value that satisfies the declared input type.')]
      : error.diagnostics;
    const first = diagnostics[0];
    const detail = first ? first.field.slice(0, 256) + ': ' + first.reason.slice(0, 512)
      : 'Repair the GraphQL named query definition using current schema assistance.';
    const status = invalidInput || review ? 400 : 422;
    const output = queryRefusalBody(req, status, { code: error.code, detail }, { diagnostics });
    if (boundedJsonBytes(output, limits.responseBytes) > limits.responseBytes) return refuse(413, 'RESPONSE_LIMIT');
    return jsonResult(output, status, assistanceHeaders);
  }
  if (review && error instanceof NamedQueryDefinitionError) return refuse(400, error.code);
  if (review && error instanceof Error && error.message === "Named query '" + req.params.name + "' not found")
    return refuse(404, 'QUERY_NOT_FOUND');
  return refuse(500, 'ASSISTANCE_UNAVAILABLE');
}

export function assistancePrelude(req: ReadFacts, input: Pick<AssistanceInput, 'pathRules' | 'rootContext'>) {
  const { brand: snapshot, actor, portal } = req.context;
  if (!actor)
    return refuseQuery(req, 401, { code: 'AUTHENTICATION_REQUIRED' });
  const brand = Object.assign(new BrandingModel(), snapshot);
  const user = userFromActor(actor);
  const caller = req.verifiedCaller(brand, portal, { ...user }, true);
  if (!caller) return refuseQuery(req, 401, { code: 'AUTHENTICATION_REQUIRED' });
  // checkAuth allows unmatched routes elsewhere. These APIs require a positive feature grant.
  const root = input.rootContext;
  const path = !req.baseUrl && root && req.path.startsWith(root + '/') ? req.path.slice(root.length) : req.path;
  const rules = input.pathRules.getRulesFromPath(path, brand);
  if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
    return refuseQuery(req, 403, { code: 'FORBIDDEN' });
  return { brand, portal, user, caller };
}

export async function assist(
  req: ReadFacts, input: Assistance, route: Pick<ApiRouteDefinition, 'request' | 'method' | 'action'>
): Promise<ReferenceResult> {
  const access = assistancePrelude(req, input);
  if ('status' in access) return access;
  const { brand, portal, user, caller } = access;
  try {
    const validated = validateApiRouteRequest(req, route);
    if (!validated.valid) return refuseQuery(req, 400, { code: 'INVALID_REQUEST' });
    const { params, query, body } = validated;
    checkDraftBudget(route.method === 'post' ? body : { params, query });
    const draft = body as NamedQueryPreviewRequest;
    const context = { brand, portal, user };
    const name = String(params.name);
    // Only report authoring treats a blank stage as an omitted selection.
    const stage = query.stage === undefined || (route.action === 'describeQuery' && !query.stage)
      ? {} : { stage: String(query.stage) };
    const guidance = query.recordType ? { recordType: String(query.recordType), ...stage } : undefined;
    let data: unknown;
    if (route.action === 'describeQuery') {
      if (!('reports' in input)) throw new Error('Missing report assistance');
      data = await input.reports.describeQuery(brand, portal, context, name,
        String(query.property ?? ''), query.multivalue === 'true', guidance);
    } else {
      if (!('editor' in input)) throw new Error('Missing query assistance');
      switch (route.action) {
        case 'reviewUpdate':
          data = await input.queries.reviewUpdate(brand, name, draft.definition, caller);
          break;
        case 'graphqlSchema':
          data = await input.editor.graphqlSchema(brand, portal, context);
          break;
        case 'schemaTargets':
          data = await input.editor.schemaTargets(brand, context);
          break;
        case 'describeFields':
          data = await input.editor.describeFields(brand, portal, context, {
            collectionName: String(query.collectionName ?? ''), recordType: guidance?.recordType, ...stage,
          });
          break;
        case 'validateDraft':
          data = await input.editor.validateDraft(brand, portal, context, draft);
          break;
        case 'describeDraft':
          data = await input.editor.describeDraft(brand, portal, context, draft);
          break;
        case 'previewDraft':
          data = await input.editor.previewDraft(brand, portal, context, draft);
          break;
        case 'describeSaved':
          data = await input.editor.describeSaved(brand, portal, context, name, guidance);
          break;
        default: throw new Error('Unknown assistance operation');
      }
    }
    const output = safeApiVersion(req) === '2.0' ? { data, meta: {} } : data;
    if (boundedJsonBytes(output, limits.responseBytes) > limits.responseBytes)
      return refuseQuery(req, 413, { code: 'RESPONSE_LIMIT' });
    return jsonResult(output, 200, assistanceHeaders);
  } catch (error) {
    return failure(req, input, route.action, error);
  }
}
