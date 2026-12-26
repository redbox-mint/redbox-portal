import assert from 'node:assert/strict';
import { resolveExtensionsV2, type ExtensionProviderV2 } from '../../dist/extensions';
import { bindControllerFactory, defineController } from '../../dist/http/controllers';
import type { HttpRouteDeclaration } from '../../dist/http/contracts';
import { composeRoutes } from '../../dist/http/fastify/routes';

const controller = defineController({
  name: 'ExampleController',
  actions: ['save'],
  create: (_: undefined) => ({ save: () => {} }),
});
const core: ExtensionProviderV2 = {
  name: 'core',
  root: __dirname,
  declaration: { apiVersion: 2, controllers: [controller] },
};
const options = {
  bindings: [bindControllerFactory(controller, undefined)],
  apiConfiguration: { '*': true },
  routing: { policyNames: [] },
};
function route(path: string): HttpRouteDeclaration {
  const api = { method: 'post' as const, path, controller: controller.name, action: 'save', csrf: true };
  return { ...api, api, name: 'example-save', access: { kind: 'public' } };
}
function provider(name: string, declaration: HttpRouteDeclaration): ExtensionProviderV2 {
  return { name, root: __dirname, declaration: { apiVersion: 2, routes: [declaration] } };
}
const original = provider('first', route('/example/save'));

describe('API2 source-derived CSRF and declaration lists', () => {
  it('derives the initial adapter and rejects stale normalized metadata', async () => {
    const plan = await resolveExtensionsV2([core, original], options);
    const [registration] = plan.routeRegistrations;
    assert.equal(registration.effectiveCsrf, 'protect');
    await assert.rejects(
      composeRoutes([{ ...registration, effectiveCsrf: 'apiProtect' }], options.routing),
      /API policy\/HEAD source mismatch/
    );
  });

  it('changes the adapter when a stable name selects another API with the same csrf flag', async () => {
    const replacement = { ...route('/example/api/save'), replaces: true as const };
    const next = provider('second', replacement);
    const plan = await resolveExtensionsV2([core, original, next], options);
    const [selected] = plan.routePlan.routes;
    assert.strictEqual(selected.declaration.api, replacement.api);
    assert.equal(selected.effectiveCsrf, 'apiProtect');
    assert.equal(selected.replaced?.effectiveCsrf, 'protect');
    await assert.rejects(
      resolveExtensionsV2([core, original, provider('second', { ...replacement, csrf: false })], options),
      /API source mismatch/
    );
  });

  it('clears the inherited adapter for an explicit non-API csrf change', async () => {
    const next = provider('second', { ...route('/example/save'), api: undefined, csrf: false, replaces: true });
    const plan = await resolveExtensionsV2([core, original, next], options);
    assert.equal(plan.routePlan.routes[0].effectiveCsrf, undefined);
    assert.equal(plan.routePlan.routes[0].declaration.csrf, false);
  });

  for (const field of ['hooks', 'fallbacks'] as const)
    it('rejects sparse ' + field + ' before composition', async () => {
      const sparse = { ...original, declaration: { ...original.declaration, [field]: new Array(1) } };
      await assert.rejects(resolveExtensionsV2([core, sparse], options), new RegExp(field + ' must contain declaration objects'));
    });
});
