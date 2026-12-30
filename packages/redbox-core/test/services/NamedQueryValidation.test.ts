import assert from 'node:assert/strict';
import type { GraphqlNamedQueryDefinition, GraphqlNamedQueryVariable } from '@researchdatabox/sails-ng-common';
import { assertNamedQueryDefinition, NamedQueryDefinitionError } from '../../src/services/named-query/definition.js';
import { graphqlDiagnostic, validateGraphqlNamedQuery } from '../../src/services/named-query/graphql-validation.js';
import { createRecordYoga } from '../../src/record-graphql/schema.js';
import { GRID_LIMITS } from '../../src/record-graphql/grid-types.js';
import { gridHarness } from '../fixtures/record-grid.fixtures.js';

const schema = gridHarness().schema;
const malformed = (key: string) => ({
  source: 'graphql',
  graphql: {
    document: '{ records(recordType: "grid-fixture") { nodes { oid } } }',
    variables: { [key]: { ownership: 'omitted' } },
    resultPath: ['records', 'nodes'],
  },
});
function structuralError(value: unknown): NamedQueryDefinitionError {
  try {
    assertNamedQueryDefinition(value);
  } catch (error) {
    assert.ok(error instanceof NamedQueryDefinitionError);
    return error;
  }
  throw new Error('Expected a structural definition error.');
}

describe('Named query safe structural diagnostic paths', () => {
  for (const key of ['PRIVATE_KEY <b>\n x', 'PRIVATE_KEY.part', 'PRIVATE_KEY[0]'])
    it(`stops before the malformed dynamic key ${JSON.stringify(key)}`, () => {
      const definition = malformed(key);
      const error = structuralError(definition);
      assert.equal(error.field, 'graphql.variables');
      assert.equal(error.message, 'Invalid named query definition at graphql.variables');
      assert.ok(!String(error.stack).includes('PRIVATE_KEY'));
      const validation = validateGraphqlNamedQuery(definition, schema).validation;
      assert.equal(validation.valid, false);
      assert.equal(validation.diagnostics[0].field, 'graphql.variables');
      assert.ok(!JSON.stringify(validation).includes('PRIVATE_KEY'));
    });
  it('retains valid structural prefixes and bounds paths without partial segments', () => {
    const definition = malformed('valid');
    Reflect.set(definition.graphql.variables.valid, 'ownership', 'consumer');
    Reflect.set(definition.graphql.variables.valid, 'parameter', 'value');
    Reflect.set(definition.graphql.variables.valid, 'inputType', 'String');
    assert.equal(structuralError(definition).field, 'graphql.variables.valid.required');
    const long = structuralError(malformed('x'.repeat(300) + '!'));
    assert.equal(long.field, 'graphql.variables');
    assert.equal(new NamedQueryDefinitionError(['graphql', 'variables', 'x'.repeat(300)]).field, 'graphql.variables');
    const arrayItem = malformed('valid');
    Reflect.set(arrayItem.graphql, 'resultPath', ['records', 1]);
    assert.equal(structuralError(arrayItem).field, 'graphql.resultPath');
    const diagnostic = graphqlDiagnostic('INVALID_DEFINITION', 'graphql.variables.PRIVATE_KEY <b>', 'Repair input.');
    assert.equal(diagnostic.field, 'graphql.variables');
  });
});

function scoped(
  root: 'records' | 'recordFields',
  argument: 'recordType' | 'workflowStages',
  ownership: 'literal' | 'fixed' | 'omitted' | 'consumer',
  value: string | string[] | null
): GraphqlNamedQueryDefinition {
  const inputType = argument === 'recordType' ? 'String!' : '[String!]';
  const binding: GraphqlNamedQueryVariable =
    ownership === 'fixed'
      ? { ownership, value }
      : ownership === 'consumer'
        ? { ownership, parameter: 'scope', inputType, required: inputType.endsWith('!'), defaultValue: value }
        : { ownership: 'omitted' };
  return {
    source: 'graphql',
    graphql: {
      document: `query${ownership === 'literal' ? '' : `($scope: ${inputType}${ownership === 'omitted' ? ` = ${JSON.stringify(value)}` : ''})`} {
        scope: ${root}(${argument === 'workflowStages' ? 'recordType: "grid-fixture", ' : ''}${argument}: ${ownership === 'literal' ? JSON.stringify(value) : '$scope'}) {
          rows: ${root === 'records' ? 'nodes { oid }' : 'fields { id }'}
        }
      }`,
      variables: ownership === 'literal' ? {} : { scope: binding },
      resultPath: ['scope', 'rows'],
    },
  };
}

describe('Named query static collection and discovery scopes', () => {
  for (const root of ['records', 'recordFields'] as const) {
    for (const ownership of ['literal', 'fixed', 'omitted'] as const) {
      for (const argument of ['recordType', 'workflowStages'] as const)
        it(`${root} checks ${ownership} ${argument} without reflecting supplied values`, () => {
          const value = argument === 'recordType' ? 'PRIVATE_UNKNOWN_TYPE' : ['draft', 'PRIVATE_UNKNOWN_STAGE'];
          const invalid = validateGraphqlNamedQuery(scoped(root, argument, ownership, value), schema).validation;
          assert.equal(invalid.valid, false);
          assert.deepEqual(
            invalid.diagnostics.map(d => d.code),
            [argument === 'recordType' ? 'UNKNOWN_RECORD_TYPE' : 'UNKNOWN_WORKFLOW_STAGE']
          );
          assert.equal(
            invalid.diagnostics[0].field,
            ownership === 'literal' ? 'graphql.document' : 'graphql.variables.scope'
          );
          assert.ok(!JSON.stringify(invalid).includes('PRIVATE_UNKNOWN'));
          const valid = argument === 'recordType' ? 'grid-fixture' : ['draft', 'published'];
          assert.equal(
            validateGraphqlNamedQuery(scoped(root, argument, ownership, valid), schema).validation.valid,
            true
          );
        });
    }
    for (const argument of ['recordType', 'workflowStages'] as const)
      it(`${root} keeps consumer-controlled ${argument} dynamic despite defaults`, () => {
        const value = argument === 'recordType' ? 'PRIVATE_DYNAMIC_TYPE' : ['PRIVATE_DYNAMIC_STAGE'];
        assert.equal(
          validateGraphqlNamedQuery(scoped(root, argument, 'consumer', value), schema).validation.valid,
          true
        );
      });
    it(`${root} preserves GraphQL singleton-list literal and default stage coercion`, () => {
      for (const ownership of ['literal', 'omitted'] as const)
        assert.equal(
          validateGraphqlNamedQuery(scoped(root, 'workflowStages', ownership, 'draft'), schema).validation.valid,
          true
        );
    });
    it(`${root} checks stages against its own record type`, () => {
      const contracts = gridHarness().contracts;
      const other = {
        ...contracts[0],
        context: { ...contracts[0].context, recordType: 'other', workflowStep: 'archived' },
      };
      const { schema: otherSchema } = createRecordYoga([...contracts, other], {
        getRecord: async () => undefined,
        hasViewAccess: () => false,
      });
      const definition = scoped(root, 'workflowStages', 'literal', ['archived']);
      assert.deepEqual(
        validateGraphqlNamedQuery(definition, otherSchema).validation.diagnostics.map(d => d.code),
        ['UNKNOWN_WORKFLOW_STAGE']
      );
      definition.graphql.document = definition.graphql.document.replace('grid-fixture', 'other');
      assert.equal(validateGraphqlNamedQuery(definition, otherSchema).validation.valid, true);
    });
  }
  it('checks discovery scopes in fragments outside the mapped result path', () => {
    const definition = scoped('records', 'recordType', 'literal', 'grid-fixture');
    definition.graphql.document = `query {
      scope: records(recordType: "grid-fixture") { rows: nodes { oid } }
      ...Discovery
    }
    fragment Discovery on Query {
      info: recordFields(recordType: "grid-fixture", workflowStages: ["PRIVATE_UNKNOWN_STAGE"]) { fields { id } }
    }`;
    const validation = validateGraphqlNamedQuery(definition, schema).validation;
    assert.deepEqual(
      validation.diagnostics.map(d => d.code),
      ['UNKNOWN_WORKFLOW_STAGE']
    );
    assert.equal(validation.diagnostics[0].field, 'graphql.document');
    assert.ok(!JSON.stringify(validation).includes('PRIVATE_UNKNOWN_STAGE'));
  });
});

function stageExpression(
  root: 'records' | 'recordFields',
  expression: string,
  declarations: string,
  variables: GraphqlNamedQueryDefinition['graphql']['variables'],
  dynamicType = false
): GraphqlNamedQueryDefinition {
  const inputs = [declarations, dynamicType ? '$type: String!' : ''].filter(Boolean).join(', ');
  return {
    source: 'graphql',
    graphql: {
      document: `query${inputs ? `(${inputs})` : ''} {
        scope: ${root}(recordType: ${dynamicType ? '$type' : '"grid-fixture"'}, workflowStages: ${expression}) {
          rows: ${root === 'records' ? 'nodes { oid }' : 'fields { id }'}
        }
      }`,
      variables: {
        ...variables,
        ...(dynamicType
          ? { type: { ownership: 'consumer' as const, parameter: 'type', inputType: 'String!', required: true } }
          : {}),
      },
      resultPath: ['scope', 'rows'],
    },
  };
}

describe('Named query immutable compound scopes and runtime scope bounds', () => {
  for (const root of ['records', 'recordFields'] as const) {
    for (const ownership of ['fixed', 'omitted'] as const)
      it(`${root} resolves a ${ownership} variable nested in the stages list`, () => {
        const make = (value: string) =>
          stageExpression(
            root,
            '[$stage]',
            `$stage: String!${ownership === 'omitted' ? ` = ${JSON.stringify(value)}` : ''}`,
            { stage: ownership === 'fixed' ? { ownership, value } : { ownership } }
          );
        const validation = validateGraphqlNamedQuery(make('PRIVATE_UNKNOWN_STAGE'), schema).validation;
        assert.deepEqual(
          validation.diagnostics.map(d => d.code),
          ['UNKNOWN_WORKFLOW_STAGE']
        );
        assert.ok(!JSON.stringify(validation).includes('PRIVATE_UNKNOWN_STAGE'));
        assert.equal(validateGraphqlNamedQuery(make('draft'), schema).validation.valid, true);
      });
    for (const ownership of ['literal', 'fixed', 'omitted'] as const) {
      for (const [label, value] of [
        ['duplicate', ['draft', 'draft']],
        ['empty', ['']],
        ['long', ['x'.repeat(201)]],
        ['excessive', Array.from({ length: GRID_LIMITS.stages + 1 }, (_, i) => `PRIVATE_STAGE_${i}`)],
      ] as const)
        it(`${root} rejects ${label} ${ownership} stages with safe scope diagnostics`, () => {
          const definition = scoped(root, 'workflowStages', ownership, [...value]);
          const validation = validateGraphqlNamedQuery(definition, schema).validation;
          assert.deepEqual(
            validation.diagnostics.map(d => d.code),
            ['INVALID_SCOPE']
          );
          assert.equal(
            validation.diagnostics[0].field,
            ownership === 'literal' ? 'graphql.document' : 'graphql.variables.scope'
          );
          assert.ok(!JSON.stringify(validation).includes('PRIVATE_'));
        });
      it(`${root} preserves null and empty ${ownership} stage lists as all stages`, () => {
        for (const value of [null, []])
          assert.equal(
            validateGraphqlNamedQuery(scoped(root, 'workflowStages', ownership, value), schema).validation.valid,
            true
          );
      });
    }
    it(`${root} checks immutable stage bounds and union membership with dynamic record type`, () => {
      for (const value of ['PRIVATE_UNKNOWN_STAGE', 'draft']) {
        const definition = stageExpression(
          root,
          '[$stage]',
          '$stage: String!',
          { stage: { ownership: 'fixed', value } },
          true
        );
        const validation = validateGraphqlNamedQuery(definition, schema).validation;
        assert.equal(validation.valid, value === 'draft');
        if (!validation.valid)
          assert.deepEqual(
            validation.diagnostics.map(d => d.code),
            ['UNKNOWN_WORKFLOW_STAGE']
          );
        assert.ok(!JSON.stringify(validation).includes('PRIVATE_'));
      }
      const duplicate = stageExpression(root, '["draft", "draft"]', '', {}, true);
      assert.deepEqual(
        validateGraphqlNamedQuery(duplicate, schema).validation.diagnostics.map(d => d.code),
        ['INVALID_SCOPE']
      );
    });
    it(`${root} keeps the entire compound expression dynamic when any variable is consumer-owned`, () => {
      const definition = stageExpression(root, '[$fixed, $dynamic]', '$fixed: String!, $dynamic: String!', {
        fixed: { ownership: 'fixed', value: 'PRIVATE_FIXED_STAGE' },
        dynamic: {
          ownership: 'consumer',
          parameter: 'stage',
          inputType: 'String!',
          required: true,
          defaultValue: 'PRIVATE_DYNAMIC_DEFAULT',
        },
      });
      assert.equal(validateGraphqlNamedQuery(definition, schema).validation.valid, true);
    });
    it(`${root} rejects immutable record type shape errors before membership`, () => {
      for (const value of ['', 'x'.repeat(201)])
        assert.deepEqual(
          validateGraphqlNamedQuery(scoped(root, 'recordType', 'literal', value), schema).validation.diagnostics.map(
            d => d.code
          ),
          ['INVALID_SCOPE']
        );
    });
  }
});
