import { namedQueryApiRoutes } from '../../../src/api-routes/groups/named-query.js';
import { executeNamedQueryRoute } from '../../../src/api-routes/groups/reports.js';
import assert from 'node:assert/strict';
import { editorReadRoutes } from '../../../src/http/readRoutes.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';

describe('Named query editing on the native host', function () {
  this.timeout(120000);
  it('describes, validates and previews a draft without saving it, enforcing session CSRF and scope', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, { declarations: editorReadRoutes });
    try {
      const login = await session(f);
      const headers = {
        ...login,
        Origin: referenceOrigin,
        'Content-Type': 'application/json',
        'X-ReDBox-Api-Version': '2.0',
      };
      const api = f.url + '/default/rdmp/api/';
      const base = api + 'named-query/editor/';
      const targets = await wire(base + 'schema-targets', 'GET', headers);
      assert.equal(targets.status, 200, targets.text);
      assert.ok(Array.isArray(JSON.parse(targets.text).data.recordTypes));
      const fields = await wire(base + 'fields?collectionName=record', 'GET', headers);
      assert.equal(fields.status, 200, fields.text);
      const definition = {
        name: 'only-in-the-editor',
        collectionName: 'record',
        mongoQuery: {},
        queryParams: {},
        resultObjectMapping: {},
        expandRelations: false,
      };
      const payload = JSON.stringify({ definition });
      const withoutToken = Object.fromEntries(
        Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'x-csrf-token')
      );
      assert.equal((await wire(base + 'preview', 'POST', withoutToken, payload)).status, 403);
      for (const op of ['describe', 'validate', 'preview']) {
        const response = await wire(base + op, 'POST', headers, payload);
        assert.equal(response.status, 200, response.text);
        assert.equal(response.headers['cache-control'], 'no-store');
        const data = JSON.parse(response.text).data;
        assert.equal(data.valid, true, response.text);
        if (op === 'preview') {
          assert.ok(Array.isArray(data.records));
          assert.ok(data.records.length <= data.limits.rows);
        }
      }
      const denied = await wire(
        base + 'preview',
        'POST',
        headers,
        JSON.stringify({ definition: { ...definition, expandRelations: true } })
      );
      assert.equal(denied.status, 200, denied.text);
      assert.equal(JSON.parse(denied.text).data.valid, false);
      for (const path of ['named-query/', 'report-config/named-query/']) {
        const missing = await wire(api + path + definition.name + '/description', 'GET', headers);
        assert.equal(missing.status, 404, missing.text);
      }
      const validation = await wire(api + 'report-config/validate', 'POST', headers, '{}');
      assert.equal(validation.status, 200, validation.text);
      assert.equal(JSON.parse(validation.text).data.valid, false);
    } finally {
      await f.close();
    }
  });

  it('uses the authenticated schema for a saved GraphQL query, execution and review', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [...namedQueryApiRoutes, executeNamedQueryRoute],
      configuration: { recordGraphql: { enabled: true, cursorSecret: 'named-query-fixture-cursor-secret-0001' } },
    });
    try {
      const headers = {
        ...(await session(f)),
        Origin: referenceOrigin,
        'Content-Type': 'application/json',
        'X-ReDBox-Api-Version': '2.0',
      };
      const api = f.url + '/default/rdmp/api/';
      const base = api + 'named-query';
      const schema = await wire(base + '/editor/graphql-schema', 'GET', headers);
      assert.equal(schema.status, 200, schema.text);
      assert.match(JSON.parse(schema.text).data.sdl, /recordFields/);
      const fromSaved = await wire(base + '/editor/saved-queries', 'GET', headers);
      assert.equal(fromSaved.status, 200, fromSaved.text);
      assert.deepEqual(JSON.parse(fromSaved.text).data.grids, []);
      const definition = {
        name: 'field-list',
        source: 'graphql',
        graphql: {
          document: `query Lookup($search: String, $first: Int, $after: String) {
            records(recordType: "dataRecord", filters: [{field: "record:oid", contains: $search}], first: $first, after: $after) {
              nodes { oid workflowStep } hasNextPage endCursor
            }
          }`,
          operationName: 'Lookup',
          variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String', required: false } },
          resultPath: ['records', 'nodes'],
          mappings: { oid: ['oid'], title: ['workflowStep'], metadata: [] },
          lookup: {
            mode: 'firstPage',
            collectionPath: ['records'],
            hasNextPagePath: ['records', 'hasNextPage'],
            endCursorPath: ['records', 'endCursor'],
            firstVariable: 'first',
            afterVariable: 'after',
            searchParameter: 'search',
          },
        },
      };
      const check = await wire(base + '/editor/validate', 'POST', headers, JSON.stringify({ definition }));
      assert.equal(check.status, 200, check.text);
      assert.equal(JSON.parse(check.text).data.valid, true, check.text);
      const create = await wire(base, 'POST', headers, JSON.stringify(definition));
      assert.equal(create.status, 201, create.text);
      const get = await wire(base + '/' + definition.name, 'GET', headers);
      assert.equal(get.status, 200, get.text);
      assert.equal(JSON.parse(get.text).data.graphql.document, definition.graphql.document);
      const execution = await wire(
        api + 'report/namedQuery?search=reference&queryName=' + definition.name,
        'GET',
        headers
      );
      assert.equal(execution.status, 200, execution.text);
      assert.equal(JSON.parse(execution.text).data.source, 'graphql');
      const review = await wire(
        base + '/' + definition.name + '/review-update',
        'POST',
        headers,
        JSON.stringify({ definition: { ...definition, description: 'Display only' } })
      );
      assert.equal(review.status, 200, review.text);
      assert.equal(JSON.parse(review.text).data.required, false);
    } finally {
      await f.close();
    }
  });
});
