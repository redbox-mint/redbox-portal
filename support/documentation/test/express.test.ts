import { strict as assert } from 'node:assert';
import { extractCatalogue, recordReferences } from '../src/extract';
import { routeContracts } from '../src/routes';
import { createProgram } from '../src/source';

describe('v6 reference', () => {
  it('reads the owned declarations and preserves classification gaps', function () {
    this.timeout(120000);
    const { surfaces, diagnostics } = extractCatalogue(createProgram());
    const find = (id: string) => {
      const surface = surfaces.find(item => item.id === id);
      assert.ok(surface, id);
      return surface;
    };
    for (const name of ['RedboxExtension', 'ExtensionWork', 'ExtensionFactory', 'ExtensionRoute', 'ExtensionHostIntegration']) {
      const surface = find('hook-protocol:' + name);
      assert.equal(surface.lifecycle, 'supported');
      assert.ok(surface.members.length);
      assert.ok(surface.source.url.includes('/extensions/contract.ts#L'));
    }
    assert.ok(find('hook-protocol:ExtensionRoute').members.some(item => item.name === 'access'));
    assert.ok(diagnostics.some(item => item.code === 'unclassified' && item.surfaceId === 'hook-protocol:ApplicationModule'));
    const validation = find('service:RecordValidationService');
    assert.equal(validation.lifecycle, 'supported');
    assert.ok(validation.members.some(item => item.name === 'resolve'));
    assert.ok(!validation.members.some(item => item.name === 'emitOpenTelemetry'));
    const records = find('service:RecordsService');
    for (const name of ['resolveRelatedMetadata', 'enrichWithRelatedMetadata', 'getMetaWithRelatedMetadata',
      'mutateMetaInternal', 'updateMetaInternal']) {
      assert.ok(records.members.some(item => item.name === name && item.signature), name);
    }
    const references = recordReferences(surfaces);
    assert.ok(references.includes(records));
    assert.ok(references.includes(find('service:RecordConcurrencyEvent')));
    assert.ok(find('service:emitRecordConcurrencyEvent').members[0].signature?.includes('RecordConcurrencyEvent'));
    assert.ok(find('form-component:SaveButtonComponent').members.some(item => item.name === 'operation'));
    assert.ok(surfaces.some(item => item.kind === 'form-config' && item.members.some(m => m.name === 'validationOperations')));
  });

  it('matches mounted paths without inventing permissions for implicit HEAD', () => {
    const routes = routeContracts(
      [{ method: 'get', path: '/files/*key' }, { method: 'head', path: '/files/*key' }],
      [{ method: 'get', path: '/files/:key*', controller: 'Files', action: 'read', policy: 'checkAuth' }]
    );
    assert.equal(routes[0].action, 'Files.read');
    assert.deepEqual(routes[0].authorization, ['checkAuth']);
    assert.deepEqual(routes[1].authorization, []);
    assert.throws(() => routeContracts([], []), /Empty Express/);
  });
});
