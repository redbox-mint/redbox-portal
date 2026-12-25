import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import type { NamedQueryPreviewRequest } from '@researchdatabox/sails-ng-common';
import { namedQueryEditorRoutes } from '../../api-routes/groups/named-query';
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
import { userFromActor } from './actors';
import { hasVerifiedBearer } from './authentication';
import { httpAction } from './middleware';
import { bindHttpPolicies, pilotPolicyChain, requestContext, resolveEffectivePolicies } from './policies';
import { assistanceHeaders, queryRefusalBody, sendQueryRefusal, sessionQueryCsrf, verifiedQueryCaller } from './queryContext';
import type { QueryReadHttpInput } from './queryReads';
import { apiVersion, denialResponses } from './responses';

export const queryAssistanceRoutes = namedQueryEditorRoutes.filter(route => [
  'reviewUpdate', 'graphqlSchema', 'schemaTargets', 'describeFields', 'validateDraft',
  'describeDraft', 'previewDraft', 'describeSaved', 'describeQuery',
].includes(route.action));

export interface QueryAssistanceInput extends Pick<QueryReadHttpInput, 'policies' | 'policyConfiguration' | 'csrf' | 'queryErrors'> {
  editor: Pick<Editors.NamedQueryEditor, 'graphqlSchema' | 'schemaTargets' | 'describeFields' |
    'validateDraft' | 'describeDraft' | 'previewDraft' | 'describeSaved'>;
  queries: Pick<Queries.NamedQueryService, 'reviewUpdate'>;
  reports: Pick<Reports.Reports, 'describeQuery'>;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  graphqlDiagnostic: typeof graphqlDiagnostic;
  fieldDescriptionError: typeof FieldDescriptionError;
  graphqlDisabled: typeof RecordGraphqlDisabledError;
  graphqlReportError: typeof GraphqlReportError;
  reportConfigError: typeof Reports.ReportConfigServiceError;
  savedGridError: typeof SavedGridError;
}

// Private requests skip both the general chronicle and its body parser. Compare raw
// segments so an encoded slash in a saved name stays inside that parameter.
const paths = queryAssistanceRoutes.map(route => ({
  method: route.method.toUpperCase(), segments: route.path.toLowerCase().split('/'),
}));
export function assistanceRequest(req: Request): boolean {
  const parts = req.path.toLowerCase().replace(/\/$/, '').split('/');
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  return paths.some(path => method === path.method && parts.length === path.segments.length &&
    path.segments.every((part, i) => part.startsWith(':') ? !!parts[i] : parts[i] === part));
}

const parse = express.json({ limit: limits.inputBytes });
export const assistanceParser: RequestHandler = (req, res, next) => {
  if (!assistanceRequest(req)) return next();
  res.set(assistanceHeaders);
  denialResponses.set(req, () => sendQueryRefusal(req, res, 403, { code: 'FORBIDDEN' }));
  if (req.method !== 'POST') return next();
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return sendQueryRefusal(req, res, 413, { code: 'INPUT_LIMIT' });
    sendQueryRefusal(req, res, 400, { code: 'INVALID_REQUEST' });
  });
};

function failure(req: Request, res: Response, input: QueryAssistanceInput, action: string, error: unknown) {
  const report = action === 'describeQuery';
  const review = action === 'reviewUpdate';
  const refuse = (status: number, code: string) => sendQueryRefusal(req, res, status, { code });
  if (error instanceof input.graphqlDisabled) return refuse(503, error.code);
  if (review && error instanceof PersistenceError && error.code === 'named-query-compatibility')
    return refuse(400, 'INVALID_COLLECTION');
  if (error instanceof NamedQueryAssistanceError || error instanceof input.queryErrors.execution ||
      (report && error instanceof input.graphqlReportError) || (review && error instanceof input.savedGridError))
    return refuse(error.status, error.code);
  if (error instanceof input.fieldDescriptionError) return refuse(error.code === 'FORBIDDEN' ? 403 : 400, error.code);
  if (report && error instanceof input.reportConfigError) return refuse(error.status, 'INVALID_REPORT');
  if (error instanceof GraphqlNamedQueryInputError || error instanceof input.queryErrors.validation) {
    if (report) return refuse(422, error.code);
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
    res.set(assistanceHeaders).status(status).json(output);
    return;
  }
  if (review && error instanceof NamedQueryDefinitionError) return refuse(400, error.code);
  if (review && error instanceof Error && error.message === "Named query '" + req.params.name + "' not found")
    return refuse(404, 'QUERY_NOT_FOUND');
  return refuse(500, 'ASSISTANCE_UNAVAILABLE');
}

export function mountQueryAssistance(router: Router, input: QueryAssistanceInput): void {
  const mandatory = pilotPolicyChain.map(name => name.toLowerCase());
  for (const route of queryAssistanceRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const policies = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))], input.policies);
    const csrf = route.action === 'reviewUpdate' ? sessionQueryCsrf(input.csrf) : input.csrf.apiProtect;
    router[route.method](route.path, ...policies, ...(route.csrf ? [csrf] : []),
      httpAction(async (req, res) => {
        const { brand: snapshot, actor, portal } = requestContext(req);
        if (!actor || (req.headers.authorization !== undefined && !hasVerifiedBearer(req, actor.id, actor.username)))
          return sendQueryRefusal(req, res, 401, { code: 'AUTHENTICATION_REQUIRED' });
        const brand = Object.assign(new BrandingModel(), snapshot);
        const user = userFromActor(actor);
        const caller = verifiedQueryCaller(req, brand, portal, { ...user });
        if (!caller) return sendQueryRefusal(req, res, 401, { code: 'AUTHENTICATION_REQUIRED' });
        // checkAuth allows unmatched routes elsewhere. These APIs require a positive feature grant.
        const rules = input.pathRules.getRulesFromPath(req.path, brand);
        if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
          return sendQueryRefusal(req, res, 403, { code: 'FORBIDDEN' });
        try {
          const validated = validateApiRouteRequest(req, route);
          if (!validated.valid) return sendQueryRefusal(req, res, 400, { code: 'INVALID_REQUEST' });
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
            case 'describeQuery':
              data = await input.reports.describeQuery(brand, portal, context, name,
                String(query.property ?? ''), query.multivalue === 'true', guidance);
              break;
            default: throw new Error('Unknown assistance operation');
          }
          const output = apiVersion(req) === '2.0' ? { data, meta: {} } : data;
          if (boundedJsonBytes(output, limits.responseBytes) > limits.responseBytes)
            return sendQueryRefusal(req, res, 413, { code: 'RESPONSE_LIMIT' });
          res.set(assistanceHeaders).json(output);
        } catch (error) {
          failure(req, res, input, route.action, error);
        }
      }));
  }
}
