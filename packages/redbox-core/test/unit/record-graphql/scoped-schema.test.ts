import { InvalidReadSchemaScopeError } from '../../../src/record-graphql/schema-scope.js';
import assert from 'node:assert/strict';
import type { SimpleInputFormComponentDefinitionFrame } from '@researchdatabox/sails-ng-common';
import { Services, type RecordGraphqlDependencies } from '../../../src/services/RecordGraphqlService.js';
import {
  createCoreRecordContractContributors,
  RecordContractContributorRegistry,
} from '../../../src/record-contract/index.js';
import { recordGraphql } from '../../../src/config/recordGraphql.config.js';
import type { ReadContractCandidate } from '../../../src/record-graphql/read-contract.js';
import { gridCaller } from '../../fixtures/record-grid.fixtures.js';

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
    getCandidates: async () => [],
    getGridEnvironment: async () => {
      throw new Error('Unexpected grid read');
    },
    getRecord: async () => {
      throw new Error('Unexpected record read');
    },
    hasViewAccess: () => false,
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
    const service = graphqlService({
      getCandidates: async () => [
        publication,
        ...Array.from({ length: recordGraphql.maxVariants }, (_, index) => ({
          ...publication,
          recordType: 'other',
          workflowStep: 'stage-' + index,
        })),
      ],
    });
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

  it('rejects missing and unknown scopes without loading a record', async () => {
    const service = graphqlService({ getCandidates: async () => [publication] });
    for (const scope of [
      { recordType: 'unknown' },
      { recordType: 'publication', workflowStages: ['unknown'] },
      { recordType: 'publication', workflowStages: ['draft', 'draft'] },
    ])
      await assert.rejects(service.describeReadSchema(gridCaller, scope), InvalidReadSchemaScopeError);
    await assert.rejects(
      graphqlService().describeReadSchema(gridCaller, { recordType: 'publication' }),
      InvalidReadSchemaScopeError
    );
  });

  it('allows bootstrap schema validation while the authenticated endpoint is disabled', async () => {
    const service = graphqlService({ getConfig: () => recordGraphql, getCandidates: async () => [publication] });
    const schema = await service.getBootstrapReadSchema(gridCaller.brand, gridCaller.portal);
    assert.ok(schema.getQueryType()?.getFields().record);
    await assert.rejects(service.getReadSchema(gridCaller), /disabled/);
    await assert.rejects(service.getReadSchema({ ...gridCaller, user: {} }), /authenticated context/);
    const result = await service.execute(
      { ...gridCaller, user: { username: '' } },
      { query: '{ record(oid: "one") { oid } }' }
    );
    assert.equal(result.status, 401);
  });
});
