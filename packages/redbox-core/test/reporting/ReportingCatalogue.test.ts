import { expect } from 'chai';
import { buildSharedCatalogue } from '../../src/record-catalogue/catalogue';
import { buildCatalogue } from '../../src/record-graphql/catalogue';
import { type SharedFieldCatalogue } from '../../src/record-catalogue/types';
import { recordContractPointer, type ContractNode, type RecordContract } from '../../src/record-contract';
import { deriveReportingFieldsFromCatalogue } from '../../src/reporting/catalogue';
import { type RecordTypeReportingConfig } from '../../src/reporting/types';
import { variantKey, viewPath } from '../../src/reporting/field-path';
import type { ViewVisibility } from '../../src/reporting/visibility';
import { scuGridContracts } from '../fixtures/scu-grid.fixtures';

const text: ContractNode = { kind: 'scalar', scalarType: 'string', nullable: true };
const day: ContractNode = { ...text, annotations: { extensions: { 'x-redbox-format': 'date' } } };
const instant: ContractNode = { ...text, annotations: { extensions: { 'x-redbox-format': 'date-time' } } };
const choices: ContractNode = { ...text, enum: ['first', 'second'] };
const object = (properties: Record<string, ContractNode>): RecordContract['root'] => ({
  kind: 'object',
  nullable: true,
  unknownProperties: 'allow',
  properties,
});
const list = (items: ContractNode): ContractNode => ({ kind: 'array', nullable: true, items });
const base: RecordTypeReportingConfig = {
  source: 'catalogue',
  enabled: true,
  allowedRoles: ['Reporter'],
  exposure: 'all-safe',
};
const contract = (properties: Record<string, ContractNode>, stage: string): RecordContract => {
  const example = scuGridContracts()[0];
  return {
    ...example,
    root: object(properties),
    context: { ...example.context, recordType: 'rdmp', workflowStep: stage, form: `form-${stage}` },
  };
};
const visibility = (catalogue: SharedFieldCatalogue) =>
  new Map(
    catalogue.variants.map(variant => [
      variantKey(variant),
      new Map(catalogue.fields.map(field => [viewPath(field.tokens), 'unconditional' as ViewVisibility])),
    ])
  );
const derive = (catalogue: SharedFieldCatalogue, config = base) =>
  new Map(
    deriveReportingFieldsFromCatalogue(catalogue, visibility(catalogue), config, ['Reporter']).map(field => [
      field.id,
      field,
    ])
  );

describe('Shared reporting catalogue', () => {
  it('retains the exact SCU GraphQL field list and exposes explicit semantic IDs on both types', () => {
    const contracts = scuGridContracts();
    for (const type of ['rdmp', 'dataPublication']) {
      const shared = buildSharedCatalogue(contracts, type, []);
      const graph = buildCatalogue(contracts, type, []).catalogue;
      expect(shared.fields.map(field => field.canonicalId)).to.deep.equal(graph.fields.map(field => field.id));
      const report = derive(shared, {
        ...base,
        exposure: 'allowlist',
        include: [
          'record:createdOn',
          'record:workflowStep',
          'metadata:/title',
          'metadata:/description',
          'metadata:/dc:accessRights',
          'metadata:/irma-id',
        ],
        overrides: {
          'metadata:/dc:accessRights': {
            id: 'accessRights',
            type: 'category',
            operations: ['filter', 'group', 'read'],
          },
        },
      });
      expect(report.get('created')?.tokens).to.deep.equal(['metaMetadata', 'createdOn']);
      expect(report.get('title')?.operations).to.deep.equal(['read']);
      expect(report.get('description')?.operations).to.deep.equal(['read']);
      expect(report.get('accessRights')?.tokens).to.deep.equal(['metadata', 'dc:accessRights']);
      expect(report.has('workflowStage')).to.equal(true);
      expect(report.has('irma-id')).to.equal(false); // Object parent.
    }
  });

  it('infers conservative operations, rejects unsafe overrides, and marks partial fields read-only', () => {
    const common = {
      title: text,
      date: day,
      categories: list(choices),
      notes: list(text),
      choice: choices,
      measure: { kind: 'scalar', scalarType: 'integer', nullable: true } as const,
      checked: { kind: 'scalar', scalarType: 'boolean', nullable: true } as const,
      people: list(object({ name: text })),
      booleans: list({ kind: 'scalar', scalarType: 'boolean', nullable: true }),
      nested: list(list(text)),
      unconstrained: { kind: 'any', nullable: true } as const,
      private: { ...text, annotations: { writeOnly: true } },
      related: { ...choices, annotations: { extensions: { 'x-redbox-related-display': true } } },
    };
    const first = contract({ ...common, partial: choices, conflict: day, maybeControlled: choices }, 'draft');
    const second = contract({ ...common, conflict: instant, maybeControlled: text }, 'published');
    const shared = buildSharedCatalogue([first, second], 'rdmp', []);
    const fields = derive(shared);
    expect(fields.get('checked')?.operations).to.deep.equal(['filter', 'group', 'read']);
    expect(fields.get('date')?.operations).to.deep.equal(['filter', 'histogram', 'read']);
    expect(fields.get('choice')?.operations).to.deep.equal(['filter', 'group', 'read']);
    expect(fields.get('categories')).to.include({ array: true, type: 'category' });
    expect(fields.get('categories')?.operations).to.deep.equal(['filter', 'group', 'read']);
    expect(fields.get('measure')?.operations).to.deep.equal(['filter', 'read']);
    for (const id of ['title', 'notes', 'related', 'partial', 'maybeControlled'])
      expect(fields.get(id)?.operations).to.deep.equal(['read']);
    for (const id of ['people', 'people__name', 'nested', 'booleans', 'private', 'unconstrained', 'conflict'])
      expect(fields.has(id), id).to.equal(false);
    expect(
      derive(shared, {
        ...base,
        overrides: {
          'metadata:/measure': { operations: ['sum', 'average', 'read'] },
          'metadata:/title': { type: 'category', operations: ['filter', 'group', 'read'] },
        },
      }).get('measure')?.operations
    ).to.deep.equal(['sum', 'average', 'read']);
    for (const id of ['partial', 'related'])
      expect(() => derive(shared, { ...base, overrides: { [`metadata:/${id}`]: { operations: ['group'] } } })).to.throw(
        'FORBIDDEN'
      );
    expect(shared.fields.find(field => field.canonicalId === 'metadata:/date')?.dateFormat).to.equal('date');
    expect(shared.fields.find(field => field.canonicalId === 'metadata:/conflict')).to.include({ scalarType: 'MIXED' });
    expect(shared.fields.find(field => field.canonicalId === 'metadata:/conflict')?.dateFormat).to.equal(undefined);
  });

  it('retains rule, child, expression and diagnostic provenance before flattening', () => {
    const first = contract(
      {
        tree: object({
          root: choices,
          consent: {
            kind: 'conditional',
            nullable: true,
            condition: { kind: 'exists', pointer: recordContractPointer('/tree/root') },
            thenNode: choices,
          },
          'reason/a~b': text,
          unknown: { kind: 'any', reason: 'unrepresentable-condition', nullable: true },
        }),
        notes: object({ 'dot.key[0]': day }),
      },
      'draft'
    );
    const diagnostic = (pointer: string, message: string, componentType: string) => ({
      code: 'record-contract.unrepresentable-condition',
      severity: 'warning' as const,
      message,
      pointer: recordContractPointer(pointer),
      componentType,
    });
    const source: RecordContract = {
      ...first,
      fieldOwners: {
        '/tree': { kind: 'component', key: 'QuestionTreeComponent' },
        '/tree/reason~1a~0b': { kind: 'component', key: 'SimpleInputComponent' },
        '/notes': { kind: 'component', key: 'GroupComponent' },
        '/notes/dot.key[0]': { kind: 'component', key: 'DateInputComponent' },
      },
      diagnostics: [
        diagnostic('/tree', 'Question-tree child fields are retained', 'QuestionTreeComponent'),
        diagnostic('/tree/unknown', 'The rule cannot be represented', 'QuestionTreeComponent'),
        diagnostic('/notes', 'Runtime component expressions are annotation-only', 'GroupComponent'),
      ],
    };
    const shared = buildSharedCatalogue([source], 'rdmp', []);
    const field = (path: string) => shared.fields.find(item => item.canonicalId === `metadata:/${path}`);
    expect(field('tree/root')?.conditional).to.deep.equal({ isConditional: false, reasons: [] });
    expect(field('tree/consent')?.conditional.reasons).to.deep.equal(['question-tree-rule']);
    expect(field('tree/reason~1a~0b')?.conditional.reasons).to.have.members([
      'question-tree-child',
      'unrepresentable-condition',
    ]);
    expect(field('tree/reason~1a~0b')?.tokens).to.deep.equal(['metadata', 'tree', 'reason/a~b']);
    expect(field('tree/unknown')?.conditional.reasons).to.have.members([
      'question-tree-rule',
      'unrepresentable-condition',
    ]);
    expect(field('notes/dot.key[0]')?.conditional.reasons).to.have.members([
      'component-expression',
      'unrepresentable-condition',
    ]);
    expect(field('notes/dot.key[0]')?.componentTypes).to.deep.equal(['DateInputComponent']);
    expect(field('notes/dot.key[0]')?.dateFormat).to.equal('date');
    expect(field('notes/dot.key[0]')?.tokens).to.deep.equal(['metadata', 'notes', 'dot.key[0]']);
    expect(field('notes/dot.key[0]')?.presentInVariants).to.deep.equal([
      { workflowStage: 'draft', form: 'form-draft' },
    ]);
    expect(derive(shared).has('tree__consent')).to.equal(false);
    expect(
      derive(shared, { ...base, includeConditionalReadFields: true }).get('tree__consent')?.operations
    ).to.deep.equal(['read']);
  });

  it('allows an explicit date override for a plain string without granting analytics to a partial field', () => {
    const properties = { embargoUntil: text, partialDate: text };
    const shared = buildSharedCatalogue(
      [contract(properties, 'draft'), contract({ embargoUntil: text }, 'published')],
      'rdmp',
      []
    );
    expect(derive(shared).get('embargoUntil')).to.include({ type: 'text' });
    const dateOverride = { type: 'date', operations: ['filter', 'histogram', 'read'] } as const;
    const fields = derive(shared, {
      ...base,
      overrides: { 'metadata:/embargoUntil': { ...dateOverride, operations: [...dateOverride.operations] } },
    });
    expect(fields.get('embargoUntil')).to.include({ type: 'date' });
    expect(fields.get('embargoUntil')?.operations).to.deep.equal(dateOverride.operations);
    expect(() =>
      derive(shared, {
        ...base,
        overrides: { 'metadata:/partialDate': { ...dateOverride, operations: [...dateOverride.operations] } },
      })
    ).to.throw('FORBIDDEN');
  });

  it('frees envelope aliases only when their fields are excluded or disabled by configuration', () => {
    const shared = buildSharedCatalogue([contract({ title: text }, 'draft')], 'rdmp', []);
    const overrides = { 'metadata:/title': { id: 'form' } };
    expect(() => derive(shared, { ...base, overrides })).to.throw('FORBIDDEN');
    expect(() =>
      derive(shared, { ...base, overrides: { ...overrides, 'record:form': { allowedRoles: ['Admin'] } } })
    ).to.throw('FORBIDDEN');
    const allowlisted = derive(shared, { ...base, exposure: 'allowlist', include: ['metadata:/title'], overrides });
    const excluded = derive(shared, { ...base, exclude: ['record:form'], overrides });
    const disabled = derive(shared, { ...base, overrides: { ...overrides, 'record:form': { enabled: false } } });
    for (const fields of [allowlisted, excluded, disabled]) {
      expect(fields.get('form')?.catalogueId).to.equal('metadata:/title');
    }
  });

  it('generates deterministic IDs for escaping, nesting, collisions and long keys', () => {
    const long = 'long'.repeat(25);
    const properties = {
      'dc:accessRights': text,
      dc_accessRights: text,
      contributor_ci__name: text,
      [long]: text,
      contributor_ci: object({ name: text, 'dot.key[0]': text }),
      created: text,
    };
    const shared = buildSharedCatalogue([contract(properties, 'draft')], 'rdmp', []);
    const fields = derive(shared);
    const idFor = (key: string) => [...fields.values()].find(field => field.catalogueId === key)?.id;
    expect(idFor('metadata:/dc_accessRights')).to.equal('dc_accessRights');
    expect(idFor('metadata:/dc:accessRights')).to.match(/^dc_accessRights_[a-f0-9]{8}$/);
    expect(idFor('metadata:/contributor_ci__name')).to.equal('contributor_ci__name');
    expect(idFor('metadata:/contributor_ci/name')).to.match(/^contributor_ci__name_[a-f0-9]{8}$/);
    expect(fields.get('contributor_ci__dot_key_0_')?.tokens).to.deep.equal([
      'metadata',
      'contributor_ci',
      'dot.key[0]',
    ]);
    expect(idFor(`metadata:/${long}`)).to.have.length(80);
    expect(idFor('metadata:/created')).to.match(/^created_[a-f0-9]{8}$/);
    const reversed = Object.fromEntries(Object.entries(properties).reverse());
    expect([...derive(buildSharedCatalogue([contract(reversed, 'draft')], 'rdmp', [])).keys()]).to.deep.equal([
      ...fields.keys(),
    ]);
    expect(derive(shared, { ...base, exposure: undefined }).size).to.equal(0);
    expect([
      ...derive(shared, {
        ...base,
        exposure: 'allowlist',
        include: ['metadata:/contributor_ci'],
        exclude: ['metadata:/contributor_ci/name'],
      }).keys(),
    ]).to.deep.equal(['contributor_ci__dot_key_0_']);
  });
});
