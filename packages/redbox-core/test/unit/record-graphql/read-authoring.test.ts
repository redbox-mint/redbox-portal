import {
  nothingLogger,
  type FormConfigFrame,
  type MetadataReadShape,
  type SimpleInputFormComponentDefinitionFrame,
  type TypeaheadInputFormComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../../../src/visitor/construct.visitor.js';
import assert from 'node:assert/strict';
import { GraphQLObjectType, GraphQLSchema, graphql } from 'graphql';
import {
  RecordContractCompiler,
  RecordContractContributorRegistry,
  createCoreRecordContractContributors,
  type RecordContract,
  type RecordContractContributorRegistration,
  type RecordContractEffectiveForm,
} from '../../../src/record-contract/index.js';
import { recordSchema } from '../../../src/config/recordSchema.config.js';
import { fromTree, renderMetadata } from '../../../src/record-graphql/renderer.js';
import { buildCatalogue } from '../../../src/record-graphql/catalogue.js';
import { applyReadPresentationHints } from '../../../src/record-graphql/read-contract.js';
import { compileMetadataReadShape, retainReadPrivacy } from '../../../src/record-contract/read-authoring.js';
import { gridEnvironment } from '../../fixtures/record-grid.fixtures.js';
import { authoringFixture, carrier, contactReadShape } from '../../fixtures/read-authoring.fixtures.js';
async function compile(
  form: RecordContractEffectiveForm,
  mode: 'read' | 'edit' = 'read',
  recordType = 'publication',
  reusableFormDefinitions = {},
  registrations: RecordContractContributorRegistration[] = []
) {
  return new RecordContractCompiler(
    new RecordContractContributorRegistry([
      ...createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' as const })),
      ...registrations,
    ]),
    recordSchema.limits
  ).compile({
    form,
    reusableFormDefinitions,
    fieldMode: mode,
    context: {
      brand: 'default',
      portal: 'example',
      kind: 'update',
      recordType,
      workflowStep: 'draft',
      form: form.name,
      operation: 'strict-all',
      enforcement: 'shadow',
      unknownProperties: 'allow',
    },
  });
}
function compiled(result: Awaited<ReturnType<typeof compile>>): RecordContract {
  assert.equal(result.kind, 'compiled', JSON.stringify(result));
  if (result.kind !== 'compiled') throw new Error('compile failed');
  return result.contract;
}
async function read(contract: RecordContract, stored: unknown, source: string) {
  const { type } = renderMetadata(fromTree(contract.root), 'ReadFixture');
  const schema = new GraphQLSchema({
    query: new GraphQLObjectType({ name: 'Query', fields: { metadata: { type, resolve: () => stored } } }),
  });
  return graphql({ schema, source, contextValue: { consumeUnits: () => {}, consumeBytes: () => {} } });
}
describe('Explicit persisted metadata read authoring', () => {
  it('reproduces hidden expression carrier failures without opt-ins through reusables', async () => {
    const f = authoringFixture(false);
    const result = await read(
      compiled(await compile(f.form, 'read', 'publication', f.reusableFormDefinitions)),
      f.stored,
      '{ metadata { owner members outcomeDetails } }'
    );
    assert.equal(result.errors?.length, 3);
    assert.ok(result.errors.every(error => error.extensions.code === 'HISTORICAL_VALUE_TYPE'));
  });
  it('rejects numeric hidden values and preserves the declared contributor types', async () => {
    const componentDefinitions: SimpleInputFormComponentDefinitionFrame[] = [
      {
        name: 'contributor_ci',
        component: {
          class: 'SimpleInputComponent',
          config: {
            type: 'hidden',
            hiddenValueTypes: ['string', 'object', 'null'],
          },
        },
      },
    ];
    const contract = compiled(
      await compile({
        name: 'hidden-contributor',
        componentDefinitions,
      })
    );
    const query = '{ metadata { contributor_ci } }';
    const invalid = await read(contract, { contributor_ci: 42 }, query);
    assert.equal(invalid.errors?.length, 1);
    assert.equal(invalid.errors?.[0].extensions.code, 'HISTORICAL_VALUE_TYPE');
    assert.deepEqual(invalid.errors?.[0].path, ['metadata', 'contributor_ci']);
    assert.deepEqual(JSON.parse(JSON.stringify(invalid.data)), { metadata: { contributor_ci: null } });

    for (const contributor_ci of [
      'Example investigator',
      { name: 'Example investigator', details: { id: 'example-1' } },
      null,
    ]) {
      const result = await read(contract, { contributor_ci }, query);
      assert.equal(result.errors, undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { contributor_ci } });
    }
  });
  const opaqueObject = { name: 'Example investigator', details: { id: 'example-1' } };
  for (const { label, hiddenValueTypes, invalidValue, nullResult, errorPath, validValue } of [
    {
      label: 'an object-only hidden field',
      hiddenValueTypes: ['object', 'null'],
      invalidValue: 42,
      nullResult: null,
      errorPath: ['metadata', 'value'],
      validValue: opaqueObject,
    },
    {
      label: 'a hidden field with object-only list items',
      hiddenValueTypes: [{ items: ['object'] }],
      invalidValue: [42],
      nullResult: [null],
      errorPath: ['metadata', 'value', 0],
      validValue: [opaqueObject, {}],
    },
  ] as const) {
    it(`validates ${label} while preserving object properties`, async () => {
      const componentDefinitions: SimpleInputFormComponentDefinitionFrame[] = [
        {
          name: 'value',
          component: { class: 'SimpleInputComponent', config: { type: 'hidden', hiddenValueTypes } },
        },
      ];
      const contract = compiled(
        await compile({
          name: 'hidden-objects',
          componentDefinitions,
        })
      );
      const query = '{ metadata { value } }';
      const invalid = await read(contract, { value: invalidValue }, query);
      assert.equal(invalid.errors?.length, 1);
      assert.equal(invalid.errors?.[0].extensions.code, 'HISTORICAL_VALUE_TYPE');
      assert.deepEqual(invalid.errors?.[0].path, errorPath);
      assert.deepEqual(JSON.parse(JSON.stringify(invalid.data)), { metadata: { value: nullResult } });

      const valid = await read(contract, { value: validValue }, query);
      assert.equal(valid.errors, undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(valid.data)), { metadata: { value: validValue } });
    });
  }
  it('reads declared object/list carriers and native question answers without raw siblings', async () => {
    const f = authoringFixture(true);
    const contract = compiled(await compile(f.form, 'read', 'publication', f.reusableFormDefinitions));
    const result = await read(
      contract,
      f.stored,
      '{ metadata { owner { name email directoryId } members { name } outcomeDetails { classification metadataTag } questionnaire { published personal categories } } }'
    );
    assert.equal(result.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
      metadata: {
        owner: { name: 'Example Person', email: 'person@example.invalid', directoryId: 'example-1' },
        members: [{ name: 'Example Person' }],
        outcomeDetails: [{ classification: 'Public', metadataTag: null }],
        questionnaire: { published: 'yes', personal: 'no', categories: ['a'] },
      },
    });
    assert.equal((await read(contract, f.stored, '{ metadata { owner { secret } unrestricted } }')).errors?.length, 2);
  });
  it('leaves write contracts unchanged by readShape and readMetadata', async () => {
    const f = authoringFixture(true);
    const form = {
      ...f.form,
      readMetadata: { publication: { properties: { lookup: { type: 'string' as const } }, identity: 'lookup' } },
    };
    const contract = compiled(await compile(form, 'edit', 'publication', f.reusableFormDefinitions));
    assert.equal(contract.root.properties.owner.kind, 'scalar');
    assert.equal(contract.root.properties.lookup, undefined);
  });
  for (const [policy, nullable] of [
    ['non-null', false],
    ['nullable', true],
    ['non-null', true],
  ] as const) {
    it(`applies read shapes with a ${policy} contributor returning nullable=${nullable}`, async () => {
      const component = { class: 'HookComponent' };
      const form: RecordContractEffectiveForm = {
        name: 'hook-read-shapes',
        componentDefinitions: [
          { name: 'contact', component, readShape: contactReadShape },
          { name: 'contacts', component, readShape: { type: 'array', items: contactReadShape } },
          { name: 'title', component, readShape: { type: 'string' } },
        ],
      };
      const result = await compile(form, 'read', 'publication', {}, [
        {
          source: 'hook',
          packageName: '@test/hook',
          contributor: {
            kind: 'component',
            componentType: component.class,
            key: 'hook.read-shape',
            version: '1',
            nullability: policy,
            ownedPointers: [''],
            compile: () => ({ kind: 'node', node: { kind: 'scalar', scalarType: 'string', nullable } }),
          },
        },
      ]);
      if (policy === 'non-null' && nullable) {
        assert.equal(result.kind, 'failed');
        assert.equal(result.failureKind, 'contributor-failed');
        return;
      }
      const { contact, contacts, title } = compiled(result).root.properties;
      assert.equal(contact.nullable, nullable);
      assert.equal(contacts.nullable, nullable);
      assert.equal(title.nullable, nullable);
      assert.equal(contact.kind, 'object');
      assert.equal(contact.properties.name.nullable, true);
      assert.equal(contacts.kind, 'array');
      assert.equal(contacts.items.nullable, true);
    });
  }
  it('rejects malformed, open, empty or excessive read shapes', async () => {
    for (const shape of [
      { type: 'json' },
      { type: 'object', properties: {} },
      { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: true },
      { type: 'array' },
    ]) {
      const form = JSON.parse(
        JSON.stringify({ name: 'invalid', componentDefinitions: [{ ...carrier('owner'), readShape: shape }] })
      );
      assert.equal((await compile(form)).kind, 'failed');
    }
    assert.throws(() => compileMetadataReadShape(contactReadShape, { ...recordSchema.limits, maxProperties: 2 }));
    assert.throws(() =>
      compileMetadataReadShape(
        { type: 'array', items: { type: 'array', items: { type: 'string' } } },
        { ...recordSchema.limits, maxDepth: 1 }
      )
    );
  });
  it('rejects ignored shape declarations on unsupported or non-persisting components', async () => {
    for (const component of [
      { name: 'display', readShape: contactReadShape, component: { class: 'ContentComponent' } },
      { name: 'custom', readShape: contactReadShape, component: { class: 'UnknownHookComponent' } },
      {
        name: 'usage',
        readShape: contactReadShape,
        component: { class: 'ReusableComponent' },
        overrides: { reusableFormName: 'shared' },
      },
    ]) {
      assert.equal((await compile({ name: 'invalid', componentDefinitions: [component] })).kind, 'failed');
    }
  });
  it('retains contributor privacy, including incompatible topology', () => {
    const declared = compileMetadataReadShape(contactReadShape, recordSchema.limits);
    const privateNode = {
      kind: 'scalar' as const,
      scalarType: 'string' as const,
      nullable: true,
      annotations: { writeOnly: true },
    };
    assert.equal(
      retainReadPrivacy(declared, { kind: 'array', nullable: true, items: privateNode }).annotations?.writeOnly,
      true
    );
    const nested = retainReadPrivacy(declared, {
      kind: 'object',
      nullable: true,
      unknownProperties: 'allow',
      properties: { email: privateNode },
    });
    if (nested.kind === 'object') assert.equal(nested.properties.email.annotations?.writeOnly, true);
  });
  for (const repeating of [false, true]) {
    for (const omitContact of [false, true]) {
      it(`keeps omitted private paths across readShape and readMetadata (array=${repeating}, parent=${omitContact})`, async () => {
        const privateContact = {
          kind: 'object' as const,
          nullable: true,
          unknownProperties: 'declared' as const,
          properties: {
            name: { kind: 'scalar' as const, scalarType: 'string' as const, nullable: true },
            email: {
              kind: 'scalar' as const,
              scalarType: 'string' as const,
              nullable: true,
              annotations: { writeOnly: true },
            },
            omittedPublic: { kind: 'scalar' as const, scalarType: 'string' as const, nullable: true },
          },
        };
        const contact = repeating ? { kind: 'array' as const, nullable: true, items: privateContact } : privateContact;
        const nameShape = { type: 'object' as const, properties: { name: { type: 'string' as const } } };
        const readShape: MetadataReadShape = {
          type: 'object' as const,
          properties: omitContact
            ? { label: { type: 'string' as const } }
            : { contact: repeating ? { type: 'array' as const, items: nameShape } : nameShape },
        };
        const component = { class: 'PrivateContactFixture' };
        const form = {
          name: 'privacy-replacements',
          componentDefinitions: [{ name: 'owner', component, readShape }],
          readMetadata: {
            publication: {
              properties: {
                owner: {
                  type: 'object' as const,
                  properties: {
                    contact: repeating ? { type: 'array' as const, items: contactReadShape } : contactReadShape,
                  },
                },
              },
            },
          },
        };
        const registrations: RecordContractContributorRegistration[] = [
          {
            source: 'hook',
            packageName: '@test/privacy',
            contributor: {
              kind: 'component',
              componentType: component.class,
              key: 'hook.private-contact',
              version: '1',
              nullability: 'nullable',
              ownedPointers: [''],
              compile: () => ({
                kind: 'node',
                node: { kind: 'object', nullable: true, unknownProperties: 'declared', properties: { contact } },
              }),
            },
          },
        ];
        const narrowed = compiled(
          await compile({ ...form, readMetadata: undefined }, 'read', 'publication', {}, registrations)
        );
        assert.ok(!JSON.stringify(narrowed.root).includes('omittedPublic'));
        const contract = compiled(await compile(form, 'read', 'publication', {}, registrations));
        const value = { name: 'Public name', email: 'private@example.edu.au' };
        const response = await read(
          contract,
          { owner: { contact: repeating ? [value] : value } },
          '{ metadata { owner { contact { name } } } }'
        );
        assert.equal(response.errors, undefined);
        assert.deepEqual(JSON.parse(JSON.stringify(response.data)), {
          metadata: { owner: { contact: repeating ? [{ name: 'Public name' }] : { name: 'Public name' } } },
        });
        const privateRead = await read(contract, {}, '{ metadata { owner { contact { email } } } }');
        assert.ok(privateRead.errors?.some(error => error.message.includes('email')));
        assert.ok(
          !buildCatalogue([contract], 'publication', [], gridEnvironment()).catalogue.fields.some(field =>
            field.path?.endsWith('/email')
          )
        );
      });
    }
  }
  it('authors identity/defaults for exact types sharing a generated view', async () => {
    const form = {
      name: 'generated-view',
      componentDefinitions: [carrier('title')],
      readMetadata: {
        person: {
          properties: { fullName: { type: 'string' as const, label: 'Full name' }, email: { type: 'string' as const } },
          identity: 'fullName',
          defaultColumns: ['fullName', 'email'],
        },
        provider: {
          properties: { providerName: { type: 'string' as const } },
          identity: 'providerName',
          defaultColumns: ['providerName'],
        },
      },
    };
    const person = compiled(await compile(form, 'read', 'person'));
    assert.equal(person.root.properties.providerName, undefined);
    assert.equal(compiled(await compile(form, 'read', 'provider')).root.properties.fullName, undefined);
    assert.deepEqual(Object.keys(compiled(await compile(form, 'read', 'other')).root.properties), ['title']);
    const catalogue = buildCatalogue([person], 'person', [], gridEnvironment()).catalogue;
    applyReadPresentationHints(catalogue, [person]);
    assert.equal(catalogue.fields.find(field => field.path === '/fullName')?.identity, true);
    assert.equal(catalogue.fields.find(field => field.path === '/email')?.defaultColumn, 1);
    assert.equal(
      (await read(person, { fullName: 'Example Person' }, '{ metadata { fullName email } }')).errors,
      undefined
    );
    const later = {
      ...person,
      context: { ...person.context, workflowStep: 'later' },
      root: {
        ...person.root,
        properties: {
          ...person.root.properties,
          fullName: { kind: 'scalar' as const, scalarType: 'string' as const, nullable: true },
        },
      },
    };
    const mixed = buildCatalogue([person, later], 'person', [], gridEnvironment()).catalogue;
    applyReadPresentationHints(mixed, [person, later]);
    assert.equal(mixed.fields.find(field => field.path === '/fullName')?.identity, false);
    assert.equal(mixed.fields.find(field => field.path === '/fullName')?.defaultColumn, undefined);
  });
  it('preserves authoring through production construct visitors and view transforms', async () => {
    const data: FormConfigFrame = {
      name: 'constructed',
      readMetadata: {
        publication: {
          properties: { identity: { type: 'string' } },
          identity: 'identity',
          defaultColumns: ['identity'],
        },
      },
      componentDefinitions: [
        {
          name: 'owner',
          readShape: contactReadShape,
          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
          model: { class: 'SimpleInputModel', config: {} },
          overrides: { formModeClasses: { view: { component: 'ContentComponent' } } },
        },
      ],
    };
    for (const formMode of ['edit', 'view'] as const) {
      const result = await new ConstructFormConfigVisitor(nothingLogger).start({ data, formMode });
      assert.deepEqual(result.readMetadata, data.readMetadata);
      assert.deepEqual(result.componentDefinitions[0].readShape, contactReadShape);
    }
  });
  it('rejects undeclared/non-scalar defaults and unknown authoring options', async () => {
    for (const config of [
      { properties: {}, identity: 'missing' },
      { properties: { owner: contactReadShape }, identity: 'owner' },
      { properties: {}, defaultColumns: ['title', 'title'] },
      { properties: {}, additionalProperties: true },
    ]) {
      const form = JSON.parse(
        JSON.stringify({
          name: 'invalid',
          componentDefinitions: [carrier('title')],
          readMetadata: { publication: config },
        })
      );
      assert.equal((await compile(form)).kind, 'failed');
    }
  });
});

describe('Hidden metadata array alternatives', () => {
  let contract: RecordContract;
  const query = '{ metadata { value } }';

  before(async () => {
    const componentDefinitions: SimpleInputFormComponentDefinitionFrame[] = [
      {
        name: 'value',
        component: {
          class: 'SimpleInputComponent',
          config: { type: 'hidden', hiddenValueTypes: [{ items: ['string'] }, { items: ['number'] }] },
        },
      },
    ];
    contract = compiled(
      await compile({
        name: 'hidden-array-alternatives',
        componentDefinitions,
      })
    );
  });

  it('rejects a mixed array when no single alternative matches all items', async () => {
    const result = await read(contract, { value: ['example', 42] }, query);
    assert.equal(result.errors?.length, 1);
    assert.equal(result.errors?.[0].extensions.code, 'HISTORICAL_VALUE_TYPE');
    assert.equal(result.errors?.[0].message, 'Stored value does not match the current field type.');
    assert.deepEqual(result.errors?.[0].path, ['metadata', 'value']);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { value: null } });
  });

  it('accepts arrays that match either declared alternative', async () => {
    for (const value of [['a', 'b'], [1, 2], []]) {
      const result = await read(contract, { value }, query);
      assert.equal(result.errors, undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { value } });
    }
  });
});

describe('Typeahead metadata projection', () => {
  let contract: RecordContract;
  before(async () => {
    const componentDefinitions: TypeaheadInputFormComponentDefinitionFrame[] = [
      {
        name: 'grant',
        component: {
          class: 'TypeaheadInputComponent',
          config: {
            valueMode: 'optionObject',
            freeTextValueMode: 'string',
            optionObjectFields: { title: 'title' },
            optionObjectPropertyTypes: {
              label: ['string', 'null'],
              grant_number: ['string', { items: ['string'] }, 'null'],
            },
          },
        },
      },
      {
        name: 'plainGrant',
        component: {
          class: 'TypeaheadInputComponent',
          config: { valueMode: 'optionObject', optionObjectFields: { title: 'title' } },
        },
      },
    ];
    contract = compiled(await compile({ name: 'grant-projection', componentDefinitions }));
  });

  it('passes through a free-text grant', async () => {
    const result = await read(contract, { grant: 'Manual entry' }, '{ metadata { grant } }');
    assert.equal(result.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { grant: 'Manual entry' } });
  });

  it('returns only declared properties of a stored grant object', async () => {
    const stored = { grant: { title: 'Example grant', unlistedProjectNote: 'Private note' } };
    const result = await read(contract, stored, '{ metadata { grant } }');
    assert.equal(result.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { grant: { title: 'Example grant' } } });
  });

  it('returns declared historical properties as their stored types', async () => {
    for (const grant_number of ['G-100', ['G-100', 'G-200'], null]) {
      const grant = { title: 'Example grant', label: 'Legacy label', grant_number };
      const result = await read(contract, { grant }, '{ metadata { grant } }');
      assert.equal(result.errors, undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { grant } });
    }
  });

  it('rejects a historical array with items of the wrong type', async () => {
    const result = await read(contract, { grant: { grant_number: [10] } }, '{ metadata { grant } }');
    assert.equal(result.errors?.length, 1);
    assert.equal(result.errors?.[0].extensions.code, 'HISTORICAL_VALUE_TYPE');
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { grant: null } });
  });

  it('requires one typeahead alternative to match all its declared object properties', async () => {
    const componentDefinitions: TypeaheadInputFormComponentDefinitionFrame[] = [
      {
        name: 'value',
        component: {
          class: 'TypeaheadInputComponent',
          config: {
            valueMode: 'optionObject',
            freeTextValueMode: 'string',
            optionObjectPropertyTypes: { x: ['string'], y: ['number'], first: ['string'] },
          },
        },
      },
      {
        name: 'value',
        component: {
          class: 'TypeaheadInputComponent',
          config: {
            valueMode: 'optionObject',
            freeTextValueMode: 'string',
            optionObjectPropertyTypes: { x: ['number'], y: ['string'], second: ['string'] },
          },
        },
      },
    ];
    const variants = compiled(
      await compile({
        name: 'typeahead-variants',
        componentDefinitions,
      })
    );
    const query = '{ metadata { value } }';
    for (const value of [
      { x: 1, y: 2 },
      { x: null, y: 2 },
    ]) {
      const result = await read(variants, { value }, query);
      assert.equal(result.errors?.length, 1);
      assert.equal(result.errors?.[0].extensions.code, 'HISTORICAL_VALUE_TYPE');
      assert.deepEqual(result.errors?.[0].path, ['metadata', 'value']);
      assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { value: null } });
    }

    for (const [stored, value] of [
      [
        { x: 'one', y: 2, first: 'keep', second: 'omit' },
        { x: 'one', y: 2, first: 'keep' },
      ],
      [
        { x: 1, y: 'two', first: 'omit', second: 'keep' },
        { x: 1, y: 'two', second: 'keep' },
      ],
      [
        { first: 'keep', second: 'keep', unlisted: 'omit' },
        { first: 'keep', second: 'keep' },
      ],
    ]) {
      const result = await read(variants, { value: stored }, query);
      assert.equal(result.errors, undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { value } });
    }
  });

  it('keeps a plain option object selectable by its configured fields', async () => {
    const stored = { plainGrant: { title: 'Example grant', unlistedProjectNote: 'Private note' } };
    const result = await read(contract, stored, '{ metadata { plainGrant { title } } }');
    assert.equal(result.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { metadata: { plainGrant: { title: 'Example grant' } } });
    const undeclared = await read(contract, stored, '{ metadata { plainGrant { unlistedProjectNote } } }');
    assert.match(undeclared.errors?.[0].message ?? '', /Cannot query field "unlistedProjectNote"/);
  });
});
