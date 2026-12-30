import assert from 'node:assert/strict';
import { integrationDeclarations } from '../../../src/http/integrationRoutes.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';
import { integrationProviderFixture } from './integrationProviderFixture.js';
import { normalizeIntegrations } from './integrationDifferentialSupport.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { assertGolden, goldenControls } from './goldenContracts.js';

describe('Optional RVA vocabulary version', function () {
  this.timeout(120000);
  for (const prefix of ['api', 'admin'])
    for (const action of ['import', 'sync'])
      for (const versionId of ['', undefined, '123'])
        it(`${prefix} ${action} preserves version ${JSON.stringify(versionId)}`, async () => {
          const provider = await integrationProviderFixture();
          try {
            const f = await referenceProductionFixture(true, undefined, undefined, {
              declarations: integrationDeclarations,
              configuration: provider.configuration,
            });
            try {
              const auth = await session(f);
              const vocabulary = f.data.reference.vocabulary.get();
              const previous =
                action === 'sync'
                  ? await vocabulary.create({
                      name: 'Owned',
                      slug: 'owned',
                      branding: f.brand.id,
                      source: 'rva',
                      sourceId: '225',
                      sourceVersionId: '44',
                      entries: [],
                    })
                  : undefined;
              provider.reset();
              const response = await wire(
                `${f.url}/default/rdmp/${prefix}/vocabulary/${previous ? previous.id + '/sync' : 'import'}?apiVersion=1.0`,
                'POST',
                {
                  ...auth,
                  Origin: referenceOrigin,
                  'Content-Type': 'application/json',
                  ...(prefix === 'api' ? { Authorization: 'Bearer pilot-api-token' } : {}),
                },
                JSON.stringify({
                  ...(previous ? {} : { rvaId: '225' }),
                  ...(versionId === undefined ? {} : { versionId }),
                })
              );
              assert.equal(response.status, 200, response.text);
              const selected = versionId || '1';
              const treeCalls = provider.calls.filter(call => call.path.endsWith('/conceptTree'));
              assert.deepEqual(treeCalls, [
                { method: 'GET', path: `/api/resource/versions/${selected}/versionArtefacts/conceptTree` },
              ]);
              const body = JSON.parse(response.text);
              const saved = await vocabulary.getById(String(previous?.id ?? body.id));
              assert(saved);
              assert.equal(saved.sourceVersionId, selected);
              const { state, wire: envelope } = await normalizeIntegrations(f, response);
              assert(
                (state as { useraudit: { action: string }[] }).useraudit.some(
                  audit => audit.action === action + '-vocabulary'
                )
              );
              assertGolden('rvaVersion', `${prefix}/${action}/${String(versionId)}`, {
                wire: envelope,
                state,
                providers: provider.calls,
              });
            } finally {
              await f.close();
            }
          } finally {
            await provider.close();
          }
        });
});
goldenControls('rvaVersion');

describe('Vocabulary administration brand boundaries', function () {
  this.timeout(120000);
  for (const prefix of ['api', 'admin']) {
    it(`${prefix} scopes administration and sync to the path brand and keeps replacement IDs local`, async () => {
      const provider = await integrationProviderFixture();
      try {
        const f = await referenceProductionFixture(true, undefined, undefined, {
          declarations: integrationDeclarations,
          configuration: provider.configuration,
        });
        try {
          const auth = await session(f);
          const vocabulary = f.data.reference.vocabulary.get();
          const seed = (name: string, branding: string) =>
            vocabulary.create({
              name,
              slug: name,
              branding,
              type: 'tree',
              entries: [{ label: name, value: name }],
            });
          const owned = await seed('owned', f.brand.id);
          const foreign = await seed('foreign', f.otherBrand.id);
          const ownedEntries = await vocabulary.getTree(owned.id);
          const foreignEntries = await vocabulary.getTree(foreign.id);
          const foreignEntry = foreignEntries[0].id;
          const call = async (method: string, path: string, status: number, body?: object, brand = 'default') => {
            const response = await wire(
              `${f.url}/${brand}/rdmp/${prefix}/vocabulary${path}?apiVersion=1.0&branding=other`,
              method,
              {
                ...auth,
                Origin: referenceOrigin,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(prefix === 'api' ? { Authorization: 'Bearer pilot-api-token' } : {}),
              },
              body ? JSON.stringify(body) : ''
            );
            assert.equal(response.status, status, `${method} ${path}: ${response.text}`);
          };
          provider.reset();
          await call('GET', '/' + owned.id, 200);
          await call('GET', '/' + foreign.id, 404);
          await call('GET', '/' + foreign.id, 403, undefined, 'other');
          await call('PUT', '/' + foreign.id, 404, { name: 'changed', branding: f.brand.id });
          await call('DELETE', '/' + foreign.id, 404);
          await call('POST', '/' + foreign.id + '/sync', 404, {});
          await call('POST', '/000000000000000000000000/sync', 404, {});
          assert.deepEqual(provider.calls, []);
          if (prefix === 'api') {
            const orders = {
              entryOrders: [
                { id: ownedEntries[0].id, order: 42 },
                { id: foreignEntry, order: 43 },
              ],
            };
            await call('PUT', '/' + foreign.id + '/reorder', 404, orders);
            await call('PUT', '/' + owned.id + '/reorder', 400, orders);
          }
          await call('PUT', '/' + owned.id, prefix === 'api' ? 400 : 500, {
            name: 'changed',
            entries: [{ label: 'Child', value: 'child', parent: foreignEntry }],
          });
          assert.deepEqual(await vocabulary.getById(owned.id), owned);
          assert.deepEqual(await vocabulary.getTree(owned.id), ownedEntries);
          await call('PUT', '/' + owned.id, 200, {
            name: 'updated',
            branding: f.otherBrand.id,
            entries: [
              { id: foreignEntry, label: 'Parent', value: 'parent' },
              { parent: foreignEntry, label: 'Child', value: 'child' },
            ],
          });
          const updated = await vocabulary.getById(owned.id);
          assert.equal(updated?.branding, f.brand.id);
          assert.equal(updated?.name, 'updated');
          const [root] = await vocabulary.getTree(owned.id);
          assert.notEqual(root.id, foreignEntry);
          assert.equal(root.children[0].parent, root.id);
          assert.deepEqual(await vocabulary.getById(foreign.id), foreign);
          assert.deepEqual(await vocabulary.getTree(foreign.id), foreignEntries);
        } finally {
          await f.close();
        }
      } finally {
        await provider.close();
      }
    });
  }
});
