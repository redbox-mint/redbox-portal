import { compileRelatedDisplayContract } from '../../../src/related-records/display-descriptors.js';
import { createRequire } from 'node:module';
import { expect } from 'chai';
import { AllDefs, FormComponentDefinitionKind } from '@researchdatabox/sails-ng-common';
import { performance } from 'perf_hooks';
import type {
  FormComponentDefinitionFrame,
  FormConfigFrame,
  ReusableFormComponentDefinitionFrame,
  ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';

import {
  CORE_RECORD_CONTRACT_COMPONENT_INVENTORY,
  createCoreRecordContractContributors,
  RecordContractCompiler,
  RecordContractContributorRegistry,
  RECORD_SCHEMA_PROBLEM_CODES,
  recordContractPointer,
  renderRecordJsonSchema,
  compileRecordJsonSchemaArtifact,
  recordSchema,
} from '../../../src/index.js';
import type {
  ContractNode,
  RecordContractComponentContributor,
  RecordContractContributorRegistration,
  RecordContractPublicContext,
  RecordSchemaLimitsConfig,
} from '../../../src/index.js';
import { createRecordContractFixture } from '../../fixtures/record-contract.fixtures.js';

const require = createRequire(import.meta.url);

const publicContext: RecordContractPublicContext = {
  brand: 'default',
  portal: 'default',
  kind: 'create',
  recordType: 'dataset',
  workflowStep: 'draft',
  form: 'test-form',
  operation: 'submit',
  unknownProperties: 'allow',
  enforcement: 'shadow',
};

const generousLimits: RecordSchemaLimitsConfig = {
  ...recordSchema.limits,
  contributorTimeoutMs: 100,
};

class RuntimeReusableFormComponent implements FormComponentDefinitionFrame {
  public readonly name = 'runtime-reusable';
  public readonly component = { class: 'SimpleInputComponent', config: {} };
}

class RuntimeComponentContribution {
  public readonly kind = 'node';
  public readonly node: ContractNode = { kind: 'scalar', nullable: false, scalarType: 'string' };
}

function registrations(
  additional: readonly RecordContractComponentContributor[] = [],
  excludedCoreType?: string
): RecordContractContributorRegistration[] {
  return [
    ...createCoreRecordContractContributors()
      .filter(contributor => contributor.componentType !== excludedCoreType)
      .map(contributor => ({ contributor, source: 'core' as const })),
    ...additional.map(contributor => ({
      contributor,
      source: 'hook' as const,
      packageName: '@test/record-contract-hook',
    })),
  ];
}

function compiler(
  limits: RecordSchemaLimitsConfig = generousLimits,
  additional: readonly RecordContractComponentContributor[] = [],
  excludedCoreType?: string
): RecordContractCompiler {
  return new RecordContractCompiler(
    new RecordContractContributorRegistry(registrations(additional, excludedCoreType)),
    limits
  );
}

function form(
  componentDefinitions: readonly FormComponentDefinitionFrame[],
  overrides: Partial<FormConfigFrame> = {}
): FormConfigFrame {
  return {
    name: 'record-contract-test-form',
    type: 'record-contract-test',
    componentDefinitions: [...componentDefinitions],
    ...overrides,
  } as FormConfigFrame;
}

function field(
  name: string,
  componentType: string,
  componentConfig: Record<string, unknown> = {},
  modelConfig: Record<string, unknown> = {}
): FormComponentDefinitionFrame {
  return {
    name,
    component: { class: componentType, config: componentConfig },
    model: { class: `${componentType}Model`, config: modelConfig },
  } as FormComponentDefinitionFrame;
}

function hookContributor(
  componentType: string,
  compile: RecordContractComponentContributor['compile']
): RecordContractComponentContributor {
  return {
    kind: 'component',
    key: `test.${componentType.toLowerCase()}`,
    version: '1',
    componentType,
    ownedPointers: [''],
    nullability: 'configuration',
    compile,
  };
}

function expectCompiled(result: Awaited<ReturnType<RecordContractCompiler['compile']>>) {
  expect(result.kind, result.kind === 'failed' ? JSON.stringify(result.diagnostics) : undefined).to.equal('compiled');
  if (result.kind !== 'compiled') {
    throw new Error(`Expected compilation, received ${result.code}: ${JSON.stringify(result.diagnostics)}.`);
  }
  return result.contract;
}

function expectFailure(result: Awaited<ReturnType<RecordContractCompiler['compile']>>, code: string): void {
  expect(result.kind).to.equal('failed');
  if (result.kind === 'failed') {
    expect(result.code).to.equal(code);
  }
}

function containsAnyNode(node: ContractNode): boolean {
  switch (node.kind) {
    case 'any':
      return true;
    case 'union':
      return node.alternatives.some(containsAnyNode);
    case 'array':
      return containsAnyNode(node.items);
    case 'object':
      return Object.values(node.properties).some(containsAnyNode);
    case 'conditional':
      return containsAnyNode(node.thenNode) || (node.elseNode !== undefined && containsAnyNode(node.elseNode));
    case 'scalar':
      return false;
  }
}

describe('RecordContractCompiler and core contributors', function () {
  it('compiles historical value types for projected lookups and hidden metadata', async function () {
    const result = await compiler().compile({
      context: { ...publicContext, unknownProperties: 'declared' },
      form: form([
        field('lookup', 'TypeaheadInputComponent', {
          valueMode: 'optionObject',
          freeTextValueMode: 'string',
          optionObjectFields: { name: 'label' },
          optionObjectPropertyTypes: { ids: ['string', { items: ['string'] }, 'null'] },
        }),
        field('linked', 'SimpleInputComponent', {
          type: 'hidden',
          hiddenValueTypes: ['object', 'string', { items: ['object', 'string'] }, 'null'],
        }),
        field('plain', 'TypeaheadInputComponent', { valueMode: 'optionObject' }),
      ]),
    });
    expect(result.kind, result.kind === 'failed' ? JSON.stringify(result.diagnostics) : '').to.equal('compiled');
    if (result.kind !== 'compiled') return;
    const document = renderRecordJsonSchema(result.contract);
    const { validator } = compileRecordJsonSchemaArtifact(document, {
      maxDocumentBytes: 100_000,
      maxValidationErrors: 10,
    });
    for (const metadata of [
      { lookup: 'free text', linked: null },
      { lookup: { name: 'Example', ids: ['ID-1'] }, linked: [{ title: 'Example' }, 'Legacy'] },
      { lookup: { ids: 'ID-1' }, linked: { title: 'Example' } },
    ])
      expect(validator.validate(metadata).valid).to.equal(true);
    for (const metadata of [
      { lookup: 123 },
      { lookup: { ids: [123] } },
      { lookup: { undeclared: 'no' } },
      { linked: [123] },
      { plain: 'legacy setting still expects an object' },
    ])
      expect(validator.validate(metadata).valid).to.equal(false);
  });

  it('documents checkbox row identity and the detail types for each option', async function () {
    const result = await compiler().compile({
      form: form([
        field('formats', 'CheckboxWithDetailsComponent', {
          options: [
            { value: 'open', label: 'Open' },
            { value: 'other', label: 'Other' },
          ],
          detailFieldsByValue: {
            other: [{ name: 'description', component: { class: 'TextAreaComponent' } }],
          },
        }),
      ]),
      context: publicContext,
    });
    const schema = renderRecordJsonSchema(expectCompiled(result));
    const formats = schema.properties?.formats;
    expect(formats?.items?.required).to.deep.equal(['details', 'value']);
    expect(formats?.items?.properties?.value?.type).to.equal('string');
    expect(formats?.items?.properties?.details?.properties?.description?.type).to.deep.equal(['string', 'null']);
    expect(formats?.['x-redbox-checkbox-details']).to.deep.equal({
      shared: {},
      byValue: { open: {}, other: { description: ['string', 'null'] } },
    });
    const { validator } = compileRecordJsonSchemaArtifact(schema, {
      maxDocumentBytes: recordSchema.limits.maxDocumentBytes,
      maxValidationErrors: recordSchema.limits.maxDiagnostics,
    });
    expect(validator.validate({ formats: [{ value: 'other', details: {} }] }).valid).to.equal(true);
    expect(validator.validate({ formats: [{ value: 'other' }] }).valid).to.equal(false);
    expect(validator.validate({ formats: [{ value: 'other', details: { description: 42 } }] }).valid).to.equal(false);
  });

  it('keeps a closed classification and contributor for every currently registered core form component', async function () {
    const registeredCoreTypes = AllDefs.filter(definition => definition.kind === FormComponentDefinitionKind)
      .map(definition => definition.class)
      .sort();
    const inventoryTypes = Object.keys(CORE_RECORD_CONTRACT_COMPONENT_INVENTORY).sort();
    const contributors = createCoreRecordContractContributors();

    expect(inventoryTypes).to.deep.equal(registeredCoreTypes);
    expect(contributors.map(contributor => contributor.componentType)).to.deep.equal(inventoryTypes);

    for (const contributor of contributors) {
      const contribution = await contributor.compile({
        component: field('isolated', contributor.componentType),
        pointer: recordContractPointer('/isolated'),
        publicContext,
        compileChildren: async (_children, _parent, options) => ({
          kind: 'object',
          nullable: false,
          properties: {},
          unknownProperties: 'allow',
          ...(options?.definitionKey ? { definitionKey: options.definitionKey } : {}),
        }),
      });
      expect(['node', 'non-persisting']).to.include(contribution.kind);
    }
  });

  it('keeps reusable display annotations specific to each usage', async function () {
    const usage = (name: string, display: boolean): FormConfigFrame['componentDefinitions'][number] => ({
      name,
      component: {
        class: 'GroupComponent',
        config: {
          componentDefinitions: [
            {
              name: 'usage',
              component: {
                class: 'ReusableComponent',
                config: {
                  componentDefinitions: display
                    ? [
                        {
                          name: 'title',
                          component: { class: 'SimpleInputComponent' },
                          relatedDisplay: { relationId: 'activities' },
                        },
                      ]
                    : [],
                },
              },
              overrides: { reusableFormName: 'title' },
            },
          ],
        },
      },
    });
    const reusableFormDefinitions: ReusableFormDefinitions = {
      title: [{ name: 'title', component: { class: 'SimpleInputComponent' } }],
    };
    const contract = expectCompiled(
      await compiler().compile({
        form: form([usage('a', true), usage('b', false)]),
        reusableFormDefinitions,
        context: publicContext,
      })
    );
    const a = contract.root.properties.a;
    const b = contract.root.properties.b;
    expect(a.kind).to.equal('object');
    expect(b.kind).to.equal('object');
    if (a.kind !== 'object' || b.kind !== 'object') throw new Error('Expected groups');
    expect(a.properties.title.annotations?.extensions?.['x-redbox-related-display']).to.have.property(
      'relationId',
      'activities'
    );
    expect(b.properties.title.annotations?.extensions?.['x-redbox-related-display']).to.equal(undefined);
    expect(a.properties.title.definitionKey).not.to.equal(b.properties.title.definitionKey);
  });

  it('compiles explicitly flattened reusable metadata paths', async function () {
    const usage: ReusableFormComponentDefinitionFrame = {
      name: 'wrapper',
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            { name: 'template', component: { class: 'GroupComponent' }, overrides: { replaceName: '' } },
          ],
        },
      },
      overrides: { reusableFormName: 'flattened' },
    };
    const reusableFormDefinitions: ReusableFormDefinitions = {
      flattened: [
        {
          name: 'template',
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'title',
                  component: { class: 'SimpleInputComponent' },
                  relatedDisplay: { relationId: 'activities' },
                },
              ],
            },
          },
        },
      ],
    };
    const contract = expectCompiled(
      await compiler().compile({ form: form([usage]), reusableFormDefinitions, context: publicContext })
    );
    expect(contract.root.properties).to.have.property('title');
    expect(contract.root.properties).not.to.have.property('wrapper');
    expect(contract.fieldOwners).to.have.property('/title');
  });

  it('shares unnamed reusable wrapper metadata paths with related-display compilation', async function () {
    const usage: ReusableFormComponentDefinitionFrame = {
      name: 'actual',
      component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
      overrides: { reusableFormName: 'unnamed' },
    };
    const definition = form([usage]);
    const reusableFormDefinitions: ReusableFormDefinitions = {
      unnamed: [
        { name: '', component: { class: 'SimpleInputComponent' }, relatedDisplay: { relationId: 'activities' } },
      ],
    };
    const contract = expectCompiled(
      await compiler().compile({ form: definition, reusableFormDefinitions, context: publicContext })
    );
    const targets = compileRelatedDisplayContract(definition, reusableFormDefinitions)!.displayTargets;
    expect(targets).to.deep.equal([{ metadataPointer: '/actual', relationId: 'activities' }]);
    expect(contract.fieldOwners).to.have.property(targets[0].metadataPointer);
    expect(contract.root.properties).to.have.property('actual');
    expect(renderRecordJsonSchema(contract).properties?.actual?.['x-redbox-related-display']).to.have.property(
      'relationId',
      'activities'
    );
  });

  it('rejects conflicting related-display role variants before publishing a schema', async function () {
    const researcher = {
      ...field('title', 'SimpleInputComponent'),
      constraints: { authorization: { allowRoles: ['Researcher'] } },
      relatedDisplay: { relationId: 'activities' },
    } as FormComponentDefinitionFrame;
    const staff = {
      ...field('title', 'TextAreaComponent'),
      constraints: { authorization: { allowRoles: ['Admin'] } },
    } as FormComponentDefinitionFrame;
    for (const components of [
      [researcher, staff],
      [staff, researcher],
    ]) {
      const definition = form(components);
      expect(() => compileRelatedDisplayContract(definition)).to.throw(
        'Conflicting relatedDisplay declarations at /title'
      );
      const result = await compiler().compile({ form: definition, context: publicContext });
      expectFailure(result, RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT);
      if (result.kind === 'failed') {
        expect(result.diagnostics[0]?.message).to.equal('Conflicting relatedDisplay declarations at /title');
      }
    }
    const compatible = form([researcher, { ...staff, relatedDisplay: researcher.relatedDisplay }]);
    const contract = expectCompiled(await compiler().compile({ form: compatible, context: publicContext }));
    expect(renderRecordJsonSchema(contract).properties?.title?.['x-redbox-related-display']).to.have.property(
      'relationId',
      'activities'
    );
  });

  it('annotates conditional display writes while retaining ordinary local types and validators', async function () {
    const target = {
      ...field('title', 'SimpleInputComponent', {}, { validators: [{ class: 'required' }] }),
      relatedDisplay: { relationId: 'activities' },
    };
    for (const kind of ['create', 'update'] as const) {
      const components = [
        target,
        {
          ...field('details', 'GroupComponent', {
            componentDefinitions: [field('note', 'TextAreaComponent')],
          }),
          relatedDisplay: { relationId: 'activities' },
        },
        {
          ...field('dates', 'RepeatableComponent', {
            elementTemplate: field('', 'DateInputComponent'),
          }),
          relatedDisplay: { relationId: 'activities' },
        },
        field('activity', 'RecordSelectorComponent'),
        field('local', 'SimpleInputComponent', { type: 'number' }),
        field('source', 'RelatedObjectDataComponent', { relationId: 'activities' }),
      ];
      const contract = expectCompiled(
        await compiler().compile({
          form: form(components),
          context: { ...publicContext, kind },
        })
      );
      const schema = renderRecordJsonSchema(contract);
      expect(schema.required).to.equal(undefined);
      expect(schema.properties).not.to.have.property('source');
      expect(schema.properties?.title?.type).to.deep.equal(['string', 'null']);
      expect(schema.properties?.title).not.to.have.property('readOnly');
      expect(schema.properties?.title?.['x-redbox-related-display']).to.deep.equal({
        relationId: 'activities',
        activation: 'merged-candidate-reference',
        linked: { writable: false, required: false },
        unlinked: { writable: true, validation: 'ordinary-local' },
      });
      expect(schema.properties?.title?.description).to.include('echo is accepted and discarded');
      expect(schema.properties?.title?.description).to.include('Explicit null is distinct from absence');
      expect(contract.validatorSummaries.map(summary => summary.code)).to.include('form.required');
      const ordinary = expectCompiled(
        await compiler().compile({
          form: form(components.map(component => ({ ...component, relatedDisplay: undefined }))),
          context: { ...publicContext, kind },
        })
      );
      const stripped = JSON.parse(JSON.stringify(schema));
      for (const name of ['title', 'details', 'dates']) {
        expect(schema.properties?.[name]?.['x-redbox-related-display']).to.deep.equal(
          schema.properties?.title?.['x-redbox-related-display']
        );
        delete stripped.properties[name].description;
        delete stripped.properties[name]['x-redbox-related-display'];
      }
      expect(schema.properties?.details?.properties).to.have.property('note');
      expect(schema.properties?.dates?.type).to.deep.equal(['array', 'null']);
      expect(stripped).to.deep.equal(renderRecordJsonSchema(ordinary));
    }
  });

  it('compiles the representative fixture into deterministic dialect-neutral IR', async function () {
    const fixture = createRecordContractFixture();
    const request = {
      form: fixture.form,
      reusableFormDefinitions: fixture.reusableFormDefinitions,
      context: publicContext,
    };
    const first = expectCompiled(await compiler().compile(request));
    const second = expectCompiled(await compiler().compile(structuredClone(request)));

    expect(first).to.deep.equal(second);
    expect(first.root.properties.fixture_heading).to.equal(undefined);
    expect(first.root.properties.title).to.include({ kind: 'scalar', scalarType: 'string' });
    expect(first.root.properties.amount).to.include({ kind: 'scalar', scalarType: 'number' });
    expect(first.root.properties.count).to.include({ kind: 'scalar', scalarType: 'integer' });
    expect(first.root.properties.is_public).to.include({ kind: 'scalar', scalarType: 'boolean' });
    expect(first.root.properties.fixed_choice).to.deep.include({ enum: ['alpha', 'beta'] });
    expect(first.root.properties.details.kind).to.equal('object');
    expect(first.root.properties.contributors.kind).to.equal('array');
    expect(first.root.properties.contact_email.kind).to.equal('scalar');
    const contactDefinitionKey = first.root.properties.contact_email.definitionKey;
    expect(contactDefinitionKey).to.be.a('string');
    expect(first.definitions[contactDefinitionKey!]).to.include({
      kind: 'scalar',
      definitionKey: contactDefinitionKey,
    });
    expect(first.root.properties.access_questions.kind).to.equal('object');
    if (first.root.properties.access_questions.kind === 'object') {
      expect(first.root.properties.access_questions.properties.consent.kind).to.equal('conditional');
    }
    expect(first.root.properties.custom_hook_value).to.include({
      kind: 'any',
      reason: 'unsupported-component',
    });
    expect(first.completeness).to.equal('partial');
    expect(first.diagnostics.map(diagnostic => diagnostic.code)).to.include.members([
      'x-redbox-unsupported-component',
      'record-contract.unrepresentable-condition',
    ]);

    const serialized = JSON.stringify(first);
    expect(serialized).not.to.include('$schema');
    expect(serialized).not.to.include('$defs');
    expect(serialized).not.to.include('additionalProperties');
  });

  it('uses documented structural shapes for every specialized persisted core collection', async function () {
    const contract = expectCompiled(
      await compiler().compile({
        form: form([
          field('checkbox_tree', 'CheckboxTreeComponent', {}, { defaultValue: [] }),
          field('data_locations', 'DataLocationComponent', {}, { defaultValue: [] }),
          field('map', 'MapComponent', {}, { defaultValue: { type: 'FeatureCollection', features: [] } }),
          field('pdfs', 'PDFListComponent', {}, { defaultValue: [] }),
          field('publish_locations', 'PublishDataLocationSelectorComponent', {}, { defaultValue: [] }),
        ]),
        context: { ...publicContext, unknownProperties: 'declared' },
      })
    );

    expect(contract.completeness).to.equal('complete');
    expect(contract.diagnostics.map(diagnostic => diagnostic.code)).not.to.include(
      'record-contract.core-permissive-shape'
    );
    for (const node of Object.values(contract.root.properties)) {
      expect(containsAnyNode(node)).to.equal(false);
    }

    const checkbox = contract.root.properties.checkbox_tree;
    expect(checkbox.kind).to.equal('array');
    if (checkbox.kind === 'array' && checkbox.items.kind === 'object') {
      expect(Object.keys(checkbox.items.properties)).to.have.members(['notation', 'label', 'name', 'genealogy']);
    }
    const locations = contract.root.properties.publish_locations;
    expect(locations.kind).to.equal('array');
    if (locations.kind === 'array' && locations.items.kind === 'object') {
      expect(locations.items.properties.selected).to.deep.include({ kind: 'scalar', scalarType: 'boolean' });
    }
    const map = contract.root.properties.map;
    expect(map.kind).to.equal('object');
    if (map.kind === 'object' && map.properties.features.kind === 'array') {
      expect(map.properties.features.items).to.deep.include({ kind: 'object' });
    }
  });

  it('allows null for fields without configured defaults because empty form controls use null', async function () {
    const contract = expectCompiled(
      await compiler().compile({
        form: form([
          field('description', 'TextAreaComponent'),
          field('keywords', 'RepeatableComponent', {
            elementTemplate: field('', 'SimpleInputComponent'),
          }),
        ]),
        context: { ...publicContext, unknownProperties: 'declared' },
      })
    );

    expect(contract.root.properties.description).to.include({ kind: 'scalar', scalarType: 'string', nullable: true });
    expect(contract.root.properties.keywords).to.include({ kind: 'array', nullable: true });

    const keywords = contract.root.properties.keywords;
    if (keywords.kind === 'array') {
      expect(keywords.items).to.include({ kind: 'scalar', scalarType: 'string', nullable: true });
    }

    const schema = renderRecordJsonSchema(contract);
    expect(schema.properties?.description).to.deep.equal({ type: ['string', 'null'] });
    expect(schema.properties?.keywords).to.deep.equal({
      type: ['array', 'null'],
      items: { type: ['string', 'null'] },
    });
  });

  it('compiles the configured data record form with RegExp validator configuration', async function () {
    const configuredFormModule = require('../../../../redbox-hook-dev/src/form-config/dataRecord-1.0-draft.js') as {
      default: FormConfigFrame;
    };
    const configuredForm = configuredFormModule.default;

    const contract = expectCompiled(
      await compiler().compile({
        form: configuredForm,
        context: { ...publicContext, form: configuredForm.name },
      })
    );

    const patternSummaries = contract.validatorSummaries.filter(summary => summary.code === 'form.pattern');
    expect(patternSummaries.map(summary => summary.pointers)).to.deep.equal([
      [recordContractPointer('/repeatable_textfield_1/__record_schema_item')],
      [recordContractPointer('/text_7')],
    ]);
    expect(JSON.stringify(contract)).not.to.include('prefix.*');
  });

  it('compiles an anonymous repeatable element template without changing the form input', async function () {
    const repeatable = field('aliases', 'RepeatableComponent', {
      elementTemplate: field('', 'SimpleInputComponent'),
    });
    const request = {
      form: form([repeatable]),
      context: publicContext,
    };
    const before = structuredClone(request);

    const contract = expectCompiled(await compiler().compile(request));

    expect(request).to.deep.equal(before);
    expect(contract.root.properties.aliases).to.deep.include({ kind: 'array', nullable: true });
    if (contract.root.properties.aliases.kind === 'array') {
      expect(contract.root.properties.aliases.items).to.include({
        kind: 'scalar',
        scalarType: 'string',
        nullable: true,
      });
    }
    expect(contract.fieldOwners).to.have.property('/aliases/__record_schema_item');
  });

  it('snapshots compiler inputs and exposes only an immutable allowlisted public context', async function () {
    let observedContextKeys: string[] = [];
    let observedPattern: unknown;
    let componentMutationAccepted = true;
    let contextMutationAccepted = true;
    const inspecting = hookContributor('InspectingComponent', context => {
      observedContextKeys = Object.keys(context.publicContext).sort();
      observedPattern = context.component.model?.config?.validators?.[0]?.config?.pattern;
      componentMutationAccepted = context.component.component.config
        ? Reflect.set(context.component.component.config, 'mutated', true)
        : true;
      contextMutationAccepted = Reflect.set(context.publicContext, 'oid', 'should-not-leak');
      return { kind: 'node', node: { kind: 'scalar', nullable: false, scalarType: 'string' } };
    });
    const requestContext: RecordContractPublicContext = { ...publicContext };
    Object.defineProperties(requestContext, {
      oid: { enumerable: true, value: 'private-oid' },
      roles: { enumerable: true, value: ['Admin'] },
      actor: { enumerable: true, value: { username: 'private-user' } },
      record: { enumerable: true, value: { metadata: { title: 'private-record-value' } } },
      request: { enumerable: true, value: { authorization: 'private-request-value' } },
      sourceForm: { enumerable: true, value: { name: 'private-source-form' } },
      contextVariables: { enumerable: true, value: { privateContextValue: 'private-context-value' } },
    });
    const request = {
      form: form([
        field(
          'inspected',
          'InspectingComponent',
          { stable: true },
          {
            validators: [{ class: 'pattern', config: { pattern: /prefix.*/i } }],
          }
        ),
      ]),
      context: requestContext,
    };
    const before = structuredClone(request);

    const contract = expectCompiled(await compiler(generousLimits, [inspecting]).compile(request));

    expect(request).to.deep.equal(before);
    expect(observedPattern).to.deep.equal({ source: 'prefix.*', flags: 'i' });
    expect(Object.isFrozen(observedPattern)).to.equal(true);
    expect(componentMutationAccepted).to.equal(false);
    expect(contextMutationAccepted).to.equal(false);
    expect(observedContextKeys).to.deep.equal(
      [
        'brand',
        'enforcement',
        'form',
        'kind',
        'operation',
        'portal',
        'recordType',
        'unknownProperties',
        'workflowStep',
      ].sort()
    );
    expect(contract.context).to.deep.equal(publicContext);
    expect(contract.context).not.to.have.property('oid');
    expect(Object.isFrozen(contract.context)).to.equal(true);
    expect(JSON.stringify(contract.context)).not.to.match(
      /private-(?:oid|user|record-value|request-value|source-form|context-value)/
    );
  });

  it('keeps the runtime-form bridge isolated from reusable and contributor inputs', async function () {
    const reusableResult = await compiler().compile({
      form: form([]),
      context: publicContext,
      reusableFormDefinitions: { runtime: [new RuntimeReusableFormComponent()] },
    });
    expectFailure(reusableResult, RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT);

    const runtimeContributor = hookContributor('RuntimeOutputComponent', () => new RuntimeComponentContribution());
    const contributorResult = await compiler(generousLimits, [runtimeContributor]).compile({
      form: form([field('runtime', 'RuntimeOutputComponent')]),
      context: publicContext,
    });
    expectFailure(contributorResult, RECORD_SCHEMA_PROBLEM_CODES.CONTRIBUTOR_FAILED);
  });

  it('uses escaped pointers, detects form path collisions, and traverses non-persisting wrappers', async function () {
    const wrapped = field('layout', 'TabContentComponent', {
      componentDefinitions: [field('a/b~c', 'SimpleInputComponent')],
    });
    const contract = expectCompiled(
      await compiler().compile({
        form: form([wrapped]),
        context: publicContext,
      })
    );

    expect(contract.root.properties.layout).to.equal(undefined);
    expect(contract.root.properties['a/b~c']).to.include({ kind: 'scalar' });
    expect(contract.fieldOwners).to.have.property('/a~1b~0c');

    const duplicate = await compiler().compile({
      form: form([field('duplicate', 'SimpleInputComponent'), field('duplicate', 'TextAreaComponent')]),
      context: publicContext,
    });
    expectFailure(duplicate, RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT);
    if (duplicate.kind === 'failed') {
      expect(duplicate.diagnostics.map(diagnostic => diagnostic.code)).to.include(
        'record-contract.path-ownership-collision'
      );
    }
  });

  it('de-duplicates disjoint role-filtered variants of the same edit-mode field', async function () {
    const researcherVariant = {
      ...field('rdmp-id', 'SimpleInputComponent'),
      constraints: { authorization: { allowRoles: ['Researcher'] } },
    } as FormComponentDefinitionFrame;
    const staffVariant = {
      ...field('rdmp-id', 'TextAreaComponent'),
      constraints: { authorization: { allowRoles: ['Admin', 'Librarians'] } },
    } as FormComponentDefinitionFrame;

    const contract = expectCompiled(
      await compiler().compile({
        form: form([researcherVariant, staffVariant]),
        context: publicContext,
      })
    );

    expect(Object.keys(contract.root.properties)).to.deep.equal(['rdmp-id']);
    expect(contract.root.properties['rdmp-id']).to.include({ kind: 'scalar', scalarType: 'string' });
    expect(contract.fieldOwners).to.have.property('/rdmp-id');

    const overlappingVariants = await compiler().compile({
      form: form([
        {
          ...field('rdmp-id', 'SimpleInputComponent'),
          constraints: { authorization: { allowRoles: ['Researcher', 'Admin'] } },
        } as FormComponentDefinitionFrame,
        {
          ...field('rdmp-id', 'TextAreaComponent'),
          constraints: { authorization: { allowRoles: ['Admin'] } },
        } as FormComponentDefinitionFrame,
      ]),
      context: publicContext,
    });
    expectFailure(overlappingVariants, RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT);
  });

  it('compiles only edit-mode values, including nested components', async function () {
    const viewOnlyTitle = {
      ...field('title', 'SimpleInputComponent'),
      constraints: { allowModes: ['view'] },
    } as FormComponentDefinitionFrame;
    const editOnlyTitle = {
      ...field('title', 'TextAreaComponent'),
      constraints: { allowModes: ['edit'] },
    } as FormComponentDefinitionFrame;
    const nested = field('details', 'GroupComponent', {
      componentDefinitions: [
        {
          ...field('view_only_note', 'SimpleInputComponent'),
          constraints: { allowModes: ['view'] },
        },
        {
          ...field('edit_only_note', 'SimpleInputComponent'),
          constraints: { allowModes: ['edit'] },
        },
        field('all_modes_note', 'SimpleInputComponent'),
      ],
    });

    const contract = expectCompiled(
      await compiler().compile({
        form: form([viewOnlyTitle, editOnlyTitle, nested]),
        context: publicContext,
      })
    );

    expect(contract.root.properties.title).to.include({ kind: 'scalar', scalarType: 'string' });
    expect(contract.root.properties.details.kind).to.equal('object');
    if (contract.root.properties.details.kind === 'object') {
      expect(contract.root.properties.details.properties).to.have.all.keys('all_modes_note', 'edit_only_note');
      expect(contract.root.properties.details.properties).not.to.have.property('view_only_note');
    }
    expect(contract.fieldOwners).to.have.property('/title');
    expect(contract.fieldOwners).to.have.property('/details/edit_only_note');
    expect(contract.fieldOwners).not.to.have.property('/details/view_only_note');
  });

  it('retains choice labels and local vocabulary references only as read presentation annotations', async function () {
    const configured = form([
      field('retention', 'RadioInputComponent', {
        inlineVocab: true,
        vocabRef: 'retention',
        options: [{ value: '5_years', label: 'Five years' }],
      }),
    ]);
    const read = expectCompiled(
      await compiler().compile({ form: configured, context: publicContext, fieldMode: 'read' })
    );
    expect(read.root.properties.retention.annotations?.extensions?.['x-redbox-choice-labels']).to.deep.equal([
      { value: '5_years', label: 'Five years' },
    ]);
    expect(read.root.properties.retention.annotations?.extensions?.['x-redbox-vocabulary']).to.equal('retention');
    const write = expectCompiled(await compiler().compile({ form: configured, context: publicContext }));
    expect(JSON.stringify(write.root)).not.to.contain('x-redbox-choice-labels');
  });
  it('retains labelled tab and group presentation only in read contracts', async function () {
    const tab = {
      name: 'main',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'project',
              layout: { class: 'TabContentLayout', config: { buttonLabel: '@project-tab' } },
              component: {
                class: 'TabContentComponent',
                config: {
                  componentDefinitions: [
                    field('details', 'GroupComponent', {
                      label: 'Project details',
                      componentDefinitions: [
                        field('projectTitle', 'SimpleInputComponent', {
                          label: 'What is the title of this project?',
                          shortLabel: 'Title',
                        }),
                      ],
                    }),
                  ],
                },
              },
            },
          ],
        },
      },
    } as FormComponentDefinitionFrame;
    const read = expectCompiled(
      await compiler().compile({ form: form([tab]), context: publicContext, fieldMode: 'read' })
    );
    const group = read.root.properties.details;
    expect(group.annotations?.extensions?.['x-redbox-group-path']).to.deep.equal(['@project-tab']);
    expect(group.annotations?.extensions?.['x-redbox-label']).to.equal('Project details');
    if (group.kind !== 'object') throw new Error('Expected declared group');
    expect(group.properties.projectTitle.annotations?.extensions?.['x-redbox-short-label']).to.equal('Title');
    const write = expectCompiled(await compiler().compile({ form: form([tab]), context: publicContext }));
    expect(JSON.stringify(write.root)).not.to.contain('x-redbox-group-path');
    expect(JSON.stringify(write.root)).not.to.contain('x-redbox-short-label');
  });

  it('accepts undefined runtime defaults while traversing edit-mode containers', async function () {
    const tab = {
      name: 'mainTab',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'details',
              component: {
                class: 'TabContentComponent',
                config: {
                  componentDefinitions: [
                    {
                      ...field('view_only_note', 'SimpleInputComponent'),
                      constraints: { allowModes: ['view'] },
                      debugValue: undefined,
                    },
                    { ...field('edit_note', 'SimpleInputComponent'), debugValue: undefined },
                  ],
                  runtimeDefault: undefined,
                },
              },
            },
          ],
        },
      },
    } as FormComponentDefinitionFrame;

    const contract = expectCompiled(await compiler().compile({ form: form([tab]), context: publicContext }));

    expect(contract.root.properties).to.have.all.keys('edit_note');
    expect(contract.root.properties).not.to.have.property('view_only_note');
  });

  it('expands reusable definitions with stable identity and rejects missing definitions and cycles', async function () {
    const reusableField = {
      ...field('placeholder', 'ReusableComponent'),
      overrides: { reusableFormName: 'details-v1' },
    } as FormComponentDefinitionFrame;
    const reusableFormDefinitions: ReusableFormDefinitions = {
      'details-v1': [
        {
          name: 'expanded',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
      ],
    };
    const contract = expectCompiled(
      await compiler().compile({
        form: form([reusableField]),
        reusableFormDefinitions,
        context: publicContext,
      })
    );
    expect(contract.root.properties.expanded.kind).to.equal('scalar');
    const definitionKey = contract.root.properties.expanded.definitionKey;
    expect(definitionKey).to.equal('reusable:"details-v1":property:"expanded"');
    expect(contract.definitions).to.have.all.keys(definitionKey!);
    expect(contract.definitions[definitionKey!]).to.include({ kind: 'scalar', definitionKey });

    const rendered = renderRecordJsonSchema(contract);
    expect(rendered.properties?.expanded).to.deep.equal({
      $ref: `#/$defs/${encodeURIComponent(definitionKey!)}`,
    });
    expect(rendered.$defs).to.have.all.keys(definitionKey!);
    expect(rendered.$defs?.[definitionKey!]).to.deep.include({ type: ['string', 'null'] });

    expectFailure(
      await compiler().compile({ form: form([reusableField]), context: publicContext }),
      RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT
    );

    const cyclicDefinitions: ReusableFormDefinitions = {
      a: [
        {
          name: 'a',
          overrides: { reusableFormName: 'b' },
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      b: [
        {
          name: 'b',
          overrides: { reusableFormName: 'a' },
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
    };
    expectFailure(
      await compiler().compile({
        form: form([{ ...reusableField, overrides: { reusableFormName: 'a' } }]),
        reusableFormDefinitions: cyclicDefinitions,
        context: publicContext,
      }),
      RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT
    );
  });

  it('preserves distinct usage paths and replaceName overrides when expanding reusable groups', async function () {
    const reusableFormDefinitions: ReusableFormDefinitions = {
      'standard-contributor-fields': [
        {
          name: 'name',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
        {
          name: 'email',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
      ],
      'standard-contributor-fields-group': [
        {
          name: 'standard_contributor_fields_group',
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'standard_contributor_fields_reusable',
                  overrides: { reusableFormName: 'standard-contributor-fields' },
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
          model: { class: 'GroupModel', config: {} },
        },
      ],
    };
    const reusableGroupUsage = (usageName: string): ReusableFormComponentDefinitionFrame => ({
      name: usageName,
      overrides: { reusableFormName: 'standard-contributor-fields-group' },
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'standard_contributor_fields_group',
              overrides: { replaceName: usageName },
              component: { class: 'GroupComponent', config: { componentDefinitions: [] } },
              model: { class: 'GroupModel', config: {} },
            },
          ],
        },
      },
    });
    const repeatableUsage = field('contributors', 'RepeatableComponent', {
      elementTemplate: {
        ...reusableGroupUsage(''),
        name: '',
      },
    });

    const contract = expectCompiled(
      await compiler().compile({
        form: form([
          reusableGroupUsage('contributor_ci'),
          reusableGroupUsage('contributor_data_creator'),
          repeatableUsage,
        ]),
        reusableFormDefinitions,
        context: publicContext,
      })
    );

    expect(contract.root.properties).to.have.all.keys('contributor_ci', 'contributor_data_creator', 'contributors');
    expect(contract.root.properties).not.to.have.property('standard_contributor_fields_group');
    expect(contract.fieldOwners).to.include.all.keys(
      '/contributor_ci/name',
      '/contributor_ci/email',
      '/contributor_data_creator/name',
      '/contributor_data_creator/email',
      '/contributors/name',
      '/contributors/email'
    );
    expect(contract.root.properties.contributors.kind).to.equal('array');
    if (contract.root.properties.contributors.kind === 'array') {
      expect(contract.root.properties.contributors.items.kind).to.equal('object');
      if (contract.root.properties.contributors.items.kind === 'object') {
        expect(contract.root.properties.contributors.items.properties).to.have.all.keys('email', 'name');
      }
    }
  });

  it('redacts validator implementation/configuration and preserves fields with runtime expressions', async function () {
    const expressionField = {
      ...field(
        'conditional',
        'SimpleInputComponent',
        {},
        {
          validators: [
            { class: 'required', groups: { include: ['submit'] } },
            { class: 'secret-validator', config: { token: 'never-expose-this' } },
          ],
        }
      ),
      expressions: [
        {
          name: 'hidden',
          config: { template: '$contains(secret)', target: 'field.visible' },
        },
      ],
    } as FormComponentDefinitionFrame;
    const contract = expectCompiled(
      await compiler().compile({
        form: form([expressionField], {
          validationOperations: {
            submit: { label: 'Submit', enabledValidationGroups: ['submit'], roles: ['Researcher'] },
          },
        }),
        context: publicContext,
      })
    );

    expect(contract.root.properties.conditional.kind).to.equal('scalar');
    expect(contract.completeness).to.equal('partial');
    expect(contract.validatorSummaries.map(summary => summary.code)).to.deep.equal(['form.custom', 'form.required']);
    expect(contract.validatorSummaries.find(summary => summary.code === 'form.required')?.operations).to.deep.equal([
      'submit',
    ]);
    const serialized = JSON.stringify(contract.validatorSummaries);
    expect(serialized).not.to.include('secret-validator');
    expect(serialized).not.to.include('never-expose-this');
    expect(serialized).not.to.include('$contains');
  });

  it('keeps unknown custom components permissive but fails uncovered core component coverage', async function () {
    const custom = expectCompiled(
      await compiler().compile({
        form: form([field('hook_value', 'UnregisteredHookComponent')]),
        context: publicContext,
      })
    );
    expect(custom.root.properties.hook_value).to.include({ kind: 'any', nullable: true });
    expect(custom.completeness).to.equal('partial');

    const uncovered = await compiler(generousLimits, [], 'SimpleInputComponent').compile({
      form: form([field('core_value', 'SimpleInputComponent')]),
      context: publicContext,
    });
    expectFailure(uncovered, RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT);
    if (uncovered.kind === 'failed') {
      expect(uncovered.diagnostics[0]?.code).to.equal('record-contract.uncovered-core-component');
    }
  });

  it('returns typed failures for malformed, throwing, and oversized contributor output', async function () {
    const invalidNode: ContractNode = { kind: 'scalar', nullable: false, scalarType: 'string' };
    Object.defineProperty(invalidNode, 'nullable', { value: 'yes' });
    const malformed = hookContributor('MalformedComponent', () => ({
      kind: 'node',
      node: invalidNode,
    }));
    const throwing = hookContributor('ThrowingComponent', () => {
      throw new Error('private contributor failure');
    });
    const oversized = hookContributor('OversizedComponent', () => ({
      kind: 'node',
      node: {
        kind: 'any',
        nullable: false,
        annotations: { description: 'x'.repeat(1_000) },
      },
    }));

    for (const [componentType, contributor] of [
      ['MalformedComponent', malformed],
      ['ThrowingComponent', throwing],
    ] as const) {
      const result = await compiler(generousLimits, [contributor]).compile({
        form: form([field('value', componentType)]),
        context: publicContext,
      });
      expectFailure(result, RECORD_SCHEMA_PROBLEM_CODES.CONTRIBUTOR_FAILED);
      if (result.kind === 'failed') {
        expect(JSON.stringify(result.diagnostics)).not.to.include('private contributor failure');
      }
    }

    const result = await compiler({ ...generousLimits, maxDocumentBytes: 200 }, [oversized]).compile({
      form: form([field('value', 'OversizedComponent')]),
      context: publicContext,
    });
    expectFailure(result, RECORD_SCHEMA_PROBLEM_CODES.LIMIT_DOCUMENT_BYTES);
  });

  it('enforces depth, property, diagnostic, and timeout limits at the boundary without truncation', async function () {
    const nested = field('group', 'GroupComponent', {
      componentDefinitions: [field('child', 'SimpleInputComponent')],
    });
    expectCompiled(
      await compiler({ ...generousLimits, maxDepth: 3 }).compile({
        form: form([nested]),
        context: publicContext,
      })
    );
    expectFailure(
      await compiler({ ...generousLimits, maxDepth: 2 }).compile({ form: form([nested]), context: publicContext }),
      RECORD_SCHEMA_PROBLEM_CODES.LIMIT_DEPTH
    );

    const twoFields = form([field('one', 'SimpleInputComponent'), field('two', 'SimpleInputComponent')]);
    expectCompiled(
      await compiler({ ...generousLimits, maxProperties: 2 }).compile({
        form: twoFields,
        context: publicContext,
      })
    );
    expectFailure(
      await compiler({ ...generousLimits, maxProperties: 1 }).compile({ form: twoFields, context: publicContext }),
      RECORD_SCHEMA_PROBLEM_CODES.LIMIT_PROPERTIES
    );

    const customFields = form([field('one', 'CustomOneComponent'), field('two', 'CustomTwoComponent')]);
    expectCompiled(
      await compiler({ ...generousLimits, maxDiagnostics: 2 }).compile({
        form: customFields,
        context: publicContext,
      })
    );
    expectFailure(
      await compiler({ ...generousLimits, maxDiagnostics: 1 }).compile({
        form: customFields,
        context: publicContext,
      }),
      RECORD_SCHEMA_PROBLEM_CODES.LIMIT_DIAGNOSTICS
    );

    const slow = hookContributor('SlowComponent', async context => {
      await new Promise(resolve => setTimeout(resolve, 30));
      await context.compileChildren([field('late', 'SimpleInputComponent')], context.pointer);
      return { kind: 'node', node: { kind: 'scalar', nullable: false, scalarType: 'string' } };
    });
    expectCompiled(
      // Leave scheduling headroom for the successful path on loaded CI workers.
      await compiler({ ...generousLimits, contributorTimeoutMs: 1000 }, [slow]).compile({
        form: form([field('slow', 'SlowComponent')]),
        context: publicContext,
      })
    );
    const timedOut = await compiler({ ...generousLimits, contributorTimeoutMs: 5 }, [slow]).compile({
      form: form([field('slow', 'SlowComponent')]),
      context: publicContext,
    });
    expectFailure(timedOut, RECORD_SCHEMA_PROBLEM_CODES.LIMIT_CONTRIBUTOR_TIMEOUT);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(timedOut.kind).to.equal('failed');
  });

  it('charges synchronous contributor execution against the elapsed timeout budget', async function () {
    const blocking = hookContributor('BlockingComponent', () => {
      const stopAt = performance.now() + 15;
      let iterations = 0;
      while (performance.now() < stopAt) {
        iterations += 1;
      }
      return {
        kind: 'node',
        node: { kind: 'scalar', nullable: false, scalarType: iterations > 0 ? 'string' : 'boolean' },
      };
    });

    const result = await compiler({ ...generousLimits, contributorTimeoutMs: 2 }, [blocking]).compile({
      form: form([field('blocking', 'BlockingComponent')]),
      context: publicContext,
    });

    expectFailure(result, RECORD_SCHEMA_PROBLEM_CODES.LIMIT_CONTRIBUTOR_TIMEOUT);
  });

  it('bounds nested contributor nodes by full IR depth and property counts', async function () {
    const deeplyNested = hookContributor('DeepOutputComponent', () => ({
      kind: 'node',
      node: {
        kind: 'object',
        nullable: false,
        unknownProperties: 'allow',
        properties: {
          nested: {
            kind: 'object',
            nullable: false,
            unknownProperties: 'allow',
            properties: {
              leaf: { kind: 'scalar', nullable: false, scalarType: 'string' },
            },
          },
        },
      },
    }));
    expectCompiled(
      await compiler({ ...generousLimits, maxDepth: 3 }, [deeplyNested]).compile({
        form: form([field('deep', 'DeepOutputComponent')]),
        context: publicContext,
      })
    );
    expectFailure(
      await compiler({ ...generousLimits, maxDepth: 2 }, [deeplyNested]).compile({
        form: form([field('deep', 'DeepOutputComponent')]),
        context: publicContext,
      }),
      RECORD_SCHEMA_PROBLEM_CODES.LIMIT_DEPTH
    );

    const wide = hookContributor('WideOutputComponent', () => ({
      kind: 'node',
      node: {
        kind: 'object',
        nullable: false,
        unknownProperties: 'allow',
        properties: {
          first: { kind: 'scalar', nullable: false, scalarType: 'string' },
          second: { kind: 'scalar', nullable: false, scalarType: 'string' },
        },
      },
    }));
    expectCompiled(
      await compiler({ ...generousLimits, maxProperties: 3 }, [wide]).compile({
        form: form([field('wide', 'WideOutputComponent')]),
        context: publicContext,
      })
    );
    expectFailure(
      await compiler({ ...generousLimits, maxProperties: 2 }, [wide]).compile({
        form: form([field('wide', 'WideOutputComponent')]),
        context: publicContext,
      }),
      RECORD_SCHEMA_PROBLEM_CODES.LIMIT_PROPERTIES
    );
  });
});
