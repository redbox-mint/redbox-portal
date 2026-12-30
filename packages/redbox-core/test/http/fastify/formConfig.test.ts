import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createRequire } from 'node:module';
import { formConfigApiRoutes, browserFormConfigRoutes } from '../../../src/api-routes/groups/form-config.js';
import { registerCoreApiRoutes, buildCoreApiOpenApiDocument } from '../../../src/api-routes/route-registry.js';
import { coreRouteName } from '../../../src/http/fastify/routes.js';
import { mutationDeclarations } from '../../../src/http/mutationRoutes.js';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes.js';
import {
  browserFormConfigController,
  formConfigController,
} from '../../../src/http/controllers/FormConfigController.js';
import { FormConfigEditor, FormConfigEditorError } from '../../../src/forms/FormConfigEditor.js';
import { resolveRequestActor, resolveRequestBrand } from '../../../src/http/context.js';
import type { ApiRouteSource, RouteBinding } from '../../../src/http/fastify/routes.js';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation.js';
import { auth } from '../../../src/config/auth.config.js';

const require = createRequire(import.meta.url);
const audit = require('../../../../support/specs/fastify-migration/evidence/reconcile-FM-028.cjs') as {
  offlineApplication(
    declarations: readonly ApiRouteSource[],
    browser?: boolean
  ): Promise<{ portal: { installation: ResolvedPortalInstallation }; close(): Promise<void> }>;
};

describe('admin form configuration Fastify routes', () => {
  it('registers the API and browser contracts, pages, auth policies and protected mutations', async () => {
    const expected = new Set<ApiRouteSource>([...formConfigApiRoutes, ...browserFormConfigRoutes]);
    const app = await audit.offlineApplication(
      [...referenceReadDeclarations, ...mutationDeclarations].filter(route => expected.has(route)),
      true
    );
    try {
      const { routePlan, controllerPlan } = app.portal.installation;
      for (const declaration of expected) {
        const name = coreRouteName(declaration.method, declaration.path);
        const matches = routePlan.routes.filter(route => route.declaration.name === name);
        assert.equal(matches.length, 1, declaration.path);
        assert(matches[0].effectivePolicies.includes('checkauth'));
        assert.equal(
          matches[0].effectiveCsrf,
          declaration.method === 'get' ? 'none' : declaration.path.includes('/admin/') ? 'protect' : 'apiProtect'
        );
        const factory = controllerPlan.controllers.find(
          controller => controller.declaration.name === declaration.controller
        );
        assert(factory?.declaration.actions.includes(declaration.action));
      }
      for (const path of ['/:branding/:portal/admin/form-config', '/:branding/:portal/admin/form-config/preview']) {
        const page = routePlan.routes.find(route => route.declaration.path === path);
        assert(page, path);
        assert(page.effectivePolicies.includes('browserauthenticated'), path);
        assert(page.effectivePolicies.includes('checkauth'), path);
      }
      assert.deepEqual(
        auth.rules.filter(rule => rule.path.includes('form-config')).map(rule => rule.role),
        ['Admin', 'Admin']
      );
      const document = buildCoreApiOpenApiDocument();
      for (const route of formConfigApiRoutes) {
        assert(registerCoreApiRoutes().includes(route));
        const path = route.path.replace(/:(\w+)/g, '{$1}');
        assert.deepEqual(Reflect.get(document.paths[path][route.method]!, 'x-redbox-roles'), ['Admin']);
      }
    } finally {
      await app.close();
    }
  });

  it('authenticates controller operations, resolves the brand and returns lint errors at the API boundary', async () => {
    let calls = 0;
    class Editor extends FormConfigEditor {
      override async save(
        ...[brand, name, revision, config, locale]: Parameters<FormConfigEditor['save']>
      ): ReturnType<FormConfigEditor['save']> {
        calls++;
        assert.equal(brand.id, 'bound-brand');
        assert.deepEqual([name, revision, config, locale], ['test-form', 'revision', { name: 'test-form' }, 'en']);
        throw new FormConfigEditorError(422, 'Fix this configuration.', [
          {
            code: 'invalid-config',
            severity: 'error',
            pointer: '/componentDefinitions',
            message: 'Expected a component list.',
          },
        ]);
      }
    }
    const controller = formConfigController.create({
      formConfig: new Editor({} as ConstructorParameters<typeof Editor>[0]),
    });
    const declaration = formConfigApiRoutes.find(route => route.action === 'save')!;
    const binding = { route: { declaration: { api: declaration } } } as RouteBinding;
    const server = Fastify();
    server.put(declaration.path, { config: { redboxRoute: binding } }, async (request, reply) => {
      resolveRequestBrand(request, { name: 'default', id: 'bound-brand' }, 'rdmp');
      const role = request.headers['x-test-role'];
      if (typeof role === 'string')
        resolveRequestActor(request, {
          id: 'actor',
          username: 'test',
          roles: [{ brandId: 'bound-brand', id: 'role', name: role }],
        });
      return controller.save(request, reply);
    });
    try {
      const options = {
        method: 'PUT' as const,
        url: '/default/rdmp/api/form-config/forms/test-form/save?locale=en',
        payload: { expectedRevision: 'revision', configuration: { name: 'test-form' } },
      };
      assert.equal((await server.inject(options)).statusCode, 403);
      assert.equal((await server.inject({ ...options, headers: { 'x-test-role': 'Researcher' } })).statusCode, 403);
      assert.equal(calls, 0);
      const headers = { 'x-test-role': 'Admin', 'x-redbox-api-version': '2.0' };
      assert.equal((await server.inject({ ...options, headers, payload: { configuration: {} } })).statusCode, 400);
      const result = await server.inject({ ...options, headers });
      assert.equal(result.statusCode, 422);
      assert.equal(result.json().meta.findings[0].pointer, '/componentDefinitions');
      assert.equal(calls, 1);
    } finally {
      await server.close();
    }
  });

  it('serves only the Admin session’s draft config, sample and compiled module', async () => {
    const token = '00000000-0000-4000-8000-000000000000';
    const snapshot = {
      session: 'originating',
      brand: 'bound-brand',
      portal: 'rdmp',
      expires: Date.now() + 1000,
      configuration: { name: 'draft-form' } as ReturnType<FormConfigEditor['getDraftPreview']>['configuration'],
      sample: { title: 'Sample only' },
      templates: [],
    };
    class Editor extends FormConfigEditor {
      override async prepareDraftPreview(
        ...[brand, portal, session, name, configuration, mode, roles, sample]: Parameters<
          FormConfigEditor['prepareDraftPreview']
        >
      ): Promise<{ token: typeof token }> {
        assert.deepEqual(
          [brand.id, portal, session, name, configuration, mode, roles, sample],
          [
            'bound-brand',
            'rdmp',
            'originating',
            'draft-form',
            { name: 'draft-form' },
            'view',
            ['Researcher'],
            snapshot.sample,
          ]
        );
        return { token };
      }

      override getDraftPreview(brand: string, portal: string, session: string, suppliedToken: string) {
        if (
          brand === snapshot.brand &&
          portal === snapshot.portal &&
          session === snapshot.session &&
          suppliedToken === token
        )
          return snapshot;
        throw new FormConfigEditorError(404, 'Preview unavailable.');
      }
    }
    const controller = browserFormConfigController.create({
      formConfig: new Editor({} as ConstructorParameters<typeof Editor>[0]),
      renderDraftTemplates: () => 'export function evaluate() {}',
    });
    const server = Fastify();
    for (const declaration of browserFormConfigRoutes.filter(route => route.path.includes('/draft-preview'))) {
      const binding = { route: { declaration: { api: declaration } } } as RouteBinding;
      const handler =
        controller[
          declaration.action as
            'prepareDraftPreview' | 'draftPreviewConfig' | 'draftPreviewSample' | 'draftPreviewCompiled'
        ];
      server.route({
        method: declaration.method === 'get' ? 'GET' : 'POST',
        url: declaration.path,
        config: { redboxRoute: binding },
        handler: async (request, reply) => {
          resolveRequestBrand(request, { name: 'default', id: 'bound-brand' }, 'rdmp');
          resolveRequestActor(request, {
            id: 'actor',
            username: 'test',
            roles: [{ brandId: 'bound-brand', id: 'role', name: String(request.headers['x-test-role'] ?? 'Admin') }],
          });
          request.session = {
            sessionId: String(request.headers['x-test-session'] ?? 'originating'),
          } as typeof request.session;
          return handler.call(controller, request, reply);
        },
      });
    }
    try {
      const root = '/default/rdmp/admin/form-config';
      const headers = { 'x-redbox-api-version': '2.0' };
      const prepared = await server.inject({
        method: 'POST',
        url: root + '/forms/draft-form/draft-preview',
        headers,
        payload: { mode: 'view', role: 'Researcher', configuration: { name: 'draft-form' }, sample: snapshot.sample },
      });
      assert.equal(prepared.statusCode, 200);
      assert.deepEqual(prepared.json().data, { token });
      for (const [part, expected] of [
        ['config', snapshot.configuration],
        ['sample', snapshot.sample],
        ['compiled', 'export function evaluate() {}'],
      ] as const) {
        const url = root + '/draft-preview/' + token + '/' + part;
        assert.equal(
          (await server.inject({ url, headers: { ...headers, 'x-test-role': 'Researcher' } })).statusCode,
          403
        );
        assert.equal(
          (await server.inject({ url, headers: { ...headers, 'x-test-session': 'other' } })).statusCode,
          404
        );
        const response = await server.inject({ url, headers });
        assert.equal(response.statusCode, 200);
        assert.match(response.headers['cache-control'] as string, /no-store/);
        if (part === 'compiled') assert.match(response.headers['content-type'] as string, /^text\/javascript/);
        assert.deepEqual(part === 'compiled' ? response.body : response.json().data, expected);
      }
    } finally {
      await server.close();
    }
  });
});
