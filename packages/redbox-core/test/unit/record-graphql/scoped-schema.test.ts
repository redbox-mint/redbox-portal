import assert from 'node:assert/strict';
import { of } from 'rxjs';
import type { SimpleInputFormComponentDefinitionFrame } from '@researchdatabox/sails-ng-common';
import { Services, type RecordGraphqlDependencies } from '../../../src/services/RecordGraphqlService';
import { once } from 'node:events';
import express from 'express';
import sinon from 'sinon';
import { configuredReadContracts } from '../../../src/record-catalogue/candidates';
import { SavedGrids } from '../../../src/queries/SavedGrids';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { createHttpPolicies } from '../../../src/http/express/policies';
import { createHttpCsrf } from '../../../src/http/express/csrf';
import { mountSavedGrids, savedGridErrors } from '../../../src/http/express/savedGrids';
import { httpPolicyFixture } from '../../helpers/httpPolicyFixture';
import { createCoreRecordContractContributors, RecordContractContributorRegistry } from '../../../src/record-contract';
import { recordGraphql } from '../../../src/config/recordGraphql.config';
import type { ReadContractCandidate } from '../../../src/record-graphql/read-contract';
import { gridCaller } from '../../fixtures/record-grid.fixtures';

const title: SimpleInputFormComponentDefinitionFrame = {
  name: 'title',
  component: { class: 'SimpleInputComponent', config: { type: 'text' } },
};
const publication: ReadContractCandidate = {
  recordType: 'publication',
  workflowStep: 'draft',
  form: 'publication-draft',
  configuration: { name: 'publication-draft', type: 'publication', componentDefinitions: [title] },
};
const broken: ReadContractCandidate = {
  recordType: 'unrelated',
  workflowStep: 'draft',
  form: 'broken',
  configuration: {
    name: 'broken',
    type: 'unrelated',
    componentDefinitions: [
      {
        name: 'missing',
        overrides: { reusableFormName: 'unavailable' },
        component: { class: 'ReusableComponent', config: {} },
      },
    ],
  },
};

function graphqlService(dependencies: Partial<RecordGraphqlDependencies> = {}) {
  const registry = new RecordContractContributorRegistry(
    createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' }))
  );
  return new Services.RecordGraphql({
    getConfig: () => ({ ...recordGraphql, enabled: true }),
    getContributorRegistry: () => registry,
    getReusableDefinitions: () => ({}),
    getContributorRegistrationIssues: () => [],
    getCandidates: async () => { throw new Error('Missing catalogue'); },
    getGridEnvironment: async () => { throw new Error('Unexpected grid access'); },
    getRecord: async () => { throw new Error('Unexpected record access'); },
    hasViewAccess: () => { throw new Error('Unexpected authorization'); },
    ...dependencies,
  });
}

describe('Scoped explorer editor schema', () => {
  it('discovers editor SDL while global schema compilation and query execution fail closed', async () => {
    let reads = 0;
    const service = graphqlService({
      getCandidates: async () => [publication, broken],
      getRecord: async () => {
        reads++;
        return undefined;
      },
    });
    const sdl = await service.describeReadSchema(gridCaller, { recordType: 'publication' });
    assert.ok(sdl.includes('M_publication_draft'));
    assert.ok(!sdl.includes('M_unrelated'));
    await assert.rejects(service.getReadSchema(gridCaller), /Read contract compilation failed/);
    const result = await service.execute(gridCaller, { query: '{ record(oid: "example") { oid } }' });
    assert.equal(result.status, 503);
    assert.deepEqual(result.data.errors, [
      { message: 'Record GraphQL is unavailable.', extensions: { code: 'UNAVAILABLE' } },
    ]);
    assert.equal(reads, 0);
  });

  it('loads one scoped variant from a configured catalogue that exceeds maxVariants', async () => {
    const unrelated = { name: 'other-draft', type: 'other', componentDefinitions: [title] };
    const forms = [publication.configuration, unrelated].map(configuration => ({
      name: configuration.name, branding: gridCaller.brand.id, configuration,
    }));
    const sources = {
      forms: { listForms: sinon.stub().returns(of(forms)) },
      types: { getAll: sinon.stub().returns(of([{ name: 'publication' }, { name: 'other' }])) },
      workflows: {
        getAllForRecordTypeIncludingHidden: sinon.stub().callsFake(({ name }: { name: string }) =>
          of(name === 'publication'
            ? [{ name: 'draft', config: { form: publication.form } }]
            : Array.from({ length: recordGraphql.maxVariants }, (_, index) => ({
                name: `stage-${index}`, config: { form: unrelated.name },
              })))
        ),
      },
    };
    const service = graphqlService({ getCandidates: caller => configuredReadContracts(caller.brand, sources) });
    const sdl = await service.describeReadSchema(gridCaller, { recordType: 'publication' });
    assert.ok(sdl.includes('M_publication_draft'));
    assert.ok(!sdl.includes('M_other'));
    await assert.rejects(service.describeReadSchema(gridCaller), /Read variants exceed their bound/);
  });

  it('applies maxVariants to the selected variants, including a workflow-stage filter', async () => {
    const service = graphqlService({
      getConfig: () => ({ ...recordGraphql, enabled: true, maxVariants: 1 }),
      getCandidates: async () => [publication, { ...publication, workflowStep: 'published' }],
    });
    await assert.rejects(
      service.describeReadSchema(gridCaller, { recordType: 'publication' }),
      /Read variants exceed their bound/
    );
    const sdl = await service.describeReadSchema(gridCaller, { recordType: 'publication', workflowStages: ['draft'] });
    assert.ok(sdl.includes('M_publication_draft'));
    assert.ok(!sdl.includes('M_publication_published'));
  });

  it('enforces the full reusable-definition fingerprint bound even for scoped discovery', async () => {
    const scope = { recordType: 'publication' };
    let unusedLabel = 'Unused';
    const service = graphqlService({
      getCandidates: async () => [publication],
      getReusableDefinitions: () => ({
        unused: [{ ...title, component: { class: 'SimpleInputComponent', config: { label: unusedLabel } } }],
      }),
    });
    assert.ok((await service.describeReadSchema(gridCaller, scope)).includes('M_publication_draft'));
    unusedLabel = 'x'.repeat(1_048_577);
    await assert.rejects(
      service.describeReadSchema(gridCaller, scope),
      /Read configuration exceeds its fingerprint bound/
    );
  });

  for (const { name, query, candidates, status, code } of [
    {
      name: 'an unknown record type',
      query: { recordType: 'unknown' },
      candidates: [publication],
      status: 400,
      code: 'invalid-definition',
    },
    {
      name: 'an unknown stage',
      query: { recordType: 'publication', workflowStage: 'unknown' },
      candidates: [publication],
      status: 400,
      code: 'invalid-definition',
    },
    {
      name: 'an empty catalogue',
      query: { recordType: 'publication' },
      candidates: [],
      status: 400,
      code: 'invalid-definition',
    },
    {
      name: 'a valid scope with broken compilation',
      query: { recordType: 'unrelated', workflowStage: 'draft' },
      candidates: [broken],
      status: 503,
      code: 'schema-unavailable',
    },
  ]) {
    it(`returns HTTP ${status} for ${name}`, async () => {
      const policy = httpPolicyFixture();
      const actor = { ...policy.actor, roles: [{ id: 'admin', name: 'Admin', brandId: policy.brand.id }] };
      policy.authenticate.resolves(actor);
      policy.getRulesFromPath.returns([{ role: 'admin' }]);
      const graph = graphqlService({ getCandidates: async () => candidates });
      const describe = sinon.spy(graph, 'describeReadSchema');
      const unexpected = (): never => { throw new Error('Unexpected schema dependency'); };
      const grids = new SavedGrids({
        graph: () => graph,
        repository: unexpected,
        forms: { listForms: unexpected },
        types: { get: unexpected },
        workflows: { getAllForRecordTypeIncludingHidden: unexpected },
      });
      const router = express.Router();
      router.use((req, _res, next) => {
        Reflect.set(req, 'session', {
          branding: policy.brand.name, portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6,
        });
        Reflect.set(req, 'user', actor);
        Reflect.set(req, 'isAuthenticated', () => true);
        next();
      });
      mountSavedGrids(router, {
        grids, listForBrand: unexpected, adminId: () => 'admin',
        csrf: createHttpCsrf({ origins: ['https://portal.example'] }),
        pathRules: { ...policy.input.pathRules, canWrite: unexpected },
        policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
      });
      router.use(savedGridErrors(value => value));
      const server = express().use(router).listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const address = server.address();
        assert.ok(address && typeof address === 'object');
        const url = new URL('/default/portal/app/data-grids/schema', 'http://127.0.0.1:' + address.port);
        url.searchParams.set('recordType', query.recordType);
        if (query.workflowStage) url.searchParams.set('workflowStage', query.workflowStage);
        const response = await fetch(url, { headers: { 'x-redbox-api-version': '2.0' }, redirect: 'manual' });
        assert.equal(response.status, status);
        const body = JSON.parse(await response.text());
        assert.equal(body.errors[0].code, code);
        assert.equal(body.errors[0].status, String(status));
        assert.equal(describe.callCount, 1);
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
      }
    });
  }
});
