import { simulatorDiagnostic } from './form-config-preview-interaction';
import { componentCreation } from '@researchdatabox/sails-ng-common';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { FormConfigBehaviours } from './form-config-behaviours.component';
import { FormConfigBehaviourPipeline } from './form-config-behaviour-pipeline.component';
import { FormConfigRulesPanel } from './form-config-rules-panel.component';
import { Component, signal } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import {
  FormConfigApiService,
  type ComponentCatalogItem,
  type Finding,
  type FormCheck,
  type FormDetail,
  type ValidationTest,
} from './form-config-api.service';
import { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigChipPickerComponent } from './form-config-chip-picker.component';
import { type Definition, type Draft, outline } from './form-config-draft';
import { VocabTreeService } from '../../../form/src/app/service/vocab-tree.service';

const groupedField = {
  name: 'title',
  component: { class: 'SimpleInputComponent', config: { label: '@field-title' } },
  model: {
    class: 'SimpleInputModel',
    config: { validators: [{ class: 'required', groups: { include: ['submit'] } }, { class: 'maxLength' }] },
  },
};
function componentEntry(
  componentClass: string,
  displayName: string,
  extra: Partial<ComponentCatalogItem> = {}
): ComponentCatalogItem {
  return {
    componentClass,
    displayName,
    category: 'Test',
    description: 'Test component',
    allowedModels: [],
    allowedInSlots: ['root', 'componentDefinitions', 'elementTemplate'],
    defaultConfig: {},
    configKeys: ['label', 'tooltip'],
    palette: componentCreation[componentClass],
    ...extra,
  };
}

const componentCatalog = [
  componentEntry('SimpleInputComponent', 'Text input', {
    modelClass: 'SimpleInputModel',
    allowedModels: ['SimpleInputModel'],
    configKeys: ['label', 'placeholder', 'type', 'tooltip'],
  }),
  componentEntry('TextAreaComponent', 'Text area', {
    modelClass: 'TextAreaModel',
    allowedModels: ['TextAreaModel'],
    configKeys: ['label', 'placeholder', 'rows', 'tooltip'],
  }),
  componentEntry('GroupComponent', 'Field group', {
    category: 'Layout',
    modelClass: 'GroupModel',
    allowedModels: ['GroupModel'],
  }),
  componentEntry('RepeatableComponent', 'Repeatable fields', {
    category: 'Layout',
    modelClass: 'RepeatableModel',
    allowedModels: ['RepeatableModel'],
  }),
  componentEntry('SaveButtonComponent', 'Save button', { category: 'Actions' }),
  componentEntry('CancelButtonComponent', 'Cancel button', { category: 'Actions' }),
  componentEntry('ContentComponent', 'Content', { description: 'Display static content.' }),
  componentEntry('QuestionTreeComponent', 'Question tree', {
    defaultConfig: { componentDefinitions: [], questions: [] },
  }),
  componentEntry('TabContentComponent', 'Tab panel', { layoutClass: 'TabContentLayout', allowedInSlots: ['tabs'] }),
  componentEntry('AccordionPanelComponent', 'Accordion panel', {
    layoutClass: 'AccordionPanelLayout',
    allowedInSlots: ['panels'],
  }),
];

const sampleForm = {
  name: 'dataset',
  validationGroups: { submit: { description: 'Submit', initialMembership: 'none' } },
  validationOperations: { submit: { enabledValidationGroups: ['submit'] } },
  componentDefinitions: [
    { name: 'about', component: { class: 'GroupComponent', config: { componentDefinitions: [groupedField] } } },
    { name: 'description', component: { class: 'TextAreaComponent' } },
  ],
};

function detail(): FormDetail {
  return {
    name: sampleForm.name,
    recordTypes: ['dataset'],
    stages: [{ name: 'draft', label: 'Draft', recordType: 'dataset', starting: true, hidden: false }],
    source: 'registered',
    overridden: false,
    workflowStages: [{ name: 'review', label: 'Review', recordType: 'dataset' }],
    revision: 'revision',
    configuration: structuredClone(sampleForm),
    defaultConfiguration: structuredClone(sampleForm),
    findings: [],
    translations: { '@field-title': 'Project title' },
  };
}

const messages: Record<string, string> = {
  'form-preview-preview-as': 'Preview as',
  'form-preview-enter': 'Enter record preview',
  'form-preview-invalid-sample': 'Sample JSON is invalid.',
  'form-preview-validation-test': 'Server validation test',
  'form-preview-test-validation': 'Test validation',
  'form-preview-mode': 'Mode',
  'form-preview-edit': 'Edit',
  'form-preview-view': 'View',
  'form-preview-view-sample': 'View uses the current sample answers, including answers hidden in Edit.',
  'form-preview-title': 'Record form preview',
  'form-preview-ready': 'Preview up to date.',
  'form-preview-updating': 'Updating preview…',
  'form-preview-edit-selection': 'Edit field settings',
  'form-preview-selected': 'Selected field: {{field}}',
  'form-preview-field-unavailable': 'This field is hidden or unavailable for the current mode and role.',
  'form-preview-visibility-trigger': 'Change the controlling answer to check when this question appears.',
  'form-preview-load-error': 'The record form could not load.',
  'form-preview-retry': 'Retry preview',
  'form-preview-reset': 'Reset sample answers',
  'form-preview-yes-no-explanation': 'The form displays Yes and No choices.',

  '@field-title': 'Project title',
  '@dmpt:funding-body': 'Funding body',
  '@validator-error-required': 'This field requires a value.',
  '@validator-different': 'The {{controlCount}} fields must have different values.',
  '@validator-max': 'Value must be at most {{requiredLength}} characters long.',
  '@validator-max-items': 'Maximum item count is {{requiredLength}}.',
};
const i18n = {
  getCurrentLanguage: () => 'en',
  translationResources: () => ({ scope: '/default/rdmp', languages: ['en'], resource: () => messages }),
  t: (key: string, fallback: string, params?: { field?: string }) =>
    (messages[key] ?? fallback).replace('{{field}}', params?.field ?? ''),
};

function typeText(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function changeChoiceCode(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('FormConfigEditorComponent', () => {
  let fixture: ComponentFixture<FormConfigEditorComponent>;
  let component: FormConfigEditorComponent;
  let api: jasmine.SpyObj<FormConfigApiService>;

  const token = '9fbe96c2-c6ea-4121-8e49-de7837d1447b';
  const snapshot = { token, url: new URL('/admin/form-config/preview#draft=' + token, location.origin).href };

  const frame = () =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLIFrameElement>('.fc-record-preview-frame')!;
  const previewMessage = (
    type: string,
    details: Record<string, unknown> = {},
    suppliedToken = token,
    origin = location.origin
  ) =>
    component.receiveRecordPreviewMessage(
      new MessageEvent('message', {
        source: frame().contentWindow,
        origin,
        data: { channel: 'redbox-form-preview', token: suppliedToken, type, ...details },
      })
    );

  async function previewReady(data: Record<string, unknown> = component.sample ?? {}) {
    await fixture.whenStable();
    fixture.detectChanges();
    previewMessage('ready', { data });
    fixture.detectChanges();
  }

  beforeEach(async () => {
    api = jasmine.createSpyObj<FormConfigApiService>('FormConfigApiService', [
      'list',
      'get',
      'save',
      'reset',
      'validate',
      'prepareDraftPreview',
      'test',
    ]);
    api.prepareDraftPreview.and.resolveTo(snapshot);
    api.list.and.resolveTo({
      forms: [detail()],
      components: componentCatalog,
      roles: [{ name: 'Researcher' }, { name: 'Records reviewer' }],
      expressionOperations: ['fetchMetadata'],
      validators: [
        {
          class: 'required',
          label: 'Required value',
          defaultMessageKey: '@validator-error-required',
          synchronous: true,
          params: {
            required: { type: 'boolean', default: true },
            anyOfFields: { type: 'string[]', default: [], advanced: true },
          },
        },
        {
          class: 'requiredTrue',
          label: 'Must be checked',
          defaultMessageKey: '@validator-true',
          synchronous: true,
          params: {},
        },
        {
          class: 'url',
          label: 'Web address',
          defaultMessageKey: '@validator-url',
          synchronous: true,
          params: {
            schemes: {
              type: 'string[]',
              default: ['http', 'https'],
              label: 'Allowed address prefixes',
              advanced: true,
            },
          },
        },
        {
          class: 'maxLength',
          label: 'Maximum length',
          defaultMessageKey: '@validator-max',
          itemsDefaultMessageKey: '@validator-max-items',
          params: { maxLength: { type: 'integer', required: true, minimum: 0, label: 'Maximum length' } },
        },
        {
          class: 'aggregateMaxLength',
          label: 'Maximum combined length',
          defaultMessageKey: '@validator-combined',
          params: { valuePath: { type: 'string', advanced: true, label: 'Value within each item' } },
        },
        {
          class: 'pattern',
          label: 'Text pattern',
          defaultMessageKey: '@validator-pattern',
          params: { pattern: { type: 'pattern', required: true } },
        },
        {
          class: 'any-of',
          label: 'Any of these validators',
          defaultMessageKey: '@validator-any',
          params: { validators: { type: 'validator[]', required: true } },
        },
        {
          class: 'email',
          label: 'Email address',
          defaultMessageKey: '@validator-email',
          synchronous: true,
          params: { pattern: { type: 'pattern', advanced: true, label: 'Custom pattern' } },
        },
        {
          class: 'jsonata-expression',
          label: 'JSONata expression',
          defaultMessageKey: '@validator-jsonata',
          synchronous: false,
          params: { expression: { type: 'string', required: true, label: 'JSONata expression' } },
        },
        {
          class: 'date-test',
          label: 'Date test',
          defaultMessageKey: '@validator-date',
          params: { end: { type: 'date' } },
        },
        {
          class: 'different-values',
          label: 'Different values',
          defaultMessageKey: '@validator-different',
          params: { controlNames: { type: 'string[]', required: true } },
        },
      ],
      vocabularies: [
        { id: 'funders-1', name: 'Funding sources', slug: 'funders', count: 24 },
        { id: 'subjects-1', name: 'Subjects', slug: 'subjects', count: 1 },
      ],
      layouts: ['DefaultLayout', 'TabContentLayout', 'AccordionPanelLayout'],
      models: ['SimpleInputModel'],
      modelConfigKeys: {
        SimpleInputModel: ['validators', 'defaultValue'],
        TextAreaModel: ['validators', 'defaultValue'],
        DateInputModel: ['validators', 'defaultValue', 'dateOnly'],
      },
      reusableNames: [],
    });
    api.get.and.resolveTo(detail());
    api.validate.and.resolveTo({ findings: [], translations: {} });
    await TestBed.configureTestingModule({
      imports: [FormConfigEditorComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: FormConfigApiService, useValue: api },
        { provide: TranslationService, useValue: i18n },
        { provide: VocabTreeService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormConfigEditorComponent, { inferTagName: true });
    component = fixture.componentInstance;
    component.lintOpen = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    component.tab = 'validation';
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    component.tab = 'structure';
    component.select(component.allNodes[0]);
    fixture.detectChanges();
  });

  it('keeps the form selector aligned with successful loads, failed requests and cancelled switches', async () => {
    const forms = ['dataset', 'other', 'third'].map(name => ({
      ...detail(),
      name,
      configuration: { ...sampleForm, name },
    }));
    component.catalog!.forms = forms;
    fixture.detectChanges();
    const select = fixture.nativeElement.querySelector('#fc-form') as HTMLSelectElement;
    const change = async (target: number, expected: number) => {
      select.value = forms[target].name;
      fixture.ngZone!.run(() => select.dispatchEvent(new Event('change')));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(select.value).toBe(forms[expected].name);
      expect(component.draft?.name).toBe(select.value);
    };
    api.get.and.callFake(async name => forms.find(form => form.name === name)!);
    for (const target of [1, 2, 0]) await change(target, target);
    api.get.and.rejectWith(new Error('Load failed'));
    await change(1, 0);
    component.editSource(JSON.stringify({ ...sampleForm, componentDefinitions: [] }));
    spyOn(window, 'confirm').and.returnValue(false);
    await change(2, 0);
    expect(window.confirm).toHaveBeenCalled();
  });

  it('groups an Edit/View sibling pair in one outline row and keeps both authored entries addressable', () => {
    const config = structuredClone(detail().configuration) as Draft;
    config.componentDefinitions.push(
      { ...groupedField, name: 'shared_answer', constraints: { allowModes: ['edit'] } },
      { ...groupedField, name: 'shared_answer', constraints: { allowModes: ['view'] } }
    );
    component.editSource(JSON.stringify(config));
    const [edit, view] = component.allNodes.slice(-2);
    expect(component.visibleNodes.includes(edit)).toBeTrue();
    expect(component.visibleNodes.includes(view)).toBeFalse();
    expect(component.outlineRow(view)).toBe(edit);
    expect(component.inspectionVersions(edit).map(version => version.node)).toEqual([edit, view]);
    component.selectVisibilityCounterpart(view);
    expect(component.selected).toBe(view);
  });

  it('describes an Edit visibility rule separately from the View template’s saved-content condition', async () => {
    const config = structuredClone(detail().configuration) as Draft;
    const answer: Definition = {
      name: 'materialDetails',
      component: { class: 'SimpleInputComponent', config: { visible: false } },
      model: { class: 'SimpleInputModel' },
      layout: { class: 'DefaultLayout', config: { visible: false } },
    };
    config.componentDefinitions.push(
      {
        name: 'materialSources',
        component: { class: 'CheckboxInputComponent', config: { label: 'Material sources' } },
        model: { class: 'CheckboxInputModel' },
      },
      {
        ...answer,
        constraints: { allowModes: ['edit'] },
        expressions: [
          {
            name: 'show-material-details',
            config: {
              target: 'field.visible',
              conditionKind: 'jsonpointer',
              template: '"other" in formData.materialSources',
            },
          },
        ],
      },
      {
        ...answer,
        constraints: { allowModes: ['view'] },
        overrides: {
          formModeClasses: { view: { component: 'ContentComponent', template: '{{#if content}}{{content}}{{/if}}' } },
        },
      }
    );
    component.editSource(JSON.stringify(config));
    const [edit, view] = component.allNodes.slice(-2);
    component.presentations = {
      [edit.pointer]: { edit: { component: 'SimpleInputComponent' } },
      [view.pointer]: { view: { component: 'ContentComponent', template: true } },
    };
    const { inspect } = await import('./form-config-versions-inspection');
    const [editSummary, viewSummary] = inspect({ editor: component, node: edit }).sections.map(section =>
      section.rows?.find(row => row.label === 'Access')
    );
    expect(editSummary?.note).toBe('Shown only when Material sources includes Other.');
    expect(editSummary?.rules).toBe(edit);
    expect(viewSummary?.note).toBe('Shown only when this field has saved content.');
    expect(viewSummary?.rules).toBeUndefined();
    expect(component.staticHidden(view)).toBeTrue();
  });

  it('summarises authored shared overrides and keeps the inherited labels separate', async () => {
    const config = structuredClone(detail().configuration) as Draft;
    const pointer = '/componentDefinitions/' + config.componentDefinitions.length;
    config.componentDefinitions.push({
      name: 'contact',
      overrides: { reusableFormName: 'contributor' },
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'person',
              overrides: { replaceName: 'contact' },
              component: { class: 'GroupComponent' },
              layout: {
                class: 'DefaultLayout',
                config: { label: 'Contact person', helpText: 'Enter a work address.' },
              },
              model: {
                class: 'GroupModel',
                config: {
                  defaultValue: { email: 'example@example.net' },
                  validators: [{ class: 'required', groups: { exclude: ['all'] } }],
                },
              },
            },
          ],
        },
      },
    });
    api.get.and.resolveTo({
      ...detail(),
      configuration: config,
      sharedFields: {
        [pointer]: {
          inherited: [
            {
              label: 'Contributor',
              path: ['person'],
              children: [{ label: 'Email', path: ['person', 'email'], children: [] }],
            },
          ],
          applied: [
            {
              label: 'Contact person',
              path: ['contact'],
              children: [{ label: 'Email', path: ['contact', 'email'], children: [] }],
            },
          ],
        },
      },
    });
    await component.loadForm('dataset', true);
    const node = component.allNodes.find(item => item.pointer === pointer)!;
    expect(component.inspectionTitles(node)).toEqual(['Shared fields']);
    const { inspect } = await import('./form-config-shared-inspection');
    const result = inspect({ node, editor: component });
    expect(result.note).toBe('Uses the shared definition Contributor. Updates to the definition reach this form.');
    expect(result.sections[0]).toEqual({ title: 'From the shared definition', items: ['Email'], rows: [] });
    expect(result.sections[1]).toEqual({
      title: 'Set on this form',
      rows: [
        { label: 'Caption', value: 'Contact person' },
        { label: 'Stored answer name', value: 'contact' },
        { label: 'Stored path', value: 'contact' },
        { label: 'Help text', value: 'Enter a work address.' },
        { label: 'Default answer · Email', value: 'example@example.net' },
        { label: 'Required', value: 'On. Not checked when the whole form is validated' },
      ],
      detail: 'See Advanced for the complete local settings.',
    });
    node.definition.component.config!.componentDefinitions = [];
    const inherited = inspect({ node, editor: component });
    expect(inherited.sections[0].rows).toEqual([{ label: 'Stored path', value: 'contact' }]);
    expect(inherited.sections[1].rows).toEqual([]);
  });

  it('applies one scoped JSON transaction and restores authored order and property presence with one Undo', () => {
    const config = structuredClone(detail().configuration) as Draft;
    const entry = {
      name: 'registry',
      component: {
        class: 'TypeaheadInputComponent',
        config: { sourceType: 'custom', arbitrary: [null, { z: false, a: 0 }], serviceId: '' },
      },
    };
    config.componentDefinitions.push(entry);
    component.editSource(JSON.stringify(config));
    const node = component.allNodes.at(-1)!;
    const old = JSON.stringify(component.configuration);
    const cloned = JSON.parse(JSON.stringify(node.definition));
    expect(component.applyInspectionJson(node.pointer, node.definition, cloned)).toBe('');
    expect(component.structureUndo).toBeUndefined();
    const changed = { ...cloned, untouched: null };
    expect(component.applyInspectionJson(node.pointer, node.definition, changed)).toBe('');
    expect(component.structureUndo?.kind).toBe('JSON change');
    expect((component.allNodes.at(-1)!.definition as unknown as Record<string, unknown>)['untouched']).toBeNull();
    component.undoStructure();
    expect(component.structureUndo).toBeUndefined();
    expect(JSON.stringify(component.configuration)).toBe(old);
    expect(component.applyInspectionJson(node.pointer, node.definition, { name: 1 })).toContain('form structure');
    expect(JSON.stringify(component.configuration)).toBe(old);
  });

  it('opens each specialist lint destination and focuses the validator entry after lazy rendering', async () => {
    const config = structuredClone(detail().configuration) as Draft;
    config.componentDefinitions.push(
      { name: 'lookup', component: { class: 'TypeaheadInputComponent' } },
      { name: 'shared', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'unavailable' } },
      { name: 'upload', component: { class: 'FileUploadComponent', config: { restrictions: { maxNumberOfFiles: 0 } } } }
    );
    config.validators = [{ class: 'custom-rule', message: 'Check this.' }];
    config.componentDefinitions.push({
      name: 'broken',
      component: { class: 'SimpleInputComponent' },
      model: { class: 'SimpleInputModel' },
      constraints: { allowModes: ['view'] },
    });
    const broken: Finding = {
      pointer: '/componentDefinitions/' + (config.componentDefinitions.length - 1),
      severity: 'warning',
      code: 'broken-edit-view-pair',
      message: 'Different answers.',
    };
    api.get.and.resolveTo({ ...detail(), configuration: config, findings: [broken] });
    await component.loadForm('dataset', true);
    const pairs = [
      ['missing-lookup-source', 'Suggestions and stored answer'],
      ['missing-shared-definition', 'Shared fields'],
      ['invalid-file-limit', 'File settings'],
    ];
    for (const [index, [code, title]] of pairs.entries()) {
      const node = component.allNodes.slice(-4)[index];
      fixture.ngZone!.run(() => component.jump({ pointer: node.pointer, severity: 'warning', code, message: title }));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(component.selected?.definition.name).toBe(node.definition.name);
      expect(fixture.nativeElement.querySelector('#fc-inspection-summary')?.textContent).toBe(title);
    }
    fixture.ngZone!.run(() => component.jump(broken));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected?.definition.name).toBe('broken');
    expect(fixture.nativeElement.querySelector('#fc-inspection-pair')?.textContent).toBe('Edit and View');
    fixture.ngZone!.run(() =>
      component.jump({
        pointer: '/validators/0',
        severity: 'warning',
        code: 'missing-validator-field',
        message: 'Missing field.',
      })
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.tab).toBe('validation');
    expect(fixture.nativeElement.querySelector('#fc-form-validator-0')?.textContent).toBe('Custom rule');
  });

  it('names collapsed validator checks and identifies the whole-list JSON disclosure', async () => {
    const config = structuredClone(detail().configuration) as Draft;
    const presence = (field: string) =>
      "($present := function($v) { $type($v) = 'string' ? $length($trim($v)) > 0 : false }; $present(email) or $present(" +
      field +
      '))';
    for (const [name, label] of [
      ['email', 'Email'],
      ['phone', 'Phone'],
      ['address', 'Address'],
    ]) {
      config.componentDefinitions.push({
        name,
        component: { class: 'SimpleInputComponent', config: { label } },
        model: { class: 'SimpleInputModel' },
      });
    }
    config.validators = [
      { class: 'jsonata-expression', config: { expression: presence('phone') } },
      { class: 'jsonata-expression', config: { expression: presence('address') } },
      { class: 'jsonata-expression', config: { expression: presence('phone') } },
      { class: 'custom-rule', name: 'checkContactDetails' },
    ];
    api.get.and.resolveTo({ ...detail(), configuration: config });
    await component.loadForm('dataset', true);
    component.showTab('validation');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect([...page.querySelectorAll('summary[id^="fc-form-validator-"]')].map(summary => summary.textContent)).toEqual(
      [
        'At least one answer: Email or Phone (check 1)',
        'At least one answer: Email or Address',
        'At least one answer: Email or Phone (check 3)',
        'Check Contact Details',
      ]
    );
    expect(page.querySelector('#fc-form-validators ~ form-config-inspection-raw summary')?.textContent).toBe(
      'Advanced / All form-level validators as JSON'
    );
  });

  it('names both contributor answers and resolves the exact shared error location, including repeatable items', async () => {
    const config = structuredClone(detail().configuration) as Draft;
    const chief = {
      name: 'contributor_ci',
      component: { class: 'ReusableComponent', config: { label: 'Chief investigator' } },
    };
    const offset = config.componentDefinitions.length;
    config.componentDefinitions.push(chief, {
      name: 'investigators',
      component: { class: 'RepeatableComponent', config: { label: 'Investigators', elementTemplate: chief } },
      model: { class: 'RepeatableModel' },
    });
    const applied = [
      {
        label: 'Contributor',
        path: ['contributor_ci'],
        children: ['Name', 'Email'].map(label => ({
          label,
          path: ['contributor_ci', label.toLowerCase()],
          children: [],
        })),
      },
    ];
    const shared = { inherited: applied, applied };
    const fields = (prefix: string) => ({
      class: 'different-values',
      config: { controlNames: [prefix + 'contributor_ci.name', prefix + 'contributor_ci.email'] },
    });
    config.validators = [
      { ...fields(''), targetField: { dataModel: ['contributor_ci', 'email'] } },
      { ...fields('investigators.0.'), targetField: { dataModel: ['investigators', 0, 'contributor_ci', 'email'] } },
      { ...fields(''), targetField: 42 },
    ];
    const badTarget: Finding = {
      pointer: '/validators/2/targetField',
      code: 'invalid-validator-setting',
      severity: 'warning',
      message: 'Choose a field for the error location.',
    };
    const badMessage: Finding = { ...badTarget, pointer: '/validators/2/message', message: 'Enter a text message.' };
    api.get.and.resolveTo({
      ...detail(),
      configuration: config,
      sharedFields: {
        ['/componentDefinitions/' + offset]: shared,
        ['/componentDefinitions/' + (offset + 1) + '/component/config/elementTemplate']: shared,
      },
      findings: [badMessage, badTarget],
    });
    await component.loadForm('dataset', true);
    component.showTab('validation');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const card = (index: number) =>
      (fixture.nativeElement as HTMLElement).querySelector('#fc-form-validator-' + index)!.parentElement!;
    for (const index of [0, 1]) {
      expect(card(index).querySelector('summary')?.textContent).toContain(
        'Chief investigator / Name and Chief investigator / Email'
      );
      expect([...card(index).querySelectorAll('dd')].at(-1)?.textContent).toBe('Chief investigator / Email');
    }
    expect(card(2).textContent).toContain('Invalid setting (see Advanced)');
    expect(component.lintGroups.map(group => group.findings[0])).toEqual([badMessage, badTarget]);
    expect(card(2).textContent).toContain(badTarget.message);
    api.validate.and.resolveTo({ findings: [badMessage, badTarget], translations: {} });
    const validators = component.draft!.validators as unknown[];
    component.applyInspectionJson('/validators', validators, [...validators, fields('')]);
    await fixture.whenStable();
    expect(component.lintGroups.map(group => group.findings[0])).toEqual([badMessage, badTarget]);
  });

  it('opens the form with an empty inspector and a keyboard entry point in the outline', async () => {
    await component.loadForm('dataset', true);
    fixture.detectChanges();
    expect(component.selected).toBeUndefined();
    expect(fixture.nativeElement.querySelector('.fc-inspector').textContent).toContain('Select a field');
    expect(fixture.nativeElement.querySelector('[role="treeitem"]').tabIndex).toBe(0);
  });

  async function openBehaviours(configuration: unknown): Promise<FormConfigBehaviours> {
    const next = detail();
    next.configuration = configuration;
    api.get.and.resolveTo(next);
    await fixture.ngZone!.run(() => component.loadForm(next.name, true));
    fixture.ngZone!.run(() => component.showTab('behaviours'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(FormConfigBehaviours)).componentInstance;
  }

  function setBehaviourFields(...paths: string[]) {
    component.rules = {
      sources: Object.fromEntries(
        component.allNodes.map((node, index) => {
          const name = paths[index];
          return [node.pointer, { data: [name], event: '/' + name, layout: '/' + name }];
        })
      ),
      uses: {},
      unresolved: 0,
    };
    fixture.detectChanges();
  }

  function behaviourPipeline(panel: FormConfigBehaviours): FormConfigBehaviourPipeline {
    const pipeline = new FormConfigBehaviourPipeline();
    pipeline.editor = component;
    pipeline.value = panel.buffer!.value;
    pipeline.edited.subscribe(() => panel.sync(panel.buffer!));
    return pipeline;
  }

  it('offers an opening setting for an Edit and View pair once and keeps answer writes in Edit', async () => {
    const field = {
      name: 'paired',
      component: { class: 'SimpleInputComponent', config: { label: 'Paired answer' } },
      model: { class: 'SimpleInputModel' },
    };
    const edit = { ...field, constraints: { allowModes: ['edit'] } };
    const view = { ...field, constraints: { allowModes: ['view'] } };
    const panel = await openBehaviours({
      ...sampleForm,
      componentDefinitions: [
        view,
        edit,
        { ...view, name: 'only_view' },
        { ...edit, name: 'ambiguous' },
        { ...edit, name: 'ambiguous' },
        { ...view, name: 'ambiguous' },
      ],
      behaviours: [
        {
          name: 'Prepare answers',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [
            { type: 'setUIProperty', config: { fieldPath: '/only_view', target: 'field.visible', value: true } },
          ],
        },
      ],
    });
    setBehaviourFields('paired', 'paired', 'only_view', 'ambiguous', 'ambiguous', 'ambiguous');
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLButtonElement>('#fc-behaviour-edit-0')!.click();
    fixture.detectChanges();
    const trigger = page.querySelector('#fc-behaviour-trigger')!;
    expect(page.querySelector('#' + trigger.getAttribute('aria-describedby'))?.textContent?.trim()).toBe(
      'Runs once when the form opens. In View, field settings can change and saved answers stay as they are.'
    );
    const pipeline = behaviourPipeline(panel);
    expect(pipeline.fieldOptions('field.visible')).toEqual([
      { name: '/paired', label: 'Paired answer · Edit and View' },
      { name: '/only_view', label: 'Paired answer · View' },
    ]);
    expect(pipeline.fieldOptions('answer')).toEqual([{ name: '/paired', label: 'Paired answer · Edit' }]);
    pipeline.write(pipeline.config(pipeline.steps('actions')[0]), 'fieldPath', '/paired');
    expect(panel.summary(panel.buffer!.value)).toBe('When the form opens, show Paired answer.');
    await panel.review(panel.buffer!);
    await panel.apply(panel.buffer!);
    expect(panel.behaviours[0]).toEqual(
      jasmine.objectContaining({
        actions: [{ type: 'setUIProperty', config: { fieldPath: '/paired', target: 'field.visible', value: true } }],
      })
    );
  });

  it('labels the locations of separate opening destinations for the same answer', async () => {
    const field = {
      name: 'split',
      component: { class: 'SimpleInputComponent', config: { label: 'Split answer' } },
      model: { class: 'SimpleInputModel' },
    };
    const panel = await openBehaviours({
      ...sampleForm,
      componentDefinitions: [
        { ...field, constraints: { allowModes: ['edit'] } },
        {
          name: 'main',
          component: {
            class: 'TabComponent',
            config: {
              tabs: [
                {
                  name: 'project',
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      label: 'Project',
                      componentDefinitions: [{ ...field, constraints: { allowModes: ['view'] } }],
                    },
                  },
                },
              ],
            },
          },
        },
      ],
      behaviours: [
        {
          name: 'Show answers',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [{ type: 'setUIProperty', config: { fieldPath: '/split', target: 'field.visible', value: true } }],
        },
      ],
    });
    const fields = component.allNodes.filter(node => node.definition.name === 'split');
    component.rules = {
      sources: Object.fromEntries(
        fields.map(node => {
          const path = node.parent ? '/main/project/split' : '/split';
          return [node.pointer, { data: ['split'], event: path, layout: path }];
        })
      ),
      uses: {},
      unresolved: 0,
    };
    panel.edit(0);
    fixture.detectChanges();
    expect(behaviourPipeline(panel).fieldOptions('field.visible')).toEqual([
      { name: '/split', label: 'Split answer · Form root · Edit' },
      { name: '/main/project/split', label: 'Split answer · Project · View' },
    ]);
  });

  it('describes the remaining locks when a behaviour removes the read-only lock', async () => {
    const panel = await openBehaviours({
      ...sampleForm,
      componentDefinitions: [
        {
          ...groupedField,
          name: 'first',
          component: { class: 'SimpleInputComponent', config: { label: 'First answer' } },
        },
      ],
      behaviours: [
        {
          name: 'Remove lock',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [{ type: 'setUIProperty', config: { fieldPath: '/first', target: 'field.readonly', value: true } }],
        },
      ],
    });
    setBehaviourFields('first');
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLButtonElement>('#fc-behaviour-edit-0')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const select = page.querySelector<HTMLSelectElement>('#fc-behaviour-actions-0-value')!;
    const notice = 'View mode and Read-only in Field settings still keep the field locked.';
    expect(select.getAttribute('aria-describedby')).toBeNull();
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(select.selectedOptions[0].textContent?.trim()).toBe('Clear behaviour lock');
    expect(page.querySelector('#' + select.getAttribute('aria-describedby'))?.textContent?.trim()).toBe(notice);
    await panel.review(panel.buffer!);
    fixture.detectChanges();
    const review = page.querySelector('[aria-labelledby="fc-behaviour-review"]');
    expect(review?.textContent).toContain(
      'When the form opens, remove the behaviour read-only lock from First answer.'
    );
    expect(review?.textContent).toContain(notice);
  });

  it('cancels a pending Trigger switch when the source changes and names the new source next time', async () => {
    const panel = await openBehaviours({
      ...sampleForm,
      componentDefinitions: [
        {
          ...groupedField,
          name: 'first',
          component: { class: 'SimpleInputComponent', config: { label: 'First answer' } },
        },
        {
          ...groupedField,
          name: 'second',
          component: { class: 'SimpleInputComponent', config: { label: 'Second answer' } },
        },
      ],
      behaviours: [
        {
          name: 'Copy answers',
          condition: '/first::field.value.changed',
          conditionKind: 'jsonpointer',
          runOnFormReady: false,
          actions: [{ type: 'setValue', config: { fieldPath: '/second' } }],
        },
      ],
    });
    setBehaviourFields('first', 'second');
    panel.edit(0);
    fixture.detectChanges();
    const pipeline = behaviourPipeline(panel);
    const trigger = document.createElement('select');
    trigger.add(new Option('An answer changes', 'change'));
    trigger.add(new Option('The form opens', 'ready'));
    const focus = spyOn(component, 'focusElement').and.callThrough();
    const announce = spyOn(component, 'announce').and.callThrough();
    trigger.value = 'ready';
    pipeline.commitTrigger(trigger, true);
    expect(pipeline.pendingTrigger?.message).toContain('removes the First answer source');
    expect(focus).toHaveBeenCalledWith('fc-behaviour-trigger-switch', { defer: true });
    pipeline.setSource('/second');
    expect(pipeline.pendingTrigger).toBeUndefined();
    expect(announce).toHaveBeenCalledWith('Trigger switch canceled because the source changed.');
    pipeline.resolveTrigger(true);
    expect(pipeline.sourcePath).toBe('/second');
    trigger.value = 'ready';
    pipeline.chooseTrigger(trigger);
    expect(pipeline.pendingTrigger?.message).toContain('removes the Second answer source');
  });

  function expectLegends(selector: string, names: string[]): void {
    const host: HTMLElement = fixture.nativeElement;
    const legends = [...host.querySelectorAll(selector + ' legend')];
    expect(legends.map(legend => legend.textContent!.trim())).toEqual(names);
    const root = document.documentElement;
    const fontSize = root.style.fontSize;
    root.style.fontSize = '10px';
    try {
      for (const legend of legends) {
        expect(parseFloat(getComputedStyle(legend).fontSize))
          .withContext(legend.textContent!)
          .toBeGreaterThanOrEqual(14);
      }
    } finally {
      root.style.fontSize = fontSize;
    }
  }

  it('keeps all Behaviour section and step legends legible under the portal root font', async () => {
    const panel = await openBehaviours({
      ...sampleForm,
      behaviours: [
        {
          name: 'Copy title',
          condition: '/about/title::field.value.changed',
          processors: [{ type: 'fetchMetadata' }],
          actions: [{ type: 'setValues', config: { values: [{ fieldPath: '/description' }] } }],
          onError: [{ type: 'setValue', config: { fieldPath: '/description' } }],
        },
      ],
    });
    panel.edit(0);
    fixture.detectChanges();
    expectLegends('form-config-behaviours', [
      'When',
      'Process',
      'Fetch record metadata',
      'Do',
      'Fill several answers',
      'Answer 1',
      'On error',
      'Fill one answer',
      'Settings',
      'Answers returned after saving',
    ]);
  });

  it('keeps the Rules legend legible and preserves an exact-caption selection in the combobox', async () => {
    component.select(component.allNodes.find(node => node.definition.name === 'description')!);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector<HTMLButtonElement>('#fc-rules-trigger')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.debugElement.query(By.directive(FormConfigRulesPanel)).componentInstance.openBuilder('show-when');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expectLegends('form-config-rule-builder', ['Condition']);

    const control = host.querySelector<HTMLInputElement>('#fc-builder-source-0')!;
    control.value = 'Project title';
    control.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    host.querySelector<HTMLElement>('#fc-builder-source-0-list [role="option"]')!.click();
    fixture.detectChanges();
    expect(control.value).toBe('Project title');
    expect(control.getAttribute('aria-expanded')).toBe('false');

    const addCondition = [...host.querySelectorAll<HTMLButtonElement>('form-config-rule-builder button')].find(
      button => button.textContent?.trim() === 'Add condition'
    )!;
    addCondition.click();
    fixture.detectChanges();
    expectLegends('form-config-rule-builder', ['All of these conditions']);
  });

  it('round-trips a behaviour without an edit and preserves ordered opaque siblings through Apply and Undo', async () => {
    const source = {
      ...sampleForm,
      behaviours: [
        { name: 'Copy title', condition: '/about/title::field.value.changed', actions: [], extension: { keep: true } },
        { extension: { untouched: [1, false] } },
        { name: 'Paused', enabled: false, condition: '', actions: [] },
      ],
    };
    const panel = await openBehaviours(source);
    expect(panel.behaviours).toEqual(source.behaviours);
    panel.edit(0);
    const current = panel.buffer!;
    panel.setRawMode(current, true);
    panel.changeRaw(current, JSON.stringify(source.behaviours[0]));
    await panel.review(current);
    expect(component.dirty).toBeFalse();
    expect(component.formSettingsUndo).toBeUndefined();

    panel.edit(0);
    const revised = panel.buffer!;
    panel.patch(revised, 'name', 'Copy the title');
    await panel.review(revised);
    await panel.apply(revised);
    expect(panel.behaviours).toEqual([
      { ...source.behaviours[0], name: 'Copy the title' },
      ...source.behaviours.slice(1),
    ]);
    expect(Object.hasOwn(panel.behaviours[0] as object, 'enabled')).toBeFalse();
    expect(api.validate.calls.mostRecent().args[2]).toEqual({
      kind: 'behaviour-compile',
      index: 0,
      roles: [component.role].filter(Boolean),
    });
    component.formSettingsUndo!.restore();
    expect(panel.behaviours).toEqual(source.behaviours);
    expect(component.formSettingsUndo).toBeUndefined();
  });

  it('keeps the visible trigger in agreement with Review and Apply during a proposed switch', async () => {
    const original = {
      name: 'Copy title',
      condition: '/about/title::field.value.changed',
      conditionKind: 'jsonpointer',
      runOnFormReady: false,
      actions: [{ type: 'setValue', config: { fieldPath: '/about/title' } }],
    };
    const panel = await openBehaviours({ ...sampleForm, behaviours: [original] });
    const page: HTMLElement = fixture.nativeElement;
    panel.edit(0);
    panel.patch(panel.buffer!, 'name', 'Copy the project title');
    fixture.detectChanges();
    const trigger = page.querySelector<HTMLSelectElement>('#fc-behaviour-trigger')!;
    const chooseOpening = () => {
      trigger.value = 'ready';
      trigger.dispatchEvent(new Event('change', { bubbles: true }));
      fixture.detectChanges();
    };
    chooseOpening();
    expect(trigger.value).toBe('change');
    expect(page.querySelector('#fc-behaviour-trigger-confirm')?.textContent).toContain('removes the selected source');
    const buttons = () => [...page.querySelectorAll<HTMLButtonElement>('button')];
    buttons()
      .find(button => button.textContent?.trim() === 'Keep')!
      .click();
    await panel.review(panel.buffer!);
    fixture.detectChanges();
    expect(panel.summary(panel.buffer!.value)).toContain('source answer changes');
    expect(trigger.value).toBe('change');
    chooseOpening();
    buttons()
      .find(button => button.textContent?.trim() === 'Switch')!
      .click();
    fixture.detectChanges();
    expect(trigger.value).toBe('ready');
    expect(page.querySelector('#fc-behaviour-trigger-confirm')).toBeNull();
    await panel.review(panel.buffer!);
    expect(panel.summary(panel.buffer!.value)).toContain('When the form opens');
    await panel.apply(panel.buffer!);
    expect(panel.behaviours[0]).toEqual(
      jasmine.objectContaining({
        condition: '::form.definition.ready',
        runOnFormReady: true,
      })
    );
  });

  it('retains the Raw JSON after compile failure and refuses an Apply to a changed draft', async () => {
    const behaviour = { name: 'Copy title', actions: [] };
    const panel = await openBehaviours({ ...sampleForm, behaviours: [behaviour] });
    panel.edit(0);
    const buffer = panel.buffer!;
    const raw = JSON.stringify({ ...behaviour, actions: [{ type: 'runTemplate', config: { template: '(' } }] });
    panel.setRawMode(buffer, true);
    panel.changeRaw(buffer, raw);
    const finding = {
      severity: 'error',
      code: 'behaviour-cannot-compile',
      message: 'Invalid formula',
      pointer: '/behaviours/0/actions/0/config/template',
    } as const;
    api.validate.and.resolveTo({ findings: [finding], translations: {} });
    await panel.review(buffer);
    expect(panel.blocksApply(buffer)).toBeTrue();
    expect(buffer.findings).toEqual([finding]);
    await panel.apply(buffer);
    expect(buffer.findings).toEqual([finding]);
    expect(buffer.raw).toBe(raw);
    expect(panel.behaviours[0]).toEqual(behaviour);
    component.settingsEdited();
    expect(panel.stale).toBeTrue();
    expect(panel.buffer?.raw).toBe(raw);
    expect(component.formSettingsUndo).toBeUndefined();
  });

  it('refreshes the loaded behaviour list through JSON drawer edits while keeping an open edit stale', async () => {
    const panel = await openBehaviours(sampleForm);
    const page: HTMLElement = fixture.nativeElement;
    const list = page.querySelector('.fc-behaviour-list')!;
    const behaviour = { name: 'Fill project title', actions: [] };
    const button = (id: string) => page.querySelector<HTMLButtonElement>(id)!;
    async function editJson(configuration: unknown): Promise<void> {
      button('#fc-toggle-source').click();
      const field = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
      field.value = JSON.stringify(configuration);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      page.querySelector<HTMLButtonElement>('#fc-source-drawer button')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
    }
    expect(list.textContent).toContain('This form has no behaviours.');
    await editJson({ ...sampleForm, behaviours: [behaviour] });
    expect(list.textContent).toContain(behaviour.name);
    button('#fc-behaviour-edit-0').click();
    panel.patch(panel.buffer!, 'name', 'My unsaved edit');
    fixture.detectChanges();

    await editJson({ ...sampleForm, behaviours: [{ ...behaviour, name: 'Draft name', enabled: false }] });
    expect(list.textContent).toContain('Draft name');
    expect(list.textContent).toContain('Paused');
    expect(panel.buffer?.value['name']).toBe('My unsaved edit');
    expect(page.querySelector('.fc-behaviour-editor .fc-guidance')?.textContent).toContain('The draft changed');
    expect(
      [...page.querySelectorAll<HTMLButtonElement>('.fc-behaviour-editor button')].find(
        element => element.textContent?.trim() === 'Review behaviour'
      )?.disabled
    ).toBeTrue();

    await editJson({ name: sampleForm.name });
    expect(component.draft).toBeUndefined();
    await editJson({ ...sampleForm, behaviours: [] });
    expect(list.textContent).toContain('This form has no behaviours.');
    expect(panel.buffer?.value['name']).toBe('My unsaved edit');

    component.applyFormSettings({ behaviours: [behaviour] }, 'Behaviour applied.', 0);
    fixture.detectChanges();
    expect(list.textContent).toContain(behaviour.name);
    component.formSettingsUndo!.restore();
    fixture.detectChanges();
    expect(list.textContent).toContain('This form has no behaviours.');

    const saved = { ...detail(), configuration: { ...sampleForm, behaviours: [behaviour] } };
    api.get.and.resolveTo(saved);
    spyOn(window, 'confirm').and.returnValue(true);
    button('#fc-discard').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(list.textContent).toContain(behaviour.name);

    const other = { ...saved, name: 'other-form', configuration: { ...sampleForm, name: 'other-form' } };
    api.get.and.resolveTo(other);
    await component.loadForm(other.name, true);
    fixture.detectChanges();
    expect(list.textContent).toContain('This form has no behaviours.');
    expect(panel.buffer?.value['name']).toBe('My unsaved edit');
    expect(panel.stale).toBeTrue();
  });

  it('changes answer sync policy explicitly, preserving diagnostic and legacy settings and property presence on Undo', async () => {
    const legacy = {
      ...sampleForm,
      debugValue: false,
      editCssClasses: { legacy: true },
      serverSyncOnSave: 'preserveLocalEdits',
    };
    const panel = await openBehaviours(legacy);
    panel.editSetting('serverSyncOnSave', undefined);
    panel.applySettings();
    expect(Object.hasOwn(component.draft!, 'serverSyncOnSave')).toBeFalse();
    expect(panel.savedSetting('debugValue')).toBeFalse();
    expect(panel.savedSetting('editCssClasses')).toEqual({ legacy: true });
    component.formSettingsUndo!.restore();
    expect(component.draft?.serverSyncOnSave).toBe('preserveLocalEdits');
  });

  it('opens Preview diagnostics using only the private iframe URL', async () => {
    await openBehaviours(sampleForm);
    fixture.ngZone!.run(() => component.openPreviewDiagnostics());
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const url = new URL(frame().src);
    expect(url.searchParams.get('formDebug')).toBe('1');
    expect(new URLSearchParams(url.hash.slice(1)).get('draft')).toBe(token);
    expect(Object.hasOwn(component.draft!, 'debugValue')).toBeFalse();
    expect(component.dirty).toBeFalse();
  });

  it('uses the brand role catalog for the preview simulator', async () => {
    component.showTab('preview');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const role = (fixture.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('.fc-preview-toolbar select')!;
    expect(Array.from(role.options).map(option => option.value)).toEqual(['Researcher', 'Records reviewer']);
    role.value = 'Records reviewer';
    role.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.prepareDraftPreview.calls.mostRecent().args[2]).toBe('Records reviewer');
    const advanced = (fixture.nativeElement as HTMLElement).querySelector<HTMLDetailsElement>('.fc-preview-options')!;
    advanced.open = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const additional = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#fc-preview-additional-roles'
    )!;
    fixture.ngZone!.run(() => {
      typeText(additional, 'Researcher');
      fixture.detectChanges();
      additional.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await fixture.whenStable();
    expect(api.prepareDraftPreview.calls.mostRecent().args[5]).toEqual(['Researcher']);
  });

  it('validates the bridge envelope and selects preview fields', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    const send = spyOn(frame().contentWindow!, 'postMessage');
    previewMessage('ready', { data: {} }, 'superseded');
    previewMessage('ready', { data: {} }, token, 'https://example.org');
    previewMessage('ready', { data: [] });
    expect(component.previewLoading).toBeTrue();
    previewMessage('ready', { data: { title: 'Draft default' } });
    expect(component.previewLoading).toBeFalse();
    previewMessage('sampleChanged', { data: { title: 'Edited in the record form' } });
    expect(JSON.parse(component.sampleSource)).toEqual({ title: 'Edited in the record form' });
    previewMessage('fieldSelected', { pointer: '/componentDefinitions/1' });
    expect(component.previewSelected?.definition.name).toBe('description');
    const node = component.allNodes.find(item => item.definition.name === 'title')!;
    component.jump({ pointer: node.pointer, severity: 'warning', code: 'fixture', message: 'fixture' });
    expect(send).not.toHaveBeenCalled();
    expect(component.tab).toBe('structure');
    expect(component.selected?.pointer).toBe(node.pointer);
    expect(api.prepareDraftPreview).toHaveBeenCalledTimes(1);
  }));

  it('uses the translated Edit field label and settings when selecting its View counterpart', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions.push(
      {
        ...structuredClone(groupedField),
        constraints: { allowModes: ['edit'] },
      },
      {
        name: 'title-heading',
        component: {
          class: 'ContentComponent',
          config: { label: 'title', content: 'title', template: '<h1>{{get formData content ""}}</h1>' },
        },
        constraints: { allowModes: ['view'] },
      }
    );
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(draft)));
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const selection = () => host.querySelector('.fc-preview-selection')!;
    const editField = '/componentDefinitions/2';
    fixture.ngZone!.run(() => component.showTab('preview'));
    fixture.detectChanges();
    await previewReady({ title: 'Sample project' });
    previewMessage('fieldSelected', { pointer: editField });
    fixture.detectChanges();
    expect(selection().textContent).toContain('Selected field: Project title');

    fixture.ngZone!.run(() => component.selectPreviewMode('view'));
    await previewReady({ title: 'Sample project' });
    previewMessage('fieldSelected', { pointer: '/componentDefinitions/3' });
    fixture.detectChanges();
    expect(selection().textContent).toContain('Selected field: Project title');
    expect(component.announcement).toBe('Selected field: Project title');

    selection().querySelector('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.tab).toBe('structure');
    expect(component.selected?.pointer).toBe(editField);
  });

  it('retains visibility guidance until a controlling answer changes', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions[1].expressions = [
      {
        name: 'conditional-description',
        config: { conditionKind: 'jsonpointer', condition: '/about/title', target: 'field.visible' },
      },
    ];
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(draft)));
    await fixture.whenStable();
    const question = component.allNodes.find(node => node.definition.name === 'description')!;
    await fixture.ngZone!.run(() => component.tryPreviewTrigger(question));
    await fixture.whenStable();
    fixture.detectChanges();
    const send = spyOn(frame().contentWindow!, 'postMessage');
    const sample = { about: { title: 'Before' } };
    previewMessage('ready', { data: sample });
    const request = send.calls.mostRecent().args[0];
    expect(request).toEqual(jasmine.objectContaining({ type: 'focusField', name: 'title' }));
    previewMessage('fieldFocus', {
      name: request.name,
      pointer: request.pointer,
      request: request.request,
      found: true,
    });
    const guidance = component.previewGuidance;
    expect(guidance).toBeDefined();
    previewMessage('sampleChanged', { data: { ...sample, description: 'Unrelated' } });
    expect(component.previewGuidance).toBe(guidance);
    previewMessage('sampleChanged', { data: { about: { title: 'After' } } });
    expect(component.previewGuidance).toBeUndefined();
  });

  it('reveals settled keyboard focus only if it is clipped by a preview viewport', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    fixture.detectChanges();

    const iframe = frame();
    const inner = iframe.contentDocument!;
    const input = inner.body.appendChild(inner.createElement('input'));
    const scroll = spyOn(input, 'scrollIntoView');
    let frameTop = 0;
    let inputTop = 10;
    spyOn(iframe, 'getBoundingClientRect').and.callFake(() => new DOMRect(0, frameTop, 320, 420));
    spyOn(input, 'getBoundingClientRect').and.callFake(() => new DOMRect(10, inputTop, 100, 20));
    input.focus({ preventScroll: true });
    expect(document.activeElement).toBe(iframe);

    const report = (type = 'focusSettled') => {
      previewMessage(type, { pointer: '/componentDefinitions/1' });
      fixture.detectChanges();
      tick(50);
    };
    report();
    expect(scroll).not.toHaveBeenCalled();

    frameTop = document.documentElement.clientHeight - 15;
    report('fieldSelected');
    expect(scroll).not.toHaveBeenCalled();
    report();
    expect(scroll).toHaveBeenCalledOnceWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });

    scroll.calls.reset();
    frameTop = 0;
    inputTop = -10;
    report();
    expect(scroll).toHaveBeenCalledOnceWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });

    scroll.calls.reset();
    previewMessage('focusSettled', { pointer: '/componentDefinitions/1' });
    fixture.detectChanges();
    input.blur();
    tick(50);
    expect(scroll).not.toHaveBeenCalled();
  }));

  it('compensates for natural-height preview toolbar updates without scrolling the toolbar controls', async () => {
    let onToolbarResize!: ResizeObserverCallback;
    const observer = jasmine.createSpyObj<ResizeObserver>('preview toolbar observer', ['observe', 'disconnect']);
    const NativeResizeObserver = window.ResizeObserver;
    const scroll = spyOn(window as { scrollBy(options: ScrollToOptions): void }, 'scrollBy');

    fixture.destroy();
    window.ResizeObserver = class extends NativeResizeObserver {
      private tracksToolbar = false;
      constructor(private readonly callback: ResizeObserverCallback) {
        super(callback);
      }
      override observe(target: Element, options?: ResizeObserverOptions): void {
        if (!target.classList.contains('fc-preview-toolbar')) {
          super.observe(target, options);
          return;
        }
        this.tracksToolbar = true;
        onToolbarResize = this.callback;
        observer.observe(target);
      }
      override disconnect(): void {
        if (this.tracksToolbar) observer.disconnect();
        super.disconnect();
      }
    };
    try {
      fixture = TestBed.createComponent(FormConfigEditorComponent, { inferTagName: true });
      component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      fixture.nativeElement.style.width = '320px';
      fixture.ngZone!.run(() => component.showTab('preview'));
      fixture.detectChanges();
      await previewReady();
    } finally {
      window.ResizeObserver = NativeResizeObserver;
    }
    const host: HTMLElement = fixture.nativeElement;
    const toolbar = host.querySelector<HTMLElement>('.fc-preview-toolbar')!;
    const row = host.querySelector('.fc-preview-selection')!;
    const toolbarHeight = () => toolbar.getBoundingClientRect().height;
    const notifyResize = (height = toolbarHeight()) =>
      onToolbarResize([{ contentRect: new DOMRect(0, 0, 0, height) } as ResizeObserverEntry], observer);
    const initialHeight = toolbarHeight();
    notifyResize(initialHeight);
    expect(row.textContent).toContain('Select a field in the preview to edit its settings.');
    expect(row.querySelector('button')).toBeNull();
    expect(observer.observe).toHaveBeenCalledWith(toolbar);

    let frameTop = window.innerHeight / 2 + 20;
    spyOn(frame(), 'getBoundingClientRect').and.callFake(() => new DOMRect(0, frameTop, 320, 420));
    const iframeDocument = frame().contentDocument!;
    const input = iframeDocument.body.appendChild(iframeDocument.createElement('input'));
    input.focus({ preventScroll: true });
    expect(document.activeElement).toBe(frame());
    previewMessage('fieldSelected', { pointer: '/componentDefinitions/1' });
    fixture.detectChanges();
    const selectedHeight = toolbarHeight();
    const selectionDelta = selectedHeight - initialHeight;
    expect(selectionDelta).toBeGreaterThan(0);
    frameTop += selectionDelta;
    notifyResize();
    expect(host.querySelector('.fc-preview-selection')).toBe(row);
    expect(row.querySelector('button')?.textContent).toBe('Edit field settings');
    expect(scroll).toHaveBeenCalledOnceWith({ top: selectionDelta, behavior: 'instant' });
    expect(iframeDocument.activeElement).toBe(input);

    scroll.calls.reset();
    input.blur();
    host.querySelector<HTMLButtonElement>('#fc-tab-preview')!.focus({ preventScroll: true });
    component.focusRecordPreview('description');
    previewMessage('fieldFocus', { name: 'description', found: false, request: 1 });
    fixture.detectChanges();
    const guidance = host.querySelector<HTMLElement>('#fc-preview-visibility-help')!;
    const guidanceHeight = toolbarHeight();
    const guidanceDelta = guidanceHeight - selectedHeight;
    expect(guidanceDelta).toBeGreaterThan(0);
    expect(guidance.scrollHeight).toBe(guidance.clientHeight);
    frameTop = window.innerHeight / 2 - 1 + guidanceDelta;
    notifyResize();
    expect(scroll).toHaveBeenCalledOnceWith({ top: guidanceDelta, behavior: 'instant' });

    await fixture.whenStable();
    scroll.calls.reset();
    const mode = toolbar.querySelectorAll('select')[1];
    mode.focus({ preventScroll: true });
    component.previewGuidance!.answers = new Map([['/title', undefined]]);
    previewMessage('sampleChanged', { data: { title: 'Updated' } });
    fixture.detectChanges();
    frameTop -= guidanceDelta;
    notifyResize();
    expect(host.querySelector('#fc-preview-visibility-help')).toBeNull();
    expect(toolbarHeight()).toBe(selectedHeight);
    expect(document.activeElement).toBe(mode);
    expect(scroll).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('#fc-tab-preview')!.focus({ preventScroll: true });
    frameTop = window.innerHeight / 2 + 20;
    notifyResize(selectedHeight - 5);
    expect(scroll).not.toHaveBeenCalled();
    expect(observer.disconnect).not.toHaveBeenCalled();
  });

  it('carries answers from the frame into mode and role changes and resets them above the frame', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    const sample = {
      title: 'Typed in the Project tab',
      group: { answer: 'Typed in a nested group' },
      items: [{ confirmed: false, lookup: 'preview-option-1' }],
    };
    previewMessage('ready', { data: {} });
    previewMessage('sampleChanged', { data: sample });

    component.selectPreviewMode('view');
    tick(250);
    fixture.detectChanges();
    expect(api.prepareDraftPreview.calls.mostRecent().args.slice(2, 5)).toEqual(['Researcher', 'view', sample]);
    previewMessage('ready', { data: sample });
    component.selectPreviewRole('Records reviewer');
    tick(250);
    fixture.detectChanges();
    expect(api.prepareDraftPreview.calls.mostRecent().args.slice(2, 5)).toEqual(['Records reviewer', 'view', sample]);
    previewMessage('ready', { data: sample });
    fixture.detectChanges();

    const reset = fixture.nativeElement.querySelector('#fc-reset-preview-sample') as HTMLButtonElement;
    expect(reset.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#fc-preview-view-sample')?.textContent).toContain(
      'answers hidden in Edit'
    );
    reset.click();
    tick(250);
    fixture.detectChanges();
    expect(api.prepareDraftPreview.calls.mostRecent().args[4]).toBeUndefined();
    previewMessage('ready', { data: {} });
  }));

  it('shows the authored text default in the inspector and explains translation keys', async () => {
    const node = component.allNodes[1];
    const catalog = component.catalog!;
    component.catalog = {
      ...catalog,
      components: catalog.components.map(item =>
        item.componentClass === node.definition.component.class
          ? { ...item, settings: { panel: 'text', defaultAnswer: 'string' } }
          : item
      ),
    };
    const key = '@dataPublication-dc:accessRights-open-val';
    node.definition.model!.config!['defaultValue'] = key;
    component.select(node);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLDetailsElement>('#fc-inspector-field-settings')!.open = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const answer = page.querySelector<HTMLInputElement>('#fc-default-answer')!;
    expect(answer.value).toBe(key);
    expect(answer.getAttribute('aria-describedby')).toContain('fc-default-translation');
    expect(page.querySelector('#fc-default-translation')?.textContent).toContain('Preview uses the translation');

    typeText(answer, 'dmpt:funding-body');
    fixture.detectChanges();
    expect(answer.value).toBe('dmpt:funding-body');
    expect(node.definition.model?.config?.['defaultValue']).toBe('dmpt:funding-body');
    expect(page.querySelector('#fc-default-translation')).toBeNull();
  });

  it('displays the sample parse error beside the inert last valid preview', async () => {
    fixture.ngZone!.run(() => component.showTab('preview'));
    fixture.detectChanges();
    await previewReady({ title: 'Valid' });
    component.editSample('{');
    fixture.detectChanges();
    const preview: HTMLElement = fixture.nativeElement.querySelector('.fc-record-preview');
    expect(preview.textContent).toContain('Sample JSON is invalid.');
    expect(preview.textContent).toContain('Invalid JSON');
    expect(preview.textContent).not.toContain('Preview up to date.');
    expect(frame().hasAttribute('inert')).toBeTrue();
    expect(preview.querySelector('#fc-refresh-preview')?.getAttribute('aria-disabled')).toBe('true');
    fixture.ngZone!.run(() => component.resetSample());
    await previewReady({});
    expect(preview.textContent).toContain('Preview up to date.');
    expect(frame().hasAttribute('inert')).toBeFalse();
  });

  it('retains the last valid preview when an applied rule cannot compile', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    const previous = frame().src;
    const finding: Finding = {
      code: 'rule-cannot-compile',
      severity: 'error',
      pointer: '/componentDefinitions/0/component/config/componentDefinitions/0/expressions/0/config/template',
      message: 'Rule cannot compile. “Show field” has an invalid JSONata template.',
    };
    api.validate.and.resolveTo({ findings: [finding], translations: {} });
    component.settingsEdited();
    tick(350);
    fixture.detectChanges();
    expect(frame().src).toBe(previous);
    expect(frame().hasAttribute('inert')).toBeTrue();
    expect(fixture.nativeElement.querySelector('.fc-record-preview').textContent).toContain(
      'Showing the last valid draft.'
    );
    expect(api.prepareDraftPreview).toHaveBeenCalledTimes(1);
  }));

  it('keeps the previous frame when the record form reports a located template error', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    fixture.detectChanges();
    const previous = frame();

    component.reloadRecordPreview();
    tick(250);
    fixture.detectChanges();
    expect(frame()).not.toBe(previous);
    const pointer = component.allNodes[1].pointer + '/component/config/template';
    previewMessage('error', { snapshotMissing: false, template: true, pointer });
    fixture.detectChanges();

    expect(frame()).toBe(previous);
    expect(component.previewRuleError?.pointer).toBe(pointer);
    expect(component.previewRuleError?.code).toBe('preview-template-failed');
    expect(fixture.nativeElement.textContent).not.toContain('Preview up to date.');
  }));

  it('replaces a ready status when a section fails to initialise after opening', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    fixture.detectChanges();

    const pointer = component.allNodes[1].pointer;
    previewMessage('error', { snapshotMissing: false, template: false, pointer });
    fixture.detectChanges();

    expect(component.previewRuleError?.pointer).toBe(pointer);
    expect(component.previewRuleError?.code).toBe('form-construction-failed');
    expect(fixture.nativeElement.textContent).not.toContain('Preview up to date.');
  }));

  it('opens authored rules and gives one Undo to a lossless raw edit', async () => {
    const node = component.allNodes[1];
    node.definition.expressions = [
      { name: 'first', config: { template: 'true' } },
      { extra: { enabled: false }, name: 'middle', config: { template: '"quoted"', runOnFormReady: false } },
      { name: 'last', config: { template: 'false' } },
    ];
    const original = JSON.stringify(node.definition.expressions);
    const middle = JSON.stringify(node.definition.expressions[1], null, 2);
    component.jump({
      code: 'rule-location',
      severity: 'warning',
      pointer: node.pointer + '/expressions/1',
      message: '',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const panel = page.querySelector('form-config-rules-panel')!;
    const button = (text: string) =>
      [...panel.querySelectorAll('button')].find(button => button.textContent?.trim() === text)!;
    expect([...panel.querySelectorAll('ol.rule-list .rule-name')].map(el => el.textContent?.trim())).toEqual([
      'first',
      'middle',
      'last',
    ]);
    expect(panel.querySelector('#fc-rule-1-result')).not.toBeNull();
    expect(panel.querySelector('#fc-rule-1-ready')).not.toBeNull();
    button('Raw JSON').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const raw = page.querySelector<HTMLTextAreaElement>('#fc-rule-1-raw')!;
    expect(panel.querySelector('#fc-rule-1-result')).toBeNull();
    const rules = panel.querySelector<HTMLElement>('.rules')!;
    rules.style.width = '240px';
    for (const action of panel.querySelectorAll('button')) {
      const style = getComputedStyle(action);
      const box = action.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(action);
      expect(box.height)
        .withContext(action.textContent ?? '')
        .toBeLessThanOrEqual(2.5 * parseFloat(style.lineHeight) + 1);
      expect(text.getBoundingClientRect().width).toBeLessThanOrEqual(box.width);
    }
    rules.style.removeProperty('width');
    expect(raw.value).toBe(middle);
    button('Apply JSON').click();
    expect(JSON.stringify(node.definition.expressions)).toBe(original);
    expect(component.structureUndo).toBeUndefined();

    typeText(raw, '{"config":{"template": false, "template": true}}');
    button('Apply JSON').click();
    fixture.detectChanges();
    expect(raw.getAttribute('aria-invalid')).toBe('true');
    expect(panel.querySelector('#fc-rule-1-error')?.textContent).toContain('Duplicate key');
    expect(raw.value).toContain('"template": false');
    button('Discard raw edits').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(raw.value).toBe(middle);
    typeText(raw, middle.replace('middle', 'edited'));
    button('Apply JSON').click();
    fixture.detectChanges();
    expect(JSON.stringify(node.definition.expressions)).toBe(original.replace('middle', 'edited'));
    expect(component.structureUndo?.kind).toBe('rule');
    expect(component.announcement).toBe('Rule applied. Undo is available.');
    component.undoStructure();
    expect(JSON.stringify(node.definition.expressions)).toBe(original);
    expect(component.structureUndo).toBeUndefined();
  });

  it('links an inbound reference to its precise rule card', async () => {
    const source = component.allNodes[1];
    const owner = component.allNodes[0];
    owner.definition.expressions = [
      { name: 'First rule', config: { template: 'false' } },
      { name: 'Incoming rule', config: { template: 'true' } },
    ];
    component.rules = { sources: {}, uses: { [source.pointer]: [owner.pointer + '/expressions/1'] }, unresolved: 2 };
    component.jump({ code: 'rule-location', severity: 'warning', pointer: source.pointer, message: '' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const link = [...page.querySelectorAll('form-config-rules-panel button')].find(item =>
      item.textContent?.includes('Show location')
    ) as HTMLButtonElement;
    link.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected?.pointer).toBe(owner.pointer);
    expect(page.querySelector('#fc-rule-1')?.getAttribute('aria-expanded')).toBe('true');
    expect(page.querySelector('#fc-rule-0')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('reposts a missing snapshot once and offers a retry after a second miss', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('error', { snapshotMissing: true });
    tick(250);
    fixture.detectChanges();
    previewMessage('error', { snapshotMissing: true });
    fixture.detectChanges();
    expect(api.prepareDraftPreview).toHaveBeenCalledTimes(2);
    expect(component.previewError).toBe('The record form could not load.');
    expect(frame()).toBeNull();
    component.reloadRecordPreview();
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    expect(api.prepareDraftPreview).toHaveBeenCalledTimes(3);
    expect(component.previewError).toBe('');
  }));

  it('retains the matching ready iframe across mode switches and failed replacements', fakeAsync(() => {
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    const edit = frame();
    component.selectPreviewMode('view');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    fixture.detectChanges();
    const view = frame();
    const viewWindow = view.contentWindow;
    expect(view).not.toBe(edit);
    component.findings = [
      {
        pointer: '/componentDefinitions/0/overrides/formModeClasses/view/layout',
        severity: 'error',
        code: 'invalid-mode-transform',
        message: 'Choose a component class for this transform.',
      },
    ];
    component.selectPreviewMode('edit');
    tick(250);
    fixture.detectChanges();
    previewMessage('ready', { data: {} });
    component.selectPreviewMode('view');
    fixture.detectChanges();
    expect(frame()).toBe(view);
    expect(frame().contentWindow).toBe(viewWindow);
    expect(fixture.nativeElement.textContent).toContain('Showing the last valid draft. Choose a component class');
    component.findings = [];
    component.reloadRecordPreview();
    tick(250);
    fixture.detectChanges();
    expect(frame()).not.toBe(view);
    previewMessage('error', { snapshotMissing: false });
    fixture.detectChanges();
    expect(frame()).toBe(view);
    expect(frame().contentWindow).toBe(viewWindow);
    expect(fixture.nativeElement.textContent).toContain('Showing the last valid Preview.');
  }));

  it('filters classes by slot and gives model defaults and legacy mismatches recovery actions', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    const select = page.querySelector<HTMLSelectElement>('#fc-field-component')!;
    expect(Array.from(select.options).map(option => option.textContent?.trim())).toContain('Text input');
    expect(Array.from(select.options).map(option => option.value)).not.toContain('TabContentComponent');
    expect(page.querySelector('#fc-inspector-heading')?.textContent).toBe('Project title');
    const model = () => page.querySelector<HTMLInputElement>('#fc-field-model');
    expect(model()?.value).toBe('SimpleInputModel (default)');
    expect(model()?.readOnly).toBeTrue();
    const loadModel = async (componentClass: string, modelClass: string) => {
      const config = structuredClone(sampleForm);
      const field = config.componentDefinitions[0].component.config!.componentDefinitions[0];
      field.component.class = componentClass;
      field.model.class = modelClass;
      Object.assign(field.model.config, { defaultValue: 'Keep this default' });
      component.editSource(JSON.stringify(config));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return component.selected!.definition;
    };
    const definition = await loadModel('SimpleInputComponent', 'TextAreaModel');
    expect(model()?.value).toContain('TextAreaModel (legacy)');
    const button = (label: string) =>
      Array.from(page.querySelectorAll<HTMLButtonElement>('.fc-inspector button')).find(
        button => button.textContent?.trim() === label
      )!;
    button('Reset model to default').click();
    expect(definition.model).toEqual({
      class: 'SimpleInputModel',
      config: { ...groupedField.model.config, defaultValue: 'Keep this default' },
    });

    const stateless = await loadModel('ContentComponent', 'SimpleInputModel');
    button('Clear model').click();
    fixture.detectChanges();
    expect(page.querySelector('#fc-model-change-warning')?.textContent).toContain('Validators, Default value');
    expect(stateless.model?.class).toBe('SimpleInputModel');
    fixture.ngZone!.run(() => button('Confirm clear model').click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stateless.model).toBeUndefined();
    expect(model()).toBeNull();
    expect(document.activeElement).toBe(page.querySelector('#fc-field-component'));
  });

  it('requires confirmation to discard an unsupported legacy model setting', () => {
    const page: HTMLElement = fixture.nativeElement;
    component.select(component.allNodes[1]);
    const definition = component.selected!.definition;
    definition.model = { class: 'DateInputModel', config: { dateOnly: true, defaultValue: '2025-01-01' } };
    component.editModel(definition, 'SimpleInputModel');
    fixture.detectChanges();
    expect(definition.model.class).toBe('DateInputModel');
    expect(page.querySelector('#fc-model-change-warning')?.textContent).toContain('Date only');
    page.querySelector<HTMLButtonElement>('#fc-confirm-model')!.click();
    expect(definition.model).toEqual({ class: 'SimpleInputModel', config: { defaultValue: '2025-01-01' } });
  });

  it('warns about settings loss before resetting component and model settings', async () => {
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLDetailsElement>('#fc-inspector-advanced')!.open = true;
    component.select(component.allNodes[1]);
    const definition = component.selected!.definition;
    definition.component.config!['type'] = 'number';
    fixture.detectChanges();
    await fixture.whenStable();
    const select = page.querySelector<HTMLSelectElement>('#fc-field-component')!;
    select.focus();
    select.value = 'ContentComponent';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(page.querySelector('#fc-component-change-warning')?.textContent).toContain('Input type, Validators');
    expect(document.activeElement).toBe(select);
    expect(component.announcement).toContain('Content selected.');
    expect(page.querySelector('#fc-component-description')?.textContent).toBe('Display static content.');
    expect(definition.component.class).toBe('SimpleInputComponent');
    select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(select.value).toBe('SimpleInputComponent');
    expect(document.activeElement).toBe(select);
    expect(definition.model?.config?.validators?.length).toBe(2);
    select.value = 'ContentComponent';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-confirm-component')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(select.value).toBe('ContentComponent');
    expect(definition.component).toEqual({ class: 'ContentComponent', config: { label: '@field-title' } });
    expect(definition.model).toBeUndefined();
  });

  it('offers only allowed alternative models when the catalog allows more than one', async () => {
    const item = { ...componentCatalog[0], allowedModels: ['SimpleInputModel', 'AlternativeModel'] };
    component.catalog = { ...component.catalog!, components: [item, ...componentCatalog.slice(1)] };
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const select = page.querySelector<HTMLSelectElement>('#fc-field-model')!;
    expect(Array.from(select.options).map(option => option.value)).toEqual(['SimpleInputModel', 'AlternativeModel']);
    select.value = 'AlternativeModel';
    select.dispatchEvent(new Event('change'));
    expect(component.selected?.definition.model?.class).toBe('SimpleInputModel');
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-confirm-model')!.click();
    expect(component.selected?.definition.model).toEqual({ class: 'AlternativeModel' });
  });

  it('synchronizes both label locations and updates tab and accordion button labels', () => {
    component.editSource(
      JSON.stringify({
        name: sampleForm.name,
        componentDefinitions: [
          {
            name: 'tabs',
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  { name: 'details', component: { class: 'TabContentComponent', config: { label: '@field-title' } } },
                ],
              },
            },
          },
          {
            name: 'accordion',
            component: {
              class: 'AccordionComponent',
              config: { panels: [{ name: 'settings', component: { class: 'AccordionPanelComponent' } }] },
            },
          },
        ],
      })
    );
    const tab = component.allNodes[1];
    expect(component.componentsForSlot(component.componentSlot(tab)).map(item => item.componentClass)).toEqual([
      'TabContentComponent',
    ]);
    for (const end of Array.from({ length: '@field-title'.length }, (_, index) => '@field-title'.length - index - 1)) {
      component.editLabel(tab.definition, '@field-title'.slice(0, end));
    }
    component.editLabel(tab.definition, 'Details');
    expect(tab.definition.component.config?.label).toBe('Details');
    expect(tab.definition.layout).toEqual({
      class: 'TabContentLayout',
      config: { label: 'Details', buttonLabel: 'Details' },
    });
    const panel = component.allNodes[3];
    component.editLabel(panel.definition, '@settings');
    expect(panel.definition.layout).toEqual({
      class: 'AccordionPanelLayout',
      config: { label: '@settings', buttonLabel: '@settings' },
    });
    expect(component.missingLabelKey(panel.definition)).toBe('@settings');
  });

  it('keeps supported settings across choice, text and date changes and reports unsupported keys', () => {
    const entries = [
      ['DropdownInputComponent', ['vocabRef', 'inlineVocab', 'historicalVocabMode', 'options', 'placeholder']],
      ['RadioInputComponent', ['vocabRef', 'inlineVocab', 'historicalVocabMode', 'options']],
      [
        'CheckboxInputComponent',
        ['vocabRef', 'inlineVocab', 'historicalVocabMode', 'options', 'placeholder', 'multipleValues'],
      ],
      ['CheckboxTreeComponent', ['vocabRef', 'inlineVocab', 'historicalVocabMode', 'treeData', 'leafOnly']],
      ['RichTextEditorComponent', ['placeholder', 'outputFormat']],
      ['DateInputComponent', ['placeholder', 'dateFormat']],
    ] as const;
    component.catalog!.components = [
      ...component.catalog!.components,
      ...entries.map(([name, keys]) => componentEntry(name, name, { configKeys: ['label', 'tooltip', ...keys] })),
    ];
    const field = component.allNodes[1].definition;
    const options = [{ value: 'a', label: 'A' }];
    const vocabulary = { vocabRef: 'choices', inlineVocab: true, historicalVocabMode: 'disable' };
    field.component = { class: 'DropdownInputComponent', config: { ...vocabulary, options, placeholder: 'Choose' } };
    component.editComponent(field, 'RadioInputComponent');
    expect(component.pendingChange?.lost).toContain('Placeholder');
    component.confirmChange();
    expect(field.component.config).toEqual({ ...vocabulary, options });
    component.editComponent(field, 'CheckboxInputComponent');
    component.confirmChange();
    expect(field.component.config).toEqual({ ...vocabulary, options });
    component.editComponent(field, 'CheckboxTreeComponent');
    expect(component.pendingChange?.lost).toEqual(['Options']);
    component.confirmChange();
    expect(field.component.config).toEqual(vocabulary);
    for (const target of [
      'SimpleInputComponent',
      'TextAreaComponent',
      'RichTextEditorComponent',
      'DateInputComponent',
    ]) {
      field.component.config = { placeholder: 'Enter something', label: 'Title', tooltip: 'Help' };
      component.editComponent(field, target);
      component.confirmChange();
      expect(field.component).toEqual({
        class: target,
        config: { placeholder: 'Enter something', label: 'Title', tooltip: 'Help' },
      });
    }
    field.component.config!['dateFormat'] = 'YYYY-MM-DD';
    component.editComponent(field, 'SimpleInputComponent');
    expect(component.pendingChange?.lost).toEqual(['Date format']);
  });

  it('keeps the complete inspector picker and scopes the creation palette to the destination', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    const group = page.querySelector('#fc-field-component optgroup[label="Test"]')!;
    expect(Array.from(group.querySelectorAll('option')).map(option => option.textContent?.trim())).toEqual([
      'Content',
      'Question tree',
      'Text area',
      'Text input',
    ]);
    const opener = page.querySelector<HTMLButtonElement>('#fc-add-root')!;
    opener.focus();
    await component.arrange('root', { currentTarget: opener } as unknown as Event);
    const modal = page.querySelector('dialog')!;
    expect(modal.open).toBeTrue();
    expect(document.activeElement?.id).toBe('fc-arrange-search');
    expect(modal.textContent).toContain('Text input');
    expect(modal.textContent).not.toContain('Question tree');
    modal.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(document.activeElement).toBe(opener);
    component.filterOutline('All', 'Text input');
    expect(component.visibleNodes.some(node => node.definition.component.class === 'SimpleInputComponent')).toBeTrue();
  });

  it('adds below the anchor with a verbatim label token, restores focus on undo, and expires undo on edit', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const anchor = component.allNodes[1];
    component.select(anchor);
    component.filterOutline('All', 'Project title');
    fixture.detectChanges();
    const opener = Array.from(page.querySelectorAll<HTMLButtonElement>('.fc-arrange-actions button')).find(
      button => button.textContent?.trim() === 'Add below'
    )!;
    await fixture.ngZone!.run(() => component.arrange('below', { currentTarget: opener } as unknown as Event, anchor));
    const modal = page.querySelector('dialog')!;
    fixture.ngZone!.run(() =>
      modal.querySelector<HTMLButtonElement>('#fc-arrange-entry-SimpleInputComponent')!.click()
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement?.id).toBe('fc-arrange-label');
    const input = modal.querySelector<HTMLInputElement>('#fc-arrange-label')!;
    typeText(input, '@other:missing-key');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    modal.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected?.definition).toEqual({
      name: 'missing_key',
      component: { class: 'SimpleInputComponent', config: { type: 'text', label: '@other:missing-key' } },
      layout: { class: 'DefaultLayout', config: { label: '@other:missing-key' } },
      model: { class: 'SimpleInputModel' },
    });
    expect(component.selected?.index).toBe(anchor.index + 1);
    expect(component.search).toBe('');
    expect(component.announcement).toContain('Outline filter cleared');
    expect(component.announcement).toContain('Added Missing key');
    expect(document.activeElement?.id).toBe('fc-node-' + component.selected!.pointer);
    fixture.ngZone!.run(() => component.undoStructure());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected?.definition).toBe(anchor.definition);
    expect(component.search).toBe('Project title');
    expect(component.structureUndo).toBeUndefined();
    component.move(component.roots[0], 1);
    expect(component.structureUndo?.kind).toBe('move');
    component.editLabel(anchor.definition, 'Updated title');
    expect(component.structureUndo).toBeUndefined();
  });

  it('uses the translation for an exact label when submitting Add field', async () => {
    const page = fixture.nativeElement as HTMLElement;
    const opener = page.querySelector<HTMLButtonElement>('#fc-add-root')!;
    await fixture.ngZone!.run(() => component.arrange('root', { currentTarget: opener } as unknown as Event));
    const modal = page.querySelector('dialog')!;
    fixture.ngZone!.run(() =>
      modal.querySelector<HTMLButtonElement>('#fc-arrange-entry-SimpleInputComponent')!.click()
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const input = modal.querySelector<HTMLInputElement>('#fc-arrange-label')!;
    fixture.ngZone!.run(() => {
      input.focus();
      typeText(input, 'Funding body');
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.ngZone!.run(() => modal.querySelector<HTMLFormElement>('form')!.requestSubmit());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected?.definition.component.config?.label).toBe('@dmpt:funding-body');
    expect(component.selected?.definition.name).toBe('funding_body');
  });

  it('uses friendly arrangement labels, adding secondary names only for indistinguishable destinations', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const configuration = structuredClone(sampleForm) as Draft;
    const tab = (name: string, buttonLabel: string, children: Definition[] = []): Definition => ({
      name,
      component: { class: 'TabContentComponent', config: { componentDefinitions: children } },
      layout: { class: 'TabContentLayout', config: { label: 'Panel heading', buttonLabel } },
    });
    configuration.componentDefinitions.push({
      name: 'mainTab',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            tab('overview', '@field-title', [
              {
                name: 'field_machine_name',
                component: { class: 'SimpleInputComponent', config: { label: 'An answer' } },
              },
            ]),
            tab('one', 'Details'),
            tab('two', 'Details '),
            tab('empty', 'Other details'),
          ],
        },
      },
    });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(configuration)));
    const group = component.roots[0];
    component.select(group);
    fixture.detectChanges();
    expect(page.querySelector('.fc-arrange-actions strong')?.textContent).toBe('Field group 1');
    expect(page.querySelector('#fc-inspector-heading')?.textContent).toBe('Field group 1');
    const open = async (action: 'move' | 'below' | 'remove', node: typeof group) => {
      await fixture.ngZone!.run(() => component.arrange(action, { currentTarget: page } as unknown as Event, node));
      return page.querySelector('dialog')!;
    };
    const field = component.allNodes.find(node => node.definition.name === 'field_machine_name')!;
    let modal = await open('below', field);
    expect(modal.querySelector('header p')?.textContent).toBe('After An answer in Project title');
    modal.dispatchEvent(new Event('cancel', { cancelable: true }));
    modal = await open('move', field);
    const destinations = Array.from(modal.querySelectorAll('input[name=destination]'), radio =>
      radio.parentElement!.textContent!.replace(/\s+/g, ' ').trim()
    );
    expect(destinations).toContain('Top of form');
    expect(destinations).toContain('Other details');
    expect(destinations).toContain('Details (one)');
    expect(destinations).toContain('Details (two)');
    expect(modal.textContent).not.toMatch(/mainTab|field_machine_name|Panel heading/);
    modal.dispatchEvent(new Event('cancel', { cancelable: true }));
    modal = await open('remove', group);
    expect(modal.querySelector('h2')?.textContent).toBe('Remove Field group 1?');
    expect(modal.querySelector('header p')?.textContent).toBe('Top of form');
    expect(modal.textContent).toContain('Project title');
  });

  it('uses the palette name for every unlabelled component in the outline, inspector and lint', () => {
    const configuration: Draft = { name: sampleForm.name, componentDefinitions: [] };
    const definitions = Object.entries(componentCreation).map(([componentClass, palette]) => ({
      item: componentEntry(componentClass, componentClass, { palette }),
      definition: {
        name: componentClass + '-machine-name',
        component: { class: componentClass, config: {} },
      } as Definition,
    }));
    component.catalog = { ...component.catalog!, components: definitions.map(({ item }) => item) };
    const byClass = new Map(definitions.map(({ definition }) => [definition.component.class, definition]));
    for (const { item, definition } of definitions) {
      const slot = item.palette!.slots[0];
      if (slot === 'tabs' || slot === 'panels') {
        const parent = definitions.find(entry => entry.item.palette?.child === item.componentClass)!;
        byClass.get(parent.item.componentClass)!.component.config![slot] = [definition];
      } else configuration.componentDefinitions.push(definition);
    }
    component.editSource(JSON.stringify(configuration));
    const page: HTMLElement = fixture.nativeElement;
    for (const { item, definition } of definitions) {
      const node = component.allNodes.find(node => node.definition.name === definition.name)!;
      const label = item.palette!.name + (item.palette!.child ? '' : ' 1');
      document.getElementById('fc-node-' + node.pointer)!.click();
      fixture.detectChanges();
      expect(page.querySelector('#fc-inspector-heading')?.textContent).withContext(item.componentClass).toBe(label);
      expect(page.querySelector('.fc-inspector-link')?.textContent).toBe('Edit ' + label);
      expect(page.querySelector('[aria-selected=true] .fc-node-name')?.firstChild?.textContent?.trim()).toBe(label);
      expect(component.lintLocation(node.pointer)).toBe(`${label} (${definition.name})`);
    }
  });

  it('exposes one Cancel button in each add step when the Cancel button recipe is available', async () => {
    const opener = fixture.nativeElement.querySelector('#fc-add-root') as HTMLButtonElement;
    await fixture.ngZone!.run(() => component.arrange('root', { currentTarget: opener } as unknown as Event));
    const modal = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const recipe = () => modal.querySelector<HTMLButtonElement>('#fc-arrange-entry-CancelButtonComponent');
    const cancel = () =>
      Array.from(modal.querySelectorAll('button')).filter(button => button.textContent?.trim() === 'Cancel');
    expect(recipe()?.textContent).toContain('Cancel button');
    expect(modal.querySelector('#fc-arrange-entry-SaveButtonComponent')?.textContent).toContain('Save button');
    expect(cancel().length).toBe(1);
    const search = modal.querySelector<HTMLInputElement>('#fc-arrange-search')!;
    const pressTab = (control: HTMLElement, shiftKey = false) =>
      control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
    expect(pressTab(search, true)).toBeFalse();
    expect(document.activeElement).toBe(cancel()[0]);
    expect(pressTab(cancel()[0])).toBeFalse();
    expect(document.activeElement).toBe(search);
    fixture.ngZone!.run(() => recipe()!.click());
    await fixture.whenStable();
    fixture.detectChanges();
    expect(recipe()).toBeNull();
    expect(document.activeElement?.id).toBe('fc-arrange-label');
    expect(cancel().length).toBe(1);
    const label = modal.querySelector<HTMLInputElement>('#fc-arrange-label')!;
    const submit = modal.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const translations = document.createElement('a');
    translations.href = '#translations';
    translations.textContent = 'Configure site translations';
    modal.querySelector('.dialog-body')!.append(translations);
    expect(pressTab(translations)).toBeTrue();
    translations.remove();
    expect(pressTab(label, true)).toBeFalse();
    expect(document.activeElement).toBe(submit);
    expect(pressTab(submit)).toBeFalse();
    expect(document.activeElement).toBe(label);
    cancel()[0].click();
    expect(modal.open).toBeFalse();
    expect(document.activeElement).toBe(opener);
  });

  it('requires an explicit move to a visible and eligible destination', async () => {
    const documentRoot: HTMLElement = fixture.nativeElement;
    const configuration = structuredClone(sampleForm) as Draft;
    configuration.componentDefinitions[0].name = '';
    configuration.componentDefinitions[0].component.config!.componentDefinitions!.push({
      ...groupedField,
      name: 'subtitle',
    });
    configuration.componentDefinitions.push({
      name: 'tabs',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'details',
              component: { class: 'TabContentComponent', config: { componentDefinitions: [] } },
              layout: { class: 'TabContentLayout', config: { buttonLabel: 'Details' } },
            },
          ],
        },
      },
    });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(configuration)));
    const node = component.allNodes.find(item => item.definition.name === 'title')!;
    const open = () =>
      fixture.ngZone!.run(() => component.arrange('move', { currentTarget: documentRoot } as unknown as Event, node));
    await open();
    const modal = documentRoot.querySelector('dialog')!;
    const form = modal.querySelector('form')!;
    const search = modal.querySelector<HTMLInputElement>('input[type=search]')!;
    const move = modal.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const position = modal.querySelector<HTMLSelectElement>('select')!;
    const radio = () =>
      Array.from(modal.querySelectorAll<HTMLInputElement>('input[type=radio]')).find(input =>
        input.parentElement?.textContent?.includes('Details')
      )!;
    const filter = (value: string) => {
      typeText(search, value);
      fixture.detectChanges();
    };
    const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
    const enter = () =>
      search.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        })
      );
    const original = component.source;

    filter('Details');
    expect(modal.querySelector('.hint[role=status]')?.textContent?.trim()).toBe('1 destination available.');
    radio().click();
    fixture.detectChanges();
    expect(move.disabled).toBeFalse();
    expect(modal.querySelector('.move-selection')?.textContent?.trim()).toBe('To Details');
    expect(enter()).toBeFalse();
    expect(component.source).toBe(original);

    filter('A different destination');
    expect(position.value).toBe('');
    expect(position.disabled).toBeTrue();
    expect(move.disabled).toBeTrue();
    expect(modal.querySelector('.move-selection')?.textContent?.trim()).toBe('');
    expect(modal.querySelector('.hint[role=status]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'No selectable destinations.'
    );
    expect(modal.querySelector('#fc-arrange-destination-cleared')?.textContent?.trim()).toBe(
      'The search hid Details and cleared the selection.'
    );
    expect(enter()).toBeFalse();
    submit();
    expect(component.source).toBe(original);
    expect(modal.open).toBeTrue();

    filter('Details');
    expect(radio().checked).toBeFalse();
    radio().click();
    fixture.detectChanges();
    submit();
    expect(modal.open).toBeFalse();
    expect(component.selected?.parent?.definition.name).toBe('details');
    component.undoStructure();
    expect(component.announcement).toContain('Moved Project title back to Field group 1, position 1.');
  });

  it('explains storage, mode, role and static visibility blocks in the move picker', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const section = (name: string, constraints?: Definition['constraints'], visible = true): Definition => ({
      name,
      component: { class: 'TabContentComponent', config: { visible, componentDefinitions: [] } },
      layout: { class: 'TabContentLayout', config: { buttonLabel: name } },
      constraints,
    });
    const configuration: Draft = {
      name: sampleForm.name,
      componentDefinitions: [
        {
          name: 'answer',
          component: { class: 'SimpleInputComponent', config: { label: 'Answer' } },
          constraints: { allowModes: ['view'], authorization: { allowRoles: ['Admin'] } },
        },
        {
          name: 'group',
          component: { class: 'GroupComponent', config: { label: 'Stored group', componentDefinitions: [] } },
        },
        {
          name: 'tabs',
          component: {
            class: 'TabComponent',
            config: {
              tabs: [
                section('Edit section', { allowModes: ['edit'] }),
                section('Restricted section', { authorization: { denyRoles: ['Admin'] } }),
                section('Hidden section', undefined, false),
              ],
            },
          },
        },
      ],
    };
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(configuration)));
    await fixture.ngZone!.run(() =>
      component.arrange('move', { currentTarget: page } as unknown as Event, component.roots[0])
    );
    const modal = page.querySelector('dialog')!;
    const reasonFor = (name: string) => {
      const radio = Array.from(modal.querySelectorAll<HTMLInputElement>('input[type=radio]')).find(input =>
        input.parentElement?.textContent?.includes(name)
      )!;
      expect(radio.disabled).toBeTrue();
      return radio.parentElement?.querySelector('small')?.textContent;
    };
    expect(reasonFor('Stored group')).toBe(
      'Moving into Stored group would change where answers are stored. To use this location, remove the field and add a new one inside it. Answers already saved in records stay with the original field.'
    );
    expect(reasonFor('Edit section')).toBe('This component would be unavailable in View.');
    expect(reasonFor('Restricted section')).toBe(
      'Answer would be unavailable. Hidden from everyone because all allowed roles are denied.'
    );
    expect(reasonFor('Hidden section')).toBe(
      'Answer would be unavailable. Hidden because the parent section “Hidden section” is hidden.'
    );
  });

  it('automatically reveals the moved field while explicit Preview navigation requests focus', fakeAsync(() => {
    component.move(component.roots[0], 1, true);
    const moved = component.selected!;
    component.showTab('preview');
    tick(250);
    fixture.detectChanges();
    const send = spyOn(frame().contentWindow!, 'postMessage');
    previewMessage('ready', { data: {} });
    expect(send.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({
        type: 'revealField',
        name: moved.definition.name,
        pointer: moved.pointer,
      })
    );
    previewMessage('fieldSelected', { pointer: moved.pointer });
    expect(component.previewSelected?.definition).toBe(moved.definition);
    component.focusRecordPreview(moved.definition.name!, moved.pointer);
    expect(send.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({
        type: 'focusField',
        name: moved.definition.name,
        pointer: moved.pointer,
      })
    );
    tick(350);
  }));

  it('duplicates through the deferred arrangement tools and can undo the insertion', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const source = component.allNodes[1];
    component.select(source);
    fixture.detectChanges();
    const opener = page.querySelector<HTMLButtonElement>('#fc-duplicate')!;
    await fixture.ngZone!.run(() =>
      component.arrange('duplicate', { currentTarget: opener } as unknown as Event, source)
    );
    fixture.detectChanges();
    expect(page.querySelector('form-config-arrangement-dialog')).toBeNull();
    expect(component.selected?.definition).toEqual({ ...source.definition, name: 'title_copy' });
    expect(component.announcement).toBe('Duplicated Project title.');
    expect(document.activeElement).toBe(opener);
    fixture.ngZone!.run(() => component.undoStructure());
    fixture.detectChanges();
    expect(source.siblings).toEqual([source.definition]);
  });

  it('suggests a field name during label search and preserves an edited name', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const opener = page.querySelector<HTMLButtonElement>('#fc-add-root')!;
    await fixture.ngZone!.run(() => component.arrange('root', { currentTarget: opener } as unknown as Event));
    const modal = page.querySelector('dialog')!;
    fixture.ngZone!.run(() =>
      modal.querySelector<HTMLButtonElement>('#fc-arrange-entry-SimpleInputComponent')!.click()
    );
    await fixture.whenStable();
    fixture.detectChanges();
    const label = modal.querySelector<HTMLInputElement>('#fc-arrange-label')!;
    for (const query of ['Funding body', 'dmpt:funding-body']) {
      fixture.ngZone!.run(() => typeText(label, query));
      fixture.detectChanges();
      expect(modal.querySelector('code')?.textContent).toBe('funding_body');
      expect(component.draft?.componentDefinitions.some(field => field.name === 'funding_body')).toBeFalse();
    }
    fixture.ngZone!.run(() => label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    fixture.detectChanges();
    expect(label.value).toBe('dmpt:funding-body');
    modal.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(modal.open).toBeTrue();
    Array.from(modal.querySelectorAll('button'))
      .find(button => button.textContent?.trim() === 'Edit field name')!
      .click();
    fixture.detectChanges();
    const name = modal.querySelector<HTMLInputElement>('#fc-arrange-name')!;
    fixture.ngZone!.run(() => {
      typeText(name, 'my_funder');
      typeText(label, 'Updated answer');
    });
    fixture.detectChanges();
    expect(name.value).toBe('my_funder');
    await fixture.whenStable();
  });

  it('applies a checked answer repair as one undoable draft edit', () => {
    const node = component.allNodes[1];
    const rule = {
      name: 'other-source',
      config: { condition: '/source::field.value.changed', target: 'field.disabled', template: 'true' },
    };
    node.definition.expressions = [rule];
    const target = node.pointer + '/expressions/0/config/target';
    const finding = {
      pointer: target,
      owner: node.pointer,
      code: 'disabled-stored-answer',
      message: 'Other source is disabled.',
      severity: 'warning' as const,
      fix: 'make-read-only' as const,
      repair: {
        owner: node.pointer,
        changes: [{ pointer: target, before: 'field.disabled', after: 'component.readonly' }],
      },
    };
    component.findings = [finding];
    component.fix(finding);
    expect(rule.config.target).toBe('component.readonly');
    expect(rule.config.condition).toBe('/source::field.value.changed');
    expect(component.announcement).toContain('included when the form saves');
    component.undoStructure();
    expect(rule.config.target).toBe('field.disabled');
  });

  it('counts grouped warning fields and repairs all disabled answers in one undo', async () => {
    const findings = component.allNodes.slice(1, 3).flatMap(node => {
      const config = (node.definition.component.config ??= {});
      config['disabled'] = true;
      const prefix = node.pointer + '/component/config';
      const repair = {
        owner: node.pointer,
        changes: [
          { pointer: prefix + '/disabled', before: true },
          { pointer: prefix + '/readonly', after: true },
        ],
      };
      return repair.changes.map(({ pointer }): Finding => ({
        pointer,
        owner: node.pointer,
        code: 'disabled-stored-answer',
        severity: 'warning',
        message: 'mainTab / machineName: This field is disabled. Its answer could be lost.',
        fix: 'make-read-only',
        repair,
      }));
    });
    component.checking = false;
    component.findings = findings;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('.fc-lint-heading span')?.textContent).toContain('2 fields with warnings (4 sources)');
    const rows = [...page.querySelectorAll('.fc-lint-list li')];
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('This field is disabled.');
    expect(rows[0].textContent).not.toContain('mainTab');
    const bulk = [...page.querySelectorAll<HTMLButtonElement>('.fc-lint button')].find(
      button => button.textContent?.trim() === 'Make all 2 fields read-only instead'
    )!;
    expect(bulk).toBeTruthy();
    const fields = component.allNodes.slice(1, 3).map(node => node.definition);
    fixture.ngZone!.run(() => bulk.click());
    for (const { component: field } of fields) {
      expect(field.config?.['disabled']).toBeUndefined();
      expect(field.config?.['readonly']).toBeTrue();
    }
    expect(component.structureUndo?.kind).toBe('repair');
    component.undoStructure();
    for (const { component: field } of fields) {
      expect(field.config?.['disabled']).toBeTrue();
      expect(field.config?.['readonly']).toBeUndefined();
    }
  });

  it('keeps naming input and discards a preflight result when the draft changes', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const configuration = structuredClone(sampleForm) as Draft;
    configuration.componentDefinitions.push({
      name: 'reused',
      component: { class: 'ReusableComponent' },
      overrides: { reusableFormName: 'shared' },
    });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(configuration)));
    fixture.detectChanges();
    let resolvePreflight!: (value: FormCheck) => void;
    const check = { findings: [], translations: {} };
    api.validate.and.callFake((_form, _draft, arrangement) =>
      arrangement
        ? new Promise(resolve => {
            resolvePreflight = resolve;
          })
        : Promise.resolve(check)
    );
    const opener = page.querySelector<HTMLButtonElement>('#fc-add-root')!;
    await fixture.ngZone!.run(() => component.arrange('root', { currentTarget: opener } as unknown as Event));
    const modal = page.querySelector('dialog')!;
    fixture.ngZone!.run(() =>
      modal.querySelector<HTMLButtonElement>('#fc-arrange-entry-SimpleInputComponent')!.click()
    );
    await fixture.whenStable();
    fixture.detectChanges();
    const label = modal.querySelector<HTMLInputElement>('#fc-arrange-label')!;
    fixture.ngZone!.run(() => {
      typeText(label, 'New answer');
      label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      modal.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    fixture.detectChanges();
    expect(modal.textContent).toContain('Checking answer bindings');
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(configuration)));
    resolvePreflight(check);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(modal.open).toBeTrue();
    expect(label.value).toBe('New answer');
    expect(modal.textContent).toContain('The draft changed while this check was running');
    expect(component.draft?.componentDefinitions).toEqual(configuration.componentDefinitions);
  });

  it('shows split-label repair, synchronizes the visible value, and suppresses stale lint during checking', async () => {
    const source = structuredClone(sampleForm);
    const field = source.componentDefinitions[0].component.config!.componentDefinitions[0];
    Object.assign(field, { layout: { class: 'DefaultLayout', config: { label: '@missing-key' } } });
    const pointer = '/componentDefinitions/0/component/config/componentDefinitions/0/layout/config/label';
    api.validate.and.resolveTo({
      findings: [
        {
          severity: 'warning',
          code: 'unknown-translation',
          pointer,
          message: 'Missing key.',
        },
      ],
      translations: {},
    });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(source)));
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('#fc-label-mismatch')?.textContent).toContain('Component and layout labels differ');
    expect(page.querySelector('#fc-feedback-label')?.textContent).toContain('Missing key.');
    const sync = Array.from(page.querySelectorAll<HTMLButtonElement>('.fc-inspector button')).find(
      button => button.textContent?.trim() === 'Use this label for both'
    )!;
    sync.click();
    fixture.detectChanges();
    expect(component.selected!.definition.component.config?.label).toBe('@missing-key');
    expect(page.querySelector('#fc-label-mismatch')).toBeNull();
    expect(page.querySelector('#fc-feedback-label')?.textContent).not.toContain('Missing key.');
    expect(page.querySelector('.fc-lint-list')?.textContent ?? '').not.toContain('Missing key.');
  });

  it('guards operation deletion until a save button reference is cleared and requires confirmation', () => {
    const source = structuredClone(sampleForm);
    Object.assign(source.componentDefinitions[1], {
      component: { class: 'SaveButtonComponent', config: { label: 'Submit record', operation: 'submit' } },
    });
    component.editSource(JSON.stringify(source));
    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    component.removeOperation('submit');
    expect(component.operationDeleteError?.message).toContain('Submit record');
    expect(confirm).not.toHaveBeenCalled();
    component.editSaveButton(component.allNodes[2].definition, 'operation', '');
    expect(component.operationDeleteError).toBeUndefined();
    component.removeOperation('submit');
    expect(component.draft?.validationOperations?.['submit']).toBeDefined();
    confirm.and.returnValue(true);
    component.removeOperation('submit');
    expect(component.draft?.validationOperations?.['submit']).toBeUndefined();
  });

  it('omits the none membership controls and ignores attempts to assign them', () => {
    const page: HTMLElement = fixture.nativeElement;
    const node = component.allNodes[1];
    const before = structuredClone(node.definition.model);
    component.select(node);
    fixture.detectChanges();
    expect(page.querySelector('.fc-inspector-groups')?.textContent).not.toContain('none');
    component.showTab('validation');
    fixture.detectChanges();
    expect(page.querySelector('.fc-matrix-scroll thead')?.textContent).not.toContain('none');
    component.setValidatorMembership(component.validators(node.definition)[0], 'none', true);
    expect(node.definition.model).toEqual(before);
  });

  it('styles read-only inspector and built-in group inputs as muted controls', () => {
    const page: HTMLElement = fixture.nativeElement;
    const host = document.createElement('form-config-editor');
    page.before(host);
    host.appendChild(page);
    try {
      const color = (selector: string) => getComputedStyle(page.querySelector(selector)!).backgroundColor;
      component.select(component.allNodes[1]);
      fixture.detectChanges();
      expect(color('#fc-field-model')).not.toBe(color('#fc-field-name'));
      component.showTab('validation');
      fixture.detectChanges();
      const readOnly = Array.from(page.querySelectorAll<HTMLInputElement>('.fc-policy-group input[readonly]'));
      expect(readOnly.length).toBe(4);
      for (const field of readOnly) expect(getComputedStyle(field).backgroundColor).not.toBe(color('#fc-group-name'));
    } finally {
      host.replaceWith(page);
    }
  });

  it('locks built-in group definitions and only deletes unreferenced custom groups after confirmation', () => {
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('validation');
    fixture.detectChanges();
    expect(page.querySelector('#fc-panel-validation')?.textContent).toContain('Everything description');
    expect(page.querySelector('#fc-panel-validation')?.textContent).toContain('No validators description');
    for (const name of ['all', 'none']) {
      for (const field of ['description', 'initialMembership']) {
        const control = document.getElementById(
          component.policyControlId('/validationGroups/' + name + '/' + field)
        ) as HTMLInputElement;
        expect(control?.readOnly).toBeTrue();
      }
    }
    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    component.removeGroup('submit');
    expect(component.groupDeleteError?.message).toContain('Remove references');
    expect(confirm).not.toHaveBeenCalled();
    expect(component.draft?.validationGroups?.['submit']).toBeDefined();
    component.setBlockingMode(component.draft!.validationOperations!['submit'], 'all');
    expect(component.groupDeleteError).toBeUndefined();
    component.groupName = 'unused';
    component.addGroup();
    component.removeGroup('unused');
    expect(component.draft?.validationGroups?.['unused']).toBeDefined();
    confirm.and.returnValue(true);
    component.removeGroup('unused');
    expect(component.draft?.validationGroups?.['unused']).toBeUndefined();
    component.removeGroup('all');
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('renders translated outline rows and supports keyboard navigation and reorder', () => {
    const root: HTMLElement = fixture.nativeElement;
    const rows = () => Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    expect(rows().map(row => row.getAttribute('aria-level'))).toEqual(['1', '2', '1']);
    expect(rows()[1].textContent).toContain('Project title');
    const key = (row: HTMLElement, value: string, altKey = false) =>
      row.dispatchEvent(new KeyboardEvent('keydown', { key: value, altKey, bubbles: true }));
    key(rows()[0], 'ArrowLeft');
    fixture.detectChanges();
    expect(rows().length).toBe(2);
    key(rows()[0], 'ArrowRight');
    fixture.detectChanges();
    key(rows()[0], 'ArrowDown');
    expect(component.selected?.definition.name).toBe('title');
    key(rows()[2], 'ArrowUp', true);
    fixture.detectChanges();
    expect(component.draft?.componentDefinitions.map(item => item.name)).toEqual(['description', 'about']);
    expect(component.source).toContain('"description"');
  });

  it('rejects mangled server translations and finds translated labels in the outline', () => {
    const labels = [
      ['@dmpt-foaf:fundedBy_foaf:Agent', 'fundedBy_foaf.Agent', 'Funding source', 'Funding source'],
      ['@dmpt-foaf:fundedBy_vivo:Grant', 'fundedBy_vivo.Grant', 'Grant number', 'Grant numbers'],
      [
        '@dmpt-vivo:Dataset_dc:source_backups',
        'Dataset_dc.source_backups',
        'backed up',
        'Describe how the data will be backed up',
      ],
    ];
    const browserTranslations = new Map(labels.map(([key, , , translated]) => [key, translated]));
    spyOn(i18n, 't').and.callFake((key, fallback) => browserTranslations.get(key) ?? fallback);
    component.editSource(
      JSON.stringify({
        name: sampleForm.name,
        componentDefinitions: labels.map(([key], index) => ({
          name: 'field' + index,
          component: { class: 'SimpleInputComponent', config: { label: key } },
        })),
      })
    );
    component.translations = Object.fromEntries(labels.map(([key, mangled]) => [key, mangled]));
    const page: HTMLElement = fixture.nativeElement;
    const filter = page.querySelector<HTMLInputElement>('[aria-label="Filter fields"]')!;
    expect(filter.placeholder).toBe('Filter fields');
    expect(document.getElementById(filter.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Search by translated label, field name, component type or @translation-key.'
    );
    for (const [, , search, translated] of labels) {
      typeText(filter, search);
      fixture.detectChanges();
      const rows = page.querySelectorAll<HTMLElement>('[role="treeitem"]');
      expect(rows.length).toBe(1);
      expect(rows[0].querySelector('.fc-node-name')?.firstChild?.textContent?.trim()).toBe(translated);
      rows[0].click();
      fixture.detectChanges();
      expect(page.querySelector('.fc-inspector')?.textContent).toContain(translated);
    }
  });

  it('moves focus immediately through consecutive tree arrow keys', () => {
    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[role="treeitem"]'));
    rows[0].focus();
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    press('ArrowDown');
    expect(document.activeElement).toBe(rows[1]);
    press('ArrowDown');
    expect(document.activeElement).toBe(rows[2]);
    press('ArrowUp');
    expect(document.activeElement).toBe(rows[1]);
    expect(component.selected?.definition.name).toBe('title');
  });

  it('names the inspector jump and moves focus to the selected field heading', () => {
    const page: HTMLElement = fixture.nativeElement;
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    const jump = page.querySelector<HTMLButtonElement>('.fc-inspector-link')!;
    const heading = page.querySelector<HTMLElement>('#fc-inspector-heading')!;
    const scrollIntoView = spyOn(heading, 'scrollIntoView');
    expect(jump.textContent?.trim()).toBe('Edit Project title');
    expect(jump.closest('.fc-tree-wrap')).toBe(page.querySelector('.fc-tree')?.parentElement ?? null);
    for (const selector of ['[aria-label="Filter fields"]', '#fc-add-root', '#fc-tree-keys']) {
      expect(page.querySelector(selector)?.closest('.fc-tree-wrap')).toBeNull();
    }
    jump.click();
    expect(document.activeElement).toBe(heading);
    expect(scrollIntoView).toHaveBeenCalledWith(jasmine.objectContaining({ behavior: 'instant' }));
    component.editName(component.allNodes[2].definition, 'pdf');
    component.select(component.allNodes[2]);
    fixture.detectChanges();
    expect(jump.textContent?.trim()).toBe('Edit Text area 1');
  });

  it('places arrangement actions after the tree and before the inspector shortcut', () => {
    const page: HTMLElement = fixture.nativeElement;
    const tree = page.querySelector('.fc-tree')!;
    expect(tree.nextElementSibling?.classList.contains('fc-arrange-actions')).toBeTrue();
    expect(tree.nextElementSibling?.nextElementSibling?.classList.contains('fc-inspector-shortcut')).toBeTrue();
    expect(getComputedStyle(page.querySelector('.fc-inspector-shortcut')!).position).toBe('static');
  });

  it('keeps focus on the moved treeitem through repeated reorders of an expanded group and a leaf', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const row = (index: number) => page.querySelector<HTMLElement>(`[id="fc-node-/componentDefinitions/${index}"]`)!;
    const move = async (key: string, index: number, name: string) => {
      fixture.ngZone!.run(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }));
      });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(row(index));
      expect(document.activeElement?.textContent).toContain(name);
    };

    row(0).focus();
    await move('ArrowDown', 1, 'about');
    expect(row(1).getAttribute('aria-expanded')).toBe('true');
    expect(row(1).nextElementSibling?.textContent).toContain('Project title');
    await move('ArrowUp', 0, 'about');

    row(1).focus();
    await move('ArrowUp', 0, 'description');
    await move('ArrowDown', 1, 'description');
  });

  it('selects and focuses the next or previous tab with horizontal arrow keys', () => {
    const page: HTMLElement = fixture.nativeElement;
    const structure = page.querySelector<HTMLButtonElement>('#fc-tab-structure')!;
    const validation = page.querySelector<HTMLButtonElement>('#fc-tab-validation')!;
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      fixture.detectChanges();
      expect(event.defaultPrevented).toBeTrue();
    };

    structure.focus();
    press('ArrowRight');
    expect(document.activeElement).toBe(validation);
    expect(validation.getAttribute('aria-selected')).toBe('true');
    expect(validation.tabIndex).toBe(0);
    expect(structure.tabIndex).toBe(-1);
    expect(page.querySelector<HTMLElement>('#fc-panel-validation')?.hidden).toBeFalse();
    press('ArrowLeft');
    expect(document.activeElement).toBe(structure);
    expect(structure.getAttribute('aria-selected')).toBe('true');
  });

  it('waits to focus a matrix field until its structure panel is shown', async () => {
    const page = fixture.nativeElement as HTMLElement;
    page.querySelector<HTMLButtonElement>('#fc-tab-validation')!.click();
    fixture.detectChanges();
    const field = page.querySelector<HTMLButtonElement>('.fc-matrix-scroll .fc-link')!;
    field.focus();
    fixture.ngZone!.run(() => field.click());
    expect(document.activeElement).toBe(field);
    expect(component.tab).toBe('structure');
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve));
    expect(document.activeElement?.id).toBe('fc-validator-0');
  });

  it('keeps JSON and guided edits in sync and reports a parse error without discarding the draft', () => {
    component.editSource('{');
    expect(component.sourceError).toContain('Invalid JSON');
    expect(component.draft?.name).toBe('dataset');
    const next = structuredClone(sampleForm);
    next.componentDefinitions[0].name = 'project';
    component.editSource(JSON.stringify(next));
    expect(component.selected?.definition.name).toBe('project');
    component.editLabel(component.allNodes[1].definition, 'New label');
    expect(
      JSON.parse(component.source).componentDefinitions[0].component.config.componentDefinitions[0].component.config
        .label
    ).toBe('New label');
    component.computeDiff('saved');
    expect(component.diff?.some(change => change.pointer.endsWith('/label'))).toBeTrue();
  });

  it('shows the syntax error location in the JSON drawer even when the browser omits the offset', async () => {
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLButtonElement>('#fc-toggle-source')!.click();
    fixture.detectChanges();
    const editor = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
    const feedback = page.querySelector<HTMLElement>('#fc-source-feedback')!;
    typeText(editor, '{\n  "name": "@",\n  "label": @\n}');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(feedback.textContent?.trim()).toMatch(/^Invalid JSON at line 3, column 12: Unexpected token/);

    typeText(editor, '{\n  "name": "sample",\n}');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(feedback.textContent?.trim()).toMatch(/^Invalid JSON at line 3, column 1: /);

    typeText(editor, 'tru');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(feedback.textContent?.trim()).toMatch(/^Invalid JSON at line 1, column 4: /);
  });

  it('opens paused JSON at the parse error caret and scrolls to the line', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const editor = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
    page.querySelector<HTMLButtonElement>('#fc-toggle-source')!.click();
    fixture.detectChanges();
    editor.style.lineHeight = '20px';
    editor.style.width = '260px';
    editor.style.fontFamily = 'monospace';
    const prefix = '{\n' + '\n'.repeat(200) + '\t' + ' '.repeat(200) + '"name": ';
    typeText(editor, prefix + '@\n' + '\n'.repeat(200) + '}');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-source-drawer button')!.click();
    fixture.detectChanges();
    const opener = page.querySelector<HTMLButtonElement>('#fc-panel-structure .fc-paused button')!;
    const goToLine = [...page.querySelectorAll<HTMLButtonElement>('#fc-source-drawer button')].find(
      button => button.textContent?.trim() === 'Go to line 202'
    )!;
    for (const trigger of [opener, goToLine]) {
      editor.setSelectionRange(0, 0);
      editor.scrollTop = 0;
      editor.scrollLeft = 0;
      fixture.ngZone!.run(() => trigger.click());
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(editor);
      expect(component.sourceProblem?.offset).toBe(prefix.length);
      expect(editor.selectionStart).toBe(prefix.length);
      expect(editor.selectionEnd).toBe(prefix.length);
      expect(editor.scrollTop).toBeGreaterThan(3000);
      expect(editor.scrollLeft).toBeGreaterThan(1000);
    }
  });

  it('pauses the workbench when deeply nested invalid JSON exceeds the diagnostic parser’s stack', () => {
    component.editSource('['.repeat(20_000) + '@');
    expect(component.sourceError).toContain('Invalid JSON');
    expect(component.workbenchDisabled).toBeTrue();
  });

  it('pauses outline navigation for invalid source and restores the roving tab stop once repaired', () => {
    const page: HTMLElement = fixture.nativeElement;
    const source = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
    const tree = page.querySelector<HTMLElement>('[role="tree"]')!;
    const filters = page.querySelector<HTMLElement>('.fc-filters')!;
    const hint = page.querySelector<HTMLElement>('#fc-tree-keys')!;
    component.sourceOpen = true;
    fixture.detectChanges();
    const validSource = source.value;

    typeText(source, '{');
    fixture.detectChanges();
    expect(filters.querySelector('input')?.matches(':disabled')).toBeTrue();
    expect(filters.querySelector('button')?.matches(':disabled')).toBeTrue();
    expect(tree.getAttribute('aria-disabled')).toBe('true');
    expect(tree.querySelector('[tabindex="0"]')).toBeNull();
    expect(hint.hidden).toBeTrue();

    typeText(source, validSource);
    fixture.detectChanges();
    expect(tree.hasAttribute('aria-disabled')).toBeFalse();
    expect(tree.querySelectorAll('[tabindex="0"]').length).toBe(1);
    expect(tree.getAttribute('aria-describedby')).toBe(hint.id);
    expect(hint.hidden).toBeFalse();
  });

  it('keeps an invalid raw expression draft when its applied rules change', () => {
    const definition = component.allNodes[1].definition;
    component.inspectorJson(definition, 'expressions', '[');
    component.clearExpressionText(definition);
    expect(component.textValue(definition, 'expressions', '[]')).toBe('[');
  });

  it('pauses each panel’s controls and provides a focusable path back to the invalid JSON', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const toolbar = page.querySelector<HTMLButtonElement>('#fc-toggle-source')!;
    const source = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
    toolbar.click();
    fixture.detectChanges();
    const validSource = source.value;
    typeText(source, '{');
    fixture.detectChanges();

    expect(toolbar.matches(':disabled')).toBeFalse();
    expect(source.matches(':disabled')).toBeFalse();
    const close = page.querySelector<HTMLButtonElement>('#fc-source-drawer button')!;
    for (const [tab, target] of [
      ['structure', '.fc-tree [role="treeitem"]'],
      ['validation', '.fc-matrix-scroll'],
      ['preview', '#fc-test-reason'],
    ]) {
      close.click();
      fixture.detectChanges();
      const button = page.querySelector<HTMLButtonElement>(`#fc-tab-${tab}`)!;
      const panel = page.querySelector<HTMLElement>(`#fc-panel-${tab}`)!;
      button.focus();
      button.click();
      fixture.detectChanges();
      expect(panel.hidden).toBeFalse();
      expect(panel.closest('[inert]')).toBeNull();
      expect(panel.getAttribute('aria-labelledby')).toBe(button.id);
      const content = panel.querySelector<HTMLElement>('.fc-panel-content')!;
      expect(content.inert).toBeTrue();
      const focusTarget = content.querySelector<HTMLElement>(target)!;
      focusTarget.focus();
      expect(document.activeElement).toBe(button);
      const status = panel.querySelector<HTMLElement>('.fc-paused [role="status"]')!;
      expect(status.closest('[inert], .fc-sr-only')).toBeNull();
      expect(status.textContent).toContain('the form JSON is invalid');
      const open = panel.querySelector<HTMLButtonElement>('.fc-paused button')!;
      expect(open.closest('[inert]')).toBeNull();
      expect(open.disabled).toBeFalse();
      expect(open.textContent?.trim()).toBe('Open JSON');
      expect(component.sourceOpen).toBeFalse();
      fixture.ngZone!.run(() => open.click());
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.sourceOpen).toBeTrue();
      expect(document.activeElement).toBe(source);
    }

    typeText(source, validSource);
    fixture.detectChanges();
    expect(page.querySelectorAll('.fc-panel-content[inert], .fc-paused button').length).toBe(0);
    page.querySelector<HTMLButtonElement>('#fc-tab-validation')!.click();
    fixture.detectChanges();
    const matrix = page.querySelector<HTMLElement>('.fc-matrix-scroll')!;
    matrix.focus();
    expect(document.activeElement).toBe(matrix);
  });

  it('restores focus to Open JSON while paused and to the active tab after repair', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const tab = page.querySelector<HTMLButtonElement>('#fc-tab-validation')!;
    tab.click();
    const validSource = component.source;
    component.editSource('{');
    fixture.detectChanges();
    const opener = page.querySelector<HTMLButtonElement>('#fc-panel-validation .fc-paused button')!;
    const editor = page.querySelector<HTMLTextAreaElement>('#fc-source')!;
    const open = async () => {
      fixture.ngZone!.run(() => opener.click());
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(editor);
    };

    await open();
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(component.sourceOpen).toBeFalse();
    expect(document.activeElement).toBe(opener);

    await open();
    typeText(editor, validSource);
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-source-drawer button')!.click();
    fixture.detectChanges();
    expect(component.sourceOpen).toBeFalse();
    expect(document.activeElement).toBe(tab);
  });

  it('keeps focus on the toolbar toggle when it closes JSON opened from a paused panel', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const toolbar = page.querySelector<HTMLButtonElement>('#fc-toggle-source')!;
    toolbar.click();
    fixture.detectChanges();
    typeText(page.querySelector<HTMLTextAreaElement>('#fc-source')!, '{');
    toolbar.click();
    fixture.detectChanges();
    const opener = page.querySelector<HTMLButtonElement>('#fc-panel-structure .fc-paused button')!;
    fixture.ngZone!.run(() => opener.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('fc-source');

    toolbar.focus();
    toolbar.click();
    fixture.detectChanges();
    expect(component.sourceOpen).toBeFalse();
    expect(document.activeElement).toBe(toolbar);
  });

  it('leaves the sample drawer open when Escape is pressed in the paused Preview panel', () => {
    const page: HTMLElement = fixture.nativeElement;
    const tab = page.querySelector<HTMLButtonElement>('#fc-tab-preview')!;
    tab.click();
    component.sampleOpen = true;
    component.editSource('{');
    fixture.detectChanges();
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(component.sampleOpen).toBeTrue();
    expect(document.activeElement).toBe(tab);
  });

  it('shows the readable matrix label before the configuration identifier', () => {
    component.showTab('validation');
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const row = page.querySelector('.fc-matrix-scroll tbody tr')!;
    expect(row.querySelector('th button')?.textContent?.trim()).toContain('Project title');
    expect([...row.querySelectorAll('th .fc-field-identifier')].map(element => element.textContent)).toEqual([
      'Field group 1',
      'title',
    ]);
    expect(row.querySelector('td input[aria-label^="submit for "]')?.getAttribute('aria-label')).toBe(
      'submit for Project title, Required value (rule 1), Field group 1, title'
    );
    expect(
      row.querySelector('td input[aria-label^="submit for "] + .fc-matrix-group[aria-hidden="true"]')?.textContent
    ).toBe('submit');
  });

  it('keeps the focused matrix cell in view and corrects page scroll only for sticky headings', async () => {
    component.showTab('validation');
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const heading = page.querySelector<HTMLElement>('.fc-matrix-scroll thead th:nth-child(4)')!;
    const cell = page.querySelector<HTMLTableCellElement>('.fc-matrix-cell:has(input[aria-label^="submit for "])')!;
    const input = cell.querySelector('input')!;
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    // Headless Chrome can update activeElement without firing focus in an inactive window.
    // Let any native focus scroll finish, then exercise the template listener for both headings.
    heading.style.position = 'static';
    input.focus();
    await nextFrame();
    expect(document.activeElement).toBe(input);

    spyOn(heading, 'getBoundingClientRect').and.returnValue(new DOMRect(0, -320, 80, 30));
    const scrollIntoView = spyOn(cell, 'scrollIntoView');
    const scroll = spyOn(window as { scrollBy(options: ScrollToOptions): void }, 'scrollBy');
    input.dispatchEvent(new FocusEvent('focus'));
    await nextFrame();
    expect(scrollIntoView).toHaveBeenCalledOnceWith({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
    expect(scroll).not.toHaveBeenCalled();

    heading.style.position = 'sticky';
    input.dispatchEvent(new FocusEvent('focus'));
    await nextFrame();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scroll).toHaveBeenCalledOnceWith({ top: -324, behavior: 'instant' });
  });

  it('shows a muted placeholder in the draft column for a removed value', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    delete draft.componentDefinitions[0].component.config!.componentDefinitions![0].component.config!.label;
    component.editSource(JSON.stringify(draft));
    component.showDiff();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const row = page.querySelector('#fc-diff tbody tr')!;
    expect(page.querySelector('#fc-diff')?.getAttribute('aria-label')).toBe('Configuration diff');
    expect(row.querySelector('th')?.textContent).toContain('Project title › Label or localization key');
    expect(row.querySelector('th small code')?.textContent).toBe(
      '/componentDefinitions/0/component/config/componentDefinitions/0/component/config/label'
    );
    expect(row.querySelector('td pre')?.textContent).toBe('"@field-title"');
    expect(row.querySelector('td:last-child .fc-muted')?.textContent).toBe('(not set)');
  });

  it('uses the inspector label for diff array entries and the decoded key for other properties', () => {
    const saved = structuredClone(sampleForm) as Draft;
    const field = saved.componentDefinitions[1];
    field.component.config = {};
    field.constraints = { authorization: { denyRoles: ['Researcher'] } };
    component.detail = { ...detail(), configuration: saved };
    const draft = structuredClone(saved);
    draft.componentDefinitions[1].constraints!.authorization!.denyRoles!.push('Admin');
    Object.assign(draft.componentDefinitions[1].component.config!, { 'unknown/key~': true });
    component.editSource(JSON.stringify(draft));
    component.computeDiff('saved');
    expect(component.diff?.map(change => change.property)).toEqual(['unknown/key~', 'Denied roles']);
  });

  it('shows every input field and filters independently editable validator rows', () => {
    component.showTab('validation');
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const matrix = () => Array.from(page.querySelectorAll('.fc-matrix-scroll tbody tr'));
    expect(matrix().length).toBe(3);
    expect(matrix()[2].textContent).toContain('No validators');
    const [required, length] = component.matrix.filter(row => row.validator).map(row => row.validator);
    expect(component.validatorMembership(required!, 'submit')).toBeTrue();
    expect(component.validatorMembership(length!, 'submit')).toBeFalse();
    (matrix()[1].querySelector('input[aria-label^="submit for "]') as HTMLInputElement).click();
    expect(matrix()[1].querySelector('input[aria-label*="Built-in all"]')).toBeNull();
    expect(required!.groups).toEqual({ include: ['submit'] });
    expect(length!.groups).toEqual({ include: ['submit'] });
    component.matrixSearch = 'maximum';
    fixture.detectChanges();
    expect(matrix().length).toBe(1);
    expect(matrix()[0].textContent).toContain('Maximum length');
    typeText(
      page.querySelector<HTMLInputElement>('#fc-matrix-heading ~ input, #fc-panel-validation input[type=search]')!,
      ''
    );
    component.matrixFilter = 'without';
    fixture.detectChanges();
    expect(matrix().length).toBe(1);
    expect(matrix()[0].textContent).toContain('description');
  });

  it('reveals a filtered field from lint and moves focus to the expression after a quick fix', async () => {
    const config = structuredClone(sampleForm);
    const field = config.componentDefinitions[0].component.config?.componentDefinitions?.[0];
    Object.assign(field!, { expressions: [{ name: 'ready', config: { runOnFormReady: false } }] });
    component.editSource(JSON.stringify(config));
    const finding: Finding = {
      severity: 'warning',
      code: 'browser-only-expression',
      pointer: '/componentDefinitions/0/component/config/componentDefinitions/0/expressions/0',
      message: 'Enable on form ready',
      fix: 'enable-form-ready',
    };
    component.findings = [finding];
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const lint = page.querySelector('.fc-lint-list li')!;
    expect(lint.querySelector('strong')?.textContent).toBe('Field group 1 / Project title');
    expect(lint.querySelector('details code')?.textContent).toBe(finding.pointer);
    expect(lint.querySelector('details')?.open).toBeFalse();
    expect(lint.querySelector('button')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Show location for Field group 1 / Project title'
    );
    component.search = 'unrelated';
    component.showTab('validation');
    component.jump(finding);
    expect(component.tab).toBe('structure');
    expect(component.selected?.definition.name).toBe('title');
    expect(component.search).toBe('');
    component.checking = false;
    fixture.ngZone!.run(() => component.fix(finding));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.source).toContain('"runOnFormReady": true');
    expect(page.querySelector('#fc-rule-0')?.getAttribute('aria-expanded')).toBe('true');
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(document.activeElement?.id).toBe('fc-rule-0');
    expect(component.announcement).toBe('Expression enabled on form ready.');
  });

  it('explains advisory validation in terms of saving', () => {
    component.showTab('validation');
    fixture.detectChanges();
    const guidance = (fixture.nativeElement as HTMLElement).querySelector('#fc-panel-validation .fc-guidance');
    expect(guidance?.textContent).toContain('can show suggestions and also run as a blocking check');
  });

  it('separates an operation key from its label in the summary', () => {
    const [name, operation] = component.operations[0];
    operation.label = 'Submit review';
    component.showTab('validation');
    fixture.detectChanges();
    const summary = (fixture.nativeElement as HTMLElement).querySelector('.fc-operation summary')!;
    expect(summary.textContent?.trim()).toBe('Submit review (' + name + ')');
  });

  it('clears and restores the live region when the same announcement repeats', async () => {
    fixture.autoDetectChanges();
    const region = (fixture.nativeElement as HTMLElement).querySelector('[aria-live="polite"]')!;
    const message = 'Removed item 1 from Funding source';
    fixture.ngZone!.run(() => component.announce(message));
    fixture.detectChanges();
    expect(region.textContent).toBe(message);
    fixture.ngZone!.run(() => component.announce(message));
    fixture.detectChanges();
    expect(region.textContent).toBe('');
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(region.textContent).toBe(message);
  });

  it('uses the simulated role, stage and unsaved sample when running server validation', async () => {
    const response: ValidationTest = {
      status: 'resolved',
      mode: 'shadow',
      shouldBlock: false,
      diagnostics: [
        { code: 'warning', severity: 'warning', message: 'A browser expression was skipped.' },
        { code: 'error', severity: 'error', message: 'A validator could not be configured.' },
        { code: 'info', severity: 'info', message: 'An informational diagnostic.' },
      ],
      blockingErrors: [
        {
          field: 'vivo:Dataset_dc:source_backups',
          class: 'required',
          message: 'validator-error-required',
          lineagePaths: { dataModel: ['vivo:Dataset_dc:source_backups'] },
        },
      ],
      advisoryErrors: [{ field: 'title', code: 'required', message: 'Add a description.' }],
      effectiveGroups: ['submit'],
      advisoryGroups: ['advisory'],
    };
    api.test.and.resolveTo(response);
    fixture.ngZone!.run(() => component.showTab('preview'));
    await previewReady({ about: { title: '' } });
    component.role = 'Librarians';
    component.operation = 'submit';
    component.targetStep = 'review';
    await component.runTest();
    expect(api.test).toHaveBeenCalledWith(
      'dataset',
      jasmine.objectContaining({
        operation: 'submit',
        recordType: 'dataset',
        stage: 'draft',
        targetStep: 'review',
        role: 'Librarians',
        metadata: { about: { title: '' } },
      })
    );
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const results = Array.from(page.querySelectorAll('.fc-test-results .fc-result'));
    expect(results[0].textContent).toBe(
      '1 required field is missing. The server is reporting these checks without blocking saves. 1 suggestion.'
    );
    expect(results[1].textContent).toContain('Validation checks reported by the server');
    expect(results[1].querySelectorAll('li').length).toBe(1);
    expect(page.querySelector('.fc-test-results')?.hasAttribute('aria-live')).toBeFalse();
    expect(page.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent).toBe(
      '1 required field is missing. The server is reporting these checks without blocking saves. 1 suggestion.'
    );
    await fixture.whenStable();
    fixture.detectChanges();
    const previewLabel = 'Dataset source backups';
    const previewJump = results[1].querySelector<HTMLButtonElement>('li button.fc-finding-field')!;
    expect(previewJump.textContent).toBe(previewLabel);
    expect(previewJump.closest('li')?.textContent?.replace(/\s+/g, ' ')).toContain(
      previewLabel + ' This field requires a value.'
    );
    expect(results[1].querySelector('li small.fc-muted')).toBeNull();
    expect(results[1].textContent).toContain('This field requires a value.');
    expect(results[2].textContent).toContain('A validator could not be configured.');
    expect(results[2].classList).toContain('fc-error');
    expect(results[3].textContent).toContain('A browser expression was skipped.');
    expect(results[3].classList).toContain('fc-warning');
    expect(results[4].textContent).toContain('An informational diagnostic.');
    expect(results[4].classList).not.toContain('fc-error');
    expect(results[5].textContent).toContain('Add a description.');
    const inspectorJump = results[5].querySelector<HTMLButtonElement>('li button.fc-finding-field')!;
    expect(inspectorJump.textContent).toBe('Project title');
    expect(results[5].querySelector('li small.fc-muted')).toBeNull();
    expect(previewJump.type).toBe('button');
    expect(previewJump.tabIndex).toBe(0);
    const send = spyOn(frame().contentWindow!, 'postMessage');
    previewJump.click();
    expect(send.calls.mostRecent().args as unknown[]).toEqual([
      jasmine.objectContaining({
        type: 'focusField',
        name: 'vivo:Dataset_dc:source_backups',
      }),
      location.origin,
    ]);
    expect(component.testResult).toBe(response);

    api.test.and.resolveTo({ ...response, blockingErrors: [] });
    await component.runTest();
    fixture.detectChanges();
    expect(page.textContent).not.toContain('Findings that would block under enforcement');
    expect(component.announcement).toBe('The server would allow this operation. 1 suggestion.');
    fixture.ngZone!.run(() => {
      inspectorJump.click();
      previewMessage('fieldFocus', { name: 'title', found: false, request: 2 });
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.tab).toBe('structure');
    expect(component.selected?.definition.name).toBe('title');
    expect(document.activeElement).toBe(page.querySelector('[role="treeitem"][aria-selected="true"]'));
  });

  it('uses the validator configuration lineage for the same finding label in edit and view', async () => {
    const issue = {
      field: 'title',
      pointer: '/fields/1',
      lineagePaths: {
        formConfig: ['componentDefinitions', 0, 'component', 'config', 'componentDefinitions', '0', 'model', 'config'],
      },
      message: 'validator-error-required',
    };
    api.test.and.resolveTo({
      status: 'resolved',
      mode: 'enforce',
      shouldBlock: true,
      diagnostics: [],
      blockingErrors: [issue],
      advisoryErrors: [],
      effectiveGroups: ['all'],
      advisoryGroups: [],
    });
    const page: HTMLElement = fixture.nativeElement;
    fixture.ngZone!.run(() => component.showTab('preview'));
    for (const mode of ['edit', 'view'] as const) {
      component.mode = mode;
      fixture.ngZone!.run(() => component.previewContextChanged());
      await previewReady();
      await component.runTest();
      fixture.detectChanges();
      const finding = page.querySelector('.fc-test-results li')!;
      expect(finding.querySelector('button.fc-finding-field')?.textContent).toBe('Project title');
      expect(finding.textContent?.replace(/\s+/g, ' ')).toContain('Project title This field requires a value.');
    }
  });

  it('announces retired and unchecked answers alongside missing fields and suggestions', async () => {
    const retired = {
      field: 'title',
      class: 'required',
      reason: 'retired-choice' as const,
      message: 'This answer is retired. Choose an available option.',
    };
    const result: ValidationTest = {
      status: 'resolved',
      mode: 'enforce',
      shouldBlock: true,
      diagnostics: [],
      blockingErrors: [
        retired,
        retired,
        { field: 'confirmed', class: 'requiredTrue', message: 'This checkbox must be checked.' },
        { field: 'description', class: 'required', message: 'This field requires a value.' },
        { field: 'email', class: 'email', params: { required: true }, message: 'Enter a valid email.' },
      ],
      advisoryErrors: [{ field: 'notes', class: 'required', message: 'Add notes.' }],
      effectiveGroups: [],
      advisoryGroups: [],
    };
    api.test.and.resolveTo(result);
    fixture.ngZone!.run(() => component.showTab('preview'));
    await previewReady();
    await component.runTest();
    fixture.detectChanges();

    const page: HTMLElement = fixture.nativeElement;
    const summary = page.querySelector('.fc-test-results .fc-result')?.textContent;
    expect(summary).toBe(
      'Project title — This answer is retired. Choose an available option. ' +
        'Confirmed — This checkbox must be checked. 1 required field is missing. ' +
        '1 validation check failed. The server would block this operation. 1 suggestion.'
    );
    expect(page.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent).toBe(summary);
    expect(
      component.simulationSummary({ ...result, shouldBlock: false, blockingErrors: [], advisoryErrors: [retired] })
    ).toBe(
      'The server would allow this operation. 1 suggestion. Project title — This answer is retired. Choose an available option.'
    );
    api.test.and.resolveTo({ ...result, shouldBlock: false, blockingErrors: [], advisoryErrors: [] });
    await component.runTest();
    fixture.detectChanges();
    expect(page.querySelector('.fc-test-results .fc-result')?.textContent).toBe(
      'The server would allow this operation.'
    );
  });

  it('shows and announces the View fallback until the next tree selection', async () => {
    api.test.and.resolveTo({
      status: 'resolved',
      mode: 'enforce',
      shouldBlock: true,
      diagnostics: [],
      blockingErrors: [{ field: 'title', message: 'validator-error-required' }],
      advisoryErrors: [],
      effectiveGroups: ['all'],
      advisoryGroups: [],
    });
    component.mode = 'view';
    fixture.ngZone!.run(() => component.showTab('preview'));
    await previewReady();
    await component.runTest();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    fixture.ngZone!.run(() => {
      page.querySelector<HTMLButtonElement>('.fc-test-results button.fc-finding-field')!.click();
      previewMessage('fieldFocus', { name: 'title', found: false, request: 1 });
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.tab).toBe('structure');
    expect(component.selected?.definition.name).toBe('title');
    fixture.detectChanges();
    const row = page.querySelector('[role="treeitem"][aria-selected="true"]')!;
    expect(document.activeElement).toBe(row);
    const message = 'Project title is not shown in View mode. Opened it in Structure & Fields.';
    const note = page.querySelector<HTMLElement>('.fc-inspector-head .fc-view-fallback')!;
    expect(note.innerText).toBe(message);
    expect(note.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    const phoneNotice = page.querySelector('#fc-phone-view-fallback')!;
    expect(phoneNotice.textContent).toBe(message);
    expect(phoneNotice.closest('[role="treeitem"], [aria-hidden="true"]')).toBeNull();
    expect(page.querySelector('.fc-inspector-link')?.getAttribute('aria-describedby')).toBe(phoneNotice.id);
    expect(page.querySelector('[aria-live="polite"]')?.textContent).toBe(message);
    const host = document.createElement('form-config-editor');
    host.style.width = '320px';
    page.before(host);
    host.append(page);
    try {
      const background = (element: Element) => getComputedStyle(element).backgroundColor;
      expect(background(phoneNotice)).toBe('rgb(239, 246, 255)');
      expect(background(phoneNotice.parentElement!)).toBe('rgb(255, 255, 255)');
      expect(background(page.querySelector('.fc-inspector-link')!)).toBe('rgb(255, 255, 255)');
    } finally {
      host.replaceWith(page);
    }
    page.querySelector<HTMLElement>('[role="treeitem"]:not([aria-selected="true"])')!.click();
    fixture.detectChanges();
    expect(page.querySelector('.fc-view-fallback')).toBeNull();
  });

  it('restores the default sample in the open drawer and sends it for validation', async () => {
    const sample = { title: 'Default title' };
    api.test.and.resolveTo({
      status: 'resolved',
      mode: 'shadow',
      shouldBlock: false,
      diagnostics: [],
      blockingErrors: [],
      advisoryErrors: [],
      effectiveGroups: [],
      advisoryGroups: [],
    });
    const page: HTMLElement = fixture.nativeElement;
    fixture.ngZone!.run(() => component.showTab('preview'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const toggle = page.querySelector<HTMLButtonElement>('#fc-toggle-sample')!;
    const reset = [...page.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Reset sample answers'
    )!;
    const editor = page.querySelector<HTMLTextAreaElement>('#fc-sample-input')!;
    toggle.click();
    fixture.detectChanges();
    typeText(editor, '{"title":"Edited title"}');
    fixture.detectChanges();
    expect(editor.value).toContain('Edited title');

    fixture.ngZone!.run(() => reset.click());
    await previewReady(sample);
    fixture.detectChanges();
    expect(component.sampleOpen).toBeTrue();
    expect(component.sampleSource).toBe(component.json(sample));
    expect(editor.value).toBe(component.json(sample));
    await component.runTest();
    expect(api.test).toHaveBeenCalledOnceWith('dataset', jasmine.objectContaining({ metadata: sample }));
    toggle.click();
    fixture.detectChanges();
    toggle.click();
    fixture.detectChanges();
    expect(editor.value).toBe(component.json(sample));
  });

  it('locates sample JSON syntax errors and preserves invalid edits when reopening the drawer', async () => {
    const page: HTMLElement = fixture.nativeElement;
    fixture.ngZone!.run(() => component.showTab('preview'));
    await fixture.whenStable();
    fixture.detectChanges();
    const toggle = page.querySelector<HTMLButtonElement>('#fc-toggle-sample')!;
    const editor = page.querySelector<HTMLTextAreaElement>('#fc-sample-input')!;
    const feedback = page.querySelector<HTMLElement>('#fc-sample-error')!;
    const invalid = '{\n  "title":\n    @\n}';
    toggle.click();
    fixture.detectChanges();
    typeText(editor, invalid);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(feedback.textContent).toMatch(/^Invalid JSON at line 3, column 5: /);
    toggle.click();
    fixture.detectChanges();
    toggle.click();
    fixture.detectChanges();
    expect(editor.value).toBe(invalid);
    expect(editor.getAttribute('aria-invalid')).toBe('true');

    typeText(editor, '[]');
    fixture.detectChanges();
    expect(feedback.textContent).toBe('Enter sample record metadata as a JSON object.');
  });

  it('saves with the loaded revision and clears dirty state on success', async () => {
    component.select(component.roots[1]);
    component.editName(component.selected!.definition, 'project');
    api.save.and.callFake(async (_name, _revision, configuration) => ({
      ...detail(),
      configuration,
      revision: 'next',
    }));
    await component.save();
    expect(api.save).toHaveBeenCalledWith('dataset', 'revision', jasmine.any(Object));
    expect(component.dirty).toBeFalse();
    expect(component.detail?.revision).toBe('next');
  });

  it('confirms and discards edits to a database form and focuses the form picker', async () => {
    const databaseForm = { ...detail(), source: 'database' as const, defaultConfiguration: undefined };
    api.get.and.resolveTo(databaseForm);
    await component.loadForm(databaseForm.name);
    component.select(component.roots[1]);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const discard = page.querySelector<HTMLButtonElement>('#fc-discard')!;
    typeText(page.querySelector<HTMLInputElement>('#fc-field-name')!, 'edited');
    fixture.detectChanges();
    expect(discard.disabled).toBeFalse();

    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    discard.click();
    expect(component.dirty).toBeTrue();
    expect(api.get).toHaveBeenCalledTimes(2);

    confirm.and.returnValue(true);
    discard.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.save).not.toHaveBeenCalled();
    expect(component.dirty).toBeFalse();
    expect(component.selected).toBeUndefined();
    expect(document.activeElement?.id).toBe('fc-form');
    expect(component.announcement).toBe('Unsaved changes discarded.');
  });

  it('makes Save available on input and waits for lint before writing the latest draft', async () => {
    component.select(component.roots[1]);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLDetailsElement>('#fc-inspector-advanced')!.open = true;
    const save = page.querySelector<HTMLButtonElement>('#fc-save')!;
    let finishCheck!: (check: Awaited<ReturnType<FormConfigApiService['validate']>>) => void;
    api.validate.and.returnValue(new Promise(resolve => (finishCheck = resolve)));
    api.save.and.callFake(async (_name, _revision, configuration) => ({ ...detail(), configuration }));

    const input = page.querySelector<HTMLInputElement>('#fc-field-name')!;
    input.focus();
    typeText(input, 'project details');
    fixture.detectChanges();
    expect(document.activeElement).toBe(input);
    expect(save.disabled).toBeFalse();
    expect(component.checking).toBeTrue();
    save.focus();
    const writing = component.save();
    fixture.detectChanges();
    expect(save.disabled).toBeFalse();
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(save);
    await component.save();
    expect(api.validate).toHaveBeenCalledTimes(1);
    expect(api.save).not.toHaveBeenCalled();
    finishCheck({ findings: [], translations: {} });
    await writing;
    expect(document.activeElement?.id).toBe('fc-save-notice');
    expect(api.save).toHaveBeenCalledWith(
      'dataset',
      'revision',
      jasmine.objectContaining({
        componentDefinitions: jasmine.arrayContaining([jasmine.objectContaining({ name: 'project details' })]),
      })
    );
  });

  it('associates blocking lint with the field and Save and focuses that field from the finding', async () => {
    component.select(component.roots[1]);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const input = page.querySelector<HTMLInputElement>('#fc-field-name')!;
    api.validate.and.resolveTo({
      translations: {},
      findings: [
        {
          severity: 'error',
          code: 'invalid-config',
          pointer: '/componentDefinitions/1/name',
          message: 'Enter a field name.',
        },
      ],
    });
    typeText(input, '');
    fixture.detectChanges();
    const save = page.querySelector<HTMLButtonElement>('#fc-save')!;
    save.focus();
    await component.save();
    fixture.detectChanges();
    expect(api.save).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(page.querySelector('#' + input.getAttribute('aria-describedby'))?.textContent).toContain(
      'Enter a field name.'
    );
    expect(document.activeElement?.id).toBe('fc-save-reason');
    expect(save.disabled).toBeTrue();
    expect(page.querySelector('#' + save.getAttribute('aria-describedby'))?.textContent).toContain(
      'Resolve the lint errors'
    );
    const scroll = spyOn(input.closest('label')!, 'scrollIntoView');
    fixture.ngZone!.run(() => page.querySelector<HTMLButtonElement>('.fc-lint-list button')!.click());
    await new Promise(resolve => setTimeout(resolve));
    expect(document.activeElement).toBe(input);
    expect(scroll).toHaveBeenCalledOnceWith({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });

  it('retains focus while resetting and focuses the completion status when reset becomes unavailable', async () => {
    const overridden = { ...detail(), overridden: true };
    api.get.and.resolveTo(overridden);
    await component.loadForm(overridden.name);
    fixture.detectChanges();
    const reset = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('#fc-reset')!;
    spyOn(window, 'confirm').and.returnValue(true);
    let resolveReset!: (result: FormDetail) => void;
    api.reset.and.returnValue(new Promise(resolve => (resolveReset = resolve)));
    reset.focus();
    reset.click();
    fixture.detectChanges();
    expect(reset.getAttribute('aria-disabled')).toBe('true');
    expect(reset.disabled).toBeFalse();
    expect(document.activeElement).toBe(reset);
    await component.reset();
    expect(api.reset).toHaveBeenCalledOnceWith('dataset', 'revision');
    resolveReset(detail());
    await fixture.whenStable();
    fixture.detectChanges();
    expect(reset.disabled).toBeTrue();
    expect(document.activeElement?.textContent).toContain('Registered form restored.');
    expect(document.getElementById(reset.getAttribute('aria-describedby')!)?.textContent).toContain('already matches');
  });

  it('opens and focuses the precise operation control and exposes validation-group feedback', async () => {
    const operationPointer = '/validationOperations/submit/enabledValidationGroups';
    const groupPointer = '/validationGroups/submit/initialMembership';
    api.validate.and.resolveTo({
      translations: {},
      findings: [
        { severity: 'error', code: 'unknown-group', pointer: operationPointer, message: 'Declare this group first.' },
        { severity: 'error', code: 'invalid-config', pointer: groupPointer, message: 'Select initial membership.' },
      ],
    });
    fixture.ngZone!.run(() => component.setBlockingGroup(component.operations[0][1], 'undeclared', true));
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('validation');
    fixture.detectChanges();
    await fixture.whenStable();
    const operation = page.querySelector<HTMLDetailsElement>('.fc-operation')!;
    operation.open = false;
    const [jumpOperation, jumpGroup] = Array.from(page.querySelectorAll<HTMLButtonElement>('.fc-lint-list button'));
    expect(jumpOperation.textContent).toContain('for Operation submit');
    expect(jumpGroup.textContent).toContain('for Validation group submit');
    expect(component.lintLocation('/validationGroups/with~1slash~0tilde/description')).toBe(
      'Validation group with/slash~tilde'
    );
    fixture.ngZone!.run(() => jumpOperation.click());
    fixture.detectChanges();
    await fixture.whenStable();
    const operationInput = document.getElementById(component.policyControlId(operationPointer))!;
    expect(operation.open).toBeTrue();
    expect(document.activeElement).toBe(operationInput);
    expect(operationInput.getAttribute('aria-invalid')).toBe('true');
    expect(
      operationInput
        .getAttribute('aria-describedby')!
        .split(' ')
        .map(id => document.getElementById(id)?.textContent)
        .join(' ')
    ).toContain('Declare this group first.');
    fixture.ngZone!.run(() => jumpGroup.click());
    await fixture.whenStable();
    const groupInput = document.getElementById(component.policyControlId(groupPointer))!;
    expect(document.activeElement).toBe(groupInput);
    expect(groupInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('wraps a deep lint pointer and fits Show location in a narrow editor', async () => {
    const pointer =
      '/componentDefinitions/1' + '/component/config/componentDefinitions/0'.repeat(12) + '/constraints/allowModes';
    api.validate.and.resolveTo({
      translations: {},
      findings: [{ severity: 'error', code: 'invalid-config', pointer, message: 'Use the edit and view form modes.' }],
    });
    fixture.ngZone!.run(() => component.editName(component.allNodes.at(-1)!.definition, 'Renamed'));
    await fixture.whenStable();
    fixture.detectChanges();
    const host = document.createElement('form-config-editor');
    const root: HTMLElement = fixture.nativeElement;
    const parent = root.parentElement!;
    parent.insertBefore(host, root);
    host.append(root);
    try {
      const list = root.querySelector<HTMLElement>('.fc-lint-list')!;
      const code = list.querySelector('code')!;
      const button = list.querySelector('button')!;
      const diagnostic = list.querySelector('.fc-lint-detail')!;
      const search = root.querySelector<HTMLInputElement>('[aria-label="Filter fields"]')!;
      expect(code.textContent).toBe(pointer);
      for (const width of [390, 320]) {
        host.style.width = width + 'px';
        expect(host.scrollWidth).toBe(host.clientWidth);
        expect(list.scrollWidth).toBe(list.clientWidth);
        expect(list.scrollHeight).toBe(list.clientHeight);
        expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(list.getBoundingClientRect().right);
        expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom);
        expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(diagnostic.getBoundingClientRect().bottom);
        expect(code.getClientRects().length).toBeGreaterThan(1);
        expect(search.offsetWidth).toBe(search.parentElement!.clientWidth);
      }
    } finally {
      parent.insertBefore(root, host);
      host.remove();
    }
  });

  it('labels unnamed fields in the tree and inspector and identifies actual repeatable item templates', () => {
    const configuration: Draft = structuredClone(sampleForm);
    configuration.componentDefinitions[0].name = '';
    configuration.componentDefinitions.push({
      name: 'entries',
      component: {
        class: 'RepeatableComponent',
        config: { elementTemplate: { name: null, component: { class: 'SimpleInputComponent' } } },
      },
    });
    component.editSource(JSON.stringify(configuration));
    const page: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    expect(page.querySelector('[role="treeitem"]')?.textContent).toContain('(Unnamed field)');
    expect(page.querySelector('#fc-inspector-heading')?.textContent).toBe('Field group 1');
    expect(component.allNodes.find(node => node.pointer.endsWith('/elementTemplate'))?.label).toBe('Repeatable item');
  });

  it('keeps focus in the inspector for Move and Duplicate', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const moveDown = page.querySelector<HTMLButtonElement>('#fc-move-down')!;
    moveDown.focus();
    moveDown.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('fc-move-up');
    expect(component.selected?.definition.name).toBe('about');

    const duplicate = page.querySelector<HTMLButtonElement>('#fc-duplicate')!;
    duplicate.focus();
    duplicate.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(duplicate);
    expect(component.selected?.definition.name).toBe('about_copy');
  });

  it('keeps independent questions and expressions errors beside their textareas', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.editComponent(component.selected!.definition, 'QuestionTreeComponent');
    component.confirmChange();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-rules-trigger')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    page.querySelector<HTMLElement>('form-config-rules-panel details > summary')!.click();
    const questions = page.querySelector<HTMLTextAreaElement>('#fc-field-questions')!;
    const expressions = page.querySelector<HTMLTextAreaElement>('#fc-field-expressions')!;
    typeText(questions, '[\n  @\n]');
    typeText(expressions, '[\n    @\n]');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(questions.getAttribute('aria-invalid')).toBe('true');
    expect(expressions.getAttribute('aria-invalid')).toBe('true');
    expect(page.querySelector('#fc-feedback-questions [role="alert"]')?.textContent).toMatch(
      /^Invalid JSON at line 2, column 3: /
    );
    expect(page.querySelector('#fc-feedback-expressions [role="alert"]')?.textContent).toMatch(
      /^Invalid JSON at line 2, column 5: /
    );
    typeText(questions, '{}');
    typeText(expressions, '[false]');
    fixture.detectChanges();
    expect(page.querySelector('#fc-feedback-questions [role="alert"]')?.textContent).toContain('JSON array');
    expect(page.querySelector('#fc-feedback-expressions [role="alert"]')?.textContent).toContain('JSON array');
    typeText(questions, '[]');
    fixture.detectChanges();
    expect(questions.hasAttribute('aria-invalid')).toBeFalse();
    expect(expressions.getAttribute('aria-invalid')).toBe('true');
    expect(expressions.value).toBe('[false]');
  });

  it('reports duplicate operation names and invalid group names next to their inputs', () => {
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('validation');
    component.operationName = 'Submit for review';
    component.operationKey = 'submit';
    component.groupName = 'bad name';
    component.addOperation();
    component.addGroup();
    fixture.detectChanges();
    expect(page.querySelector('#fc-operation-error[role="alert"]')?.textContent).toContain('already in use');
    expect(page.querySelector('#fc-group-error[role="alert"]')?.textContent).toContain('Start with a letter');
    expect(component.dirty).toBeFalse();
  });

  it('adds a validation operation with Enter and focuses an empty name after rejection', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('validation');
    fixture.detectChanges();
    const input = page.querySelector<HTMLInputElement>('#fc-operation-name')!;
    const add = [...page.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Add operation')!;
    add.focus();
    add.click();
    expect(document.activeElement).toBe(input);
    fixture.detectChanges();
    expect(page.querySelector('#fc-operation-error')?.textContent?.trim()).toBe('Enter an operation name.');
    typeText(input, 'Save draft');
    component.setBlockingMode(component.newOperation, 'all');
    fixture.detectChanges();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(input.value).toBe('');
    expect(document.activeElement?.id).toBe(component.policyControlId('/validationOperations/saveDraft'));
    expect(component.draft!.validationOperations!['saveDraft'].label).toBe('Save draft');
  });

  it('validates slug, uniqueness and initial membership in the modal and returns focus', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('validation');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = page.querySelector<HTMLButtonElement>('#fc-new-group')!;
    const dialog = page.querySelector<HTMLDialogElement>('.fc-group-dialog')!;
    const name = dialog.querySelector<HTMLInputElement>('#fc-group-name')!;
    const initial = dialog.querySelector<HTMLSelectElement>('#fc-group-initial')!;
    const create = dialog.querySelector<HTMLButtonElement>('[type=submit]')!;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    expect(dialog.open).toBeTrue();
    expect(document.activeElement).toBe(name);
    for (const [value, message] of [
      ['bad name', 'Start with a letter'],
      ['submit', 'already in use'],
      ['submission', 'Choose which'],
    ]) {
      typeText(name, value);
      create.click();
      fixture.detectChanges();
      expect(dialog.querySelector('[role=alert]')?.textContent).toContain(message);
    }
    typeText(dialog.querySelector('textarea')!, 'Required before submission');
    initial.value = 'none';
    initial.dispatchEvent(new Event('change'));
    create.click();
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(dialog.open).toBeFalse();
    expect(document.activeElement).toBe(opener);
    expect(component.draft!.validationGroups!['submission']).toEqual({
      description: 'Required before submission',
      initialMembership: 'none',
    });
  });

  it('stores each visibility mode, keeps legacy roles removable, and announces conflicts and chip changes', async () => {
    const field = component.allNodes[1].definition;
    field.constraints = { allowModes: ['edit', 'view'], authorization: { allowRoles: ['Former role'] } };
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const radios = page.querySelectorAll<HTMLInputElement>('#fc-field-modes input');
    expect(radios[0].checked).toBeTrue();
    radios[0].click();
    expect(field.constraints.allowModes).toBeUndefined();
    radios[2].click();
    expect(field.constraints.allowModes).toEqual(['view']);
    fixture.detectChanges();
    radios[1].click();
    expect(field.constraints.allowModes).toEqual(['edit']);
    fixture.detectChanges();

    const allowed = page.querySelector<HTMLInputElement>('#fc-field-allow-roles')!;
    const denied = page.querySelector<HTMLInputElement>('#fc-field-deny-roles')!;
    const allowPicker = allowed.closest('form-config-chip-picker')!;
    expect(allowPicker.textContent).toContain('Former role (unrecognised)');
    allowPicker.querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(allowed);
    expect(allowPicker.querySelector('[role="status"]')?.textContent).toContain('Removed Former role');
    expect(field.constraints.authorization?.allowRoles).toBeUndefined();
    for (const picker of [allowed, denied]) {
      picker.focus();
      typeText(picker, 'reviewer');
      picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(picker.getAttribute('aria-expanded')).toBe('true');
      const option = document.getElementById(picker.getAttribute('aria-activedescendant')!)!;
      expect(option.textContent).toContain('Records reviewer');
      picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(picker.getAttribute('aria-expanded')).toBe('false');
      expect(picker.closest('form-config-chip-picker')?.querySelector('[role="status"]')?.textContent).toContain(
        'Added Records reviewer'
      );
    }
    expect(field.constraints.authorization).toEqual({
      allowRoles: ['Records reviewer'],
      denyRoles: ['Records reviewer'],
    });
    expect(page.textContent).toContain('Denied takes precedence for Records reviewer.');
    expect(page.textContent).toContain('Hidden from everyone because all allowed roles are denied.');
  });

  it('uses record-type targets, writes browser groups independently, and focuses operation settings', async () => {
    const data = detail();
    data.workflowStages.push({ name: 'other', label: 'Other', recordType: 'other-type' });
    const draft = data.configuration as Draft;
    draft.componentDefinitions.push({
      name: 'save',
      component: { class: 'SaveButtonComponent', config: { operation: 'submit', targetStep: 'legacy' } },
    });
    api.get.and.resolveTo(data);
    await component.loadForm(data.name, true);
    component.select(component.allNodes.at(-1)!);
    fixture.detectChanges();
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const target = page.querySelector<HTMLSelectElement>('#fc-field-target')!;
    expect(Array.from(target.options, option => option.textContent?.trim())).toEqual([
      'No stage change',
      'Review (review)',
      'legacy (unavailable for this form)',
    ]);
    const config = component.selected!.definition.component.config!;
    const changeTarget = (value: string) => {
      target.value = value;
      target.dispatchEvent(new Event('change', { bubbles: true }));
      fixture.detectChanges();
    };
    changeTarget('review');
    expect(config.targetStep).toBe('review');
    changeTarget('');
    expect(config.targetStep).toBeUndefined();
    const groups = page.querySelector('#fc-field-save-groups')!;
    const choices = groups.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(choices[0].checked).toBeTrue();
    choices[1].click();
    fixture.detectChanges();
    expect(config.enabledValidationGroups).toEqual([]);
    expect(page.textContent).toContain('The browser policy differs');
    choices[2].click();
    fixture.detectChanges();
    expect(config.enabledValidationGroups).toEqual(['none']);
    expect(page.querySelector('#fc-save-browser-policy')?.textContent).toContain('The browser skips validation.');
    choices[3].click();
    fixture.detectChanges();
    expect(config.enabledValidationGroups).toEqual(['none']);
    expect(component.saveBlockedReason).toContain('Select a browser validation group');
    const selectGroup = (name: string) =>
      Array.from(groups.querySelectorAll('label'))
        .find(label => label.textContent?.trim() === name)!
        .querySelector('input')!
        .click();
    selectGroup('Everything');
    fixture.detectChanges();
    expect(config.enabledValidationGroups).toEqual(['all']);
    selectGroup('submit');
    selectGroup('Everything');
    fixture.detectChanges();
    expect(config.enabledValidationGroups).toEqual(['submit']);
    expect(page.textContent).not.toContain('The browser policy differs');
    selectGroup('submit');
    expect(config.enabledValidationGroups).toEqual(['submit']);
    expect(component.saveBlockedReason).toContain('Select a browser validation group');
    choices[0].click();
    expect(config.enabledValidationGroups).toBeUndefined();
    expect(component.operations[0][1].enabledValidationGroups).toEqual(['submit']);

    fixture.ngZone!.run(() => page.querySelector<HTMLAnchorElement>('.fc-settings-link')!.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.tab).toBe('validation');
    expect(document.activeElement?.id).toBe(component.policyControlId('/validationOperations/submit'));
  });

  it('combines ancestor mode, allow and deny rules through sections, tabs and repeatables', () => {
    const field: Definition = {
      name: 'title',
      component: { class: 'SimpleInputComponent' },
      constraints: { authorization: { allowRoles: ['Researcher', 'Former role'] } },
    };
    const repeatable: Definition = {
      name: 'authors',
      component: { class: 'RepeatableComponent', config: { label: 'Authors', elementTemplate: field } },
      constraints: { authorization: { denyRoles: ['Former role'] } },
    };
    const tab: Definition = {
      name: 'Details',
      component: { class: 'TabContentComponent', config: { label: 'Details', componentDefinitions: [repeatable] } },
      constraints: { authorization: { allowRoles: ['Admin'] } },
    };
    const section: Definition = {
      name: 'Project',
      component: { class: 'TabGroupComponent', config: { tabs: [tab] } },
      constraints: { allowModes: ['edit'] },
    };
    const node = outline([section])[0].children[0].children[0].children[0];
    expect(component.accessSummary(node)).toBe(
      'Visible only to people who have both Researcher and Admin, in edit mode. ' +
        'Hidden from anyone with Former role.'
    );
    field.constraints!.allowModes = ['view'];
    expect(component.accessSummary(node)).toBe(
      'Hidden because the parent section “Project” is only shown in edit mode.'
    );
    delete field.constraints!.allowModes;
    repeatable.constraints!.authorization!.denyRoles!.push('Admin');
    expect(component.accessSummary(node)).toBe(
      'Hidden from everyone because all roles required by “Details” are denied.'
    );
  });

  it('uses stages shared by the form record types independently of the preview selection', () => {
    component.detail!.recordTypes = ['dataset', 'other'];
    component.detail!.workflowStages.push(
      { name: 'review', label: 'Review', recordType: 'other' },
      { name: 'extra', label: 'Extra', recordType: 'other' }
    );
    expect(component.targetChoices.map(item => item.name)).toEqual(['review']);
    component.selectRecordType('other');
    expect(component.targets.map(item => item.name)).toEqual(['review', 'extra']);
    expect(component.targetChoices.map(item => item.name)).toEqual(['review']);
  });

  it('describes conflicts for restricted targets and inherited, explicit and default validation groups', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.enabledValidationGroups = ['none'];
    draft.componentDefinitions.push({
      name: 'save',
      component: { class: 'SaveButtonComponent', config: { operation: 'submit', targetStep: 'review' } },
    });
    component.editSource(JSON.stringify(draft));
    component.select(component.allNodes.at(-1)!);
    const field = component.selected!.definition;
    const config = field.component.config!;
    const policy = component.operations[0][1];
    policy.enabledValidationGroups = [];
    expect(component.saveTargetConflict(field)).toBeFalse();
    policy.allowedTargetSteps = ['draft'];
    expect(component.saveTargetConflict(field)).toBeTrue();
    policy.allowedTargetSteps = [];
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('#fc-field-target')?.getAttribute('aria-describedby')).toContain(
      'fc-save-stage-conflict'
    );
    expect(page.querySelector('#fc-save-stage-conflict')?.textContent).toContain(
      'does not allow a move to “Review (review)”'
    );
    const target = page.querySelector<HTMLSelectElement>('#fc-field-target')!;
    expect(target.options[0].disabled).toBeFalse();
    expect(target.options[1].disabled).toBeTrue();
    expect(target.value).toBe('review');
    expect(page.querySelector('#fc-save-browser-policy')?.textContent).toContain('Starting form groups: No validators');
    const warning = page.querySelector('#fc-save-group-conflict')!;
    expect(warning.textContent).toContain('The starting form groups differ');
    expect(page.querySelector('#fc-field-save-groups')?.getAttribute('aria-describedby')).toContain(warning.id);
    component.editSaveButton(field, 'targetStep', '');
    expect(component.saveTargetConflict(field)).toBeFalse();
    const selector = page.querySelector<HTMLSelectElement>('#fc-field-operation')!;
    selector.value = '';
    selector.dispatchEvent(new Event('change', { bubbles: true }));
    expect(component.saveGroupConflict(field)).toBeTrue();
    fixture.detectChanges();
    expect(page.querySelector('#fc-save-group-conflict')?.textContent).toContain('server’s default policy');
    config.enabledValidationGroups = ['all'];
    expect(component.saveGroupConflict(field)).toBeTrue();
    config.enabledValidationGroups = [];
    expect(component.saveGroupConflict(field)).toBeFalse();
    config.operation = 'submit';
    config.enabledValidationGroups = ['none', 'submit', 'submit'];
    policy.enabledValidationGroups = ['submit'];
    expect(component.saveGroupConflict(field)).toBeFalse();
  });

  it('uses the Required toggle, preserves other rules, and undoes a removal at its original position', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const node = component.allNodes[1];
    component.select(node);
    fixture.detectChanges();
    const required = page.querySelector<HTMLInputElement>('#fc-required')!;
    expect(required.checked).toBeTrue();
    required.click();
    fixture.detectChanges();
    expect(component.validators(node.definition).map(item => item.class)).toEqual(['maxLength']);
    const undo = [...page.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Undo validator removal'
    )!;
    undo.click();
    fixture.detectChanges();
    expect(component.validators(node.definition).map(item => item.class)).toEqual(['required', 'maxLength']);
    expect(required.checked).toBeTrue();
    await new Promise(resolve => setTimeout(resolve));
    expect(document.activeElement?.id).toBe('fc-validator-0');
    page.querySelector<HTMLButtonElement>('[aria-label="Remove validator: Required value (rule 1)"]')!.click();
    fixture.detectChanges();
    expect(required.checked).toBeFalse();
    required.click();
    fixture.detectChanges();
    expect(component.validators(node.definition).map(item => item.class)).toEqual(['required', 'maxLength']);
    expect(component.announcement).toBeDefined();
  });

  it('edits typed validator settings, pattern tests, message keys and nested validators', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const node = component.allNodes[1];
    component.select(node);
    fixture.detectChanges();
    await fixture.whenStable();
    const number = page.querySelector<HTMLInputElement>('#fc-validator-1 input[type=number]')!;
    typeText(number, '30');
    expect(component.validators(node.definition)[1].config).toEqual({ maxLength: 30 });
    component.addValidator(node.definition, 'pattern');
    component.addValidator(node.definition, 'any-of');
    component.addValidator(node.definition, 'date-test');
    component.addValidator(node.definition, 'different-values');
    fixture.detectChanges();
    await fixture.whenStable();
    const rule = page.querySelector<HTMLElement>('#fc-validator-2')!;
    const [pattern, sample] = Array.from(rule.querySelectorAll<HTMLInputElement>('input:not([type=checkbox])'));
    component.setCustomValidatorMessage(component.validators(node.definition)[2], true);
    fixture.detectChanges();
    const message = rule.querySelector<HTMLInputElement>('#fc-validator-2-message')!;
    typeText(pattern, '[a-z]+');
    typeText(sample, 'a1');
    typeText(message, '@validator-error-required');
    fixture.detectChanges();
    expect(rule.querySelector('[role=status]')?.textContent).toBe('Does not match the pattern.');
    expect(rule.querySelector('[aria-live]')?.textContent).toContain('This field requires a value.');
    typeText(sample, 'abc');
    fixture.detectChanges();
    expect(rule.querySelector('[role=status]')?.textContent).toBe('Matches the pattern.');
    const nested = page.querySelector<HTMLElement>('#fc-validator-3')!;
    const picker = nested.querySelector('select')!;
    const add = [...nested.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Add nested validator'
    )!;
    expect(add.disabled).toBeTrue();
    expect([...picker.options].some(option => option.value === 'jsonata-expression')).toBeFalse();
    picker.value = 'required';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    add.click();
    fixture.detectChanges();
    expect(add.disabled).toBeTrue();
    expect(component.validators(node.definition)[3].config).toEqual({ validators: [{ class: 'required' }] });
    const remove = nested.querySelector<HTMLButtonElement>('[id$="nested-0-remove"]')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove nested validator: Required value (rule 1)');
    remove.click();
    expect(component.validators(node.definition)[3].config).toEqual({ validators: [] });
    const date = page.querySelector<HTMLInputElement>('#fc-validator-4 input[type=date]')!;
    typeText(date, '2026-12-02');
    expect(component.validators(node.definition)[4].config).toEqual({ end: '2026-12-02' });
    expect(component.validators(node.definition).length).toBe(5);
  });

  it('previews the validator default, offers a message fix, and tests the built-in email pattern', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const node = component.allNodes[1];
    component.select(node);
    component.addValidator(node.definition, 'email');
    component.updateValidatorSetting(component.validators(node.definition)[1], 'maxLength', 5);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const number = page.querySelector<HTMLInputElement>('#fc-validator-1-maxLength')!;
    expect(page.querySelector<HTMLSelectElement>('#fc-validator-1-message-mode')?.value).toBe('default');
    component.setCustomValidatorMessage(component.validators(node.definition)[1], true);
    fixture.detectChanges();
    const message = page.querySelector<HTMLInputElement>('#fc-validator-1-message')!;
    const preview = page.querySelector('#fc-validator-1-message-preview')!;
    expect(number.value).toBe('5');
    expect(preview.textContent).toContain('at most 5 characters');
    expect(page.querySelector('#fc-validator-0-required')).toBeNull();
    expect(page.querySelector('#fc-validator-0-anyOfFields')).toBeNull();
    typeText(message, '@validator-error-required');
    fixture.detectChanges();
    const fix = [...page.querySelectorAll<HTMLButtonElement>('#fc-validator-1 button')].find(
      button => button.textContent?.trim() === 'Use the default message for Maximum length'
    )!;
    expect(fix).toBeTruthy();
    fix.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.querySelector('#fc-validator-1-message')).toBeNull();
    expect(document.activeElement?.id).toBe('fc-validator-1-message-mode');
    expect(preview.textContent).toContain('at most 5 characters');
    expect(preview.textContent).not.toContain('{{');
    const test = [...page.querySelectorAll<HTMLLabelElement>('#fc-validator-2 label')]
      .find(label => label.textContent?.trim() === 'Test value')!
      .querySelector('input')!;
    typeText(test, 'invalid');
    await import('./form-config-email-pattern');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.querySelector('#fc-validator-2 [role=status]')?.textContent).toContain('Enter a valid email address.');
    typeText(test, 'valid@example.org');
    fixture.detectChanges();
    expect(page.querySelector('#fc-validator-2 [role=status]')?.textContent).toContain('Valid email address.');
  });

  it('links numeric, nested and choice findings to the exact inputs and opens collapsed ancestors', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions.push({
      name: 'tree',
      component: {
        class: 'CheckboxTreeComponent',
        config: {
          treeData: [
            {
              id: 'root',
              label: '@field-title',
              value: 'root',
              children: [{ id: 'child', label: 'Child', value: '' }],
            },
          ],
        },
      },
    });
    const field = draft.componentDefinitions[0].component.config!.componentDefinitions![0];
    field.model!.config!.validators!.push({
      class: 'any-of',
      config: { validators: [{ class: 'jsonata-expression', config: { expression: 'invalid (' } }] },
    });
    const pointer = '/componentDefinitions/0/component/config/componentDefinitions/0/model/config/validators/';
    const findings = [
      {
        severity: 'error' as const,
        code: 'invalid-validator-parameter',
        pointer: pointer + '1/config/maxLength',
        message: 'Enter a maximum length.',
      },
      {
        severity: 'error' as const,
        code: 'invalid-nested-validator',
        pointer: pointer + '2/config/validators/0',
        message: 'Remove the async rule.',
      },
      {
        severity: 'error' as const,
        code: 'empty-option-value',
        pointer: '/componentDefinitions/2/component/config/treeData/0/children/0/value',
        message: 'Option 1.1 needs a stored value.',
      },
    ];
    api.validate.and.resolveTo({ findings, translations: {} });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(draft)));
    fixture.detectChanges();
    await fixture.whenStable();
    for (const [finding, id] of [
      [findings[0], 'fc-validator-1-maxLength'],
      [findings[1], 'fc-validator-2-validators-nested-0-remove'],
      [findings[2], 'fc-option-0-child-0-value'],
    ] as const) {
      component.jump(finding);
      fixture.detectChanges();
      await new Promise(resolve => setTimeout(resolve));
      const input = page.querySelector('#' + id)!;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toContain(id + '-feedback');
      expect(page.querySelector('#' + id + '-feedback')?.textContent).toContain(finding.message);
      expect(document.activeElement).toBe(input);
    }
    expect(page.querySelector('.fc-option-child-row summary')?.textContent).toContain('Project title');
    const summary = page.querySelector<HTMLButtonElement>('#fc-feedback-choices button')!;
    summary.focus();
    summary.click();
    await new Promise(resolve => setTimeout(resolve));
    expect(document.activeElement?.id).toBe('fc-option-0-child-0-value');
  });

  it('lists hidden and grouped rules, distinguishes duplicates, and edits Everything both ways', () => {
    const page: HTMLElement = fixture.nativeElement;
    const draft = structuredClone(sampleForm) as Draft;
    const group = draft.componentDefinitions[0];
    group.model = { class: 'GroupModel', config: { validators: [{ class: 'required' }] } };
    const child = group.component.config!.componentDefinitions![0];
    child.model!.config!.validators!.push({ class: 'required', groups: { exclude: ['all'] } });
    draft.componentDefinitions.push(
      {
        name: 'display',
        component: { class: 'TextAreaComponent' },
        constraints: { allowModes: ['view'] },
        model: { class: 'TextAreaModel', config: { validators: [{ class: 'required' }] } },
      },
      {
        name: 'conditional',
        component: { class: 'SimpleInputComponent', config: { visible: false } },
      }
    );
    component.editSource(JSON.stringify(draft));
    const [view, conditional] = component.allNodes.slice(-2);
    component.addValidator(view.definition, 'maxLength');
    expect(component.validators(view.definition).length).toBe(1);
    component.setRequired(conditional.definition, true);
    expect(component.validators(conditional.definition)).toEqual([{ class: 'required' }]);
    component.matrixFilter = 'with';
    component.showTab('validation');
    fixture.detectChanges();
    expect(component.matrix.map(row => row.node.definition.name)).toEqual([
      'about',
      'title',
      'title',
      'title',
      'display',
      'conditional',
    ]);
    const table = page.querySelector('.fc-matrix-scroll')!;
    expect(table.textContent).toContain('Field group');
    expect(table.textContent).toContain('View only');
    expect(table.textContent).toContain('Hidden initially');
    const duplicates = [
      ...table.querySelectorAll<HTMLInputElement>(
        'input[aria-label*="Project title, Required value"][aria-label^="Everything"]'
      ),
    ];
    expect(duplicates.map(input => input.checked)).toEqual([true, false]);
    expect(new Set(duplicates.map(input => input.getAttribute('aria-label'))).size).toBe(2);
    const rule = component.matrix[3].validator!;
    duplicates[1].click();
    expect(rule.groups).toBeUndefined();
    fixture.detectChanges();
    duplicates[1].click();
    expect(rule.groups?.exclude).toEqual(['all']);
    typeText(page.querySelector<HTMLInputElement>('#fc-panel-validation input[type=search]')!, 'no such field');
    fixture.detectChanges();
    expect(page.querySelector('#fc-matrix-result-count')?.textContent).toContain('0 fields, 0 rules found.');
  });

  it('offers compound rules for the right model and repairs incompatible legacy rules', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const draft = structuredClone(sampleForm) as Draft;
    const group = draft.componentDefinitions[0];
    group.component.config!.componentDefinitions!.push({ name: 'other', component: { class: 'TextAreaComponent' } });
    group.component.config!.componentDefinitions![0].model!.config!.validators!.push({ class: 'requiredTrue' });
    draft.componentDefinitions.push({
      name: 'items',
      component: {
        class: 'RepeatableComponent',
        config: {
          elementTemplate: {
            name: null,
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  { name: 'title', component: { class: 'SimpleInputComponent', config: { label: '@field-title' } } },
                ],
              },
            },
          },
        },
      },
      model: {
        class: 'RepeatableModel',
        config: { validators: [{ class: 'aggregateMaxLength', config: { valuePath: 'obsolete' } }] },
      },
    });
    component.editSource(JSON.stringify(draft));
    const options = () =>
      [...page.querySelector<HTMLSelectElement>('#fc-validator-type')!.options].map(option => option.value);
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    expect(options()).not.toContain('requiredTrue');
    expect(options()).not.toContain('different-values');
    expect(options()).not.toContain('aggregateMaxLength');
    expect(page.querySelector('#fc-validator-2-applicability')?.textContent).toContain('yes/no');
    page.querySelector<HTMLButtonElement>('[aria-label="Remove validator: Must be checked (rule 3)"]')!.click();
    expect(component.validators(component.allNodes[1].definition).length).toBe(2);
    component.select(component.allNodes[0]);
    fixture.detectChanges();
    expect(options()).toContain('different-values');
    expect(component.validatorChildChoices('controlNames')).toEqual([
      { name: 'title', label: 'Project title (title)' },
      { name: 'other', label: 'Text area 1 (other)' },
    ]);
    component.addValidator(component.allNodes[0].definition, 'different-values');
    const comparison = component.validators(component.allNodes[0].definition)[0];
    component.updateValidatorSetting(comparison, 'controlNames', ['title']);
    expect(component.incompleteComparison(comparison)).toBeTrue();
    expect(component.validatorMessagePreview(comparison)).toBe('');
    component.updateValidatorSetting(comparison, 'controlNames', ['title', 'other']);
    expect(component.incompleteComparison(comparison)).toBeFalse();
    expect(component.validatorMessagePreview(comparison)).toBe('The 2 fields must have different values.');
    component.select(component.allNodes.find(node => node.definition.name === 'items')!);
    fixture.detectChanges();
    expect(options()).toContain('aggregateMaxLength');
    expect(options()).not.toContain('different-values');
    component.addValidator(component.selected!.definition, 'maxLength');
    const limit = component.validators(component.selected!.definition)[1];
    component.updateValidatorSetting(limit, 'maxLength', 1);
    fixture.detectChanges();
    expect(component.validatorLabel(limit)).toBe('Maximum number of items');
    expect(component.validatorMessagePreview(limit)).toBe('Maximum item count is 1.');
    page.querySelector<HTMLDetailsElement>('#fc-validator-0 details')!.open = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    typeText(page.querySelector<HTMLInputElement>('#fc-validator-0-valuePath')!, 'project title');
    fixture.detectChanges();
    page.querySelector<HTMLElement>('#fc-validator-0-valuePath-list [role=option]')!.click();
    expect(component.validators(component.selected!.definition)[0].config).toEqual({ valuePath: 'title' });
  });

  it('offers common web address prefixes and stores custom prefixes alongside them', () => {
    const page: HTMLElement = fixture.nativeElement;
    component.select(component.allNodes[1]);
    component.addValidator(component.selected!.definition, 'url');
    fixture.detectChanges();
    const rule = page.querySelector<HTMLElement>('#fc-validator-2')!;
    rule.querySelector<HTMLDetailsElement>('details')!.open = true;
    const [http, https] = [...rule.querySelectorAll<HTMLInputElement>('details input[type=checkbox]')];
    expect(http.checked && https.checked).toBeTrue();
    http.click();
    typeText(rule.querySelector<HTMLInputElement>('#fc-validator-2-schemes')!, 'ftp://');
    expect(component.validators(component.selected!.definition)[2].config).toEqual({ schemes: ['https', 'ftp'] });
  });

  it('adds, edits, reorders, removes and restores fixed options when trying a vocabulary', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions.push({ name: 'funding', component: { class: 'DropdownInputComponent' } });
    component.editSource(JSON.stringify(draft));
    const node = component.allNodes.at(-1)!;
    component.select(node);
    fixture.detectChanges();
    const editor = page.querySelector<HTMLElement>('#fc-field-choices')!;
    for (const [index, label, value] of [
      [1, '@field-title', 'project'],
      [2, 'Industry', 'industry'],
    ] as const) {
      editor.querySelector<HTMLButtonElement>('#fc-option-add')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      typeText(editor.querySelector<HTMLInputElement>(`[aria-label="Label for Option ${index}"]`)!, label);
      changeChoiceCode(
        editor.querySelector<HTMLInputElement>(`[aria-label="Stored value for Option ${index}"]`)!,
        value
      );
    }
    editor.querySelector<HTMLInputElement>('[aria-label="Disabled for Option 1"]')!.click();
    editor.querySelector<HTMLButtonElement>('[aria-label="Up: Option 2"]')!.click();
    fixture.detectChanges();
    expect(component.choiceOptions(node.definition).map(item => item.value)).toEqual(['industry', 'project']);
    expect(component.choiceOptions(node.definition)[1].disabled).toBeTrue();
    expect(editor.textContent).toContain('Project title');
    editor.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click();
    fixture.detectChanges();
    expect(component.saveBlockedReason).toContain('Choose a vocabulary');
    await fixture.whenStable();
    typeText(editor.querySelector('input[type=search]')!, 'funding');
    fixture.detectChanges();
    const picker = editor.querySelector('select')!;
    expect(picker.options[1].textContent?.trim()).toBe('Funding sources · 24 terms');
    expect(picker.options.length).toBe(2);
    picker.value = 'funders';
    picker.dispatchEvent(new Event('change'));
    expect(node.definition.component.config).toEqual({ vocabRef: 'funders', inlineVocab: true });
    expect(component.saveBlockedReason).toBe('');
    fixture.detectChanges();
    typeText(editor.querySelector('input[type=search]')!, 'not present');
    fixture.detectChanges();
    expect(editor.querySelector('[role=status]')?.textContent).toContain('No vocabularies match');
    expect(picker.options[1].textContent?.trim()).toBe('Funding sources · 24 terms');
    editor.querySelectorAll<HTMLInputElement>('input[type=radio]')[0].click();
    fixture.detectChanges();
    expect(component.choiceOptions(node.definition).map(item => item.value)).toEqual(['industry', 'project']);
    editor.querySelector<HTMLButtonElement>('[aria-label="Remove option 1"]')!.click();
    expect(component.choiceOptions(node.definition).map(item => item.value)).toEqual(['project']);
  });

  it('shows a located null option finding without losing the authored list', async () => {
    const loaded = detail();
    const draft = loaded.configuration as Draft;
    const options = [{ label: 'University', value: 'university' }, null];
    const pointer = `/componentDefinitions/${draft.componentDefinitions.length}/component/config/options/1`;
    draft.componentDefinitions.push({
      name: 'partner',
      component: { class: 'RadioInputComponent', config: { options } },
    });
    api.get.and.resolveTo(loaded);
    await component.loadForm(loaded.name, true);
    component.select(component.allNodes.at(-1)!);
    component.findings = [
      { severity: 'error', code: 'invalid-option-entry', pointer, message: 'Remove the empty choice.' },
    ];
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.fc-lint-list').textContent).toContain('Remove the empty choice.');
    expect(component.allNodes.at(-1)!.definition.component.config?.['options']).toEqual(options);
    component.jump(component.findings[0]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const source = fixture.nativeElement.querySelector('#fc-source') as HTMLTextAreaElement;
    expect(source.value).toContain('null');
  });

  for (const componentClass of ['DropdownInputComponent', 'RadioInputComponent', 'CheckboxInputComponent']) {
    it(`reserves stored and previously entered codes for ${componentClass}`, async () => {
      const loaded = detail();
      (loaded.configuration as Draft).componentDefinitions.push({
        name: 'partner',
        component: {
          class: componentClass,
          config: {
            options: [
              { label: 'University', value: 'option-1' },
              { label: 'Retired', value: 'option-2', disabled: true },
            ],
          },
        },
      });
      api.get.and.resolveTo(loaded);
      await component.loadForm(loaded.name, true);
      let node = component.allNodes.at(-1)!;
      component.removeChoice(component.choiceOptions(node.definition), 0, 'fc-option', node.definition);
      component.addChoice(node.definition, component.choiceOptions(node.definition), 'fc-option');
      expect(component.choiceOptions(node.definition).map(choice => choice.value)).toEqual(['option-2', 'option-3']);

      // Reparse the draft to replace the field and option objects.
      component.editSource(component.source);
      node = component.allNodes.at(-1)!;
      component.select(node);
      fixture.detectChanges();
      const page: HTMLElement = fixture.nativeElement;
      const input = page.querySelector<HTMLInputElement>('#fc-option-1-value')!;
      changeChoiceCode(input, 'option-1');
      fixture.detectChanges();
      expect(input.getAttribute('aria-describedby')).toContain('fc-option-1-value-reuse');
      expect(page.querySelector('#fc-option-1-value-reuse')?.textContent).toContain(
        'change the meaning of existing answers'
      );
      changeChoiceCode(input, 'option-2');
      fixture.detectChanges();
      expect(page.querySelector('#fc-option-1-value-reuse')).not.toBeNull();
      changeChoiceCode(input, 'other');
      fixture.detectChanges();
      expect(page.querySelector('#fc-option-1-value-reuse')).toBeNull();
      expect(component.choiceOptions(node.definition)[1].value).toBe('other');

      await component.loadForm(loaded.name, true);
      node = component.allNodes.at(-1)!;
      component.addChoice(node.definition, component.choiceOptions(node.definition), 'fc-option');
      expect(component.choiceOptions(node.definition).at(-1)?.value).toBe('option-4');
    });
  }

  it('reserves stored codes and aliases from a removed checkbox tree branch', async () => {
    const loaded = detail();
    (loaded.configuration as Draft).componentDefinitions.push({
      name: 'partner',
      component: {
        class: 'CheckboxTreeComponent',
        config: {
          treeData: [
            {
              id: 'parent',
              label: 'Parent',
              value: 'option-1',
              children: [
                { id: 'child', label: 'Child', value: 'child', notation: 'https://example.org/choice/option-2' },
              ],
            },
          ],
        },
      },
    });
    api.get.and.resolveTo(loaded);
    await component.loadForm(loaded.name, true);
    const node = component.allNodes.at(-1)!;
    component.select(node);
    const choices = () => component.choiceOptions(node.definition);
    component.removeChoice(choices(), 0, 'fc-option', node.definition);
    component.addChoice(node.definition, choices(), 'fc-option');
    const parent = choices()[0];
    component.addChoice(node.definition, [], 'fc-option-0-child', parent);
    expect(parent.value).toBe('option-3');
    expect(parent.children?.[0].value).toBe('option-4');
    fixture.detectChanges();

    spyOn(window, 'confirm').and.returnValue(true);
    const page: HTMLElement = fixture.nativeElement;
    const input = page.querySelector<HTMLInputElement>('#fc-option-0-child-0-value')!;
    changeChoiceCode(input, 'option-2');
    fixture.detectChanges();
    expect(parent.children?.[0].value).toBe('option-2');
    expect(input.getAttribute('aria-describedby')).toContain('fc-option-0-child-0-value-reuse');
    expect(component.announcement).toContain('change the meaning of existing answers');
  });

  it('keeps tree children and offers a dedicated yes/no editor on a new checkbox', async () => {
    const page: HTMLElement = fixture.nativeElement;
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions.push(
      {
        name: 'tree',
        component: {
          class: 'CheckboxTreeComponent',
          config: {
            leafOnly: false,
            maxDepth: 3,
            treeData: [
              { id: 'root', label: 'Root', value: 'root', children: [{ id: 'leaf', label: 'Leaf', value: 'leaf' }] },
            ],
          },
        },
      },
      { name: 'checks', component: { class: 'CheckboxInputComponent' } }
    );
    component.editSource(JSON.stringify(draft));
    const [tree, checks] = component.allNodes.slice(-2);
    component.select(tree);
    fixture.detectChanges();
    expect(page.querySelector('.fc-option-child-row summary')?.textContent).toContain('Root');
    component.pickVocabulary(tree.definition, 'subjects');
    component.setChoiceSource(tree.definition, 'fixed');
    expect(tree.definition.component.config?.['leafOnly']).toBeFalse();
    expect(tree.definition.component.config?.['maxDepth']).toBe(3);
    expect(component.choiceOptions(tree.definition)[0].children?.[0].id).toBe('leaf');
    component.select(checks);
    fixture.detectChanges();
    const [boolean, multiple] = Array.from(
      page.querySelectorAll<HTMLInputElement>('#fc-field-choices input[type=checkbox]')
    );
    expect(multiple.checked).toBeTrue();
    expect(boolean.disabled).toBeFalse();
    multiple.click();
    boolean.click();
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve));
    expect(document.activeElement?.id).toBe('fc-option-0-label');
    expect(page.querySelector('.fc-options-table')).toBeNull();
    expect(page.querySelector('#fc-field-choices')?.textContent).toContain('Checkbox label');
    expect(page.querySelector('#fc-field-choices')?.textContent).not.toContain('Stored value');
    expect(component.choiceOptions(checks.definition)).toEqual([{ label: '', value: 'true' }]);
    expect(checks.definition.component.config?.booleanMode).toBeTrue();
    component.setChoiceSource(checks.definition, 'vocabulary');
    component.addChoice(checks.definition, component.choiceOptions(checks.definition), 'fc-option');
    expect(component.choiceSource(checks.definition)).toBe('fixed');
    expect(component.choiceOptions(checks.definition).length).toBe(1);
  });

  it('shows the legacy yes/no finding once and explains when vocabulary prevents that mode', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions.push({
      name: 'confirmed',
      component: {
        class: 'CheckboxInputComponent',
        config: { booleanMode: true, vocabRef: 'funders' },
      },
    });
    api.validate.and.resolveTo({
      findings: [
        {
          severity: 'warning',
          code: 'checkbox-boolean-mode-conflict',
          pointer: '/componentDefinitions/2/component/config/booleanMode',
          message: 'Yes/no mode uses a single checkbox.',
        },
      ],
      translations: {},
    });
    fixture.ngZone!.run(() => component.editSource(JSON.stringify(draft)));
    component.select(component.allNodes.at(-1)!);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const choices = fixture.nativeElement.querySelector('#fc-field-choices') as HTMLElement;
    expect(choices.textContent?.match(/Yes\/no mode uses a single checkbox/g)?.length).toBe(1);
    const mode = choices.querySelector<HTMLInputElement>('#fc-checkbox-mode')!;
    expect(mode.checked).toBeTrue();
    mode.click();
    fixture.detectChanges();
    expect(mode.disabled).toBeTrue();
    expect(mode.getAttribute('aria-describedby')).toContain('fc-checkbox-mode-help');
    expect(choices.querySelector('#fc-checkbox-mode-help')?.textContent).toContain('Choose Fixed options');
  });

  it('keeps Run in tab order while the first sample loads and counts distinct required fields', async () => {
    const page: HTMLElement = fixture.nativeElement;
    component.showTab('preview');
    fixture.detectChanges();
    const button = page.querySelector<HTMLButtonElement>('#fc-run-test')!;
    expect(button.disabled).toBeFalse();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(page.querySelector('#fc-test-reason')?.classList.contains('fc-inline-error')).toBeFalse();
    await component.runTest();
    expect(api.test).not.toHaveBeenCalled();
    const result: ValidationTest = {
      status: 'resolved',
      mode: 'shadow',
      shouldBlock: false,
      diagnostics: [],
      blockingErrors: [
        { class: 'required', message: 'missing', lineagePaths: { dataModel: ['items', 0, 'name'] } },
        { class: 'required', message: 'missing', lineagePaths: { dataModel: ['items', 0, 'name'] } },
        { class: 'required', message: 'missing', lineagePaths: { dataModel: ['items', 1, 'name'] } },
      ],
      advisoryErrors: [],
      effectiveGroups: [],
      advisoryGroups: [],
    };
    expect((await import('./form-config-preview-interaction')).simulationSummary(result, component)).toContain(
      '2 required fields are missing.'
    );
    expect(
      (await import('./form-config-preview-interaction')).simulationSummary(
        { ...result, status: 'unresolved', blockingErrors: [] },
        component
      )
    ).toBe('The test could not complete validation.');
  });

  it('shows legacy reserved validator membership only when it can be removed', () => {
    const node = component.allNodes[1];
    const validators = component.validators(node.definition);
    validators[0].groups = { include: ['none', 'submit'], exclude: ['none'] };
    component.select(node);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const definitions = page.querySelector('#fc-field-validation-groups')!;
    const legacy = Array.from(definitions.querySelectorAll('label')).find(
      label => label.textContent?.trim() === 'No validators (reserved)'
    )!;
    expect(legacy.querySelector('input')?.checked).toBeTrue();
    legacy.querySelector('input')!.click();
    fixture.detectChanges();
    expect(definitions.textContent).not.toContain('No validators (reserved)');
    expect(validators[0].groups).toEqual({ include: ['submit'], exclude: ['none'] });
    expect(validators[1].groups).toBeUndefined();
  });

  it('explains pending groups in both the operation and the diff and translates the operation summary', () => {
    const policy = component.operations[0][1];
    policy.label = '@field-title';
    policy.enabledValidationGroups = [];
    component.showTab('validation');
    component.setBlockingMode(policy, 'selected');
    const page: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    page.querySelector<HTMLButtonElement>('#fc-toggle-diff')!.click();
    fixture.detectChanges();
    expect(page.querySelector('.fc-operation summary')?.textContent).toContain('Project title');
    expect(page.querySelector('.fc-operation [id$="-pending"]')?.textContent).toContain(
      'choose a different blocking mode'
    );
    expect(page.querySelector('#fc-diff')?.textContent).toContain('The diff shows the last complete policy.');
    expect(component.saveUnavailable).toBeTrue();
  });

  it('keeps advisory checkboxes synchronized and excludes groups that start with every validator', () => {
    const value = structuredClone(sampleForm) as Draft;
    value.validationGroups!['whole'] = { description: 'Whole form', initialMembership: 'all' };
    value.validationGroups!['hints'] = { description: 'Hints', initialMembership: 'none' };
    value.componentDefinitions.push({
      name: 'suggestions',
      component: { class: 'SuggestedValidationSummaryComponent', config: { enabledValidationGroups: ['whole'] } },
    });
    component.editSource(JSON.stringify(value));
    component.select(component.allNodes.at(-1)!);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const inspector = page.querySelector('#fc-field-advisory')!;
    const checkbox = (group: Element, name: string) =>
      Array.from(group.querySelectorAll('label'))
        .find(label => label.textContent?.trim().startsWith(name))
        ?.querySelector<HTMLInputElement>('input');
    expect(inspector.textContent).toContain('whole (unavailable for suggestions)');
    checkbox(inspector, 'whole')!.click();
    fixture.detectChanges();
    expect(checkbox(inspector, 'whole')).toBeUndefined();
    expect(checkbox(inspector, 'all')).toBeUndefined();
    checkbox(inspector, 'hints')!.click();
    component.showTab('validation');
    fixture.detectChanges();
    const summary = page.querySelector('[id^="fc-summary-fc-policy-"]')!;
    expect(summary.querySelector('legend')?.textContent?.trim()).toBe('Suggestions');
    expect(checkbox(summary, 'hints')?.checked).toBeTrue();
    checkbox(summary, 'submit')!.click();
    fixture.detectChanges();
    expect(checkbox(inspector, 'submit')?.checked).toBeTrue();
    const blocking = document.getElementById(
      component.policyControlId('/validationOperations/submit/enabledValidationGroups')
    )!;
    expect(blocking.textContent).toContain('submit (also used for suggestions)');
    expect(blocking.textContent).toContain('run as blocking checks for this operation');
    expect(component.selected?.definition.component.config?.enabledValidationGroups).toEqual(['hints', 'submit']);
  });

  it('requires an explicit new blocking mode and round-trips all, none, and selected groups', () => {
    component.showTab('validation');
    component.operationName = 'publish';
    component.addOperation();
    expect(component.operationError).toBe('Choose a blocking mode.');
    expect(component.draft!.validationOperations!['publish']).toBeUndefined();
    component.setBlockingMode(component.newOperation, 'selected');
    component.addOperation();
    expect(component.operationError).toBe('Choose at least one blocking group.');
    component.setBlockingGroup(component.newOperation, 'submit', true);
    component.addOperation();
    const policy = component.draft!.validationOperations!['publish'];
    expect(policy.enabledValidationGroups).toEqual(['submit']);
    component.setBlockingMode(policy, 'all');
    expect(policy.enabledValidationGroups).toEqual([]);
    component.setBlockingMode(policy, 'none');
    expect(policy.enabledValidationGroups).toEqual(['none']);
    component.setBlockingMode(policy, 'selected');
    expect(component.saveBlockedReason).toContain('Select a blocking group');
    expect(policy.enabledValidationGroups).toEqual(['none']);
    component.setBlockingGroup(policy, 'submit', true);
    expect(policy.enabledValidationGroups).toEqual(['submit']);
    component.setBlockingGroup(policy, 'submit', false);
    expect(component.saveBlockedReason).toContain('Select a blocking group');
    component.setBlockingMode(policy, 'all');
    expect(component.saveBlockedReason).toBe('');
    component.setOperationChoices(policy, 'roles', ['Researcher']);
    component.setOperationChoices(policy, 'allowedTargetSteps', ['review']);
    component.operationText(policy, 'label', 'Publish dataset');
    component.operationText(policy, 'description', 'Send for review');
    expect(policy).toEqual({
      enabledValidationGroups: [],
      roles: ['Researcher'],
      allowedTargetSteps: ['review'],
      label: 'Publish dataset',
      description: 'Send for review',
    });
    component.setOperationChoices(policy, 'allowedTargetSteps', []);
    component.setOperationChoices(policy, 'roles', []);
    expect(component.operationRestrictionSummary(policy, 'roles')).toBe(
      'No roles allowed. Add a role or clear the role restriction.'
    );
    expect(component.operationRestrictionSummary(policy, 'allowedTargetSteps')).toContain(
      'No stage transitions allowed.'
    );
    component.setOperationChoices(policy, 'allowedTargetSteps');
    component.setOperationChoices(policy, 'roles');
    expect(policy.roles).toBeUndefined();
    expect(policy.allowedTargetSteps).toBeUndefined();
    expect(component.operationRestrictionSummary(policy, 'roles')).toBe('Any role can use this operation.');
    expect(component.operationRestrictionSummary(policy, 'allowedTargetSteps')).toContain(
      'Any workflow stage is allowed'
    );
  });

  it('opens Advanced and focuses the invalid operation key after submission', async () => {
    component.showTab('validation');
    component.operationName = 'Publish';
    component.operationKey = 'invalid key';
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const key = page.querySelector<HTMLInputElement>('#fc-operation-key')!;
    expect(key.closest('details')?.open).toBeFalse();
    fixture.ngZone!.run(() =>
      page
        .querySelector('#fc-operation-name')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(key.closest('details')?.open).toBeTrue();
    expect(document.activeElement).toBe(key);
    expect(key.getAttribute('aria-invalid')).toBe('true');
  });
  it('prunes redundant inherited roles and names the parent that hides a field', () => {
    const child: Definition = {
      name: 'description',
      component: { class: 'TextAreaComponent' },
      constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
    };
    const section: Definition = {
      name: 'project',
      component: { class: 'GroupComponent', config: { label: 'Project', componentDefinitions: [child] } },
      constraints: { authorization: { allowRoles: ['Admin', 'Researcher'] } },
    };
    const node = outline([section])[0].children[0];
    expect(component.accessSummary(node)).toBe('Visible only to people who have Admin, in edit mode.');
    section.constraints!.allowModes = ['view'];
    expect(component.accessSummary(node)).toBe(
      'Hidden because the parent section “Project” is only shown in view mode.'
    );
    delete section.constraints!.allowModes;
    section.component.config!['visible'] = false;
    expect(component.accessSummary(node)).toBe('Hidden because the parent section “Project” is hidden.');
    section.component.config!['visible'] = true;
    child.layout = { class: 'DefaultLayout', config: { visible: false } };
    expect(component.accessSummary(node)).toBe('Hidden by this field’s visibility settings.');
    child.layout.config!.visible = true;
    section.constraints!.authorization!.allowRoles = ['Researcher', 'Reviewer'];
    expect(component.accessSummary(node)).toBe(
      'Visible only to people who have Admin and at least one of Researcher or Reviewer (required by Project), in edit mode.'
    );
  });

  it('shares rules only when versions differ and retains focus and outline search across the changes', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions = [
      {
        name: 'description',
        component: { class: 'TextAreaComponent', config: { label: 'Description display' } },
        model: { class: 'TextAreaModel' },
        overrides: { formModeClasses: { view: { component: 'ContentComponent' } } },
        constraints: { allowModes: ['view'] },
      },
      {
        name: 'description',
        component: { class: 'TextAreaComponent', config: { label: 'Edit description' } },
        model: { class: 'TextAreaModel' },
        constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
      },
    ];
    component.editSource(JSON.stringify(draft));
    component.select(component.allNodes[1]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const panel = page.querySelector('.fc-visibility-counterpart')!;
    const projection = () => page.querySelector('#fc-apply-visibility-effects');
    const apply = () =>
      [...page.querySelectorAll('button')].find(item =>
        item.textContent?.includes('Apply these rules to all 2 displays')
      );
    expect(page.querySelector('#fc-field-modes')?.textContent).toContain('Edit only');
    expect(page.querySelector('#fc-field-modes input')).toBeNull();
    expect(page.querySelector('#fc-field-modes legend')?.textContent).toBe('Allowed modes for this version');
    expect(page.querySelector('form-config-visibility-displays [aria-live]')).toBeNull();
    expect(page.querySelector('form-config-visibility-displays')?.textContent).toContain(
      'Visible only to people who have Admin, in edit mode.'
    );
    expect(panel.textContent).toContain('Description display');
    expect(panel.textContent).toContain('Visible to everyone only in view mode.');
    expect(panel.textContent).toContain('This version has different visibility rules from the selected field.');
    expect(apply()?.getAttribute('aria-describedby')).toBe('fc-apply-visibility-effects');
    expect(projection()?.textContent).toContain('Visible only to people who have Admin, in view mode.');
    fixture.ngZone!.run(() => apply()!.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('fc-undo-visibility');
    expect(projection()).toBeNull();
    expect(apply()).toBeUndefined();
    expect(component.allNodes.map(node => node.definition.constraints)).toEqual([
      { allowModes: ['view'], authorization: { allowRoles: ['Admin'] } },
      { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
    ]);
    expect(panel.textContent).toContain('Visible only to people who have Admin, in view mode.');
    expect(panel.textContent).not.toContain('different visibility rules');
    const selected = component.selected!;
    for (const mode of ['edit', 'view', 'all'] as const) component.editModes(selected.definition, mode);
    expect(selected.definition.constraints).toEqual({ allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } });
    expect(component.accessSummary(component.allNodes[0])).toBe('Visible only to people who have Admin, in view mode.');

    component.filterOutline('All', 'Edit description');
    fixture.detectChanges();
    fixture.ngZone!.run(() => panel.querySelector('a')!.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selected!.definition.component.config?.label).toBe('Description display');
    expect(component.search).toBe('Edit description');
    expect(component.visibleNodes).toContain(component.outlineRow(component.selected!));
    expect(document.activeElement?.id).toBe('fc-field-modes');
  });

  it('leads with deny-only restrictions in current and projected visibility, including inherited rules', () => {
    const edit: Definition = {
      name: 'description',
      component: { class: 'TextAreaComponent' },
      constraints: { allowModes: ['edit'], authorization: { denyRoles: ['Researcher'] } },
    };
    const view: Definition = {
      name: 'description',
      component: { class: 'TextAreaComponent' },
      constraints: { allowModes: ['view'] },
    };
    const parent: Definition = {
      name: 'project',
      component: { class: 'GroupComponent', config: { componentDefinitions: [view] } },
      constraints: { authorization: { denyRoles: ['Reviewer'] } },
    };
    const [editNode, parentNode] = outline([edit, parent]);
    const [viewNode] = parentNode.children;
    expect(component.accessSummary(editNode)).toBe(
      'Hidden from anyone with Researcher. Visible to everyone else in edit mode.'
    );
    expect(component.accessSummary(viewNode)).toBe(
      'Hidden from anyone with Reviewer. Visible to everyone else in view mode.'
    );
    expect(component.projectedAccessSummary(editNode, viewNode)).toBe(
      'Hidden from anyone with Researcher or Reviewer. Visible to everyone else in view mode.'
    );
  });

  it('warns about all displays of a shared answer and applies or restores their rules together', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    const answer = (label: string): Definition => ({
      name: 'description',
      component: { class: 'TextAreaComponent', config: { label } },
      model: { class: 'TextAreaModel' },
    });
    draft.componentDefinitions = [
      {
        name: 'main',
        component: {
          class: 'TabComponent',
          config: {
            label: 'Main',
            tabs: [
              {
                name: 'project',
                component: {
                  class: 'TabContentComponent',
                  config: {
                    label: 'Project',
                    componentDefinitions: [answer('Project description')],
                  },
                },
              },
            ],
          },
        },
      },
      answer('Description'),
      {
        ...answer('Related description'),
        name: 'old_description',
        overrides: { replaceName: 'description' },
        constraints: { authorization: { denyRoles: ['Reviewer'] } },
      },
    ];
    component.editSource(JSON.stringify(draft));
    component.select(component.allNodes[2]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('form-config-visibility-displays')?.textContent).toContain(
      'Related description (Form root) can still read this answer there under different access rules.'
    );
    const selected = component.selected!;
    component.editModes(selected.definition, 'edit');
    component.editRoles(selected.definition, 'allowRoles', ['Admin']);
    fixture.detectChanges();
    const displays = () => [...page.querySelectorAll('.fc-visibility-counterpart')];
    expect(displays().length).toBe(2);
    expect(displays()[0].textContent).toContain(
      'Description (Form root) can still read this answer there under different access rules.'
    );
    expect(displays()[0].textContent).toContain('Visible to everyone in edit and view modes.');
    expect(
      component.lintMessage({
        severity: 'warning',
        code: 'shared-visibility-conflict',
        pointer: selected.pointer + '/constraints',
        message: 'Server wording',
        counterpart: { pointer: selected.pointer, mode: 'all', distinguish: false },
      })
    ).toContain('Main / Project / Project description');

    const apply = () => page.querySelector<HTMLButtonElement>('#fc-apply-visibility')!;
    expect(apply().textContent).toContain('Apply Project description rules to all 3 displays');
    fixture.ngZone!.run(() => apply().click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('fc-undo-visibility');
    expect(component.announcement).toContain('Undo is available.');
    expect(displays().every(display => !display.textContent?.includes('different access rules'))).toBeTrue();
    expect(component.allNodes.slice(3).map(item => item.definition.constraints)).toEqual([
      { denyModes: ['view'], authorization: { allowRoles: ['Admin'] } },
      { denyModes: ['view'], authorization: { allowRoles: ['Admin'] } },
    ]);
    fixture.ngZone!.run(() => page.querySelector<HTMLButtonElement>('#fc-undo-visibility')!.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(apply());
    expect(component.announcement).toBe('Restored the previous visibility rules.');
    expect(component.allNodes.slice(3).map(item => item.definition.constraints)).toEqual([
      undefined,
      { authorization: { denyRoles: ['Reviewer'] } },
    ]);
    expect(component.selected?.definition.constraints?.denyModes).toEqual(['view']);
    fixture.ngZone!.run(() => (displays()[0].querySelector('a') as HTMLAnchorElement).click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.arrangementLabel(component.selected!)).toBe('Description');
    expect(document.activeElement?.id).toBe('fc-field-modes');
  });

  it('names both directions of sharing rules and opens the more restrictive display from lint', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    const make = (label: string): Definition => ({
      name: 'description',
      model: { class: 'TextAreaModel' },
      component: { class: 'TextAreaComponent', config: { label } },
    });
    const restricted = { ...make('Project description'), constraints: { authorization: { allowRoles: ['Admin'] } } };
    draft.componentDefinitions = [
      make('Description'),
      { ...restricted, name: 'projectDescription', overrides: { replaceName: 'description' } },
    ];
    component.editSource(JSON.stringify(draft));
    const [open, stricter] = component.allNodes;
    const finding: Finding = {
      severity: 'warning',
      code: 'shared-visibility-conflict',
      pointer: open.pointer + '/constraints',
      location: stricter.pointer,
      message: 'Different display',
      counterpart: { pointer: stricter.pointer, mode: 'all', distinguish: false },
    };
    component.jump(finding);
    expect(component.selected?.pointer).toBe(stricter.pointer);
    component.select(open);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('#fc-apply-visibility-effects')?.textContent).toContain('This would widen access');
    const apply = [...page.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Apply Project description rules to Description'
    )!;
    const announce = spyOn(component, 'announce').and.callThrough();
    apply.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.allNodes[0].definition.constraints?.authorization?.allowRoles).toEqual(['Admin']);
    expect(announce).toHaveBeenCalledOnceWith('Applied the visibility rules to all 2 displays. Undo is available.');
  });

  it('names the model-backed and display-only View links separately for a field with three versions', async () => {
    const draft = structuredClone(sampleForm) as Draft;
    draft.componentDefinitions = [
      {
        name: 'description',
        component: { class: 'TextAreaComponent' },
        model: { class: 'TextAreaModel' },
        constraints: { allowModes: ['edit'], authorization: { denyRoles: ['Researcher'] } },
      },
      {
        name: 'description',
        component: { class: 'TextAreaComponent' },
        model: { class: 'TextAreaModel' },
        constraints: { allowModes: ['view'] },
      },
      {
        name: 'ContentComponent-fields-0',
        component: {
          class: 'ContentComponent',
          config: { content: 'description', template: '{{get formData content}}' },
        },
        constraints: { allowModes: ['view'] },
      },
    ];
    component.editSource(JSON.stringify(draft));
    component.select(component.allNodes[0]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect([...page.querySelectorAll('.fc-visibility-counterpart a')].map(link => link.textContent)).toEqual([
      'Go to field Text area 2 in Form root',
      'Go to field Instructions 1 (view display) in Form root',
    ]);
    expect(
      component.lintMessage({
        severity: 'warning',
        code: 'paired-visibility-conflict',
        pointer: '/componentDefinitions/0/constraints',
        message: 'Server wording',
        counterpart: { pointer: '/componentDefinitions/2', mode: 'view', distinguish: false },
      })
    ).toBe(
      'Visibility rules differ from the View-mode version “Instructions 1 (view display)”. Review all versions or apply the same rules across versions.'
    );
    expect(page.querySelector('[aria-describedby="fc-apply-visibility-effects"]')?.textContent?.trim()).toBe(
      'Apply these rules to all 3 displays'
    );
  });

  it('derives a standalone definition’s mode from its allow and deny lists', () => {
    const definition: Definition = {
      name: 'description',
      component: { class: 'TextAreaComponent' },
      constraints: { allowModes: ['view'], denyModes: ['edit'] },
    };
    expect(component.visibilityMode(definition)).toBe('view');
    definition.constraints!.denyModes = ['view'];
    expect(component.visibilityMode(definition)).toBe('');
    component.editModes(definition, 'edit');
    expect(definition.constraints).toEqual({ allowModes: ['edit'] });
  });

  it('uses translated operation labels and one warning per conflict, and transfers the button to the simulator', async () => {
    const data = detail();
    data.workflowStages.push({ name: 'draft', label: 'Draft', recordType: 'dataset' });
    const draft = data.configuration as Draft;
    draft.validationOperations = {
      submit: { label: '@field-title', enabledValidationGroups: ['submit'], roles: [], allowedTargetSteps: ['draft'] },
      duplicate: { label: '@field-title', enabledValidationGroups: [] },
    };
    const nodePath = '/componentDefinitions/2/component/config/';
    data.findings = [
      {
        severity: 'warning',
        pointer: nodePath + 'operation',
        code: 'operation-role-conflict',
        message: 'Duplicate role message',
      },
      {
        severity: 'warning',
        pointer: nodePath + 'targetStep',
        code: 'operation-target-conflict',
        message: 'Duplicate stage message',
      },
    ];
    draft.componentDefinitions.push({
      name: 'save',
      component: { class: 'SaveButtonComponent', config: { operation: 'submit', targetStep: 'review' } },
    });
    api.get.and.resolveTo(data);
    await component.loadForm(data.name, true);
    component.select(component.allNodes.at(-1)!);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const operation = page.querySelector<HTMLSelectElement>('#fc-field-operation')!;
    expect([...operation.options].map(option => option.text.trim())).toEqual([
      'Default validation',
      'Project title (submit)',
      'Project title (duplicate)',
    ]);
    expect(page.querySelector('#fc-save-role-conflict')?.textContent).toContain(
      '“Project title (submit)” allows no roles'
    );
    expect(operation.getAttribute('aria-describedby')).toContain('fc-save-role-conflict');
    expect(page.querySelector('#fc-save-stage-conflict')?.textContent).toContain('Allowed stages: Draft (draft).');
    expect(page.querySelector('#fc-save-group-conflict')?.textContent).toContain(
      'Project title (submit)” (blocking: submit)'
    );
    const browserPolicy = (label: string) =>
      [...page.querySelectorAll<HTMLInputElement>('#fc-field-save-groups input')].find(
        input => input.nextElementSibling?.textContent === label
      )!;
    browserPolicy('Selected groups').click();
    fixture.detectChanges();
    expect(page.querySelector('#fc-save-group-conflict')?.textContent?.trim()).toBe('');
    browserPolicy('Current form groups').click();
    expect(page.querySelector('#fc-feedback-operation')?.textContent).not.toContain('Duplicate role message');
    expect(page.querySelector('#fc-feedback-target')?.textContent).not.toContain('Duplicate stage message');
    const test = [...page.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Test this button'
    )!;
    fixture.ngZone!.run(() => test.click());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.tab).toBe('preview');
    expect(component.operation).toBe('submit');
    expect(component.targetStep).toBe('review');
    expect(document.activeElement?.id).toBe('fc-button-test-context');
    const simulator = page.querySelector('.fc-preview-sheet')!;
    expect(
      [...simulator.querySelectorAll('p[tabindex], .fc-sample-actions select, .fc-sample-actions button')]
        .slice(0, 3)
        .map(control => control.id)
    ).toEqual(['fc-button-test-context', 'fc-test-operation', 'fc-run-test']);
    expect(page.querySelector('#fc-run-test')?.getAttribute('aria-describedby')).toContain('fc-button-test-context');
    expect(page.querySelector('.fc-sample-actions select option[value="submit"]')?.textContent).toContain(
      'Project title · Used by: “Save button 1” button'
    );
    expect(
      simulatorDiagnostic(component, {
        code: 'record-validation-operation-target-unauthorized',
        message: '',
        severity: 'error',
      })
    ).toContain('“Project title (submit)” does not allow a move to “Review (review)”');
    const roleIssue = {
      code: 'record-validation-operation-role-unauthorized',
      message: '',
      severity: 'error',
    } as const;
    expect(simulatorDiagnostic(component, roleIssue)).toContain(
      'allows no roles. Add an allowed role or choose Clear role restriction'
    );
    component.operations[0][1].roles = ['Admin'];
    expect(simulatorDiagnostic(component, roleIssue)).toContain('(Researcher)');
    component.operations[0][1].roles = [];
    api.test.and.resolveTo({
      status: 'unresolved',
      mode: 'shadow',
      shouldBlock: true,
      blockingErrors: [],
      advisoryErrors: [],
      effectiveGroups: [],
      advisoryGroups: [],
      diagnostics: [{ code: 'record-validation-operation-target-unauthorized', message: '', severity: 'error' }],
    });
    await previewReady();
    await component.runTest();
    fixture.detectChanges();
    const denied = '“Project title (submit)” does not allow a move to “Review (review)”.';
    expect(page.querySelector('.fc-test-results .fc-result')?.textContent).toContain(denied);
    expect(page.querySelectorAll('.fc-test-results .fc-error').length).toBe(1);
    expect(page.querySelector<HTMLDetailsElement>('.fc-test-results details')?.open).toBeFalse();
    expect(page.querySelector('.fc-test-results details')?.textContent).toContain('Server mode shadow');
    expect(component.announcement).toContain(denied);
    expect(component.announcement).not.toContain('0 findings');
    const host = document.createElement('form-config-editor');
    page.before(host);
    host.append(page);
    try {
      expect(getComputedStyle(page.querySelector('.fc-simulator')!).alignItems).toBe('start');
    } finally {
      host.replaceWith(page);
    }
    component.setOperationChoices(component.operations[0][1], 'allowedTargetSteps', []);
    page.querySelector<HTMLButtonElement>('#fc-tab-validation')!.click();
    fixture.detectChanges();
    const warnings = [...page.querySelectorAll('form-config-chip-picker .fc-warning-status')];
    expect(warnings.map(warning => warning.textContent)).toEqual([
      'No roles allowed. Add a role or clear the role restriction.',
      'No stage transitions allowed. This rule applies only to stage changes. Add a target stage or clear the stage restriction.',
    ]);
    expect(component.lintLocation('/validationOperations/submit/roles')).toBe('Operation Project title (submit)');
    expect(
      [...page.querySelectorAll('button')].some(
        button => button.textContent?.trim() === 'Remove Project title (submit)'
      )
    ).toBeTrue();
  });

  for (const settings of ['lookup settings', 'file settings', 'PDF history settings', 'shared reference']) {
    for (const preview of [false, true]) {
      it(
        'announces applying and undoing ' + settings + ' once ' + (preview ? 'after Preview' : 'in Structure & Fields'),
        async () => {
          const node = component.allNodes.at(-1)!;
          const { definition } = node;
          component.select(node);
          fixture.detectChanges();
          const page: HTMLElement = fixture.nativeElement;
          const announcements = () =>
            [...page.querySelectorAll('[aria-live="polite"]')]
              .filter(region => !region.closest('[hidden]'))
              .map(region => region.textContent?.trim())
              .filter(Boolean);
          const applied = 'Applied ' + settings;
          const restored = 'Restored ' + settings;
          component.commitStructure(
            {
              kind: settings === 'shared reference' ? 'add' : 'settings change',
              focus: definition,
              undoFocus: definition,
              quietSelection: true,
              undoControl: 'fc-inspector-heading',
              apply: () => () => {},
              message: applied,
              undoMessage: restored,
            },
            false
          );
          fixture.detectChanges();
          expect(announcements()).toEqual([applied]);
          if (preview) {
            component.showTab('preview');
            fixture.detectChanges();
            component.showTab('structure');
            fixture.detectChanges();
          }
          component.undoStructure();
          fixture.detectChanges();
          expect(announcements()).toEqual([restored]);
        }
      );
    }
  }

  it('withholds position-based findings throughout insert and move revalidation', async () => {
    const data = detail();
    const finding: Finding = {
      severity: 'warning',
      code: 'disabled-stored-answer',
      pointer: '/componentDefinitions/1/model',
      message: 'Check the description.',
    };
    data.findings = [finding];
    api.get.and.resolveTo(data);
    await component.loadForm(data.name, true);
    expect(component.outlineFindings(component.allNodes.at(-1)!)).toEqual([finding]);

    const added: Definition = { name: 'reference', component: { class: 'ReusableComponent' } };
    const list = component.draft!.componentDefinitions;
    component.commitStructure(
      {
        kind: 'add',
        focus: added,
        quietSelection: true,
        message: 'Added reference',
        undoMessage: 'Removed reference',
        apply: () => {
          list.splice(1, 0, added);
          return () => {
            list.splice(1, 1);
          };
        },
      },
      false
    );
    expect(component.displayFindings).toEqual([]);
    expect(component.outlineFindings(component.selected!)).toEqual([]);

    const shifted = { ...finding, pointer: '/componentDefinitions/2/model' };
    api.validate.and.resolveTo({ findings: [shifted], translations: {} });
    await component['checkNow']();
    expect(component.outlineFindings(component.allNodes.at(-1)!)).toEqual([shifted]);
    component.move(component.selected!, 1);
    expect(component.displayFindings).toEqual([]);
    expect(component.outlineFindings(component.selected!)).toEqual([]);
  });
});

@Component({
  standalone: false,
  template: `<form-config-chip-picker
    controlId="test-picker"
    label="Roles"
    [options]="options"
    [selected]="selected()"
    (selectionChange)="selected.set($event)"
  ></form-config-chip-picker>`,
})
class ChipPickerHost {
  readonly options = [{ name: 'Admin' }, { name: 'Reviewer' }, { name: 'Researcher' }];
  readonly selected = signal(['Admin']);
}

describe('FormConfigChipPickerComponent', () => {
  it('styles the active option with forced-color system colors', () => {
    const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules));
    const forced = rules.find(
      rule => rule instanceof CSSMediaRule && rule.conditionText === '(forced-colors: active)'
    ) as CSSMediaRule;
    const active = Array.from(forced.cssRules).find(
      rule =>
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes('.fc-chip-list [role="option"][aria-selected="true"]')
    ) as CSSStyleRule;
    expect(active.style.backgroundColor.toLowerCase()).toBe('highlight');
    expect(active.style.color.toLowerCase()).toBe('highlighttext');
    expect(active.style.outlineStyle).toBe('solid');
  });

  it('selects the first typed match with Enter and removes the last chip with empty-input Backspace', fakeAsync(() => {
    TestBed.configureTestingModule({ declarations: [ChipPickerHost], imports: [FormConfigChipPickerComponent] });
    const fixture = TestBed.createComponent(ChipPickerHost);
    const host = fixture.componentInstance;
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    const press = (key: string) => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      fixture.detectChanges();
    };
    input.focus();
    typeText(input, 're');
    fixture.detectChanges();
    expect(input.getAttribute('aria-activedescendant')).toBe('test-picker-option-0');
    press('Backspace');
    expect(host.selected()).toEqual(['Admin']);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.selected()).toEqual(['Admin', 'Reviewer']);
    expect(input.value).toBe('');
    // Both key events reach the child before Angular refreshes the parent's selection binding.
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    expect(host.selected()).toEqual(['Admin', 'Reviewer']);
    tick(250);
    input.value = 'unfinished search';
    press('Backspace');
    expect(host.selected()).toEqual(['Admin', 'Reviewer']);
    input.value = '';
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', repeat: true, bubbles: true, cancelable: true })
    );
    expect(host.selected()).toEqual(['Admin', 'Reviewer']);
    press('Backspace');
    expect(host.selected()).toEqual(['Admin']);
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toBe('Removed Reviewer from Roles.');
    expect(document.activeElement).toBe(input);

    host.selected.set(['Admin', 'Reviewer']);
    fixture.detectChanges();
    press('Backspace');
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toBe('');
    tick(50);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toBe('Removed Reviewer from Roles.');
  }));
});
