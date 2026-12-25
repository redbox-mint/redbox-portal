import type {} from '../../src/http/express/sessionData';
import { queryReadRoutes } from '../../src/http/express/queryReads';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import SwaggerParser from '@apidevtools/swagger-parser';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import {
  type ApiRequestInput,
  ApiRouteDefinition,
  cancelExportJobRoute,
  bulkDeletedRecordsRoute,
  deletedRecordSessionListRoute,
  buildApiBlueprint,
  buildCoreApiRouteConfig,
  buildCoreApiOpenApiDocument,
  buildMergedApiRouteConfig,
  buildMergedApiBlueprint,
  buildMergedApiOpenApiDocument,
  buildOpenApiDocument,
  buildSailsRouteConfig,
  extractApiRequest,
  getMergedApiRoutes,
  registerCoreApiRoutes,
  RECORD_SCHEMA_CREATE_RESOLVER_ROUTE_TEMPLATE,
  RECORD_SCHEMA_RESOLVER_OPENAPI_EXTENSION,
  RECORD_SCHEMA_RESPONSE_MEDIA_TYPE,
  RECORD_SCHEMA_UPDATE_RESOLVER_ROUTE_TEMPLATE,
  searchRecordsRoute,
  toRouteMap,
  validateApiRequest,
  validateApiRouteRequest,
} from '../../src/api-routes';
import { apiRoute } from '../../src/api-routes/route-factory';
import {
  anyField,
  apiActionResponseSchema,
  apiErrorResponseSchema,
  apiHarvestResponseSchema,
  apiObjectActionResponseSchema,
  buildResponseTypeSchema,
  createUserApiResponseSchema,
  dataResponseV2Schema,
  enhancedHarvestChunkResponseSchema,
  errorResponseItemV2Schema,
  errorResponseV2Schema,
  harvestRouteResponseSchema,
  harvestRunDetailResponseSchema,
  harvestRunEventSchema,
  harvestRunSummarySchema,
  listApiResponseSchema,
  recordSaveFailureResponseSchema,
  recordSaveIssueSchema,
  recordSaveSuccessResponseSchema,
  RECORD_SCHEMA_WRITE_PRECONDITION_HEADER,
  storageServiceResponseSchema,
  userApiTokenApiResponseSchema,
  validationOperationDiscoverySchema,
} from '../../src/api-routes/schemas/common';
import { getFormRoute, listFormsRoute } from '../../src/api-routes/groups/forms';
import { sendNotificationRoute } from '../../src/api-routes/groups/notifications';
import { executeNamedQueryRoute } from '../../src/api-routes/groups/reports';
import { downloadRecsRoute } from '../../src/api-routes/groups/export';
import { getRecordTypeRoute, listRecordTypesRoute } from '../../src/api-routes/groups/recordtypes';
import {
  getAppConfigByKeyRoute,
  listAppConfigsRoute,
  refreshCachedResourcesRoute,
  setAppConfigRoute,
} from '../../src/api-routes/groups/admin';
import { getAppConfigByIdRoute, saveAppConfigByIdRoute } from '../../src/api-routes/groups/appconfig';
import { brandingApiRoutes } from '../../src/api-routes/groups/branding';
import {
  createRecordRoute,
  addUserEditRoute,
  deleteRecordRoute,
  destroyDeletedRecordRoute,
  getDeletedRecordRoute,
  getMetaRoute,
  getPermissionsRoute,
  getDataStreamRoute,
  listRecordsRoute,
  restoreRecordRoute,
  transitionWorkflowRoute,
  updateMetaRoute,
  updateObjectMetaRoute,
} from '../../src/api-routes/groups/records';
import {
  getImmutableRecordSchemaRoute,
  recordSchemaApiRoutes,
  resolveCreateRecordSchemaRoute,
  resolveUpdateRecordSchemaRoute,
} from '../../src/api-routes/groups/record-schemas';
import { booleanField, integerField, objectField, stringField } from '../../src/api-routes/schemas/common';
import {
  buildContractApiPolicies,
  mergeContractApiPolicies,
  policies,
  type PoliciesConfig,
} from '../../src/config/policies.config';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));

type OpenApiSchema = {
  properties?: Record<string, OpenApiSchema>;
  items?: OpenApiSchema;
  headers?: Record<string, unknown>;
  content?: Record<string, { schema?: OpenApiSchema }>;
  required?: string[];
  type?: string;
  format?: string;
  style?: string;
  explode?: boolean;
  description?: string;
  [key: string]: unknown;
};

type OpenApiOperation = {
  responses?: Record<
    string,
    { description?: string; content?: Record<string, { schema?: OpenApiSchema }>; headers?: Record<string, unknown> }
  >;
  requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
  parameters?: Array<OpenApiParameter>;
  operationId?: string;
  security?: Array<Record<string, string[]>>;
  summary?: string;
  description?: string;
  'x-redbox-record-schema-resolver'?: unknown;
};

type OpenApiParameter = {
  name?: string;
  in?: string;
  required?: boolean;
  style?: string;
  explode?: boolean;
  schema?: OpenApiSchema;
  description?: string;
};

const asOpenApiSchema = (value: unknown): OpenApiSchema => value as OpenApiSchema;
const asOpenApiOperation = (value: unknown): OpenApiOperation => value as OpenApiOperation;

function collectEmptyRequiredArrayPaths(value: unknown, path = '#', results: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectEmptyRequiredArrayPaths(entry, `${path}/${index}`, results));
    return results;
  }

  if (value === null || typeof value !== 'object') {
    return results;
  }

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.required) && record.required.length === 0) {
    results.push(`${path}/required`);
  }

  for (const [key, entry] of Object.entries(record)) {
    collectEmptyRequiredArrayPaths(entry, `${path}/${key}`, results);
  }

  return results;
}

function responseStatuses(route: { responses?: Record<number, unknown> }): number[] {
  return Object.keys(route.responses ?? {})
    .map(status => Number(status))
    .sort((left, right) => left - right);
}

describe('API routes contract layer', function () {
  this.timeout(10_000);
  it('registers cancellation as an Admin-scoped CSRF-protected session contract', async function () {
    expect(cancelExportJobRoute.csrf).to.equal(true);
    expect(cancelExportJobRoute.extensions?.['x-redbox-roles']).to.deep.equal(['Admin']);
    expect(buildCoreApiRouteConfig()['post /:branding/:portal/export/jobs/:id/cancel']).to.deep.equal({
      controller: 'ExportController', action: 'cancelJob', csrf: true,
    });
    expect(cancelExportJobRoute.request?.params?.safeParse({ id: 'not-a-uuid' }).success).to.equal(false);
    const document = buildCoreApiOpenApiDocument();
    const operation = document.paths['/{branding}/{portal}/export/jobs/{id}/cancel'].post;
    expect(operation).to.have.property('responses');
    expect(JSON.stringify(operation)).to.include('cancelled');
    await SwaggerParser.validate(document as never);
  });

  it('routes datastream filenames with extensions to the protected download action', function () {
    const routes = buildSailsRouteConfig([getDataStreamRoute]);
    expect(routes['get /:branding/:portal/api/records/datastreams/:oid/:datastreamId']).to.include({
      controller: 'webservice/RecordController',
      action: 'getDataStream',
      skipAssets: false,
    });
  });
  it('preserves named-query string filters and rejects structured filter values', function () {
    const request = (query: Record<string, unknown>) =>
      ({ params: {}, query, headers: {}, body: {} }) satisfies ApiRequestInput;
    const query = {
      queryName: 'listRecordNotificationLogs',
      start: '0',
      rows: '10',
      oid: 'synthetic-log',
      dateFrom: '2026-10-01',
      empty: '',
      numeric: '123',
      boolean: 'true',
      json: '{"$ne":null}',
    };
    const result = validateApiRouteRequest(request(query), executeNamedQueryRoute);
    expect(result.valid).to.equal(true);
    if (!result.valid) throw new Error('Expected named-query filters to pass validation');
    expect(result.query).to.deep.equal(query);
    for (const value of [{ $ne: null }, ['a', 'b'], null, 123, true]) {
      const invalid = validateApiRouteRequest(
        request({ queryName: query.queryName, oid: value }),
        executeNamedQueryRoute
      );
      expect(invalid.valid, JSON.stringify(value)).to.equal(false);
      if (invalid.valid) throw new Error('Expected structured or non-string filters to fail validation');
      expect(invalid.issues.some(issue => issue.path === 'query.oid')).to.equal(true);
    }
  });

  for (const [name, field, raw, expected, type] of [
    ['integer', integerField(), '42', 42, 'integer'],
    ['boolean', booleanField(), 'true', true, 'boolean'],
    ['nested', objectField({ count: integerField() }, ['count']), { count: '3' }, { count: 3 }, 'object'],
    [
      'nested catchall',
      objectField({}, [], undefined, booleanField()),
      { enabled: 'false' },
      { enabled: false },
      'object',
    ],
  ] as const) {
    it(`coerces typed ${name} additional properties like declared fields and documents their schema`, function () {
      const schema = objectField({ declared: field }, ['declared'], 'Typed values', field);
      const route = apiRoute('post', '/typed-values', 'TestController', 'typedValues', {
        query: schema,
        body: { content: { 'application/json': { schema } } },
      });
      const req = {
        query: { declared: raw, configured: raw },
        body: { declared: raw, configured: raw },
      } satisfies ApiRequestInput;
      const validated = validateApiRouteRequest(req, route);
      expect(validated.valid).to.equal(true);
      if (!validated.valid) throw new Error(JSON.stringify(validated.issues));
      expect(validated.body).to.deep.equal({ declared: expected, configured: expected });
      expect(validated.query).to.deep.equal({ declared: expected, configured: expected });

      const document = buildOpenApiDocument([route], { title: 'Typed values', version: '1.0.0' });
      const operation = asOpenApiOperation(document.paths['/typed-values'].post);
      const body = operation.requestBody?.content?.['application/json']?.schema;
      expect(body?.additionalProperties).to.deep.equal(body?.properties?.declared);
      expect(body?.additionalProperties).to.have.property('type', type);
      expect(
        operation.parameters?.find(parameter => parameter.name === 'additionalQueryParams')?.schema?.additionalProperties
      ).to.deep.equal(body?.additionalProperties);
    });
  }

  it('preserves unknown passthrough values without coercion and strips disallowed extras', function () {
    const configured = { count: '3', enabled: 'true', values: [1, 'two'] };
    for (const additionalProperties of [true, false] as const) {
      const schema = objectField({ count: integerField() }, ['count'], undefined, additionalProperties);
      const req = { query: { count: '3', configured } } satisfies ApiRequestInput;
      const validated = validateApiRouteRequest(
        req,
        apiRoute('get', '/values', 'TestController', 'values', { query: schema })
      );
      expect(validated.valid).to.equal(true);
      if (!validated.valid) throw new Error(JSON.stringify(validated.issues));
      expect(validated.query).to.deep.equal(additionalProperties ? { count: 3, configured } : { count: 3 });
    }
  });

  it('documents configured named-query filters as exploded top-level string parameters', async function () {
    const document = buildOpenApiDocument([executeNamedQueryRoute], { title: 'Reports', version: '1.0.0' });
    const operation = asOpenApiOperation(document.paths['/{branding}/{portal}/api/report/namedQuery'].get);
    const extras = operation.parameters?.find(parameter => parameter.name === 'additionalQueryParams');
    expect(extras).to.include({ in: 'query', style: 'form', explode: true, required: false });
    expect(extras?.schema).to.include({ type: 'object' });
    expect(extras?.schema?.additionalProperties).to.include({ type: 'string' });
    expect(operation.parameters?.find(parameter => parameter.name === 'queryName')).to.include({ required: true });
    expect(buildApiBlueprint([executeNamedQueryRoute])).to.include('Each filter value must be a scalar string');
    expect(buildApiBlueprint([executeNamedQueryRoute])).to.include('Objects and arrays are rejected');
    await SwaggerParser.validate(JSON.parse(JSON.stringify(document)));
  });

  it('should specialize the OpenAPI paths for the requested branding and portal', async function () {
    const document = buildCoreApiOpenApiDocument({ branding: 'default', portal: 'rdmp' });

    expect(document.paths).to.have.property('/default/rdmp/api/users');
    expect(document.paths).to.not.have.property('/{branding}/{portal}/api/users');

    const listUsersRoute = document.paths['/default/rdmp/api/users']?.get as globalThis.Record<string, unknown>;
    const pathParameters = (listUsersRoute.parameters as Array<globalThis.Record<string, unknown>>) ?? [];

    expect(pathParameters.some(parameter => parameter.name === 'branding')).to.equal(false);
    expect(pathParameters.some(parameter => parameter.name === 'portal')).to.equal(false);
  });

  it('should include x-redbox-roles from the default auth rules in OpenAPI', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = document.paths['/{branding}/{portal}/api/users']?.get as Record<string, unknown>;

    expect(operation['x-redbox-roles']).to.deep.equal(['Admin']);
  });

  it('documents the default and effective session cookie names', function () {
    expect(buildOpenApiDocument([], { title: 'test', version: '1' }).components.securitySchemes.sessionAuth.name)
      .to.equal('redbox.sid');
    const configuration = { redboxSession: { name: 'custom.sid' } };
    expect(buildOpenApiDocument([], { title: 'test', version: '1' }, {}, configuration).components.securitySchemes.sessionAuth.name)
      .to.equal('custom.sid');
  });

  it('should derive x-redbox-roles from runtime auth rules', function () {
    const configuration = {
      auth: {
        rules: [
          { path: '/:branding/:portal/api/custom', role: 'Readers', can_read: true },
          { path: '/:branding/:portal/api/custom', role: 'Editors', can_update: true },
        ],
      },
    };
    const customRoute = apiRoute('get', '/:branding/:portal/api/custom', 'webservice/CustomController', 'show', undefined, {}, configuration.auth.rules);

    expect(customRoute.extensions?.['x-redbox-roles']).to.deep.equal(['Readers', 'Editors']);

    const document = buildOpenApiDocument([customRoute], { title: 'Custom API', version: '1.0.0' });
    const operation = document.paths['/{branding}/{portal}/api/custom']?.get as Record<string, unknown>;

    expect(operation['x-redbox-roles']).to.deep.equal(['Readers', 'Editors']);
  });

  it('should document bearer auth only in OpenAPI', function () {
    const document = buildCoreApiOpenApiDocument();

    expect(document.components.securitySchemes).to.have.property('bearerAuth');
    expect(document.components.securitySchemes).to.not.have.property('cookieAuth');

    const operation = document.paths['/{branding}/{portal}/api/users']?.get as Record<string, unknown>;
    expect(operation.security).to.deep.equal([{ bearerAuth: [] }]);
  });

  it('should include hook-contributed routes in merged docs', function () {
    // This assertion intentionally generates three complete API artifacts; slower CI hosts need a scoped budget.
    this.timeout(30_000);
    const hookRoute: ApiRouteDefinition = {
      method: 'get',
      path: '/:branding/:portal/api/hooks/example',
      controller: 'hook/ExampleController',
      action: 'show',
      summary: 'Hook example route',
    };

    const configuration: Record<string, unknown> = {
      apiRoutesHooks: [() => [hookRoute]],
    };
    const mergedRouteConfig = buildMergedApiRouteConfig(configuration);
    configuration.routes = mergedRouteConfig;

    const mergedDocument = buildMergedApiOpenApiDocument({ branding: 'default', portal: 'rdmp' }, configuration);
    expect(mergedDocument.paths).to.have.property('/default/rdmp/api/hooks/example');
    expect(
      (mergedDocument.paths['/default/rdmp/api/hooks/example']?.get as Record<string, unknown>)?.summary
    ).to.equal('Hook example route');

    const coreDocument = buildCoreApiOpenApiDocument({ branding: 'default', portal: 'rdmp' });
    expect(coreDocument.paths).to.not.have.property('/default/rdmp/api/hooks/example');

    const blueprint = buildMergedApiBlueprint({ branding: 'default', portal: 'rdmp' }, configuration);
    expect(blueprint).to.include('GET /default/rdmp/api/hooks/example');
    expect(blueprint).to.include('+ Summary: Hook example route');
  });

  it('should fail when the merged runtime route table includes an uncontracted legacy API route', function () {
    const runtimeRoutes: Record<string, unknown> = {
      ...buildCoreApiRouteConfig(),
      '/:branding/:portal/api/hooks/legacy': {
        controller: 'hook/LegacyController',
        action: 'show',
      },
    };

    const configuration = {
      apiRoutesHooks: [],
      routes: runtimeRoutes,
    };
    expect(() => getMergedApiRoutes(configuration)).to.throw(
      'Legacy API route in merged runtime route table must declare an HTTP method'
    );
    expect(() => buildMergedApiRouteConfig(configuration)).to.throw(
      'Legacy API route in merged runtime route table must declare an HTTP method'
    );
  });

  it('should fail fast when duplicate method/path routes are built', function () {
    const duplicateRoutes: ApiRouteDefinition[] = [
      {
        method: 'get',
        path: '/api/duplicates',
        controller: 'duplicates/FirstController',
        action: 'show',
      },
      {
        method: 'get',
        path: '/api/duplicates',
        controller: 'duplicates/SecondController',
        action: 'show',
      },
    ];

    expect(() => toRouteMap(duplicateRoutes)).to.throw('Duplicate API route detected');
    expect(() => buildSailsRouteConfig(duplicateRoutes)).to.throw('Duplicate API route detected');
    expect(() => buildOpenApiDocument(duplicateRoutes, { title: 'Duplicate routes', version: '1.0.0' })).to.throw(
      'Duplicate API route detected'
    );
    expect(() => buildApiBlueprint(duplicateRoutes)).to.throw('Duplicate API route detected');
  });

  it('should order Sails routes by specificity', function () {
    const routeConfig = buildSailsRouteConfig([
      {
        method: 'get',
        path: '/api/widgets/:id*',
        controller: 'widgets/WildcardController',
        action: 'show',
      },
      {
        method: 'get',
        path: '/api/widgets/:id',
        controller: 'widgets/ParamController',
        action: 'show',
      },
      {
        method: 'get',
        path: '/api/widgets/static',
        controller: 'widgets/StaticController',
        action: 'show',
      },
    ]);

    expect(Object.keys(routeConfig)).to.deep.equal([
      'get /api/widgets/static',
      'get /api/widgets/:id',
      'get /api/widgets/:id*',
    ]);
  });

  it('should leave contract-first route auth to controller policies', function () {
    const routeConfig = buildSailsRouteConfig([apiRoute('get', '/api/widgets', 'webservice/WidgetController', 'list')]);

    expect(routeConfig['get /api/widgets']).to.deep.equal({
      controller: 'webservice/WidgetController',
      action: 'list',
      csrf: false,
    });
  });

  it('should resolve admin report config routes against the API contract', async function () {
    const request = {
      method: 'post',
      route: 'post /:branding/:portal/admin/report-config/preview',
      path: '/default/rdmp/admin/report-config/preview',
    };
    const fixture = await httpRouteFixture(router => {
      for (const declaration of queryReadRoutes) {
        if (declaration.method !== 'post') continue;
        router.post(declaration.path, (req, res) => {
          res.json({ method: req.method.toLowerCase(), path: req.route.path, action: declaration.action });
        });
      }
    });
    try {
      const response = await fixture.request(request.path, { method: request.method });
      expect(response.status).to.equal(200);
      expect(response.body.method + ' ' + response.body.path).to.equal(request.route);
      const route = getMergedApiRoutes({}).find(candidate =>
        candidate.method === response.body.method &&
        candidate.action === response.body.action &&
        candidate.path.replace('/api/', '/admin/') === response.body.path
      );
      expect(route?.path).to.equal('/:branding/:portal/api/report-config/preview');
      expect(route?.action).to.equal('previewConfig');
    } finally {
      await fixture.close();
    }
  });

  it('should include the legacy integration audit endpoint in generated routes', function () {
    expect(buildCoreApiRouteConfig())
      .to.have.property('get /:branding/:portal/api/integration-audit/:oid')
      .that.deep.equals({
        controller: 'webservice/IntegrationAuditController',
        action: 'getAuditLog',
        csrf: false,
      });
  });

  it('should register the three record-schema GET routes with unique method/path keys', function () {
    const registeredRoutes = registerCoreApiRoutes();
    const registeredKeys = registeredRoutes.map(route => `${route.method} ${route.path}`);
    const registeredRecordSchemaRoutes = registeredRoutes.filter(
      route => route.controller === 'webservice/RecordSchemaController'
    );

    expect(new Set(registeredKeys).size).to.equal(registeredKeys.length);
    expect(registeredRecordSchemaRoutes).to.have.length(3);
    expect(registeredRecordSchemaRoutes).to.have.deep.members([...recordSchemaApiRoutes]);
    expect(registeredRecordSchemaRoutes.map(route => `${route.method} ${route.path}`)).to.have.members([
      'get /:branding/:portal/api/records/schemas/create/:recordType',
      'get /:branding/:portal/api/records/schemas/update/:oid',
      'get /:branding/:portal/api/records/schemas/:digest',
    ]);

    const routeConfig = buildCoreApiRouteConfig();
    for (const route of recordSchemaApiRoutes) {
      expect(routeConfig[`${route.method} ${route.path}`]).to.deep.equal({
        controller: 'webservice/RecordSchemaController',
        action: route.action,
        csrf: false,
      });
    }
  });

  it('should publish all three typed record-schema operations in generated OpenAPI', function () {
    const schemaEtag = `"sha256:${'a'.repeat(64)}"`;
    for (const route of recordSchemaApiRoutes) {
      expect(route.request?.headers?.safeParse({}).success).to.equal(true);
      expect(route.request?.headers?.safeParse({ 'If-None-Match': schemaEtag }).success).to.equal(true);
      expect(route.request?.headers?.safeParse({ 'If-None-Match': [schemaEtag, schemaEtag] }).success).to.equal(false);
    }
    for (const [route, params] of [
      [resolveCreateRecordSchemaRoute, { branding: 'default', portal: 'rdmp', recordType: 'dataset' }],
      [resolveUpdateRecordSchemaRoute, { branding: 'default', portal: 'rdmp', oid: 'record-1' }],
      [getImmutableRecordSchemaRoute, { branding: 'default', portal: 'rdmp', digest: 'a'.repeat(64) }],
    ] as const) {
      expect(route.request?.params?.safeParse(params).success).to.equal(true);
      expect(route.request?.params?.safeParse({ ...params, branding: undefined }).success).to.equal(false);
      expect(route.request?.params?.safeParse({ ...params, portal: undefined }).success).to.equal(false);
    }
    for (const route of [resolveCreateRecordSchemaRoute, resolveUpdateRecordSchemaRoute]) {
      expect(route.request?.query?.safeParse({}).success).to.equal(true);
      expect(route.request?.query?.safeParse({ operation: 'submit' }).success).to.equal(true);
      expect(route.request?.query?.safeParse({ operation: 'bad operation' }).success).to.equal(false);
    }
    expect(getImmutableRecordSchemaRoute.request?.query).to.equal(undefined);
    expect(
      getImmutableRecordSchemaRoute.request?.params?.safeParse({
        branding: 'default',
        portal: 'rdmp',
        digest: 'A'.repeat(64),
      }).success
    ).to.equal(false);

    const document = buildCoreApiOpenApiDocument();
    const openApiOperationSchema = z
      .object({
        operationId: z.string(),
        security: z.array(z.record(z.string(), z.array(z.string()))),
        parameters: z.array(
          z
            .object({
              name: z.string(),
              in: z.string(),
              required: z.boolean(),
              schema: z.object({ pattern: z.string().optional() }).passthrough().optional(),
            })
            .passthrough()
        ),
        responses: z.record(
          z.string(),
          z
            .object({
              content: z
                .record(
                  z.string(),
                  z
                    .object({
                      schema: z
                        .object({ required: z.array(z.string()).optional() })
                        .passthrough()
                        .optional(),
                    })
                    .passthrough()
                )
                .optional(),
              headers: z.record(z.string(), z.unknown()).optional(),
            })
            .passthrough()
        ),
      })
      .passthrough();
    const operations = [
      {
        path: '/{branding}/{portal}/api/records/schemas/create/{recordType}',
        operationId: 'resolveCreateRecordSchema',
        pathParameterNames: ['branding', 'portal', 'recordType'],
        acceptsOperation: true,
        hasCanonicalLink: true,
      },
      {
        path: '/{branding}/{portal}/api/records/schemas/update/{oid}',
        operationId: 'resolveUpdateRecordSchema',
        pathParameterNames: ['branding', 'portal', 'oid'],
        acceptsOperation: true,
        hasCanonicalLink: true,
      },
      {
        path: '/{branding}/{portal}/api/records/schemas/{digest}',
        operationId: 'getImmutableRecordSchema',
        pathParameterNames: ['branding', 'portal', 'digest'],
        acceptsOperation: false,
        hasCanonicalLink: false,
      },
    ] as const;

    expect(Object.keys(document.paths).filter(path => path.includes('/api/records/schemas/'))).to.have.members(
      operations.map(operation => operation.path)
    );

    for (const expectedOperation of operations) {
      const pathItem = document.paths[expectedOperation.path];
      expect(Object.keys(pathItem ?? {})).to.deep.equal(['get']);

      const operation = openApiOperationSchema.parse(pathItem?.get);
      expect(operation.operationId).to.equal(expectedOperation.operationId);
      expect(operation.security).to.deep.equal([{ bearerAuth: [] }]);

      for (const parameterName of expectedOperation.pathParameterNames) {
        const pathParameter = operation.parameters.find(parameter => parameter.name === parameterName);
        expect(pathParameter, `${expectedOperation.operationId} ${parameterName}`).to.deep.include({
          in: 'path',
          required: true,
        });
      }

      const ifNoneMatch = operation.parameters?.find(parameter => parameter.name === 'If-None-Match');
      expect(ifNoneMatch).to.deep.include({ in: 'header', required: false });
      expect(ifNoneMatch?.schema?.pattern).to.equal('^"sha256:[0-9a-f]{64}"$');

      const operationParameter = operation.parameters?.find(parameter => parameter.name === 'operation');
      if (expectedOperation.acceptsOperation) {
        expect(operationParameter).to.deep.include({ in: 'query', required: false });
      } else {
        expect(operationParameter).to.equal(undefined);
      }

      const success = operation.responses?.['200'];
      expect(success?.content).to.have.all.keys('application/schema+json');
      expect(success?.content?.['application/schema+json']?.schema).to.exist;
      expect(success?.headers).to.include.all.keys('ETag', 'Cache-Control', 'Vary');
      if (expectedOperation.hasCanonicalLink) {
        expect(success?.headers).to.have.property('Link');
      } else {
        expect(success?.headers).not.to.have.property('Link');
      }

      expect(operation.responses?.['304']?.content).to.equal(undefined);
      const problemStatuses = ['400', '401', '403', '404', '409', '413', '422', '503'];
      expect(Object.keys(operation.responses ?? {}).sort()).to.deep.equal(['200', '304', ...problemStatuses].sort());
      for (const status of problemStatuses) {
        const problem = operation.responses?.[status];
        expect(problem?.content).to.have.all.keys('application/problem+json');
        expect(problem?.content?.['application/problem+json']?.schema?.required).to.include.members([
          'type',
          'title',
          'status',
          'detail',
          'instance',
          'code',
        ]);
      }
    }
  });

  it('should omit no-store caching only from the exact record-schema action policy chains', function () {
    const schemaPolicies = policies['webservice/RecordSchemaController'] as Record<string, unknown>;
    const schemaActionPolicies = [
      'brandingAndPortal',
      'checkBrandingValid',
      'setLang',
      'prepWs',
      'i18nLanguages',
      'menuResolver',
      'isWebServiceAuthenticated',
      'checkRecordSchemaAuth',
      'contentSecurityPolicy',
      'validateApiContractRequest',
    ];

    expect(schemaPolicies).to.deep.equal({
      '*': [
        'noCache',
        'brandingAndPortal',
        'checkBrandingValid',
        'setLang',
        'prepWs',
        'i18nLanguages',
        'menuResolver',
        'isWebServiceAuthenticated',
        'checkAuth',
        'contentSecurityPolicy',
      ],
      create: schemaActionPolicies,
      update: schemaActionPolicies,
      immutable: schemaActionPolicies,
    });
  });

  it('should retain the default validation chain outside schema and GraphQL routes', function () {
    const expectedPolicies = [
      'noCache',
      'brandingAndPortal',
      'checkBrandingValid',
      'setLang',
      'prepWs',
      'i18nLanguages',
      'menuResolver',
      'isWebServiceAuthenticated',
      'checkAuth',
      'contentSecurityPolicy',
      'validateApiContractRequest',
    ];

    for (const route of registerCoreApiRoutes()) {
      if (['webservice/RecordSchemaController', 'webservice/RecordGraphqlController'].includes(route.controller)) continue;

      const controllerPolicies = policies[route.controller] as Record<string, unknown>;
      const expected =
        route.controller === 'webservice/FigshareAdminController'
          ? ['noCache', 'figshareAdminSession', ...expectedPolicies.filter(policy =>
              !['noCache', 'isWebServiceAuthenticated'].includes(policy))]
          : ['GenerationModelAdminController', 'GenerationProfileAdminController'].includes(route.controller)
          ? ['noCache', 'generationModelAdmin', ...expectedPolicies.filter(policy =>
              !['noCache', 'isWebServiceAuthenticated', 'validateApiContractRequest'].includes(policy))]
          : route.controller === 'webservice/NamedQueryController' && ['preparePromotion', 'prepareSavedExploration', 'savedExplorations'].includes(route.action)
          ? [...(route.method === 'get' ? [] : ['namedQueryMutationCsrf']), ...expectedPolicies.filter(policy => policy !== 'isWebServiceAuthenticated')]
          :
        (route.controller === 'webservice/NamedQueryController' &&
        ['createQuery', 'updateQuery', 'deleteQuery'].includes(route.action)) ||
        (route.controller === 'webservice/ReportController' && ['createConfig', 'updateConfig', 'deleteConfig'].includes(route.action))
          ? expectedPolicies.flatMap(policy =>
              policy === 'isWebServiceAuthenticated' ? ['namedQueryMutationCsrf', policy] : [policy]
            )
          : expectedPolicies;
      expect(controllerPolicies[route.action], `${route.controller}.${route.action}`).to.deep.equal(expected);
    }
  });

  it('should retain attachment authentication when browser record contracts are registered', function () {
    const recordPolicies = policies.RecordController as Record<string, string[]>;
    const defaultPolicies = recordPolicies['*'];

    expect(recordPolicies.doAttachment).to.deep.equal(
      defaultPolicies.flatMap(policy => policy === 'checkAuth' ? ['companionAttachmentUploadAuth', policy] : [policy])
    );
    expect(recordPolicies.resolveRelatedMetadata).to.deep.equal([...defaultPolicies, 'validateApiContractRequest']);
  });

  it('should retain Companion attachment authorization when record contracts are registered', function () {
    const recordPolicies = policies.RecordController as Record<string, string[]>;
    expect(recordPolicies.doAttachment).to.include('companionAttachmentUploadAuth');
    expect(recordPolicies.doAttachment.indexOf('companionAttachmentUploadAuth')).to.be.lessThan(recordPolicies.doAttachment.indexOf('checkAuth'));
    expect(recordPolicies.bulkDeletedRecords).to.include('validateApiContractRequest');
  });

  it('should build and merge contract validation policies for hook API routes', function () {
    const hookRoute: ApiRouteDefinition = {
      method: 'post',
      path: '/:branding/:portal/api/hooks/widgets',
      controller: 'hooks/WidgetController',
      action: 'create',
    };
    const hookPolicies = buildContractApiPolicies([hookRoute]);
    const targetPolicies: PoliciesConfig = {
      'hooks/WidgetController': {
        customAction: ['customPolicy'],
      },
    };

    expect((hookPolicies['hooks/WidgetController'] as Record<string, unknown>).create).to.deep.equal([
      'noCache',
      'brandingAndPortal',
      'checkBrandingValid',
      'setLang',
      'prepWs',
      'i18nLanguages',
      'menuResolver',
      'isWebServiceAuthenticated',
      'checkAuth',
      'contentSecurityPolicy',
      'validateApiContractRequest',
    ]);

    expect(mergeContractApiPolicies(targetPolicies, [hookRoute])).to.equal(targetPolicies);
    expect(targetPolicies['hooks/WidgetController']).to.deep.equal({
      '*': [
        'noCache',
        'brandingAndPortal',
        'checkBrandingValid',
        'setLang',
        'prepWs',
        'i18nLanguages',
        'menuResolver',
        'isWebServiceAuthenticated',
        'checkAuth',
        'contentSecurityPolicy',
      ],
      customAction: ['customPolicy'],
      create: [
        'noCache',
        'brandingAndPortal',
        'checkBrandingValid',
        'setLang',
        'prepWs',
        'i18nLanguages',
        'menuResolver',
        'isWebServiceAuthenticated',
        'checkAuth',
        'contentSecurityPolicy',
        'validateApiContractRequest',
      ],
    });
  });

  it('should fail fast when a hook duplicates a core route', function () {
    const hookRoute: ApiRouteDefinition = {
      method: 'put',
      path: '/:branding/:portal/api/users',
      controller: 'hooks/DuplicateUsersController',
      action: 'create',
    };

    const configuration = {
      apiRoutesHooks: [() => [hookRoute]],
    };
    expect(() => getMergedApiRoutes(configuration)).to.throw('Duplicate API route detected');
    expect(() => buildMergedApiRouteConfig(configuration)).to.throw('Duplicate API route detected');
    expect(() => buildMergedApiOpenApiDocument({ branding: 'default', portal: 'rdmp' }, configuration)).to.throw(
      'Duplicate API route detected'
    );
    expect(() => buildMergedApiBlueprint({ branding: 'default', portal: 'rdmp' }, configuration)).to.throw(
      'Duplicate API route detected'
    );
  });

  it('should keep OpenAPI output standards-safe and exclude app-only translation routes', async function () {
    const document = buildCoreApiOpenApiDocument();
    const json = JSON.stringify(document);

    expect(json).to.not.include('"type":"any"');
    expect(document.paths).to.not.have.property('/{branding}/{portal}/app/i18n/bundles/{locale}/{namespace}/enabled');
  });

  it('should validate generated OpenAPI documents with swagger-parser', async function () {
    this.timeout(60_000);

    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-openapi-validation-'));

    try {
      const documents = {
        generic: buildCoreApiOpenApiDocument(),
        specialized: buildMergedApiOpenApiDocument({ branding: 'default', portal: 'rdmp' }),
      };
      for (const [name, document] of Object.entries(documents)) {
        const documentPath = path.join(tempDirectory, `${name}.json`);
        await fs.writeFile(documentPath, JSON.stringify(document));
        await SwaggerParser.validate(documentPath);
      }
    } finally {
      await fs.rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it('should not emit empty required arrays in OpenAPI schemas', function () {
    const document = buildCoreApiOpenApiDocument();
    const emptyRequiredArrayPaths = collectEmptyRequiredArrayPaths(document);

    expect(emptyRequiredArrayPaths).to.deep.equal([]);
  });

  it('should document wildcard translation keys as reserved path tails', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = document.paths['/{branding}/{portal}/api/i18n/entries/{locale}/{namespace}/{key}']
      ?.get as globalThis.Record<string, unknown>;
    const parameters = (operation.parameters as Array<globalThis.Record<string, unknown>>) ?? [];
    const keyParameter = parameters.find(parameter => parameter.name === 'key');

    expect(operation.description).to.contain('slash-delimited segments');
    expect(keyParameter?.description).to.contain('slash-delimited segments');
    expect(keyParameter).to.not.have.property('allowReserved');
  });

  it('should document record creation as a 201 response with a Location header', async function () {
    const document = buildCoreApiOpenApiDocument();
    const route = document.paths['/{branding}/{portal}/api/records/metadata/{recordType}']?.post as globalThis.Record<
      string,
      unknown
    >;
    const responses = route.responses as globalThis.Record<string, globalThis.Record<string, unknown>>;
    const created = responses['201'];
    const createdSchema = (created.content as globalThis.Record<string, globalThis.Record<string, unknown>>)[
      'application/json'
    ].schema as globalThis.Record<string, unknown>;

    expect(created).to.exist;
    const variants = (createdSchema.anyOf ?? createdSchema.oneOf) as OpenApiSchema[];
    const legacySchema = variants.find(schema => schema.properties?.success);
    const v2Schema = variants.find(schema => schema.properties?.meta);
    expect(legacySchema?.properties).to.have.property('oid');
    expect(legacySchema?.properties).to.have.property('message');
    expect(legacySchema?.properties).to.have.property('metadata');
    expect(legacySchema?.properties).to.have.property('totalItems');
    expect(legacySchema?.properties).to.have.property('items');
    expect(v2Schema?.properties).to.have.property('data');
    expect(v2Schema?.properties).to.have.property('meta');
    expect(created.headers).to.have.property('Location');
    expect(created.headers).to.have.property('Link');
  });

  it('validates and documents the optional operation query on every record save route', function () {
    for (const route of [createRecordRoute, updateMetaRoute, transitionWorkflowRoute]) {
      const missing = validateApiRouteRequest(
        {
          params:
            route === createRecordRoute
              ? { branding: 'default', portal: 'rdmp', recordType: 'dataset' }
              : route === transitionWorkflowRoute
                ? { targetStep: 'review', oid: 'record-1' }
                : { oid: 'record-1' },
          query: {},
          headers: {},
          body: {},
        } satisfies ApiRequestInput,
        route
      );
      expect(missing.valid).to.equal(true);

      const supplied = validateApiRouteRequest(
        {
          params:
            route === createRecordRoute
              ? { branding: 'default', portal: 'rdmp', recordType: 'dataset' }
              : route === transitionWorkflowRoute
                ? { targetStep: 'review', oid: 'record-1' }
                : { oid: 'record-1' },
          query: { operation: ' Submit.v2 ' },
          headers: {},
          body: {},
        } satisfies ApiRequestInput,
        route
      );
      expect(supplied.valid).to.equal(true);
      if (supplied.valid) expect(supplied.query.operation).to.equal(' Submit.v2 ');

      const malformed = validateApiRouteRequest(
        {
          params:
            route === createRecordRoute
              ? { branding: 'default', portal: 'rdmp', recordType: 'dataset' }
              : route === transitionWorkflowRoute
                ? { targetStep: 'review', oid: 'record-1' }
                : { oid: 'record-1' },
          query: { operation: 'bad operation with spaces' },
          headers: {},
          body: {},
        } satisfies ApiRequestInput,
        route
      );
      expect(malformed.valid).to.equal(false);
      if (!malformed.valid) {
        expect(malformed.issues).to.deep.include({
          path: 'query.operation',
          message: 'record-validation-operation-invalid',
        });
        expect(JSON.stringify(malformed.issues)).not.to.include('bad operation with spaces');
      }
    }

    const document = buildCoreApiOpenApiDocument();
    for (const [path, method] of [
      ['/{branding}/{portal}/api/records/metadata/{recordType}', 'post'],
      ['/{branding}/{portal}/api/records/metadata/{oid}', 'put'],
      ['/{branding}/{portal}/api/records/workflow/step/{targetStep}/{oid}', 'post'],
    ] as const) {
      const operation = asOpenApiOperation(document.paths[path]?.[method]);
      const parameter = operation.parameters?.find(item => item.name === 'operation');
      expect(parameter, `${method.toUpperCase()} ${path}`).to.exist;
      expect(parameter).not.to.have.property('required', true);
      expect(parameter?.schema?.maxLength).to.equal(64);
      expect(parameter?.schema?.pattern).to.equal('^[A-Za-z][A-Za-z0-9._-]{0,63}$');
      expect(operation.responses).to.include.all.keys('400', '403', '500');
    }
  });

  it('validates and documents the conflict-aware record HTTP contract', function () {
    const mutationRoutes = [
      updateMetaRoute,
      updateObjectMetaRoute,
      addUserEditRoute,
      transitionWorkflowRoute,
      deleteRecordRoute,
      restoreRecordRoute,
      destroyDeletedRecordRoute,
    ];
    for (const route of mutationRoutes) {
      expect(responseStatuses(route)).to.include.members([200, 400, 403, 409, 412, 428, 500]);
      const headers = route.request?.headers;
      expect(headers).to.exist;
      expect(
        headers?.safeParse({
          'If-Match': formatRecordEntityTag('record-1', 3),
          'X-ReDBox-Save-Request-Id': '00000000-0000-4000-8000-000000000031',
          'X-ReDBox-Concurrency-Resolution': 'client-auto-merged',
          'X-ReDBox-Resolution-Of-Request-Id': '00000000-0000-4000-8000-000000000032',
        }).success
      ).to.equal(true);
      expect(headers?.safeParse({ 'If-Match': 'x'.repeat(129) }).success).to.equal(false);
      for (const status of [200, 409, 412, 428]) {
        expect(route.responses?.[status]?.headers).to.have.property('ETag');
      }
    }

    const lowercaseRequest = {
      params: { oid: 'record-1' },
      query: {},
      headers: { 'if-match': formatRecordEntityTag('record-1', 3) },
      body: {},
    } satisfies ApiRequestInput;
    const extracted = extractApiRequest(lowercaseRequest, updateMetaRoute.request);
    expect(extracted.headers).to.deep.include({ 'If-Match': formatRecordEntityTag('record-1', 3) });

    for (const route of [getMetaRoute, getPermissionsRoute, getDeletedRecordRoute]) {
      expect(route.responses?.[200]?.headers).to.have.property('ETag');
    }
    expect(createRecordRoute.responses?.[201]?.headers).to.have.property('ETag');
    expect(deleteRecordRoute.request?.query?.safeParse({ permanent: 'true' }).success).to.equal(true);
    expect(deleteRecordRoute.request?.query?.safeParse({ permanent: 'yes' }).success).to.equal(false);

    const document = buildCoreApiOpenApiDocument();
    const updateOperation = document.paths['/{branding}/{portal}/api/records/metadata/{oid}']?.put as OpenApiOperation;
    const ifMatch = updateOperation.parameters?.find(parameter => parameter.name === 'If-Match');
    expect(ifMatch).to.exist;
    expect(ifMatch?.schema?.pattern).to.be.a('string').and.not.equal('');
    const schemaIfMatch = updateOperation.parameters?.find(
      parameter => parameter.name === 'X-ReDBox-Record-Schema-If-Match'
    );
    expect(schemaIfMatch).to.exist;
    expect(updateOperation.responses?.['412']?.headers).to.have.property('ETag');
    expect(updateOperation.responses?.['428']?.content?.['application/json']?.schema).to.exist;
    expect(updateOperation.responses?.['412']?.description).to.equal('Record revision or schema precondition failed');
    expect(updateOperation.responses?.['412']?.content?.['application/json']?.schema).to.deep.equal(
      updateOperation.responses?.['400']?.content?.['application/json']?.schema
    );

    const transitionOperation = document.paths['/{branding}/{portal}/api/records/workflow/step/{targetStep}/{oid}']
      ?.post as OpenApiOperation;
    expect(transitionOperation.responses?.['412']?.description).to.equal(
      'Record revision or schema precondition failed'
    );
    expect(transitionOperation.responses?.['412']?.content?.['application/json']?.schema).to.deep.equal(
      transitionOperation.responses?.['400']?.content?.['application/json']?.schema
    );

    const deleteOperation = document.paths['/{branding}/{portal}/api/records/metadata/{oid}']
      ?.delete as OpenApiOperation;
    expect(deleteOperation.parameters?.find(parameter => parameter.name === 'permanent')).to.exist;
    expect(deleteOperation.parameters?.find(parameter => parameter.name === 'If-Match')).to.exist;
    expect(deleteOperation.responses).to.include.all.keys('200', '409', '412', '428');

    const deletedPath = document.paths['/{branding}/{portal}/api/deletedrecords/{oid}'];
    expect((deletedPath?.get as OpenApiOperation)?.responses?.['200']?.headers).to.have.property('ETag');
    for (const operation of [deletedPath?.put, deletedPath?.delete] as OpenApiOperation[]) {
      expect(operation.parameters?.find(parameter => parameter.name === 'If-Match')).to.exist;
      expect(operation.responses).to.include.all.keys('200', '409', '412', '428');
    }
  });

  it('validates, extracts, and documents schema digest headers separately from revision If-Match', function () {
    const schemaIfMatch = `"sha256:${'a'.repeat(64)}"`;
    for (const route of [updateMetaRoute, transitionWorkflowRoute]) {
      const request = {
        params: route === updateMetaRoute ? { oid: 'record-1' } : { targetStep: 'review', oid: 'record-1' },
        query: {},
        headers: { [RECORD_SCHEMA_WRITE_PRECONDITION_HEADER.toLowerCase()]: schemaIfMatch },
        body: {},
      } satisfies ApiRequestInput;
      const result = validateApiRouteRequest(request, route);

      expect(result.valid).to.equal(true);
      if (!result.valid) throw new Error('Expected schema If-Match request validation to pass.');
      expect(result.headers).to.deep.include({ [RECORD_SCHEMA_WRITE_PRECONDITION_HEADER]: schemaIfMatch });
    }

    const document = buildCoreApiOpenApiDocument();
    const operations = [
      asOpenApiOperation(document.paths['/{branding}/{portal}/api/records/metadata/{oid}']?.put),
      asOpenApiOperation(document.paths['/{branding}/{portal}/api/records/workflow/step/{targetStep}/{oid}']?.post),
    ];
    for (const operation of operations) {
      const parameter = operation.parameters?.find(item => item.name === RECORD_SCHEMA_WRITE_PRECONDITION_HEADER);
      expect(parameter).to.deep.include({ in: 'header', required: false });
      expect(parameter?.schema?.description).to.equal('Strong record-schema ETag for conditional updates');
      expect(parameter?.schema?.pattern).to.equal('^"sha256:[0-9a-f]{64}"$');
    }
  });

  it('keeps the schema precondition optional on update metadata requests', function () {
    const request = {
      params: { oid: 'record-1' },
      query: {},
      headers: {},
      body: { title: 'Compatible update' },
    } satisfies ApiRequestInput;
    const result = validateApiRouteRequest(request, updateMetaRoute);

    expect(result.valid).to.equal(true);
    if (!result.valid) throw new Error('Expected an update without a schema precondition to remain valid.');
    expect(result.headers?.[RECORD_SCHEMA_WRITE_PRECONDITION_HEADER]).to.equal(undefined);
    expect(updateMetaRoute.request?.headers?.safeParse({}).success).to.equal(true);
  });

  it('rejects repeated schema If-Match header values without selecting the first value', function () {
    const ifMatch = `"sha256:${'a'.repeat(64)}"`;
    for (const route of [updateMetaRoute, transitionWorkflowRoute]) {
      const result = validateApiRouteRequest(
        {
          params: route === updateMetaRoute ? { oid: 'record-1' } : { targetStep: 'review', oid: 'record-1' },
          query: {},
          headers: { [RECORD_SCHEMA_WRITE_PRECONDITION_HEADER.toLowerCase()]: [ifMatch, ifMatch] },
          body: {},
        } satisfies ApiRequestInput,
        route
      );

      expect(result.valid).to.equal(false);
      if (result.valid) throw new Error('Expected repeated schema If-Match request validation to fail.');
      expect(result.issues.some(issue => issue.path === `headers.${RECORD_SCHEMA_WRITE_PRECONDITION_HEADER}`)).to.equal(
        true
      );
    }
  });

  it('publishes bounded dynamic record-schema resolver metadata for create and update writes', function () {
    const document = buildCoreApiOpenApiDocument();
    const createOperation = asOpenApiOperation(
      document.paths['/{branding}/{portal}/api/records/metadata/{recordType}']?.post
    );
    const updateOperation = asOpenApiOperation(document.paths['/{branding}/{portal}/api/records/metadata/{oid}']?.put);
    const createExtension = createOperation['x-redbox-record-schema-resolver'];
    const updateExtension = updateOperation['x-redbox-record-schema-resolver'];

    expect(createExtension).to.deep.equal({
      routeTemplate: RECORD_SCHEMA_CREATE_RESOLVER_ROUTE_TEMPLATE,
      schemaKind: 'create',
      operationParameter: { name: 'operation', in: 'query', required: false },
      mediaType: RECORD_SCHEMA_RESPONSE_MEDIA_TYPE,
      etag: {
        format: '"sha256:<64-lowercase-hex>"',
        responseHeader: 'ETag',
        revalidationRequestHeader: 'If-None-Match',
        notModifiedStatus: 304,
        authorizationRequiredForRevalidation: true,
      },
    });
    expect(updateExtension).to.deep.equal({
      routeTemplate: RECORD_SCHEMA_UPDATE_RESOLVER_ROUTE_TEMPLATE,
      schemaKind: 'update',
      operationParameter: { name: 'operation', in: 'query', required: false },
      mediaType: RECORD_SCHEMA_RESPONSE_MEDIA_TYPE,
      etag: {
        format: '"sha256:<64-lowercase-hex>"',
        responseHeader: 'ETag',
        revalidationRequestHeader: 'If-None-Match',
        notModifiedStatus: 304,
        authorizationRequiredForRevalidation: true,
        recordWritePreconditionRequestHeader: 'X-ReDBox-Record-Schema-If-Match',
        recordWritePreconditionRequired: false,
        preconditionFailedStatus: 412,
        comparison: 'current-resolved-full-document',
      },
    });
    expect(JSON.stringify([createExtension, updateExtension]).length).to.be.lessThan(2_000);
  });

  it('keeps OpenAPI 3.0.3 bounded and form-independent without embedding generated schemas', function () {
    this.timeout(20_000);
    const configuration: Record<string, unknown> = {};
    const privateFormMarker = 'must-not-appear-in-static-openapi';
    const configuredForms = Object.fromEntries(
      Array.from({ length: 2_000 }, (_, index) => [
        `configured-form-${index}`,
        {
          name: `Configured form ${index}`,
          components: [{ type: 'text', property: `${privateFormMarker}-${index}` }],
        },
      ])
    );

    Reflect.set(configuration, 'form', { defaultForm: 'default', forms: {} });
    const withoutConfiguredForms = buildMergedApiOpenApiDocument({}, configuration);
    const withoutConfiguredFormsJson = JSON.stringify(withoutConfiguredForms);

    Reflect.set(configuration, 'form', { defaultForm: 'default', forms: configuredForms });
    const withConfiguredForms = buildMergedApiOpenApiDocument({}, configuration);
    const withConfiguredFormsJson = JSON.stringify(withConfiguredForms);

    expect(withConfiguredForms.openapi).to.equal('3.0.3');
    expect(withConfiguredForms).to.deep.equal(withoutConfiguredForms);
    expect(withConfiguredFormsJson.length).to.equal(withoutConfiguredFormsJson.length);
    expect(withConfiguredFormsJson).not.to.include(privateFormMarker);
    expect(
      withConfiguredFormsJson.match(new RegExp(RECORD_SCHEMA_RESOLVER_OPENAPI_EXTENSION, 'g')) ?? []
    ).to.have.length(2);
  });

  it('should model the legacy response envelopes', function () {
    expect(apiErrorResponseSchema.safeParse({ message: 'Boom' }).success).to.equal(true);
    expect(apiErrorResponseSchema.safeParse({ message: 'Boom', details: 'Something failed' }).success).to.equal(true);
    expect(apiActionResponseSchema.safeParse({ message: 'Done', details: '' }).success).to.equal(true);
    expect(
      apiObjectActionResponseSchema.safeParse({ oid: 'record-1', message: 'Queued', details: '' }).success
    ).to.equal(true);
    expect(
      apiHarvestResponseSchema.safeParse({
        harvestId: 'harvest-1',
        oid: 'record-1',
        message: 'Created',
        details: '',
        status: true,
      }).success
    ).to.equal(true);
    expect(
      enhancedHarvestChunkResponseSchema.safeParse({
        run: {
          id: 'run-1',
          sourceRunId: 'source-run-1',
          status: 'running',
          recordType: 'rdmp',
          sourceName: 'source-a',
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          chunksProcessed: 1,
          duplicateChunks: 0,
        },
        chunk: {
          id: 'chunk-1',
          contentHash: 'hash-1',
          attempt: 1,
          status: 'processed',
          recordCount: 1,
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          duplicate: false,
        },
      }).success
    ).to.equal(true);
    expect(
      harvestRouteResponseSchema.safeParse({
        run: {
          id: 'run-1',
          sourceRunId: 'source-run-1',
          status: 'running',
          recordType: 'rdmp',
          sourceName: 'source-a',
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          chunksProcessed: 1,
          duplicateChunks: 0,
        },
        chunk: {
          id: 'chunk-1',
          contentHash: 'hash-1',
          attempt: 1,
          status: 'processed',
          recordCount: 1,
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          duplicate: false,
        },
      }).success
    ).to.equal(true);
    expect(
      harvestRunSummarySchema.safeParse({
        id: 'run-1',
        sourceRunId: 'source-run-1',
        status: 'running',
        recordType: 'rdmp',
        sourceName: 'source-a',
        totalProcessed: 1,
        created: 1,
        updated: 0,
        deleted: 0,
        unchanged: 0,
        failed: 0,
        chunksProcessed: 1,
        duplicateChunks: 0,
      }).success
    ).to.equal(true);
    expect(
      harvestRunEventSchema.safeParse({
        id: 'event-1',
        harvestId: 'harvest-1',
        operation: 'upsert',
        outcome: 'created',
        status: true,
        createdAt: '2026-05-25T00:00:00Z',
      }).success
    ).to.equal(true);
    expect(
      harvestRunDetailResponseSchema.safeParse({
        run: {
          id: 'run-1',
          sourceRunId: 'source-run-1',
          status: 'running',
          recordType: 'rdmp',
          sourceName: 'source-a',
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          chunksProcessed: 1,
          duplicateChunks: 0,
        },
        chunks: [],
        chunksTotal: 0,
        events: [],
        eventsTotal: 0,
        aggregateCounts: {
          totalProcessed: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          failed: 0,
          chunksProcessed: 1,
          duplicateChunks: 0,
        },
      }).success
    ).to.equal(true);
    expect(
      storageServiceResponseSchema.safeParse({
        success: true,
        oid: 'record-1',
        message: 'Created',
        metadata: {},
        details: '',
        totalItems: 0,
        items: [],
      }).success
    ).to.equal(true);
    expect(
      validationOperationDiscoverySchema.safeParse({
        name: 'submit',
        label: 'Submit',
        description: 'Send for review',
        allowedTargetSteps: ['review'],
      }).success
    ).to.equal(true);
    expect(
      validationOperationDiscoverySchema.safeParse({
        name: 'bad operation',
        roles: ['Admin'],
        enabledValidationGroups: ['secret'],
      }).success
    ).to.equal(false);
    expect(
      recordSaveIssueSchema.safeParse({
        code: 'required',
        message: '@validation-required',
        class: 'RequiredValidator',
        params: { requiredThreshold: 1 },
        targetField: { dataModel: ['metadata', 'title'] },
      }).success
    ).to.equal(true);
    expect(
      recordSaveIssueSchema.safeParse({
        message: '@validation-required',
        exceptionText: 'database password',
        rawOutput: { title: 'sensitive value' },
      }).success
    ).to.equal(false);
    expect(
      createUserApiResponseSchema.safeParse({
        id: '1',
        username: 'user',
        name: 'User',
        email: 'user@example.org',
        type: 'local',
        lastLogin: null,
      }).success
    ).to.equal(true);
    expect(userApiTokenApiResponseSchema.safeParse({ id: '1', username: 'user', token: 'secret' }).success).to.equal(
      true
    );
    expect(
      listApiResponseSchema(anyField()).safeParse({ summary: { numFound: 1, page: 1, start: 0 }, records: [{ id: 1 }] })
        .success
    ).to.equal(true);
    expect(
      errorResponseItemV2Schema.safeParse({ title: 'Validation failed', detail: 'Missing field' }).success
    ).to.equal(true);
    expect(errorResponseV2Schema.safeParse({ errors: [{ title: 'Validation failed' }], meta: {} }).success).to.equal(
      true
    );
    expect(dataResponseV2Schema.safeParse({ data: { ok: true }, meta: {} }).success).to.equal(true);
    expect(
      buildResponseTypeSchema.safeParse({
        data: { ok: true },
        status: 200,
        headers: { 'X-Test': '1' },
        displayErrors: [{ title: 'Display issue' }],
        errors: [new Error('boom')],
        meta: {},
        v1: { ok: true },
      }).success
    ).to.equal(true);
  });

  it('should document the shared response schemas in OpenAPI', function () {
    const document = buildCoreApiOpenApiDocument();

    const brandingDraftRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/branding/draft']?.post);
    const brandingDraftSchema = asOpenApiSchema(
      brandingDraftRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(brandingDraftSchema.properties).to.have.property('branding');

    const brandingPreviewRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/branding/preview']?.post);
    const brandingPreviewSchema = asOpenApiSchema(
      brandingPreviewRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(brandingPreviewSchema.properties).to.have.property('token');
    expect(brandingPreviewSchema.properties).to.have.property('previewToken');
    expect(brandingPreviewSchema.properties).to.have.property('branding');

    const createUserRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/users']?.put);
    const createUserSchema = asOpenApiSchema(createUserRoute.responses?.['201']?.content?.['application/json']?.schema);
    expect(createUserSchema.properties).to.have.property('username');
    expect(createUserSchema.properties).to.have.property('lastLogin');

    const listUsersRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/users']?.get);
    const listUsersSchema = asOpenApiSchema(listUsersRoute.responses?.['200']?.content?.['application/json']?.schema);
    const listUsersRecordsSchema = asOpenApiSchema(listUsersSchema.properties?.records);
    const listUsersItemSchema = asOpenApiSchema(listUsersRecordsSchema.items);
    expect(listUsersItemSchema.properties).to.have.property('username');
    expect(listUsersItemSchema.properties).to.have.property('roles');

    const searchIndexRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/search/index']?.post);
    const searchIndexSchema = asOpenApiSchema(
      searchIndexRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(searchIndexSchema.properties).to.have.property('oid');

    const searchRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/search']?.get);
    const searchSchema = asOpenApiSchema(searchRoute.responses?.['200']?.content?.['application/json']?.schema);
    expect(searchSchema.properties).to.have.property('records');
    expect(searchSchema.properties).to.have.property('totalItems');
    expect(asOpenApiSchema(searchSchema.properties?.records).items?.properties).to.have.property('hasEditAccess');

    const recordsListRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/records/list']?.get);
    const recordsListSchema = asOpenApiSchema(
      recordsListRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(recordsListSchema.properties).to.have.property('summary');
    expect(recordsListSchema.properties).to.have.property('records');
    expect(asOpenApiSchema(recordsListSchema.properties?.records).items?.properties).to.have.property('oid');
    expect(asOpenApiSchema(recordsListSchema.properties?.records).items?.properties).to.have.property('revision');
    expect(asOpenApiSchema(recordsListSchema.properties?.records).items?.properties).to.have.property('hasEditAccess');

    const formRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/forms/get']?.get);
    const formSchema = asOpenApiSchema(formRoute.responses?.['200']?.content?.['application/json']?.schema);
    const operationItem = asOpenApiSchema(asOpenApiSchema(formSchema.properties?.validationOperations).items);
    expect(operationItem.properties).to.have.all.keys('name', 'label', 'description', 'allowedTargetSteps');
    expect(operationItem.properties).not.to.have.property('roles');
    expect(operationItem.properties).not.to.have.property('enabledValidationGroups');

    const brandingHistoryRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/branding/history']?.get);
    const brandingHistorySchema = asOpenApiSchema(
      brandingHistoryRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(asOpenApiSchema(brandingHistorySchema.items).properties).to.have.property('version');
    expect(asOpenApiSchema(brandingHistorySchema.items).properties).to.have.property('hash');

    const vocabularyGetRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/vocabulary/{id}']?.get);
    const vocabularyGetSchema = asOpenApiSchema(
      vocabularyGetRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(vocabularyGetSchema.properties).to.have.property('vocabulary');
    expect(vocabularyGetSchema.properties).to.have.property('entries');
    expect(asOpenApiSchema(vocabularyGetSchema.properties?.vocabulary).properties).to.have.property('name');
    expect(asOpenApiSchema(vocabularyGetSchema.properties?.entries).items?.properties).to.have.property('label');

    const translationListRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/i18n/entries']?.get);
    const translationListSchema = asOpenApiSchema(
      translationListRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(asOpenApiSchema(translationListSchema.items).properties).to.have.property('key');
    expect(asOpenApiSchema(translationListSchema.items).properties).to.have.property('value');

    const recordTypesListRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/recordtypes']?.get);
    const recordTypesListSchema = asOpenApiSchema(
      recordTypesListRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(asOpenApiSchema(recordTypesListSchema.properties?.records).items?.properties).to.have.property('name');
    expect(asOpenApiSchema(recordTypesListSchema.properties?.records).items?.properties).to.have.property(
      'searchFilters'
    );

    const reportRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/report/namedQuery']?.get);
    const reportSchema = asOpenApiSchema(reportRoute.responses?.['200']?.content?.['application/json']?.schema);
    const namedQueryVariants = (reportSchema.anyOf ?? reportSchema.oneOf ?? []) as OpenApiSchema[];
    expect(namedQueryVariants).to.have.length(2);
    for (const variant of namedQueryVariants)
      expect(asOpenApiSchema(variant.properties?.records).items?.properties).to.have.property('metadata');

    const integrationAuditRoute = asOpenApiOperation(
      document.paths['/{branding}/{portal}/api/integration-audit/{oid}']?.get
    );
    const integrationAuditSchema = asOpenApiSchema(
      integrationAuditRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(integrationAuditSchema.properties).to.have.property('records');

    const harvestRoute = asOpenApiOperation(
      document.paths['/{branding}/{portal}/api/records/harvest/{recordType}']?.post
    );
    const harvestSchema = asOpenApiSchema(harvestRoute.responses?.['200']?.content?.['application/json']?.schema);
    const harvestVariants = (harvestSchema.anyOf ?? harvestSchema.oneOf ?? []) as OpenApiSchema[];
    const legacyVariant = harvestVariants.find(variant => variant.type === 'array');
    const trackedVariant = harvestVariants.find(variant => variant.properties?.run != null);
    expect(asOpenApiSchema(legacyVariant?.items).properties).to.have.property('harvestId');
    expect(trackedVariant?.properties).to.have.property('run');

    const statisticsRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/harvest-runs/summary']?.get);
    expect((statisticsRoute as Record<string, unknown>)['x-redbox-roles']).to.deep.equal(['Admin']);
    const statisticsSchema = asOpenApiSchema(statisticsRoute.responses?.['200']?.content?.['application/json']?.schema);
    expect(statisticsSchema.properties).to.have.keys('runsLast7Days', 'failedLast7Days', 'runningNow', 'lastSuccessfulRun');

    const harvestRunsRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/harvest-runs']?.get);
    const harvestRunsSchema = asOpenApiSchema(
      harvestRunsRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(asOpenApiSchema(harvestRunsSchema.properties?.records).items?.properties).to.have.property('sourceRunId');

    const harvestRunDetailRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/harvest-runs/{id}']?.get);
    const harvestRunDetailSchema = asOpenApiSchema(
      harvestRunDetailRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(harvestRunDetailSchema.properties).to.have.property('run');
    expect(harvestRunDetailSchema.properties).to.have.property('chunks');
    expect(harvestRunDetailSchema.properties).to.have.property('chunksTotal');
    expect(harvestRunDetailSchema.properties).to.have.property('eventsTotal');

    const chunksRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/harvest-runs/{id}/chunks']?.get);
    const chunksSchema = asOpenApiSchema(chunksRoute.responses?.['200']?.content?.['application/json']?.schema);
    expect(asOpenApiSchema(chunksSchema.properties?.records).items?.properties).to.have.property('chunkIndex');
    expect(chunksRoute.responses).to.have.property('404');

    const harvestRunEventsRoute = asOpenApiOperation(
      document.paths['/{branding}/{portal}/api/harvest-runs/{id}/events']?.get
    );
    const harvestRunEventsSchema = asOpenApiSchema(
      harvestRunEventsRoute.responses?.['200']?.content?.['application/json']?.schema
    );
    expect(asOpenApiSchema(harvestRunEventsSchema.properties?.records).items?.properties).to.have.property('operation');
    expect(harvestRunEventsRoute.responses).to.have.property('404');

    const recordCreateRoute = asOpenApiOperation(
      document.paths['/{branding}/{portal}/api/records/metadata/{recordType}']?.post
    );
    const recordCreateSchema = asOpenApiSchema(
      recordCreateRoute.responses?.['201']?.content?.['application/json']?.schema
    );
    const storageResponseVariant = ((recordCreateSchema.anyOf ?? []) as OpenApiSchema[]).find(
      variant => variant.properties?.problems != null
    );
    const problemSchema = asOpenApiSchema(asOpenApiSchema(storageResponseVariant?.properties?.problems).items);
    const problemVariants = (problemSchema.anyOf ?? problemSchema.oneOf ?? []) as OpenApiSchema[];
    const schemaProblemVariant = problemVariants.find(variant => variant.properties?.source != null);
    const lifecycleProblemVariant = problemVariants.find(variant => variant.properties?.source == null);

    expect(problemVariants).to.have.length(2);
    expect(schemaProblemVariant?.required).to.include.members(['source', 'phase']);
    expect(asOpenApiSchema(schemaProblemVariant?.properties?.source).enum).to.deep.equal(['schema']);
    expect(asOpenApiSchema(schemaProblemVariant?.properties?.phase).enum).to.deep.equal(['schema']);
    expect(schemaProblemVariant?.additionalProperties).to.equal(false);
    expect(lifecycleProblemVariant?.required).to.include('phase');
    expect(lifecycleProblemVariant?.properties).not.to.have.property('source');
    expect(lifecycleProblemVariant?.additionalProperties).to.equal(false);
  });

  it('should include shared 400 and 500 error envelopes in OpenAPI', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = asOpenApiOperation(document.paths['/{branding}/{portal}/api/users']?.get);

    const badRequest = operation.responses?.['400'];
    const serverError = operation.responses?.['500'];
    const badRequestSchema = asOpenApiSchema(badRequest?.content?.['application/json']?.schema);
    const serverErrorSchema = asOpenApiSchema(serverError?.content?.['application/json']?.schema);

    expect(badRequest?.description).to.equal('Bad request');
    expect(serverError?.description).to.equal('Internal server error');
    expect(badRequestSchema.properties).to.have.property('message');
    expect(badRequestSchema.properties).to.have.property('details');
    expect(serverErrorSchema.properties).to.have.property('message');
    expect(serverErrorSchema.properties).to.have.property('details');
  });

  it('should document multipart file constraints in OpenAPI', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = asOpenApiOperation(document.paths['/{branding}/{portal}/api/branding/logo']?.post);
    const multipartSchema = asOpenApiSchema(operation.requestBody?.content?.['multipart/form-data']?.schema);
    const logoSchema = asOpenApiSchema(multipartSchema.properties?.logo);

    expect(multipartSchema.required).to.include('logo');
    expect(logoSchema.type).to.equal('string');
    expect(logoSchema.format).to.equal('binary');
    expect(logoSchema['x-maxBytes']).to.equal(512 * 1024);
    expect(logoSchema['x-mimeTypes']).to.deep.equal(['image/png', 'image/jpeg', 'image/svg+xml']);
  });

  it('should emit binary multipart file fields with constraints for upload routes', function () {
    const uploadRoute: ApiRouteDefinition = {
      method: 'post',
      path: '/:branding/:portal/api/uploads/logo',
      controller: 'webservice/UploadController',
      action: 'store',
      request: {
        body: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: objectField(
                {
                  caption: stringField('Caption'),
                },
                ['caption']
              ),
            },
          },
        },
        files: {
          logo: {
            required: true,
            maxBytes: 2048,
            mimeTypes: ['image/png', 'image/jpeg'],
          },
        },
      },
      responses: {
        200: {
          description: 'Upload complete',
        },
      },
    };

    const document = buildOpenApiDocument([uploadRoute], { title: 'Upload API', version: '1.0.0' });
    const operation = asOpenApiOperation(document.paths['/{branding}/{portal}/api/uploads/logo']?.post);
    const multipartSchema = asOpenApiSchema(operation.requestBody?.content?.['multipart/form-data']?.schema);
    const logoSchema = asOpenApiSchema(multipartSchema.properties?.logo);

    expect(multipartSchema.required).to.include('caption');
    expect(multipartSchema.required).to.include('logo');
    expect(logoSchema.type).to.equal('string');
    expect(logoSchema.format).to.equal('binary');
    expect(logoSchema['x-maxBytes']).to.equal(2048);
    expect(logoSchema['x-mimeTypes']).to.deep.equal(['image/png', 'image/jpeg']);
  });

  it('should document explicit responses for the routes flagged by finding 4', function () {
    const document = buildCoreApiOpenApiDocument();
    const routeSpecs: Array<{ path: string; method: 'get' | 'post' | 'put' | 'delete' }> = [
      { path: '/{branding}/{portal}/api/records/datastreams/{oid}', method: 'post' },
      { path: '/{branding}/{portal}/api/records/datastreams/{oid}/{datastreamId}', method: 'get' },
      { path: '/{branding}/{portal}/api/search', method: 'get' },
      { path: '/{branding}/{portal}/api/forms/get', method: 'get' },
      { path: '/{branding}/{portal}/api/forms', method: 'get' },
      { path: '/{branding}/{portal}/api/vocabulary', method: 'post' },
      { path: '/{branding}/{portal}/api/vocabulary/import', method: 'post' },
      { path: '/{branding}/{portal}/api/vocabulary/{id}', method: 'get' },
      { path: '/{branding}/{portal}/api/vocabulary/{id}', method: 'put' },
      { path: '/{branding}/{portal}/api/vocabulary/{id}', method: 'delete' },
      { path: '/{branding}/{portal}/api/vocabulary/{id}/reorder', method: 'put' },
      { path: '/{branding}/{portal}/api/vocabulary/{id}/sync', method: 'post' },
      { path: '/{branding}/{portal}/api/recordtypes/get', method: 'get' },
      { path: '/{branding}/{portal}/api/admin/config/{configKey}', method: 'get' },
      { path: '/{branding}/{portal}/api/admin/config', method: 'get' },
      { path: '/{branding}/{portal}/api/appconfig/{appConfigId}', method: 'get' },
      { path: '/{branding}/{portal}/api/appconfig/{appConfigId}', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/draft', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/preview', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/publish', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/rollback/{versionId}', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/logo', method: 'post' },
      { path: '/{branding}/{portal}/api/branding/history', method: 'get' },
      { path: '/{branding}/{portal}/api/i18n/entries', method: 'get' },
      { path: '/{branding}/{portal}/api/i18n/entries/{locale}/{namespace}/{key}', method: 'get' },
      { path: '/{branding}/{portal}/api/i18n/entries/{locale}/{namespace}/{key}', method: 'post' },
      { path: '/{branding}/{portal}/api/i18n/bundles/{locale}/{namespace}', method: 'get' },
      { path: '/{branding}/{portal}/api/i18n/bundles/{locale}/{namespace}', method: 'post' },
      { path: '/{branding}/{portal}/api/report/namedQuery', method: 'get' },
      { path: '/{branding}/{portal}/api/integration-audit/{oid}', method: 'get' },
      { path: '/{branding}/{portal}/api/export/record/download/{format}', method: 'get' },
      { path: '/{branding}/{portal}/api/sendNotification', method: 'post' },
    ];

    for (const { path, method } of routeSpecs) {
      const operation = document.paths[path]?.[method] as globalThis.Record<string, unknown> | undefined;
      const responses = operation?.responses as
        globalThis.Record<string, globalThis.Record<string, unknown>> | undefined;

      expect(responses, `${method.toUpperCase()} ${path}`).to.exist;
      expect(responses, `${method.toUpperCase()} ${path}`).to.not.deep.equal({ 200: { description: 'Success' } });

      const statusKeys = Object.keys(responses ?? {});
      const hasErrorResponse = statusKeys.some(status => /^[45]\d\d$/.test(status));
      expect(hasErrorResponse, `${method.toUpperCase()} ${path} missing 4xx/5xx response`).to.equal(true);
    }
  });

  it('should declare explicit shared error responses on the leaf route groups', function () {
    expect(responseStatuses(getFormRoute)).to.deep.equal([200, 400, 404, 500]);
    expect(responseStatuses(listFormsRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(sendNotificationRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(executeNamedQueryRoute)).to.deep.equal([200, 400, 401, 413, 422, 500, 503]);
    expect(responseStatuses(downloadRecsRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(getRecordTypeRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(listRecordTypesRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(refreshCachedResourcesRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(setAppConfigRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(getAppConfigByKeyRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(listAppConfigsRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(getAppConfigByIdRoute)).to.deep.equal([200, 400, 500]);
    expect(responseStatuses(saveAppConfigByIdRoute)).to.deep.equal([200, 400, 500]);

    const sendNotificationSchema = sendNotificationRoute.responses?.[200]?.content?.['application/json']?.schema;
    expect(sendNotificationSchema?.safeParse({ message: 'Sent', details: '' }).success).to.equal(true);

    const missingTemplateResult = validateApiRouteRequest(
      {
        params: { branding: 'default', portal: 'rdmp' },
        query: {},
        headers: {},
        body: { to: 'to@example.test', data: {} },
      } satisfies ApiRequestInput,
      sendNotificationRoute
    );
    expect(missingTemplateResult.valid).to.equal(true);

    const formNotFoundSchema = getFormRoute.responses?.[404]?.content?.['application/json']?.schema;
    expect(formNotFoundSchema?.safeParse({ message: 'Form not found', details: '' }).success).to.equal(true);
  });

  it('documents optional typed getForm discovery query parameters', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = document.paths['/{branding}/{portal}/api/forms/get']?.get as OpenApiOperation;
    const queryParameters = new Map(
      (operation.parameters ?? [])
        .filter(parameter => !['branding', 'portal'].includes(parameter.name ?? ''))
        .map(parameter => [parameter.name, parameter])
    );

    for (const name of ['oid', 'recordType', 'targetStep']) {
      const parameter = queryParameters.get(name);
      expect(parameter, name).to.exist;
      expect((parameter as OpenApiParameter & { required?: boolean }).required).not.to.equal(true);
      expect(parameter?.schema?.type).to.equal('string');
      expect(parameter?.description ?? parameter?.schema?.description)
        .to.be.a('string')
        .and.not.equal('');
    }

    const valid = validateApiRouteRequest(
      {
        params: { branding: 'default', portal: 'rdmp' },
        query: { name: 'dataset-draft', oid: 'oid-1', recordType: 'dataset', targetStep: 'review' },
        headers: {},
        body: {},
      } satisfies ApiRequestInput,
      getFormRoute
    );
    expect(valid.valid).to.equal(true);

    const invalid = validateApiRouteRequest(
      {
        params: { branding: 'default', portal: 'rdmp' },
        query: { name: 'dataset-draft', oid: 42 },
        headers: {},
        body: {},
      } satisfies ApiRequestInput,
      getFormRoute
    );
    expect(invalid.valid).to.equal(false);
  });

  it('accepts malformed-v1 request envelopes in record save failure contracts', function () {
    expect(
      recordSaveFailureResponseSchema.safeParse({
        message: 'Request validation failed',
        details: 'The request did not match the API contract.',
      }).success
    ).to.equal(true);
  });

  it('accepts both legacy and v2 record-save wire envelopes', function () {
    const storageResponse = {
      success: true,
      oid: 'record-1',
      message: 'Created',
      metadata: {},
      details: '',
      totalItems: 0,
      items: [],
    };
    expect(recordSaveSuccessResponseSchema.safeParse(storageResponse).success).to.equal(true);
    expect(
      recordSaveSuccessResponseSchema.safeParse({ data: storageResponse, meta: storageResponse }).success
    ).to.equal(true);
    expect(
      recordSaveFailureResponseSchema.safeParse({
        errors: [{ code: 'record-validation-failed' }],
        meta: storageResponse,
      }).success
    ).to.equal(true);
    expect(
      recordSaveFailureResponseSchema.safeParse({
        errors: [{ code: 'request-contract-invalid' }],
        meta: {},
      }).success
    ).to.equal(true);
    expect(
      recordSaveFailureResponseSchema.safeParse({
        errors: [{ code: 'record-validation-failed' }],
        meta: { outcome: 'not-saved' },
      }).success
    ).to.equal(false);
  });

  it('keeps deleted-record bulk actions on session Admin/CSRF contracts with bounded item input', () => {
    expect(bulkDeletedRecordsRoute.csrf).to.equal(true);
    expect(bulkDeletedRecordsRoute.extensions?.['x-redbox-roles']).to.deep.equal(['Admin']);
    expect(deletedRecordSessionListRoute.csrf).to.equal(true);
    const request: any = { params: {}, query: {}, headers: { 'content-type': 'application/json' }, body: { action: 'restore', items: [] } };
    expect(validateApiRouteRequest(request, bulkDeletedRecordsRoute).valid).to.equal(false);
    expect(validateApiRouteRequest({ ...request, query: { deletedWithin: ['7', '30'] } }, deletedRecordSessionListRoute).valid).to.equal(false);
    expect(validateApiRouteRequest({ ...request, query: { deletedWithin: '7', deletedBy: 'alice', start: '0', rows: '10' } }, deletedRecordSessionListRoute).valid).to.equal(true);
  });

  it('should document vocabulary creation as a 201 response', function () {
    const document = buildCoreApiOpenApiDocument();
    const operation = document.paths['/{branding}/{portal}/api/vocabulary']?.post as globalThis.Record<string, unknown>;
    const responses = operation.responses as globalThis.Record<string, globalThis.Record<string, unknown>>;

    expect(responses).to.have.property('201');
    expect(responses).to.not.have.property('200');
  });

  it('should document file-download response media types for export and datastream routes', function () {
    const document = buildCoreApiOpenApiDocument();

    const datastreamRoute = document.paths['/{branding}/{portal}/api/records/datastreams/{oid}/{datastreamId}']
      ?.get as globalThis.Record<string, unknown>;
    const datastreamResponse = (
      datastreamRoute.responses as globalThis.Record<string, globalThis.Record<string, unknown>>
    )['200'];
    const datastreamContent = datastreamResponse.content as globalThis.Record<
      string,
      globalThis.Record<string, unknown>
    >;

    expect(datastreamContent).to.have.property('application/octet-stream');
    expect(
      (datastreamContent['application/octet-stream'].schema as globalThis.Record<string, unknown>).format
    ).to.equal('binary');
    expect(datastreamResponse.headers).to.have.property('Content-Disposition');

    const exportRoute = document.paths['/{branding}/{portal}/api/export/record/download/{format}']
      ?.get as globalThis.Record<string, unknown>;
    const exportResponse = (exportRoute.responses as globalThis.Record<string, globalThis.Record<string, unknown>>)[
      '200'
    ];
    const exportContent = exportResponse.content as globalThis.Record<string, globalThis.Record<string, unknown>>;

    expect(exportContent).to.have.property('text/csv');
    expect(exportContent).to.have.property('application/json');
    expect((exportContent['text/csv'].schema as globalThis.Record<string, unknown>).format).to.equal('binary');
    expect(exportResponse.headers).to.have.property('Content-Disposition');
  });

  it('should document bracket-style search query maps as deepObject parameters', function () {
    const document = buildCoreApiOpenApiDocument();
    const searchRoute = asOpenApiOperation(document.paths['/{branding}/{portal}/api/search']?.get);
    const parameters = searchRoute.parameters ?? [];
    const exactNames = parameters.find(parameter => parameter.name === 'exactNames');
    const facetNames = parameters.find(parameter => parameter.name === 'facetNames');

    expect(exactNames?.style).to.equal('deepObject');
    expect(exactNames?.explode).to.equal(true);
    expect(asOpenApiSchema(exactNames?.schema).type).to.equal('object');
    expect(facetNames?.style).to.equal('deepObject');
    expect(facetNames?.explode).to.equal(true);
    expect(asOpenApiSchema(facetNames?.schema).type).to.equal('object');
  });

  it('should document update metadata and user audit response bodies', function () {
    const document = buildCoreApiOpenApiDocument();

    const updateMetaRoute = document.paths['/{branding}/{portal}/api/records/metadata/{oid}']?.put as globalThis.Record<
      string,
      unknown
    >;
    const updateMetaSchema = (
      (updateMetaRoute.responses as globalThis.Record<string, globalThis.Record<string, unknown>>)['200']
        .content as globalThis.Record<string, globalThis.Record<string, unknown>>
    )['application/json'].schema as globalThis.Record<string, unknown>;
    const updateVariants = (updateMetaSchema.anyOf ?? updateMetaSchema.oneOf) as OpenApiSchema[];
    const legacyUpdateSchema = updateVariants.find(schema => schema.properties?.success);
    const v2UpdateSchema = updateVariants.find(schema => schema.properties?.meta);
    expect(legacyUpdateSchema?.properties).to.have.property('success');
    expect(legacyUpdateSchema?.properties).to.have.property('metadata');
    expect(v2UpdateSchema?.properties).to.have.property('data');
    expect(v2UpdateSchema?.properties).to.have.property('meta');
    expect(
      (updateMetaRoute.responses as globalThis.Record<string, globalThis.Record<string, unknown>>)['200']
        .headers as globalThis.Record<string, unknown>
    ).to.have.property('Link');

    const userAuditRoute = document.paths['/{branding}/{portal}/api/users/{id}/audit']?.get as globalThis.Record<
      string,
      unknown
    >;
    const userAuditSchema = (
      (userAuditRoute.responses as globalThis.Record<string, globalThis.Record<string, unknown>>)['200']
        .content as globalThis.Record<string, globalThis.Record<string, unknown>>
    )['application/json'].schema as globalThis.Record<string, unknown>;
    expect(userAuditSchema.properties).to.have.property('user');
    expect(userAuditSchema.properties).to.have.property('records');
    expect(userAuditSchema.properties).to.have.property('summary');
  });

  it('should validate each request source independently', async function () {
    const request = {
      params: {},
      query: { id: 'query-id' },
      headers: {},
      body: { id: 'body-id' },
    } satisfies ApiRequestInput;

    const extracted = extractApiRequest(request, {
      params: objectField({ id: stringField() }, ['id']),
      query: objectField({ id: stringField() }, ['id']),
    });

    expect(extracted.params.id).to.equal(undefined);
    expect(extracted.query.id).to.equal('query-id');

    const result = validateApiRequest(request, {
      params: objectField({ id: stringField() }, ['id']),
      query: objectField({ id: stringField() }, ['id']),
    });

    expect(result.valid).to.equal(false);
    expect(result.issues.some(issue => issue.path === 'params.id')).to.equal(true);
    expect(result.issues.some(issue => issue.path === 'query.id')).to.equal(false);
  });

  it('should normalize legacy search query filters into named maps', async function () {
    const request = {
      params: {},
      query: {
        searchStr: 'galaxy',
        exactNames: 'title,creator',
        exact_title: 'Nebula',
        exact_creator: 'Andromeda',
        facetNames: 'subject',
        facet_subject: 'Astronomy',
      },
      headers: {},
      body: {},
    } satisfies ApiRequestInput;

    const result = validateApiRouteRequest(request, searchRecordsRoute);

    expect(result.valid).to.equal(true);
    if (!result.valid) {
      throw new Error('Expected search query validation to pass');
    }

    expect(result.query.exactNames).to.deep.equal({ title: 'Nebula', creator: 'Andromeda' });
    expect(result.query.facetNames).to.deep.equal({ subject: 'Astronomy' });
  });

  it('should prefer canonical query values and fall back to body values when configured', async function () {
    const request = {
      params: { oid: 'record-1' },
      query: { merge: 'false' },
      headers: {},
      body: { merge: 'true', datastreams: 'true' },
    } satisfies ApiRequestInput;

    const result = validateApiRequest(request, updateMetaRoute.request);
    const extracted = extractApiRequest(request, updateMetaRoute.request);

    expect(result.valid).to.equal(true);
    expect(extracted.query.merge).to.equal(false);
    expect(extracted.query.datastreams).to.equal(true);
  });

  it('should select request body schema from the request content type', async function () {
    const request = {
      params: {},
      query: {},
      headers: {
        'content-type': 'multipart/form-data; boundary=upload',
      },
      body: {
        multipartOnly: 'yes',
      },
    } satisfies ApiRequestInput;

    const apiRequest = {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: objectField({ jsonOnly: stringField() }, ['jsonOnly']),
          },
          'multipart/form-data': {
            schema: objectField({ multipartOnly: stringField() }, ['multipartOnly']),
          },
        },
      },
    };
    const result = validateApiRequest(request, apiRequest);
    const extracted = extractApiRequest(request, apiRequest);

    expect(result.valid).to.equal(true);
    expect(extracted.body).to.deep.equal({ multipartOnly: 'yes' });
  });

  it('should hydrate list query fields from body fallbacks when query values are absent', async function () {
    const request = {
      params: {},
      query: {},
      headers: {},
      body: {
        editOnly: 'true',
        recordType: 'dataset',
        state: 'published',
        start: '10',
        rows: '25',
        packageType: 'archive',
        sort: 'dateCreated',
        filterFields: 'title,creator',
        filter: 'alpha,beta',
      },
    } satisfies ApiRequestInput;

    const result = validateApiRequest(request, listRecordsRoute.request);
    const extracted = extractApiRequest(request, listRecordsRoute.request);

    expect(result.valid).to.equal(true);
    expect(extracted.query.editOnly).to.equal(true);
    expect(extracted.query.recordType).to.equal('dataset');
    expect(extracted.query.start).to.equal(10);
    expect(extracted.query.rows).to.equal(25);
    expect(extracted.query.filterFields).to.equal('title,creator');
  });

  it('should enforce multipart upload constraints through the shared route validator', async function () {
    const request = {
      params: {},
      query: {},
      headers: {},
      body: {},
    } satisfies ApiRequestInput;

    const result = validateApiRouteRequest(
      request,
      brandingApiRoutes.find(route => route.action === 'logo')!,
      {
        files: {
          logo: [{ size: 1024 * 1024, type: 'image/gif' }],
        },
      }
    );

    expect(result.valid).to.equal(false);
    if (result.valid) {
      throw new Error('Expected multipart validation to fail');
    }
    expect(
      result.issues.some(issue => issue.path === 'files.logo[0]' && issue.message === 'File exceeds maxBytes 524288')
    ).to.equal(true);
    expect(
      result.issues.some(issue => issue.path === 'files.logo[0]' && issue.message === 'Unsupported mime type image/gif')
    ).to.equal(true);
  });
  it('should include hook-contributed routes in merged docs', function () {
    // This assertion intentionally generates three complete API artifacts; slower CI hosts need a scoped budget.
    this.timeout(30_000);
    const hookRoute: ApiRouteDefinition = {
      method: 'get',
      path: '/:branding/:portal/api/hooks/example',
      controller: 'hook/ExampleController',
      action: 'show',
      summary: 'Hook example route',
    };

    const configuration = {
      apiRoutesHooks: [() => [hookRoute]],
    };

    {
      const mergedDocument = buildMergedApiOpenApiDocument({ branding: 'default', portal: 'rdmp' }, configuration);
      expect(mergedDocument.paths).to.have.property('/default/rdmp/api/hooks/example');
      expect(
        (mergedDocument.paths['/default/rdmp/api/hooks/example']?.get as Record<string, unknown>)?.summary
      ).to.equal('Hook example route');

      const coreDocument = buildCoreApiOpenApiDocument({ branding: 'default', portal: 'rdmp' });
      expect(coreDocument.paths).to.not.have.property('/default/rdmp/api/hooks/example');

      const blueprint = buildMergedApiBlueprint({ branding: 'default', portal: 'rdmp' }, configuration);
      expect(blueprint).to.include('GET /default/rdmp/api/hooks/example');
      expect(blueprint).to.include('+ Summary: Hook example route');
    }
  });

  it('should fail fast when a hook duplicates a core route', function () {
    const hookRoute: ApiRouteDefinition = {
      method: 'put',
      path: '/:branding/:portal/api/users',
      controller: 'hooks/DuplicateUsersController',
      action: 'create',
    };

    const configuration = { apiRoutesHooks: [() => [hookRoute]] };

    {
      expect(() => getMergedApiRoutes(configuration)).to.throw('Duplicate API route detected');
      expect(() => buildMergedApiOpenApiDocument({ branding: 'default', portal: 'rdmp' }, configuration)).to.throw(
        'Duplicate API route detected'
      );
      expect(() => buildMergedApiBlueprint({ branding: 'default', portal: 'rdmp' }, configuration)).to.throw(
        'Duplicate API route detected'
      );
    }
  });


  it('applies explicit role rules at route construction', function () {
    const rules = [
      { path: '/:branding/:portal/api/custom', role: 'Readers', can_read: true },
      { path: '/:branding/:portal/api/custom', role: 'Editors', can_update: true },
    ];

    {
      const customRoute = apiRoute(
        'get',
        '/:branding/:portal/api/custom',
        'webservice/CustomController',
        'show',
        undefined,
        {},
        rules
      );

      expect(customRoute.extensions?.['x-redbox-roles']).to.deep.equal(['Readers', 'Editors']);

      const document = buildOpenApiDocument([customRoute], { title: 'Custom API', version: '1.0.0' });
      const operation = document.paths['/{branding}/{portal}/api/custom']?.get as Record<string, unknown>;

      expect(operation['x-redbox-roles']).to.deep.equal(['Readers', 'Editors']);
    }
  });

  it('keeps controller, action and CSRF metadata on the transport-neutral route map', function () {
    expect(toRouteMap(registerCoreApiRoutes()))
      .to.have.property('get /:branding/:portal/api/integration-audit/:oid')
      .that.includes({
        controller: 'webservice/IntegrationAuditController',
        action: 'getAuditLog',
        csrf: false,
      });
    const routeConfig = toRouteMap(registerCoreApiRoutes());
    for (const route of recordSchemaApiRoutes) {
      expect(routeConfig[`${route.method} ${route.path}`]).to.include({
        controller: 'webservice/RecordSchemaController',
        action: route.action,
        csrf: false,
      });
    }
  });

  it('isolates explicit session documentation from the running host', function () {
    this.timeout(30000);
    const name = (configuration?: Parameters<typeof buildMergedApiOpenApiDocument>[1]) =>
      buildMergedApiOpenApiDocument({}, configuration).components.securitySchemes.sessionAuth.name;
    const original = name();
    const defaults = name({});
    expect(name({ redboxSession: { name: 'first-session' } })).to.equal('first-session');
    expect(name({ redboxSession: { name: 'second-session' } })).to.equal('second-session');
    expect(name({})).to.equal(defaults);
    expect(name()).to.equal(original);
  });

  it('replaces role metadata independently for each explicit factory and documentation call', function () {
    const path = '/api/factory-projection';
    const extensions = Object.freeze({ 'x-redbox-roles': ['original'], 'x-extra': 'kept' });
    const metadata = { extensions };
    const make = (rules?: Parameters<typeof apiRoute>[6]) =>
      apiRoute('get', path, 'Projection', 'read', undefined, metadata, rules);
    const matching = { path, role: 'replacement', can_read: true };
    expect(apiRoute('get', path, 'Projection', 'read', undefined, undefined, []).extensions).to.equal(undefined);
    const original = make();
    expect(original.extensions).to.deep.equal(extensions);
    const matched = make([matching]);
    expect(matched.extensions).to.deep.equal({ 'x-redbox-roles': ['replacement'], 'x-extra': 'kept' });
    for (const rules of [[], [{ ...matching, path: '/api/elsewhere' }]]) {
      const cleared = make(rules);
      expect(cleared.extensions).to.deep.equal({ 'x-extra': 'kept' });
      const document = buildOpenApiDocument([cleared], { title: 'Projection', version: '1' });
      expect(document.paths[path].get).to.include({ 'x-extra': 'kept' });
      expect(document.paths[path].get).not.to.have.property('x-redbox-roles');
    }
    expect(make([matching]).extensions).to.deep.equal(matched.extensions);
    expect(make().extensions).to.deep.equal(extensions);
    expect(extensions['x-redbox-roles']).to.deep.equal(['original']);
  });


  it('isolates registered routes, authorization and emitted session names across applications', function () {
    this.timeout(30000);
    const application = (id: string) => {
      const path = '/api/hook-projection' + '-' + id;
      const route = apiRoute('get', path, 'ExampleController', 'read');
      const configuration = {
        apiRoutesHooks: [() => [route]],
        auth: { rules: [{ path, role: id, can_read: true }] },
        redboxSession: { name: 'session-' + id },
      };
      return { id, path, configuration };
    };
    const first = application('first');
    const second = application('second');
    for (const [selected, other] of [[first, second], [second, first], [first, second]] as const) {
      const { id, path, configuration } = selected;
      const routes = buildMergedApiRouteConfig(configuration);
      expect(Object.keys(routes).some(key => key.endsWith(' ' + path))).to.equal(true);
      expect(Object.keys(routes).some(key => key.endsWith(' ' + other.path))).to.equal(false);
      const owned = { ...configuration, routes };
      const registered = getMergedApiRoutes(owned).find(route => route.path === path);
      expect(registered?.extensions?.['x-redbox-roles']).to.deep.equal([id]);
      const document = buildMergedApiOpenApiDocument({}, owned);
      expect(document.paths[path].get).to.have.property('x-redbox-roles').that.deep.equals([id]);
      expect(document.paths).not.to.have.property(other.path);
      expect(document.components.securitySchemes.sessionAuth.name).to.equal('session-' + id);
    }
  });

  it('checks host rule arrays and items before projecting hook metadata into documents', function () {
    this.timeout(30000);
    const path = '/api/hook-projection';
    const hook = apiRoute('get', path, 'Projection', 'read', undefined, {
      extensions: { 'x-extra': true, 'x-redbox-roles': ['original'] }
    });
    const config: Record<string, unknown> = { apiRoutesHooks: [() => [hook]] };
    const operation = () => buildMergedApiOpenApiDocument({}, config).paths[path].get;
    expect(getMergedApiRoutes(config)).to.include(hook);
    expect(operation()).to.have.property('x-redbox-roles').that.deep.equals(hook.extensions?.['x-redbox-roles']);
    config.auth = {};
    expect(getMergedApiRoutes(config)).to.include(hook);
    expect(operation()).to.have.property('x-redbox-roles').that.deep.equals(hook.extensions?.['x-redbox-roles']);
    config.auth = { rules: { invalid: true } };
    expect(getMergedApiRoutes(config)).to.include(hook);
    expect(operation()).to.have.property('x-redbox-roles').that.deep.equals(['original']);
    config.auth = { rules: [null, false, {}, { path, role: 7, can_read: true }, { path, role: 'valid', can_update: true }] };
    expect(operation()).to.have.property('x-redbox-roles').that.deep.equals(['valid']);
    for (const rules of [[], [{ path: '/other', role: 'other', can_read: true }]]) {
      config.auth = { rules };
      const cleared = operation();
      expect(cleared).to.have.property('x-extra', true);
      expect(cleared).not.to.have.property('x-redbox-roles');
    }
    expect(hook.extensions).to.deep.equal({ 'x-extra': true, 'x-redbox-roles': ['original'] });
  });
});
