import { createRequire } from 'node:module';
import { sourcePath } from '../support/source-paths.js';
import assert from 'node:assert/strict';
import { resolveExtensionsV2 } from '../../src/extensions/v2.js';
import type { RedboxExtensionV2 } from '../../src/extensions/index.js';
import type { BoundControllerFactory } from '../../src/http/index.js';

// Public-import compilation belongs to docs:audit; real HTTP qualification is
// HookExampleMongo.test.ts through production composition with disposable services.
const require = createRequire(import.meta.url);

const published: {
  registerRedboxExtension(): RedboxExtensionV2;
  bindHealthController(example: { health(): boolean }): BoundControllerFactory;
} = require(sourcePath(import.meta.dirname, '../../../../.tmp/documentation/examples/hook-override.js'));

describe('published hook override example', () => {
  it('resolves the example and owns its module lifecycle', async () => {
    const result = await resolveExtensionsV2(
      [{ name: 'example', root: process.cwd(), declaration: published.registerRedboxExtension() }],
      {
        bindings: [published.bindHealthController({ health: () => false })],
        routing: { rootContext: '', policyNames: [], precedence: [], legacyOrder: false },
      }
    );
    assert.equal(result.modules.length, 1);
    assert.equal(result.controllerRegistrations.length, 1);
    assert.equal(result.routeRegistrations.length, 1);
    const controller = result.controllerRegistrations[0].declaration;
    const route = result.routeRegistrations[0].declaration;
    assert.equal(route.controller, controller.name);
    assert.equal(route.action, 'read');
    assert.deepEqual(controller.actions, ['read']);
    const example = result.modules[0].declaration.create(undefined as never) as {
      initialize(): Promise<void>;
      close(): Promise<void>;
      health(): boolean;
    };
    assert.equal(example.health(), false);
    try {
      await example.initialize();
      assert.equal(example.health(), true);
    } finally {
      await example.close();
    }
    assert.equal(example.health(), false);
  });
});
