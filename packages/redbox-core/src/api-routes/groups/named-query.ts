import { z } from '../zod-openapi.js';
import { namedQueryDefinitionSchema, namedQueryDraftSchema } from '../schemas/named-query.js';
import { apiRoute } from '../route-factory.js';
import { anyField, arrayField, objectField, responseField, stringField } from '../schemas/common.js';

const namedQueryResponse = responseField(
  objectField({ data: anyField('Named query data') }, ['data'], 'Named query response', true),
  'Named query response'
);

const consumer = objectField(
  {
    type: stringField('Consumer kind: report, dashboard, vocabulary, form or configuration'),
    name: stringField('Consumer display name or translation key'),
    path: stringField('Link relative to the current brand and portal'),
  },
  ['type', 'name', 'path']
);
const queryWithUsage = objectField(
  { usedBy: arrayField(consumer, 'Configured consumers in this brand') },
  ['usedBy'],
  'Named query definition with usage metadata; list may include read-only recovery entries with name, raw source, valid:false and safe diagnostics',
  true
);
const listWithUsageResponse = responseField(
  objectField({ data: arrayField(queryWithUsage) }, ['data']),
  'Brand named queries with usage'
);
const queryWithUsageResponse = responseField(objectField({ data: queryWithUsage }, ['data']), 'Named query with usage');
const inUseResponse = responseField(
  objectField(
    {
      meta: objectField({ usedBy: arrayField(consumer) }, ['usedBy']),
      errors: arrayField(anyField('Error explaining that configured references must be removed first')),
    },
    ['meta', 'errors']
  ),
  'Query is in use; deletion refused'
);

const namedQueryBody = namedQueryDefinitionSchema;

const nameParam = objectField(
  {
    name: stringField('Named query name'),
  },
  ['name']
);

export const listNamedQueriesRoute = apiRoute(
  'get',
  '/:branding/:portal/api/named-query',
  'webservice/NamedQueryController',
  'listQueries',
  {},
  {
    tags: ['NamedQuery'],
    summary: 'List all named queries for the brand',
    description:
      'Admin-only. Includes usedBy consumers, aggregated once for the whole list. Unsupported stored sources remain identifiable/deletable as minimal entries with name, raw source, valid:false and safe diagnostics; they are never executable definitions. Links are relative to the current brand/portal. Runtime API callers are not tracked.',
    responses: { 200: listWithUsageResponse },
  }
);

export const getNamedQueryCollectionsRoute = apiRoute(
  'get',
  '/:branding/:portal/api/named-query/collections',
  'webservice/NamedQueryController',
  'getCollections',
  {},
  {
    tags: ['NamedQuery'],
    summary: 'List the collections that may be used when defining a named query',
    responses: { 200: namedQueryResponse },
  }
);

export const getNamedQueryRoute = apiRoute(
  'get',
  '/:branding/:portal/api/named-query/:name',
  'webservice/NamedQueryController',
  'getQuery',
  { params: nameParam },
  {
    tags: ['NamedQuery'],
    summary: 'Get a named query by name',
    description: 'Admin-only, brand-scoped definition including current configured usedBy consumers.',
    responses: { 200: queryWithUsageResponse },
  }
);

export const createNamedQueryRoute = apiRoute(
  'post',
  '/:branding/:portal/api/named-query',
  'webservice/NamedQueryController',
  'createQuery',
  {
    body: { required: true, content: { 'application/json': { schema: namedQueryBody } } },
  },
  {
    tags: ['NamedQuery'],
    summary: 'Create a new named query',
    description:
      'Missing source selects database. GraphQL definitions use source:graphql and a graphql operation block; database execution fields are forbidden. Structural validation does not execute the document.',
    responses: { 201: namedQueryResponse },
  }
);

export const updateNamedQueryRoute = apiRoute(
  'put',
  '/:branding/:portal/api/named-query/:name',
  'webservice/NamedQueryController',
  'updateQuery',
  {
    params: nameParam,
    headers: objectField({
      'x-redbox-named-query-confirmation': stringField(
        'Short-lived acknowledgement returned by review-update for this exact breaking change'
      ),
    }),
    body: { required: true, content: { 'application/json': { schema: namedQueryBody } } },
  },
  {
    tags: ['NamedQuery'],
    summary: 'Update an existing named query',
    description:
      'Replaces the selected source definition. Unknown sources and contradictory fields are rejected. Legacy database JSON and omitted source are preserved on unchanged saves. Breaking source, parameter/default/type/nullability or lookup mapping changes require review-update and its X-ReDBox-Named-Query-Confirmation header; missing/stale confirmation or intervening writes return 409.',
    responses: {
      200: namedQueryResponse,
      409: responseField(
        anyField(
          'Safe confirmation-required or saved-state conflict error, with current review metadata where applicable'
        ),
        'Review is required again before updating'
      ),
    },
  }
);

export const deleteNamedQueryRoute = apiRoute(
  'delete',
  '/:branding/:portal/api/named-query/:name',
  'webservice/NamedQueryController',
  'deleteQuery',
  { params: nameParam },
  {
    tags: ['NamedQuery'],
    summary: 'Delete a named query',
    description:
      'Admin-only. Rechecks brand-scoped usage and refuses an in-use query with 409 and meta.usedBy. No force override: remove the references first.',
    responses: { 200: namedQueryResponse, 409: inUseResponse },
  }
);

// Keep editor operations below a namespace so existing URL-safe query names remain valid.
const assistanceQuery = objectField(
  {
    collectionName: stringField('Collection name').optional(),
    recordType: stringField('Optional record type for guidance').optional(),
    stage: stringField('Optional workflow stage for guidance').optional(),
  },
  [],
  'Ephemeral field guidance',
  true
);

export const namedQueryEditorRoutes = [
  apiRoute(
    'get',
    '/:branding/:portal/api/named-query/editor/saved-queries',
    'webservice/NamedQueryController',
    'savedExplorations',
    {
      query: z.object({
        q: z.string().max(120).optional(),
        mode: z.enum(['visual', 'graphql']).optional(),
        after: z
          .string()
          .regex(/^[a-f0-9]{24}$/)
          .optional(),
      }),
    },
    {
      tags: ['NamedQuery'],
      summary: 'List saved explorer queries in the current brand and portal',
      description:
        'Admin session required. Literal case-insensitive search by saved name or visual record type; filter mode visual/graphql. Same ascending ObjectId cursor and 100-row page as the saved-grid catalogue. Returns grids summaries including updatedBy/At and publishedAs, and next. No query execution. Responses are no-store.',
      responses: { 200: namedQueryResponse },
    }
  ),
  {
    ...apiRoute(
      'post',
      '/:branding/:portal/api/named-query/editor/from-saved-query',
      'webservice/NamedQueryController',
      'prepareSavedExploration',
      {
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/), revision: z.number().int().positive() }),
            },
          },
        },
      },
      {
        tags: ['NamedQuery'],
        summary: 'Build an unsaved named-query draft from a saved explorer query',
        description:
          'Admin browser session, CSRF and independent named-query create permission required. Resolves the exact current brand/portal source and revision (409 on drift), then reuses explorer promotion. Returns definition and unclassified variableValues. Does not write or execute raw GraphQL. Provenance includes the source portal. Responses are no-store.',
        responses: {
          200: namedQueryResponse,
          403: namedQueryResponse,
          404: namedQueryResponse,
          409: namedQueryResponse,
        },
      }
    ),
    csrf: true,
  },
  {
    ...apiRoute(
      'post',
      '/:branding/:portal/api/named-query/editor/from-explorer',
      'webservice/NamedQueryController',
      'preparePromotion',
      {
        body: {
          required: true,
          content: {
            'application/json': {
              schema: objectField({ exploration: anyField('Current unsaved visual or GraphQL explorer definition') }, [
                'exploration',
              ]),
            },
          },
        },
      },
      {
        tags: ['NamedQuery'],
        summary: 'Prepare a detached unsaved named-query editor from an exploration',
        description:
          'Requires an explorer admin session and independent destination named-query create/write permission. Reads fresh visual discovery, never executes raw documents or persists/revises either definition. Returns copied candidate values with unclassified ownership and informational provenance. No documents or values travel in URLs. Responses are no-store.',
        responses: { 200: namedQueryResponse, 400: namedQueryResponse, 403: namedQueryResponse },
      }
    ),
    csrf: true,
  },
  {
    ...apiRoute(
      'post',
      '/:branding/:portal/api/named-query/:name/review-update',
      'webservice/NamedQueryController',
      'reviewUpdate',
      {
        params: nameParam,
        body: { required: true, content: { 'application/json': { schema: namedQueryDraftSchema } } },
      },
      {
        tags: ['NamedQuery'],
        summary: 'Review breaking changes and known usages before an immediate update',
        description:
          'Does not persist or execute. Returns a short-lived confirmation bound to the exact definition, saved state, caller and known usages. Pass it in X-ReDBox-Named-Query-Confirmation on PUT. Dynamic hooks/API/config callers cannot be enumerated. A changed draft or saved state requires review again. Responses are no-store.',
        responses: { 200: namedQueryResponse },
      }
    ),
    csrf: true,
  },
  apiRoute(
    'get',
    '/:branding/:portal/api/named-query/editor/graphql-schema',
    'webservice/NamedQueryController',
    'graphqlSchema',
    {},
    {
      tags: ['NamedQuery'],
      summary: 'Current caller-scoped GraphQL read schema for named-query assistance',
      description:
        'Requires named-query permission and real authenticated caller context. Returns bounded SDL without executing records. Responses are no-store.',
      responses: { 200: namedQueryResponse },
    }
  ),
  apiRoute(
    'get',
    '/:branding/:portal/api/named-query/editor/schema-targets',
    'webservice/NamedQueryController',
    'schemaTargets',
    {},
    {
      tags: ['NamedQuery'],
      summary: 'Discover caller-authorized record schema targets',
      description:
        'Uses named-query feature permissions and current brand/caller workflow access. Guidance is advisory editor state; selecting a target never changes query predicates. Responses are no-store.',
      responses: { 200: namedQueryResponse },
    }
  ),
  apiRoute(
    'get',
    '/:branding/:portal/api/named-query/editor/fields',
    'webservice/NamedQueryController',
    'describeFields',
    { query: assistanceQuery },
    {
      tags: ['NamedQuery'],
      summary: 'Describe stored query fields and mapping context',
      description:
        'Returns precision/completeness and separate stored-record and mapping fields. Schema title becomes metadata.title for predicates and record.metadata.title for mappings. Partial or unavailable guidance leaves manual editing enabled; authorization denial never reveals a fallback tree.',
      responses: { 200: namedQueryResponse },
    }
  ),
  ...(['validate', 'describe', 'preview'] as const).map(operation => ({
    ...apiRoute(
      'post',
      `/:branding/:portal/api/named-query/editor/${operation}`,
      'webservice/NamedQueryController',
      `${operation}Draft`,
      {
        body: { required: true, content: { 'application/json': { schema: namedQueryDraftSchema } } },
      },
      {
        tags: ['NamedQuery'],
        summary: `${operation} an unsaved named query`,
        description:
          'Accepts {definition, guidance?, parameters?}; guidance is ephemeral and parameters are used only by explicit preview. Requires named-query permission and CSRF. Validation/description do not execute or persist. Completed validation and preview refusals return 200 with valid:false and diagnostics. Preview executes real data, forcibly brand-scoped, with server-owned limits: 131072 input bytes, depth 24, 4000 nodes, 1024 mapping aliases, 256 template expressions, 100 sample rows, 1000 scan rows, 524288 response bytes and 5000 ms query/render budget. Mongo count/find receive remaining maxTimeMS. Inspect truncated/truncationReasons (rows/bytes). User/custom collections, related filters and relation expansion refuse draft preview with PREVIEW_DEADLINE_UNSUPPORTED; editing/saving remains supported. GraphQL preview uses the actual authenticated caller, first-page lookup-compatible definitions only, at most 25 rows, unknown total, 65536 request bytes, 262144 response bytes, depth 12, 200 scanned candidates and the existing 5000 ms GraphQL deadline. GraphQL invalid definitions or unsupported capabilities return 422, invalid parameters 400, missing context 401, byte overflow 413 and disabled/unavailable service or timeout 503; errors or partial data never produce a successful sample. API v1 returns DTOs; v2 wraps data/meta. Responses are no-store.',
        responses: {
          200: namedQueryResponse,
          400: namedQueryResponse,
          401: namedQueryResponse,
          403: namedQueryResponse,
          408: namedQueryResponse,
          413: namedQueryResponse,
          422: namedQueryResponse,
          503: namedQueryResponse,
        },
      }
    ),
    csrf: true,
  })),
  apiRoute(
    'get',
    '/:branding/:portal/api/named-query/:name/description',
    'webservice/NamedQueryController',
    'describeSaved',
    { params: nameParam, query: assistanceQuery },
    {
      tags: ['NamedQuery'],
      summary: 'Describe the brand-effective saved named query',
      description:
        'Uses named-query administration permission and the current brand-effective saved definition. Output mapping alias projectTitle appears at metadata.projectTitle in result fields. Direct lookups may retain known source types; template mappings generally produce strings and dynamic output remains unknown. Responses are no-store.',
      responses: { 200: namedQueryResponse },
    }
  ),
  // Report authors use their own feature's brand path rules for this saved read.
  apiRoute(
    'get',
    '/:branding/:portal/api/report-config/named-query/:name/description',
    'webservice/ReportController',
    'describeQuery',
    {
      params: nameParam,
      query: objectField({
        recordType: stringField(),
        stage: stringField(),
        property: stringField(),
        multivalue: stringField(),
      }),
    },
    {
      tags: ['NamedQuery'],
      operationId: 'describeReportNamedQuery',
      summary: 'Describe a brand-effective saved named query for report authoring',
      description:
        'Extends the saved-query description with separate display and CSV templateContexts. Optional property (lodash lookup syntax) and multivalue=true select an ephemeral report column. Scalar display recordTableMeta.val is undefined; CSV val is the selected value. Uses report-config authorization.',
      responses: { 200: namedQueryResponse },
    }
  ),
];

export const namedQueryApiRoutes = [
  ...namedQueryEditorRoutes,
  listNamedQueriesRoute,
  getNamedQueryCollectionsRoute,
  getNamedQueryRoute,
  createNamedQueryRoute,
  updateNamedQueryRoute,
  deleteNamedQueryRoute,
];
