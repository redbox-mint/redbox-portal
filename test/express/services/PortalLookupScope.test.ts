import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { current, service } = require('../../helpers/portalFixture.cjs');
const { getReferenceRepositories, getIdentityRepositories } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { HttpIdentity } = require('@researchdatabox/redbox-core/dist/http/express/identity.js');
const { userFromActor } = require('@researchdatabox/redbox-core/dist/http/express/actors.js');

describe('Selected portal form lookup inspection', function () {
  this.timeout(120000);
  it('uses the selected brand and distinguishes trusted schema inspection from a caller', async () => {
    const { owner, config } = current();
    const brand = service('BrandingService').getDefault();
    const forms = service('FormsService');
    const repository = getReferenceRepositories(owner).namedQueries;
    const actor = await new HttpIdentity(getIdentityRepositories(owner)).local('admin', 'rbadmin');
    assert.ok(actor);
    const user = userFromActor({ ...actor, roles: actor.roles.filter((role: { brandId: string }) => role.brandId === brand.id) });
    const name = 'scope_' + randomUUID().replace(/-/g, '');
    const graphql = {
      document: 'query Lookup($search: String!, $first: Int, $after: String) {' +
        ' records(recordType:"dataPublication", workflowStages:["draft"], filters:[{field:"record:oid",contains:$search}],' +
        ' first:$first, after:$after) { nodes { oid workflowStep } hasNextPage endCursor } }',
      variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true } },
      resultPath: ['records', 'nodes'], mappings: { oid: ['oid'], title: ['workflowStep'] },
      lookup: { mode: 'firstPage', collectionPath: ['records'], hasNextPagePath: ['records', 'hasNextPage'],
        endCursorPath: ['records', 'endCursor'], firstVariable: 'first', afterVariable: 'after', searchParameter: 'search' },
    };
    const alias = { querySource: 'database', databaseQuery: { queryName: name },
      queryField: { property: 'search', type: 'text' } };
    const original = config.vocab.queries;
    const inspect = async (scope: string, fields = {}, access?: object) => {
      const item = { name: 'lookup-json', componentDefinitions: [{ name: 'lookup',
        component: { class: 'TypeaheadInputComponent', config: { sourceType: 'namedQuery', queryId: name, ...fields } },
        model: { class: 'TypeaheadInputModel', config: {} } }] };
      const form = await forms.buildClientFormConfig(item, 'edit', ['Researcher'], null, {}, scope, {}, access);
      return form.componentDefinitions[0].component.config.lookupDiagnostics.map((item: { code: string }) => item.code);
    };
    await repository.createDefinition({ name, branding: brand.id, source: 'graphql', graphql: JSON.stringify(graphql) });
    try {
      config.vocab.queries = { ...original, [name]: alias };
      assert.deepEqual(await inspect(brand.name), []);
      assert.deepEqual(await inspect(brand.id), []);
      assert.deepEqual(await inspect(brand.name, { labelField: 'unknown' }), ['LOOKUP_RESULT_FIELDS']);
      assert.deepEqual(await inspect('unknown-' + name), ['LOOKUP_CONFIG_UNAVAILABLE']);
      const caller = { brand, user, portal: 'alternate' };
      const graph = service('RecordGraphqlService');
      const expected = await graph.getReadSchema({ ...caller, roles: user.roles }).then(
        () => [], (error: { code: string }) => {
          assert.equal(error.code, 'GRAPHQL_DISABLED');
          return ['GRAPHQL_DISABLED'];
        });
      assert.deepEqual(await inspect(brand.id, {}, caller), expected);
      assert.deepEqual(await inspect(brand.id, {}, { ...caller, brand: { ...brand, id: name } }),
        ['LOOKUP_CONFIG_UNAVAILABLE']);
      alias.queryField.property = 'wrongSearch';
      assert.deepEqual(await inspect(brand.name), ['LOOKUP_SEARCH_BINDING']);
    } finally {
      config.vocab.queries = original;
      await repository.removeByKey(brand.id + '_' + name);
    }
  });
});
