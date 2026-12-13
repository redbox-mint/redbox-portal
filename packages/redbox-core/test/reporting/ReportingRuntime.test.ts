import { installActorRepositoryMock } from '../helpers/identityMock';
import { expect } from 'chai';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import type { FormConfigFrame, SimpleInputFormComponentDefinitionFrame } from '@researchdatabox/sails-ng-common';
import {
  runtimeReportingRegistry,
  projectReportingMetadata,
  resolveReportingPrincipal,
} from '../../src/reporting/runtime';
import { reusableFormDefinitions } from '../../src/config/reusableFormDefinitions.config';
import { createCoreRecordContractContributors } from '../../src/record-contract';
import { variantKey, viewPath } from '../../src/reporting/field-path';
import { computeStaticViewVisibility } from '../../src/reporting/visibility';
import { Services as ReportingServices } from '../../src/services/ReportingService';
import { Services as FormServices } from '../../src/services/FormsService';
import { Services as ProjectionServices } from '../../src/services/FormRecordConsistencyService';
import { ClientFormConfigVisitor } from '../../src/visitor/client.visitor';
import { configuration, recordTypes, principal, storedRecord, installReportingTestSails } from './fixtures';

const text = (name: string): SimpleInputFormComponentDefinitionFrame => ({
  name,
  component: { class: 'SimpleInputComponent' },
  model: { class: 'SimpleInputModel', config: { defaultValue: '' } },
});
const outline: FormConfigFrame = {
  name: 'rdmp-view',
  type: 'rdmp',
  componentDefinitions: [
    text('faculty'),
    { ...text('sensitiveData'), constraints: { authorization: { allowRoles: ['Admin'] } } },
    { ...text('amount'), constraints: { allowModes: ['edit'] } },
  ],
};
async function expectFailure(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error('Expected reporting failure');
  } catch (error) {
    expect(error).to.have.property('code', code);
  }
}

describe('Reporting runtime form and identity boundaries', () => {
  const names = [
    'FormsService',
    'FormRecordConsistencyService',
    'User',
    'UsersService',
    'BrandingService',
    'RecordTypesService',
    'WorkflowStepsService',
  ];
  let originals: Map<string, unknown>;
  let restoreSails: () => void;
  beforeEach(() => {
    originals = new Map(names.map(name => [name, Reflect.get(globalThis, name)]));
    restoreSails = installReportingTestSails();
    sails.config = {
      ...sails.config,
      auth: { ...sails.config.auth, defaultPortal: 'default' },
      reporting: configuration,
      recordtype: recordTypes,
      reusableFormDefinitions,
      recordContractContributorState: {
        registrations: createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' })),
        registrationIssues: [],
        componentTypes: [],
      },
      validators: { definitions: [] },
    };
    const forms = new FormServices.Forms();
    sinon.stub(forms, 'getFormByName').callsFake(() =>
      of({
        name: 'rdmp-view',
        branding: principal.brand.id,
        configuration: structuredClone(outline),
      } as import('../../src/waterline-models').FormAttributes)
    );
    Reflect.set(globalThis, 'FormsService', forms);
    Reflect.set(globalThis, 'FormRecordConsistencyService', new ProjectionServices.FormRecordConsistency());
  });
  afterEach(() => {
    sinon.restore();
    restoreSails();
    for (const [name, value] of originals) {
      if (value === undefined) Reflect.deleteProperty(globalThis, name);
      else Reflect.set(globalThis, name, value);
    }
  });
  it('derives metadata access from real effective view-form constraints', async () => {
    const fields = await runtimeReportingRegistry(principal, 'rdmp');
    expect([...fields.fields.keys()]).to.deep.equal(['created', 'faculty', 'workflowStage']);
    const metadata = await projectReportingMetadata(principal, storedRecord());
    expect(metadata).to.deep.equal({ faculty: 'A' });
  });
  const questionTree: FormConfigFrame['componentDefinitions'][number] = {
    name: 'branch',
    component: {
      class: 'QuestionTreeComponent',
      config: {
        availableOutcomes: [{ value: 'ok', label: 'OK' }],
        componentDefinitions: [],
        questions: [
          {
            id: 'first',
            label: 'Sensitive?',
            answersMin: 1,
            answersMax: 1,
            answers: [
              { value: 'yes', label: 'Yes', outcome: 'ok' },
              { value: 'no', label: 'No', outcome: 'ok' },
            ],
            rules: { op: 'true' },
          },
          {
            id: 'followup',
            label: 'Consent?',
            answersMin: 1,
            answersMax: 1,
            answers: [
              { value: 'yes', label: 'Yes', outcome: 'ok' },
              { value: 'no', label: 'No', outcome: 'ok' },
            ],
            rules: { op: 'in', q: 'first', a: ['yes'] },
          },
        ],
      },
    },
    model: { class: 'QuestionTreeModel', config: {} },
  };
  function useForms(forms: Record<string, FormConfigFrame>) {
    sinon.restore();
    return sinon
      .stub(FormsService, 'getFormByName')
      .callsFake((name, _edit, branding) =>
        of(forms[name] ? { id: name, name, branding: branding!, configuration: structuredClone(forms[name]) } : null)
      );
  }
  function useCatalogue(
    overrides: import('../../src/reporting/types').RecordTypeReportingConfig['overrides'] = {}
  ): void {
    sails.config.recordtype = {
      rdmp: {
        ...recordTypes.rdmp,
        reporting: {
          source: 'catalogue',
          exposure: 'all-safe',
          enabled: true,
          allowedRoles: ['Reporter'],
          includeConditionalReadFields: true,
          overrides,
        },
      },
    };
    Reflect.set(globalThis, 'RecordTypesService', {
      get: (brand: { id: string }, name: string) => of({ id: 'type-id', name, branding: brand.id }),
    });
    Reflect.set(globalThis, 'WorkflowStepsService', {
      getAllForRecordTypeIncludingHidden: () =>
        of([{ name: 'draft', config: { form: 'rdmp-view', workflow: { stage: 'draft' } } }]),
    });
  }

  it('allows catalogue full-text search only when the core and visibility opt-in are configured', async () => {
    useCatalogue();
    const search = sinon.stub().resolves(['record-1']);
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => {
        throw new Error('Unexpected storage query');
      },
      records: { getMeta: async () => storedRecord(), hasViewAccess: () => true },
      project: projectReportingMetadata,
      search,
    });
    const query = { operation: 'search' as const, recordType: 'rdmp', text: 'research' };
    const config = sails.config.recordtype.rdmp.reporting!;
    await expectFailure(service.execute(principal, query), 'FORBIDDEN');
    config.searchFullTextVisibleToAllReportingRoles = true;
    await expectFailure(service.execute(principal, query), 'FORBIDDEN');
    config.searchCore = 'catalogue_core';
    config.searchFullTextVisibleToAllReportingRoles = false;
    await expectFailure(service.execute(principal, query), 'FORBIDDEN');
    expect(search.callCount).to.equal(0);

    config.searchFullTextVisibleToAllReportingRoles = true;
    expect(await service.execute(principal, query)).to.have.nested.property('items[0].fields.faculty', 'A');
    expect(search.firstCall.args.slice(1, 4)).to.deep.equal(['catalogue_core', 'rdmp', 'research']);
    for (const patch of [{ fields: [] }, { forms: [] }]) {
      sails.config.recordtype.rdmp.reporting = { ...config, ...patch };
      await expectFailure(service.execute(principal, query), 'FORBIDDEN');
    }
    expect(search.callCount).to.equal(1);
  });

  it('keeps coverage and schema revisions stable when workflow steps arrive in reverse order', async () => {
    useForms({ 'rdmp-view': outline, 'archived-form': { ...outline, name: 'archived-form' } });
    useCatalogue();
    const steps = [
      { name: 'archived', config: { form: 'archived-form', workflow: { stage: 'published' } } },
      { name: 'draft', config: { form: 'rdmp-view' } },
    ];
    Reflect.set(globalThis, 'WorkflowStepsService', { getAllForRecordTypeIncludingHidden: () => of(steps) });
    const first = await runtimeReportingRegistry(principal, 'rdmp');
    steps.reverse();
    const next = await runtimeReportingRegistry(principal, 'rdmp');
    const variants = [
      { workflowStage: 'draft', form: 'rdmp-view' },
      { workflowStage: 'published', form: 'archived-form' },
    ];
    expect(first.variants).to.deep.equal(variants);
    expect(next.variants).to.deep.equal(variants);
    expect(first.forms).to.deep.equal(['rdmp-view', 'archived-form']);
    expect(next.forms).to.deep.equal(first.forms);
    expect(next.schemaRevision).to.equal(first.schemaRevision);
  });

  it('narrows workflow stages before requiring forms and rejects unconfigured stages', async () => {
    const getForm = useForms({ 'rdmp-view': outline });
    useCatalogue();
    Reflect.set(globalThis, 'WorkflowStepsService', {
      getAllForRecordTypeIncludingHidden: () =>
        of([
          { name: 'obsolete', hidden: true, config: {} },
          { name: 'legacy', hidden: true, config: { form: 'missing-form' } },
          { name: 'initial', config: { form: 'rdmp-view', workflow: { stage: 'draft' } } },
        ]),
    });
    const config = sails.config.recordtype.rdmp.reporting!;
    config.workflowStages = ['draft'];
    const narrowed = await runtimeReportingRegistry(principal, 'rdmp');
    expect(narrowed.variants).to.deep.equal([{ workflowStage: 'draft', form: 'rdmp-view' }]);
    expect(getForm.getCalls().map(call => call.args[0])).to.deep.equal(['rdmp-view']);
    config.workflowStages = ['obsolete'];
    await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'UNAVAILABLE');
    config.workflowStages = ['unknown'];
    await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'FORBIDDEN');
  });

  it('uses the default portal when authentication configuration is absent', async () => {
    useCatalogue();
    const configured = await runtimeReportingRegistry(principal, 'rdmp');
    Reflect.deleteProperty(sails.config, 'auth');
    const fallback = await runtimeReportingRegistry(principal, 'rdmp');
    expect(fallback.schemaRevision).to.equal(configured.schemaRevision);
    expect(fallback.fields.has('faculty')).to.equal(true);
  });

  it('keeps unconditional fields in forms with a question tree and strips inactive per-record answers', async () => {
    const form = { ...outline, componentDefinitions: [...outline.componentDefinitions, questionTree] };
    useForms({ 'rdmp-view': form });
    const explicit = await runtimeReportingRegistry(principal, 'rdmp');
    expect([...explicit.fields.keys()]).to.deep.equal(['created', 'faculty', 'workflowStage']);
    useCatalogue({ 'metadata:/faculty': { type: 'category', operations: ['filter', 'group', 'read'] } });
    const catalogue = await runtimeReportingRegistry(principal, 'rdmp');
    const fieldByCatalogueId = (
      registry: Awaited<ReturnType<typeof runtimeReportingRegistry>>,
      catalogueId: string
    ) => [...registry.fields.values()].find(field => field.catalogueId === catalogueId);
    expect(catalogue.fields.get('faculty')?.operations).to.include('group');
    const firstField = fieldByCatalogueId(catalogue, 'metadata:/branch/first');
    const followupField = fieldByCatalogueId(catalogue, 'metadata:/branch/followup');
    expect(firstField?.id).to.match(/^branch__first_[a-f0-9]{8}$/);
    expect(followupField?.id).to.match(/^branch__followup_[a-f0-9]{8}$/);
    expect(firstField?.operations).to.include('group');
    expect(followupField?.operations).to.deep.equal(['read']);
    let record = storedRecord('rdmp-record', { metadata: { branch: { first: 'yes', followup: 'yes' }, faculty: 'A' } });
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => ({
        executeReporting: async () => ({
          total: 1,
          returned: 1,
          truncated: false,
          offset: 0,
          items: ['rdmp-record'],
        }),
      }),
      records: { getMeta: async () => record, hasViewAccess: () => true },
      project: projectReportingMetadata,
      search: async () => [],
    });
    const query = { operation: 'get_record' as const, recordType: 'rdmp', oid: 'rdmp-record' };
    const discovered = await service.getReportingSchema(principal, { recordType: 'rdmp' });
    expect(discovered.workflowStageCoverage).to.deep.equal(['draft']);
    expect(discovered.schemaRevision).to.equal(catalogue.schemaRevision);
    for (const field of discovered.fields) expect(field).not.to.have.any.keys('path', 'tokens', 'catalogueId');
    await expectFailure(
      service.execute(principal, { operation: 'group', recordType: 'rdmp', groupBy: [followupField!.id] }),
      'INVALID_QUERY'
    );
    expect(await service.execute(principal, query)).to.have.nested.property(`fields.${followupField!.id}`, 'yes');
    record = storedRecord('rdmp-record', { metadata: { branch: { first: 'no', followup: 'yes' }, faculty: 'A' } });
    expect(await service.execute(principal, query)).to.have.nested.property(`fields.${followupField!.id}`, null);
    expect(await service.execute(principal, { operation: 'records', recordType: 'rdmp' })).to.have.nested.property(
      `items[0].fields.${followupField!.id}`,
      null
    );
  });

  it('intersects default view fields across roles, denied ancestors and disjoint variants', async () => {
    const restricted = {
      ...text('faculty'),
      constraints: { authorization: { allowRoles: ['Admin'] } },
    };
    const group: FormConfigFrame['componentDefinitions'][number] = {
      name: 'group',
      component: { class: 'GroupComponent', config: { componentDefinitions: [text('child')] } },
      model: { class: 'GroupModel', config: {} },
      constraints: { authorization: { denyRoles: ['Reporter'] } },
    };
    const staticContent: FormConfigFrame['componentDefinitions'][number] = {
      name: 'faculty',
      component: { class: 'ContentComponent', config: { content: 'Static' } },
    };
    useForms({
      'rdmp-view': outline,
      restricted: { ...outline, componentDefinitions: [restricted, group, staticContent] },
    });
    sails.config.recordtype = {
      rdmp: {
        ...recordTypes.rdmp,
        reporting: {
          ...recordTypes.rdmp.reporting!,
          forms: ['rdmp-view', 'restricted'],
        },
      },
    };
    expect([...(await runtimeReportingRegistry(principal, 'rdmp')).fields.keys()]).to.deep.equal([
      'created',
      'workflowStage',
    ]);
    useCatalogue();
    Reflect.set(globalThis, 'WorkflowStepsService', {
      getAllForRecordTypeIncludingHidden: () =>
        of([
          { name: 'draft', config: { form: 'rdmp-view' } },
          { name: 'hidden', hidden: true, config: { form: 'restricted' } },
        ]),
    });
    const fields = (await runtimeReportingRegistry(principal, 'rdmp')).fields;
    expect(fields.has('faculty')).to.equal(false);
    expect([...fields.values()].some(field => field.catalogueId === 'metadata:/group/child')).to.equal(false);
    expect(fields.has('sensitiveData')).to.equal(false);
    expect(fields.has('amount')).to.equal(false);
    const reporting = sails.config.recordtype.rdmp.reporting!;
    reporting.workflowStages = ['draft'];
    const narrowed = await runtimeReportingRegistry(principal, 'rdmp');
    expect(narrowed.variants).to.deep.equal([{ workflowStage: 'draft', form: 'rdmp-view' }]);
    expect(narrowed.fields.has('faculty')).to.equal(true);
    reporting.workflowStages = ['unknown'];
    await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'FORBIDDEN');
  });

  it('keeps exact field names for projected records and ignores custom view container keys', async () => {
    const exact = 'dc:access-rights.v2[0]';
    const group: FormConfigFrame['componentDefinitions'][number] = {
      name: 'custom',
      component: { class: 'GroupComponent', config: { componentDefinitions: [text('omitted')] } },
      model: { class: 'GroupModel', config: {} },
      overrides: { formModeClasses: { view: { component: 'ContentComponent', template: 'custom-template' } } },
    };
    useForms({ 'rdmp-view': { ...outline, componentDefinitions: [text(exact), group] } });
    useCatalogue();
    const registry = await runtimeReportingRegistry(principal, 'rdmp');
    expect([...registry.fields.values()].some(item => item.catalogueId === 'metadata:/custom/omitted')).to.equal(false);
    const field = [...registry.fields.values()].find(item => item.tokens?.[1] === exact);
    expect(field?.tokens).to.deep.equal(['metadata', exact]);
    const record = storedRecord('exact', {
      metadata: { [exact]: 'literal', 'dc:access-rights': { v2: ['wrong'] }, custom: { omitted: 'private' } },
    });
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => {
        throw new Error('Unexpected storage query');
      },
      records: { getMeta: async () => record, hasViewAccess: () => true },
      project: projectReportingMetadata,
      search: async () => [],
    });
    const result = await service.getRecord(principal, { recordType: 'rdmp', oid: 'exact' });
    expect(result).to.have.nested.property(`fields.${field?.id}`, 'literal');
  });

  it('keeps declared nested values in authorized modeled fields', async () => {
    const contributor: FormConfigFrame['componentDefinitions'][number] = {
      name: 'contributor_ci',
      component: {
        class: 'TypeaheadInputComponent',
        config: {
          sourceType: 'static',
          valueMode: 'optionObject',
          optionObjectFields: { name: 'label' },
          staticOptions: [],
        },
      },
      model: { class: 'TypeaheadInputModel', config: {} },
    };
    useForms({ 'rdmp-view': { ...outline, componentDefinitions: [contributor] } });
    sails.config.recordtype = {
      rdmp: {
        ...recordTypes.rdmp,
        reporting: {
          ...recordTypes.rdmp.reporting!,
          fields: [
            {
              id: 'historical',
              path: 'metadata.contributor_ci.historical',
              label: 'Historical',
              type: 'boolean',
              operations: ['group', 'read'],
            },
          ],
        },
      },
    };
    const legacy = await runtimeReportingRegistry(principal, 'rdmp');
    expect(legacy.fields.get('historical')?.operations).to.deep.equal(['group', 'read']);

    useCatalogue();
    const catalogue = await runtimeReportingRegistry(principal, 'rdmp');
    const ciName = [...catalogue.fields.values()].find(field => field.catalogueId === 'metadata:/contributor_ci/name');
    expect(ciName?.id).to.match(/^contributor_ci__name_[a-f0-9]{8}$/);
    expect(ciName?.tokens).to.deep.equal(['metadata', 'contributor_ci', 'name']);
    const metadata = await projectReportingMetadata(
      principal,
      storedRecord('contributor', {
        metadata: { contributor_ci: { name: 'A' } },
      })
    );
    expect(metadata).to.deep.equal({ contributor_ci: { name: 'A' } });
  });

  it('fails closed on record retrieval and analytics for expressions, behaviours, runTemplate, and parent-container expressions', async () => {
    const asRecord = (result: unknown) => result as import('../../src/reporting/types').ReportingRecord;
    const createService = (record: ReturnType<typeof storedRecord>) =>
      new ReportingServices.Reporting({
        registry: runtimeReportingRegistry,
        provider: () => ({
          executeReporting: async () => ({
            total: 1,
            returned: 1,
            truncated: false,
            offset: 0,
            items: [record.redboxOid],
          }),
        }),
        records: { getMeta: async () => record, hasViewAccess: () => true },
        project: projectReportingMetadata,
        search: async () => [record.redboxOid],
      });

    // 1. False visibility expression on a leaf field.
    const expression: FormConfigFrame['componentDefinitions'][number] = {
      ...text('faculty'),
      expressions: [{ name: 'hide-sensitive-field', config: { template: 'false', target: 'field.visible' } }],
    };
    useForms({ 'rdmp-view': { ...outline, componentDefinitions: [expression, text('regular')] } });
    useCatalogue();
    sails.config.recordtype.rdmp.reporting!.searchCore = 'safe_core';
    sails.config.recordtype.rdmp.reporting!.searchFullTextVisibleToAllReportingRoles = true;
    const exprRecord = storedRecord('expr-1', { metadata: { faculty: 'Secret Faculty', regular: 'Visible' } });
    const exprService = createService(exprRecord);
    const exprRegistry = await runtimeReportingRegistry(principal, 'rdmp');
    expect(exprRegistry.fields.has('faculty')).to.equal(false);
    expect(exprRegistry.fields.get('regular')?.operations).to.deep.equal(['read']);
    const exprGet = asRecord(await exprService.getRecord(principal, { recordType: 'rdmp', oid: 'expr-1' }));
    expect(exprGet.fields).not.to.have.property('faculty');
    expect(exprGet.fields.regular).to.equal('Visible');
    const exprList = await exprService.execute(principal, { operation: 'records', recordType: 'rdmp' });
    expect(exprList).to.have.nested.property('items[0].fields.regular', 'Visible');
    expect((exprList as { items: Array<{ fields: Record<string, unknown> }> }).items[0].fields).not.to.have.property(
      'faculty'
    );
    const exprSearch = await exprService.execute(principal, { operation: 'search', recordType: 'rdmp', text: 'Visible' });
    expect((exprSearch as { items: Array<{ fields: Record<string, unknown> }> }).items[0].fields).not.to.have.property(
      'faculty'
    );
    expect(await projectReportingMetadata(principal, exprRecord)).to.deep.equal({ regular: 'Visible' });

    // Explicit mode also fails closed for expression-controlled fields even with includeConditionalReadFields: true.
    sails.config.recordtype = {
      rdmp: {
        ...recordTypes.rdmp,
        reporting: { ...recordTypes.rdmp.reporting!, includeConditionalReadFields: true },
      },
    };
    expect((await runtimeReportingRegistry(principal, 'rdmp')).fields.has('faculty')).to.equal(false);

    useCatalogue({ 'metadata:/faculty': { type: 'category', operations: ['group'] } });
    await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'FORBIDDEN');

    // 2. Behaviour setting field.visible to false (setUIProperties and setUIProperty).
    const actions: NonNullable<FormConfigFrame['behaviours']>[number]['actions'] = [
      {
        type: 'setUIProperties',
        config: { properties: [{ target: 'field.visible', fieldPath: 'faculty', value: false }] },
      },
      {
        type: 'setUIProperty',
        config: { target: 'field.visible', fieldPath: 'faculty', value: false },
      },
    ];
    for (const action of actions) {
      const behaviourForm: FormConfigFrame = {
        ...outline,
        behaviours: [{ name: 'hide', condition: 'true', actions: [action] }],
      };
      useForms({ 'rdmp-view': behaviourForm });
      useCatalogue();
      const behaviourRecord = storedRecord('beh-1', { metadata: { faculty: 'Hidden By Behaviour' } });
      const behaviourService = createService(behaviourRecord);
      expect((await runtimeReportingRegistry(principal, 'rdmp')).fields.has('faculty')).to.equal(false);
      expect(
        asRecord(await behaviourService.getRecord(principal, { recordType: 'rdmp', oid: 'beh-1' })).fields
      ).not.to.have.property('faculty');
      expect(await projectReportingMetadata(principal, behaviourRecord)).to.deep.equal({});
      useCatalogue({ 'metadata:/faculty': { type: 'category', operations: ['group'] } });
      await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'FORBIDDEN');
    }

    // 3. Visibility controlled by runTemplate with applyResults: true.
    const templateConfig = {
      template: '{"fieldPath": "/faculty", "target": "field.visible", "value": false}',
      applyResults: true,
    };
    const templateForm: FormConfigFrame = {
      ...outline,
      behaviours: [{ name: 'hide-template', condition: 'true', actions: [{ type: 'runTemplate', config: templateConfig }] }],
    };
    useForms({ 'rdmp-view': templateForm });
    useCatalogue();
    const templateRecord = storedRecord('tpl-1', { metadata: { faculty: 'Hidden By Template' } });
    const templateService = createService(templateRecord);
    expect((await runtimeReportingRegistry(principal, 'rdmp')).fields.has('faculty')).to.equal(false);
    expect(
      asRecord(await templateService.getRecord(principal, { recordType: 'rdmp', oid: 'tpl-1' })).fields
    ).not.to.have.property('faculty');
    expect(await projectReportingMetadata(principal, templateRecord)).to.deep.equal({});
    useCatalogue({ 'metadata:/faculty': { type: 'category', operations: ['group', 'read'] } });
    await expectFailure(runtimeReportingRegistry(principal, 'rdmp'), 'FORBIDDEN');
    templateConfig.applyResults = false;
    expect((await runtimeReportingRegistry(principal, 'rdmp')).fields.get('faculty')?.operations).to.deep.equal([
      'group',
      'read',
    ]);
    expect(
      asRecord(await templateService.getRecord(principal, { recordType: 'rdmp', oid: 'tpl-1' })).fields.faculty
    ).to.equal('Hidden By Template');

    // 4. Conditional visibility inherited from a parent container (modeled group and transparent tab container).
    const hiddenGroup: FormConfigFrame['componentDefinitions'][number] = {
      name: 'restrictedGroup',
      component: { class: 'GroupComponent', config: { componentDefinitions: [text('nestedSecret')] } },
      model: { class: 'GroupModel', config: {} },
      expressions: [{ name: 'hide-group', config: { template: 'false', target: 'component.visible' } }],
    };
    const hiddenTabs: FormConfigFrame['componentDefinitions'][number] = {
      name: 'restrictedTabs',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'page',
              component: { class: 'TabContentComponent', config: { componentDefinitions: [text('tabSecret')] } },
            },
          ],
        },
      },
      expressions: [{ name: 'hide-tabs', config: { template: 'false', target: 'component.visible' } }],
    };
    useForms({
      'rdmp-view': { ...outline, componentDefinitions: [text('regular'), hiddenGroup, hiddenTabs] },
    });
    useCatalogue();
    const parentRecord = storedRecord('parent-1', {
      metadata: { regular: 'Visible', restrictedGroup: { nestedSecret: 'Top Secret' }, tabSecret: 'Hidden Tab' },
    });
    const parentService = createService(parentRecord);
    const parentRegistry = await runtimeReportingRegistry(principal, 'rdmp');
    expect(parentRegistry.fields.has('regular')).to.equal(true);
    expect(
      [...parentRegistry.fields.values()].some(field => field.catalogueId === 'metadata:/restrictedGroup/nestedSecret')
    ).to.equal(false);
    expect(parentRegistry.fields.has('tabSecret')).to.equal(false);
    const parentGet = asRecord(await parentService.getRecord(principal, { recordType: 'rdmp', oid: 'parent-1' }));
    expect(parentGet.fields.regular).to.equal('Visible');
    expect(parentGet.fields).not.to.have.property('tabSecret');
    expect(Object.values(parentGet.fields)).not.to.include('Top Secret');
    expect(await projectReportingMetadata(principal, parentRecord)).to.deep.equal({ regular: 'Visible' });
  });

  it('preserves explicit-mode createdOn semantics without falling back to dateCreated', async () => {
    const asRecord = (result: unknown) => result as import('../../src/reporting/types').ReportingRecord;
    const withoutCreatedOn = storedRecord('no-created', { dateCreated: '2026-05-01T00:00:00Z' });
    delete (withoutCreatedOn.metaMetadata as { createdOn?: string }).createdOn;
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => {
        throw new Error('Unexpected storage query');
      },
      records: { getMeta: async () => withoutCreatedOn, hasViewAccess: () => true },
      project: projectReportingMetadata,
      search: async () => [],
    });
    const explicitResult = asRecord(await service.getRecord(principal, { recordType: 'rdmp', oid: 'no-created' }));
    expect(explicitResult.fields.created).to.equal(null);

    useCatalogue();
    const catalogueResult = asRecord(await service.getRecord(principal, { recordType: 'rdmp', oid: 'no-created' }));
    expect(catalogueResult.fields.created).to.equal('2026-05-01T00:00:00Z');
  });

  it('prunes hidden non-question controls without pruning generated conditional questions', async () => {
    const form: FormConfigFrame = {
      ...outline,
      componentDefinitions: [
        { ...questionTree, constraints: { allowModes: ['view'] } },
        { ...text('visibleControl'), constraints: { allowModes: ['view'] } },
        {
          ...text('hiddenComponent'),
          constraints: { allowModes: ['view'] },
          component: { class: 'SimpleInputComponent', config: { visible: false } },
        },
        {
          ...text('hiddenLayout'),
          constraints: { allowModes: ['view'] },
          layout: { class: 'DefaultLayout', config: { visible: false } },
        },
      ],
    };
    const start = ClientFormConfigVisitor.prototype.start;
    sinon.stub(ClientFormConfigVisitor.prototype, 'start').callsFake(async function (
      this: ClientFormConfigVisitor,
      options
    ) {
      const client = await start.call(this, options);
      const [tree, ...children] = client.componentDefinitions;
      if (tree.component.class !== 'QuestionTreeComponent' || !tree.component.config?.componentDefinitions)
        throw new Error('Expected a retained question tree');
      // Represent additional controls supplied alongside the generated questions by a view hook.
      tree.component.config.componentDefinitions.push(...children);
      client.componentDefinitions = [tree];
      return client;
    });
    const variant = { form: form.name, workflowStage: 'draft' };
    const result = await computeStaticViewVisibility(
      [{ variant, configuration: form }],
      ['Reporter'],
      reusableFormDefinitions
    );
    const paths = result.get(variantKey(variant));
    const path = (name: string) => viewPath(['metadata', 'branch', name]);
    expect(paths?.get(path('first'))).to.equal('unconditional');
    expect(paths?.get(path('followup'))).to.equal('record-conditional');
    expect(paths?.get(path('visibleControl'))).to.equal('unverified-conditional');
    expect(paths?.has(path('hiddenComponent'))).to.equal(false);
    expect(paths?.has(path('hiddenLayout'))).to.equal(false);
  });

  it('omits container children for explicit component transforms without inline templates', async () => {
    const group = (name: string): FormConfigFrame['componentDefinitions'][number] => ({
      name,
      component: { class: 'GroupComponent', config: { componentDefinitions: [text('child')] } },
      model: { class: 'GroupModel', config: {} },
    });
    const tabs = (name: string): FormConfigFrame['componentDefinitions'][number] => ({
      name,
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'page',
              component: { class: 'TabContentComponent', config: { componentDefinitions: [text(`${name}Child`)] } },
            },
          ],
        },
      },
    });
    useForms({
      'rdmp-view': {
        ...outline,
        componentDefinitions: [
          group('defaultGroup'),
          { ...group('customGroup'), overrides: { formModeClasses: { view: { component: 'ContentComponent' } } } },
          tabs('defaultTab'),
          { ...tabs('customTab'), overrides: { formModeClasses: { view: { component: 'AccordionComponent' } } } },
        ],
      },
    });
    useCatalogue();
    const fields = (await runtimeReportingRegistry(principal, 'rdmp')).fields;
    expect([...fields.values()].some(field => field.catalogueId === 'metadata:/defaultGroup/child')).to.equal(true);
    expect(fields.has('defaultTabChild')).to.equal(true);
    expect([...fields.values()].some(field => field.catalogueId === 'metadata:/customGroup/child')).to.equal(false);
    expect(fields.has('customTabChild')).to.equal(false);
  });

  it('excludes SimpleInputComponent fields with type hidden from reporting schemas and record reads', async () => {
    const asRecord = (result: unknown) => result as import('../../src/reporting/types').ReportingRecord;
    const hiddenDefault: SimpleInputFormComponentDefinitionFrame = {
      name: 'hiddenDefault',
      component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
      model: { class: 'SimpleInputModel', config: { defaultValue: '' } },
    };
    const hiddenViewMode: SimpleInputFormComponentDefinitionFrame = {
      name: 'hiddenViewMode',
      constraints: { allowModes: ['view'] },
      component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
      model: { class: 'SimpleInputModel', config: { defaultValue: '' } },
    };
    const hiddenRepeatable: FormConfigFrame['componentDefinitions'][number] = {
      name: 'hiddenList',
      component: {
        class: 'RepeatableComponent',
        config: {
          elementTemplate: {
            name: '',
            component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
            model: { class: 'SimpleInputModel', config: { newEntryValue: '' } },
          },
        },
      },
      model: { class: 'RepeatableModel', config: {} },
    };
    useForms({
      'rdmp-view': {
        ...outline,
        componentDefinitions: [text('regular'), hiddenDefault, hiddenViewMode, hiddenRepeatable],
      },
    });
    useCatalogue();
    const registry = await runtimeReportingRegistry(principal, 'rdmp');
    expect(registry.fields.has('regular')).to.equal(true);
    expect(registry.fields.has('hiddenDefault')).to.equal(false);
    expect(registry.fields.has('hiddenViewMode')).to.equal(false);
    expect(registry.fields.has('hiddenList')).to.equal(false);

    const record = storedRecord('hidden-input', {
      metadata: {
        regular: 'Visible',
        hiddenDefault: 'Secret1',
        hiddenViewMode: 'Secret2',
        hiddenList: ['Secret3'],
      },
    });
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => {
        throw new Error('Unexpected storage query');
      },
      records: { getMeta: async () => record, hasViewAccess: () => true },
      project: projectReportingMetadata,
      search: async () => [],
    });
    const result = asRecord(await service.getRecord(principal, { recordType: 'rdmp', oid: 'hidden-input' }));
    expect(result.fields.regular).to.equal('Visible');
    expect(result.fields).not.to.have.property('hiddenDefault');
    expect(result.fields).not.to.have.property('hiddenViewMode');
    expect(result.fields).not.to.have.property('hiddenList');
    expect(await projectReportingMetadata(principal, record)).to.deep.equal({ regular: 'Visible' });
  });

  it('retains authored-visible hideWhenZeroRows scalar repeatables while excluding authored-hidden ones', async () => {
    const asRecord = (result: unknown) => result as import('../../src/reporting/types').ReportingRecord;
    const scalarRepeatable = (
      name: string,
      extraConfig: Record<string, unknown> = {},
      layoutVisible?: boolean
    ): FormConfigFrame['componentDefinitions'][number] => ({
      name,
      component: {
        class: 'RepeatableComponent',
        config: {
          hideWhenZeroRows: true,
          ...extraConfig,
          elementTemplate: {
            name: '',
            component: {
              class: 'DropdownInputComponent',
              config: {
                options: [
                  { value: 'ai', label: 'AI' },
                  { value: 'ml', label: 'ML' },
                ],
              },
            },
            model: { class: 'DropdownInputModel', config: { newEntryValue: '' } },
          },
        },
      },
      ...(layoutVisible !== undefined ? { layout: { class: 'DefaultLayout', config: { visible: layoutVisible } } } : {}),
      model: { class: 'RepeatableModel', config: { defaultValue: [] } },
    });
    useForms({
      'rdmp-view': {
        ...outline,
        componentDefinitions: [
          scalarRepeatable('tags'),
          scalarRepeatable('authoredHidden', { visible: false }),
          scalarRepeatable('layoutHidden', {}, false),
        ],
      },
    });
    useCatalogue();
    const registry = await runtimeReportingRegistry(principal, 'rdmp');
    expect(registry.fields.get('tags')).to.include({ type: 'category', array: true });
    expect(registry.fields.get('tags')?.operations).to.deep.equal(['filter', 'group', 'read']);
    expect(registry.fields.has('authoredHidden')).to.equal(false);
    expect(registry.fields.has('layoutHidden')).to.equal(false);

    let current = storedRecord('populated-list', {
      metadata: { tags: ['ai', 'ml'], authoredHidden: ['ai'], layoutHidden: ['ml'] },
    });
    const service = new ReportingServices.Reporting({
      registry: runtimeReportingRegistry,
      provider: () => {
        throw new Error('Unexpected storage query');
      },
      records: { getMeta: async () => current, hasViewAccess: () => true },
      project: projectReportingMetadata,
      search: async () => [],
    });
    const populated = asRecord(await service.getRecord(principal, { recordType: 'rdmp', oid: 'populated-list' }));
    expect(populated.fields.tags).to.deep.equal(['ai', 'ml']);
    expect(populated.fields).not.to.have.property('authoredHidden');
    expect(populated.fields).not.to.have.property('layoutHidden');
    expect(await projectReportingMetadata(principal, current)).to.deep.equal({ tags: ['ai', 'ml'] });

    current = storedRecord('empty-list', { metadata: { tags: [] } });
    const empty = asRecord(await service.getRecord(principal, { recordType: 'rdmp', oid: 'empty-list' }));
    expect(empty.fields.tags).to.equal(null);
  });

  it('fails closed when a configured form is missing instead of exposing raw metadata', async () => {
    sinon.restore();
    sinon.stub(FormsService, 'getFormByName').returns(of(null));
    const fields = await runtimeReportingRegistry(principal, 'rdmp');
    expect([...fields.fields.keys()]).to.deep.equal(['created', 'workflowStage']);
    try {
      await projectReportingMetadata(principal, storedRecord());
      throw new Error('Expected unavailable');
    } catch (error) {
      expect(error).to.have.property('code', 'UNAVAILABLE');
    }
  });
  it('loads the exact authenticated user ID, refreshes effective roles and blocks disabled identities', async () => {
    const findOne = sinon.stub().returns({ populate: sinon.stub().resolves(principal.user) });
    const effective = sinon.stub().returns(of(principal.user));
    installActorRepositoryMock();
    Reflect.set(globalThis, 'User', { findOne });
    Reflect.set(globalThis, 'UsersService', { getEffectiveUser: effective });
    Reflect.set(globalThis, 'BrandingService', { getBrand: sinon.stub().returns(principal.brand) });
    const resolved = await resolveReportingPrincipal('a', 'alice-id');
    expect(findOne.firstCall.args).to.deep.equal([{ id: 'alice-id' }]);
    expect(resolved.user).to.equal(principal.user);
    findOne.returns({ populate: sinon.stub().resolves({ ...principal.user, loginDisabled: true }) });
    try {
      await resolveReportingPrincipal('a', 'alice-id');
      throw new Error('Expected blocked');
    } catch (error) {
      expect(error).to.have.property('code', 'AUTHENTICATION_REQUIRED');
    }
    expect(effective.calledOnce).to.equal(true);
  });
});
