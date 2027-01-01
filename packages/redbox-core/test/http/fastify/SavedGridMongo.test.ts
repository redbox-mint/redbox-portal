import { withoutSideEffects } from './noSideEffects.js';
import assert from 'node:assert/strict';
import { getReferenceRepositories } from '../../../src/persistence/reference/runtime.js';
import { savedGridDeclarations } from '../../../src/http/integrationRoutes.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';

describe('Record explorer browser routes', function () {
  this.timeout(120000);
  it('renders the explorer and checks session, CSRF, scope and revision before persisting changes', async () => {
    const fixture = await referenceProductionFixture(true, undefined, undefined, {
      declarations: savedGridDeclarations,
      portals: ['rdmp', 'second'],
      pages: {},
      configuration: {
        recordGraphql: { enabled: true, cursorSecret: 'saved-grid-fixture-cursor-secret-0001' },
      },
    });
    try {
      const auth = await session(fixture);
      const base = fixture.url + '/default/rdmp/app/data-grids';
      const page = await wire(fixture.url + '/default/rdmp/admin/data-grids', 'GET', auth);
      assert.equal(page.status, 200, page.text.slice(0, 300));
      assert.match(page.text, /<data-grids[^>]+can-create-named-query="true"/);
      assert.match(page.text, /\/angular\/data-grids\/browser\/main/);
      const denied = <T>(run: () => Promise<T>) => withoutSideEffects(fixture, run, { collections: ['savedgrid'] });
      const send = async (path: string, method = 'GET', body?: unknown, status = 200) => {
        const run = () =>
          wire(
            base + path,
            method,
            {
              ...auth,
              Origin: referenceOrigin,
              'Content-Type': 'application/json',
              'X-ReDBox-Api-Version': '2.0',
            },
            body ? JSON.stringify(body) : ''
          );
        const response = status >= 400 && method !== 'GET' ? await denied(run) : await run();
        assert.equal(response.status, status, path + ' ' + response.text.slice(0, 250));
        assert.match(String(response.headers['cache-control']), /no-store/);
        const result = JSON.parse(response.text);
        return status === 200 ? result.data : result.errors[0].code;
      };
      const bearer = await wire(base, 'GET', { Authorization: 'Bearer pilot-api-token' });
      assert.equal(bearer.status, 403, bearer.text);
      assert.equal(JSON.parse(bearer.text).message, 'auth-required');
      assert.equal((await wire(base, 'GET', await session(fixture, 'reader'))).status, 403);
      assert.equal(
        (
          await denied(() =>
            wire(
              base,
              'POST',
              { Cookie: auth.Cookie, Origin: referenceOrigin, 'Content-Type': 'application/json' },
              '{}'
            )
          )
        ).status,
        403
      );
      assert.deepEqual(await send(''), { grids: [], next: null });
      assert.deepEqual(await send('/scopes/dataRecord'), { stages: ['draft'] });
      assert.match((await send('/schema?recordType=dataRecord&workflowStage=draft')).sdl, /type Query/);
      assert.equal(await send('/schema?workflowStage=draft', 'GET', undefined, 400), 'invalid-definition');
      const definition = {
        version: 1,
        name: 'Records',
        recordType: 'dataRecord',
        columns: ['record:oid'],
        filters: [],
        sort: null,
        pageSize: 25,
      };
      assert.equal(await send('', 'POST', { definition, brandId: 'foreign' }, 400), 'invalid-definition');
      const created = await send('', 'POST', { definition });
      assert.equal(created.updatedBy.username, 'pilot-admin');
      assert.equal(created.revision, 1);
      assert.deepEqual(created.publishedAs, []);
      const path = '/' + created.id;
      assert.deepEqual(await send(path), created);
      assert.deepEqual((await send('')).grids, [created]);
      assert.equal((await wire(base.replace('/rdmp/', '/second/') + path, 'GET', auth)).status, 404);
      const refs = getReferenceRepositories(fixture.owner);
      const raw = {
        version: 1,
        mode: 'graphql',
        name: 'Record [fields]',
        document: '{ recordFields(recordType: "dataRecord") { fields { id } } }',
        variables: {},
        resultPath: ['recordFields', 'fields'],
      };
      const savedRaw = await send('', 'POST', { definition: raw });
      assert.equal(savedRaw.mode, 'graphql');
      const scope = { brandId: fixture.brand.id, portal: 'rdmp' };
      const matches = await refs.savedGrids.list(scope, undefined, { q: '[FIELDS]', mode: 'graphql' });
      assert.deepEqual(
        matches.map(row => row.id),
        [savedRaw.id]
      );
      assert.deepEqual(
        (await refs.savedGrids.list(scope, undefined, { q: 'DATARECORD', mode: 'visual' })).map(row => row.id),
        [created.id]
      );
      assert.equal(
        await send('', 'POST', { definition: { ...raw, document: 'mutation { invalid }' } }, 400),
        'invalid-document'
      );
      await refs.namedQueries.createDefinition({
        name: 'published',
        branding: scope.brandId,
        source: 'graphql',
        graphql: JSON.stringify({
          document: raw.document,
          variables: {},
          resultPath: raw.resultPath,
          provenance: { explorerId: created.id, explorerPortal: 'rdmp', explorerRevision: 1 },
        }),
      });
      assert.deepEqual((await send(path)).publishedAs, [
        { name: 'published', publishedRevision: 1, changedSincePublished: false },
      ]);
      const update = { definition: { ...definition, name: 'Renamed' }, revision: 1 };
      const revised = await send(path, 'PUT', update);
      assert.equal(revised.revision, 2);
      assert.equal(revised.publishedAs[0].changedSincePublished, true);
      assert.equal(await send(path, 'PUT', update, 409), 'revision-conflict');
      assert.equal(await send(path, 'DELETE', { revision: 1 }, 409), 'revision-conflict');
      assert.deepEqual(await send(path, 'DELETE', { revision: 2 }), { deleted: true });
      assert.equal(await send(path, 'GET', undefined, 404), 'grid-missing');
    } finally {
      await fixture.close();
    }
  });
});
