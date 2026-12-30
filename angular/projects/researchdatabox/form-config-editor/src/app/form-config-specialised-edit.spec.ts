import { TranslationService } from '@researchdatabox/portal-ng-common';
import { TestBed } from '@angular/core/testing';
import type { SharedField } from '@researchdatabox/sails-ng-common';
import { FormConfigApiService, type FormCatalog } from './form-config-api.service';
import type { ArrangementContext, StructureEdit } from './form-config-arrangement.types';
import { flatten, outline, type Definition, type Draft } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigFilesEdit } from './form-config-files-edit.component';
import { FormConfigLookupEdit } from './form-config-lookup-edit.component';
import { FormConfigReusablePicker } from './form-config-reusable-picker.component';

describe('Structured specialised settings', () => {
  let validates: jasmine.Spy;
  let commit: jasmine.Spy;
  let draft: Draft;
  const catalog = {
    vocabularies: [{ id: 'subject-id', slug: 'subjects', name: 'Subjects', count: 4 }],
    lookupProviders: {
      vocabulary: {
        subjects: {
          name: 'Subjects',
          fields: { label: 'Entry label', value: 'Entry code' },
          vocabularySearch: { maxLabelLength: 24, example: { label: 'Microbiology', value: 'BIO' } },
        },
      },
      namedQuery: {
        ror: { name: 'ROR', fields: { display_name: 'Organisation name' } },
        party: {
          name: 'Party records',
          fields: { 'metadata.fullName': 'Full name', 'metadata.email': 'Email address' },
        },
      },
      external: {
        geonamesCountries: {
          name: 'GeoNames Countries',
          fields: { utf8_name: 'Country name' },
          resultPath: 'response.docs',
        },
        custom: { name: 'Custom endpoint', fields: {} },
      },
      service: {
        dataciteDois: {
          name: 'DataCite',
          fields: { label: 'Citation', value: 'DOI', 'attributes.titles[0].title': 'Title' },
        },
      },
    },
  } as Pick<FormCatalog, 'lookupProviders' | 'vocabularies'>;

  beforeEach(() => {
    validates = jasmine.createSpy('validate').and.resolveTo({ findings: [], translations: {} });
    commit = jasmine.createSpy('commitStructure');
    TestBed.configureTestingModule({
      providers: [
        { provide: FormConfigApiService, useValue: { validate: validates } },
        { provide: TranslationService, useValue: { t: (key: string, fallback: string) => fallback ?? key } },
      ],
    });
  });

  function setup<T extends FormConfigLookupEdit | FormConfigFilesEdit>(
    create: new () => T,
    className: string,
    config?: Record<string, unknown>,
    fields: Definition[] = [
      {
        name: 'planVersion',
        component: { class: 'SimpleInputComponent', config: { type: 'number' } },
        model: { class: 'SimpleInputModel' },
        constraints: { allowModes: ['view'] },
      },
    ]
  ): T {
    draft = {
      name: 'draft',
      attachmentFields: ['answer'],
      componentDefinitions: [
        {
          name: 'answer',
          component: { class: className, ...(config && { config }) },
          ...(className === 'PDFListComponent' && { constraints: { allowModes: ['view'] } }),
        },
        ...fields,
      ],
    };
    const allNodes = flatten(outline(draft.componentDefinitions));
    const [node] = allNodes;
    const fixture = TestBed.createComponent(create);
    const editor = {
      catalog,
      draft,
      allNodes,
      configuration: draft,
      formName: 'draft',
      draftGeneration: 1,
      workbenchDisabled: false,
      findings: [],
      arrangementLabel: (entry: typeof node) => (entry.label === 'planVersion' ? 'Plan version' : entry.label),
      focusElement: jasmine.createSpy('focusElement'),
      commitStructure: commit,
      lintMessage: (entry: { message: string }) => entry.message,
      lineage: () => [node],
    } as unknown as FormConfigEditorComponent;
    fixture.componentRef.setInput('editor', editor);
    fixture.componentRef.setInput('node', node);
    fixture.componentRef.setInput('controlId', 'edit');
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  for (const [source, id, settings] of [
    ['vocabulary', 'subjects', { vocabRef: 'subjects' }],
    ['namedQuery', 'ror', { queryId: 'ror', labelField: 'display_name', valueField: 'display_name' }],
    [
      'external',
      'geonamesCountries',
      {
        provider: 'geonamesCountries',
        resultArrayProperty: 'response.docs',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
      },
    ],
    ['service', 'dataciteDois', { serviceId: 'dataciteDois' }],
  ] as const) {
    it('checks the candidate when choosing ' + source, async () => {
      const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent', { cacheResults: false, plugin: [2, 1] });
      editor.changeSource(source);
      editor.changeProvider(id);
      await editor.check();
      const expected = { cacheResults: false, plugin: [2, 1], sourceType: source, ...settings };
      expect(validates.calls.mostRecent().args[1].componentDefinitions[0].component.config).toEqual(expected);
      expect(editor.review?.config).toEqual(expected);
    });
  }

  it('explains code-only object storage and preserves explicit false and custom keys', async () => {
    const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent', {
      sourceType: 'service',
      serviceId: 'dataciteDois',
      requireSelection: false,
      minChars: 2,
      placeholder: 'Search',
    });
    editor.changeStorage('mapped');
    editor.mapping = [
      { key: 'doi', path: 'value' },
      { key: 'title', path: 'attributes.titles[0].title' },
    ];
    expect(editor.typedNote).toContain('restores any previously selected suggestion');
    await editor.check();
    expect(editor.review?.config).toEqual({
      sourceType: 'service',
      serviceId: 'dataciteDois',
      requireSelection: false,
      minChars: 2,
      placeholder: 'Search',
      valueMode: 'optionObject',
      optionObjectFields: { doi: 'value', title: 'attributes.titles[0].title' },
    });
  });

  it('keeps untouched option data and reports the authority’s required lookup error before Apply', async () => {
    const config = { staticOptions: [{ label: 'Alpha', value: 'A', disabled: false, raw: { extra: true } }] };
    const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent', config);
    validates.and.returnValues(
      Promise.resolve({
        findings: [
          {
            code: 'required-choice-without-choices',
            severity: 'error',
            message: 'Shorten it so people can find an answer.',
            pointer: '/componentDefinitions/0/component/config/minChars',
          },
        ],
        translations: {},
      }),
      Promise.resolve({ findings: [], translations: {} })
    );
    editor.minimum = '99';
    editor.selection = true;
    await editor.check();
    expect(editor.issue).toContain('Shorten it');
    expect(editor.review).toBeUndefined();
    expect(validates.calls.first().args[1].componentDefinitions[0].component.config).toEqual({
      ...config,
      minChars: 99,
      requireSelection: true,
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps a no-schema source intact and does not call Validate for an unsupported mapping', async () => {
    const config = { sourceType: 'external', provider: 'custom', valueField: 'deep.key', keep: 4 };
    const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent', config);
    await editor.check();
    expect(editor.issue).toContain('no declared result fields');
    expect(validates).not.toHaveBeenCalled();
    expect(draft.componentDefinitions[0].component.config).toEqual(config);
  });

  it('shows the actual selected value field and its example for both types of object answer', async () => {
    const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent');
    editor.changeSource('namedQuery');
    editor.changeProvider('party');
    editor.chooseAnswer('field:metadata.email');
    editor.chooseAnswer('object');
    expect(editor.answerExample).toContain('label “Alex Morgan”, value “alex@example.org”, source type “Named query”');
    await editor.check();
    expect(editor.review?.summary.join(' ')).toContain('Email address as the value');
    editor.back();
    editor.chooseAnswer('mapped');
    editor.mapping.push({ key: 'email', path: 'value' });
    await editor.check();
    expect(editor.review?.summary.join(' ')).toContain('email from Email address');
  });

  it('shows the same vocabulary threshold for text, object and mapped answers', () => {
    const editor = setup(FormConfigLookupEdit, 'TypeaheadInputComponent');
    editor.changeSource('vocabulary');
    editor.changeProvider('subjects');
    editor.minimum = '99';
    editor.selection = true;
    expect(editor.answerExample).toContain('“BIO”');
    for (const storage of ['value', 'object', 'mapped'] as const) {
      editor.changeStorage(storage);
      expect(editor.searchGuidance).toContain('24 characters');
    }
  });

  it('merges file restriction settings, preserves source order and undoes one Apply', async () => {
    const config = {
      restrictions: { allowedFileTypes: ['.local', 'application/pdf'], maxFileSize: null, minNumberOfFiles: 1 },
      enabledSources: ['onedrive', 'dropbox'],
      companionUrl: '/companion',
      allowUploadWithoutSave: false,
      keep: 8,
    };
    const editor = setup(FormConfigFilesEdit, 'FileUploadComponent', config);
    editor.toggleType('CSV', ['.csv'], true);
    editor.toggleSource('googleDrive', true);
    editor.count = '5';
    expect(editor.listed).toBeTrue();
    await editor.check();
    const expected = {
      ...config,
      enabledSources: ['onedrive', 'dropbox', 'googleDrive'],
      restrictions: {
        ...config.restrictions,
        allowedFileTypes: ['.local', 'application/pdf', '.csv'],
        maxNumberOfFiles: 5,
      },
    };
    expect(editor.review?.config).toEqual(expected);
    editor.apply();
    const edit: StructureEdit = commit.calls.mostRecent().args[0];
    expect(edit.quietSelection).toBeTrue();
    const undo = edit.apply();
    expect(draft.componentDefinitions[0].component.config).toEqual(expected);
    undo();
    expect(draft.componentDefinitions[0].component.config).toBe(config);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('serialises Any type as null and rejects a zero file count before checking the draft', async () => {
    const editor = setup(FormConfigFilesEdit, 'FileUploadComponent', { restrictions: { allowedFileTypes: ['.csv'] } });
    editor.toggleAny(true);
    editor.count = '0';
    await editor.check();
    expect(editor.issue).toContain('at least 1');
    expect(validates).not.toHaveBeenCalled();
    editor.count = '';
    await editor.check();
    expect(editor.review?.config).toEqual({ restrictions: { allowedFileTypes: null } });
  });

  it('preserves PDF family and version defaults and retains the custom naming template', async () => {
    const config = { fileNameTemplate: '{{label}}', showVersionColumn: false, versionColumnLabelKey: 'Version kind' };
    const editor = setup(FormConfigFilesEdit, 'PDFListComponent', config);
    editor.recent = '3';
    await editor.check();
    expect(editor.review?.config).toEqual({ ...config, recentPdfLimit: 3 });
    expect(Object.hasOwn(editor.review!.config, 'startsWith')).toBeFalse();
  });

  it('reviews, applies and undoes a PDF version source and column together', async () => {
    const editor = setup(FormConfigFilesEdit, 'PDFListComponent');
    expect(editor.hasVersionSource).toBeFalse();
    expect(editor.versionSources.get('planVersion')).toEqual({ label: 'Plan version', kind: 'Number' });
    editor.chooseVersionSource('planVersion');
    editor.version = true;
    editor.family = 'publication-pdf';
    await editor.check();
    expect(editor.review?.summary).toContain('Read version values from Plan version.');
    expect(editor.review?.summary).toContain('Publication PDFs attached to the record.');
    editor.apply();
    const edit: StructureEdit = commit.calls.mostRecent().args[0];
    expect(edit.quietSelection).toBeTrue();
    const undo = edit.apply();
    expect(draft.componentDefinitions[0].component.config).toEqual({
      startsWith: 'publication-pdf',
      versionColumnValueField: 'planVersion',
      showVersionColumn: true,
    });
    undo();
    expect(draft.componentDefinitions[0].component.config).toBeUndefined();
  });

  it('offers numeric answers and scalar lists that have controls in the PDF mode', () => {
    const input = (name: string | null, type: string): Definition => ({
      name,
      component: { class: 'SimpleInputComponent', config: { type } },
      constraints: { allowModes: ['view'] },
    });
    const list = (name: string, elementTemplate: Definition): Definition => ({
      name,
      component: { class: 'RepeatableComponent', config: { elementTemplate } },
      constraints: { allowModes: ['view'] },
    });
    const editor = setup(FormConfigFilesEdit, 'PDFListComponent', {}, [
      input('title', 'text'),
      input('version', 'number'),
      list('versions', input(null, 'text')),
      { name: 'date', component: { class: 'DateInputComponent' } },
      { ...input('editOnly', 'number'), constraints: { allowModes: ['edit'] } },
      { ...input('viewAsContent', 'number'), constraints: undefined },
      list('contributors', {
        name: null,
        component: { class: 'GroupComponent', config: { componentDefinitions: [input('number', 'number')] } },
      }),
      {
        name: 'group',
        component: { class: 'GroupComponent', config: { componentDefinitions: [input('version', 'number')] } },
      },
    ]);
    expect([...editor.versionSources.entries()]).toEqual([
      ['version', { label: 'version', kind: 'Number' }],
      ['versions', { label: 'versions', kind: 'List of versions' }],
    ]);
  });

  it('shows the lint warning when reviewing other edits to an incompatible saved source', async () => {
    const message = 'Choose a number or list of versions.';
    validates.and.resolveTo({
      findings: [
        {
          code: 'invalid-pdf-version-source',
          severity: 'warning',
          pointer: '/componentDefinitions/0/component/config/versionColumnValueField',
          message,
        },
      ],
      translations: {},
    });
    const editor = setup(
      FormConfigFilesEdit,
      'PDFListComponent',
      { versionColumnValueField: 'title', showVersionColumn: true },
      [{ name: 'title', component: { class: 'SimpleInputComponent', config: { type: 'text' } } }]
    );
    expect(editor.versionSources.size).toBe(0);
    editor.version = false;
    await editor.check();
    expect(editor.review?.warnings).toEqual([message]);
    expect(editor.review?.config).toEqual({ versionColumnValueField: 'title', showVersionColumn: false });
  });

  it('excludes a restricted number, names it in the legacy selection, and clears it by choosing None', async () => {
    const editor = setup(
      FormConfigFilesEdit,
      'PDFListComponent',
      { versionColumnValueField: 'planVersion', showVersionColumn: true },
      [
        {
          name: 'planVersion',
          component: { class: 'SimpleInputComponent', config: { type: 'number' } },
          model: { class: 'SimpleInputModel' },
          constraints: { allowModes: ['view'], authorization: { allowRoles: ['Admin'] } },
        },
      ]
    );
    expect(editor.versionSources.has('planVersion')).toBeFalse();
    expect(editor.unavailableVersionLabel).toBe('Plan version');
    expect(editor.versionHelp).toContain('some roles that can see the PDF list in View');
    expect(editor.versionHelp).toContain('choose None');
    editor.chooseVersionSource('');
    await editor.check();
    expect(editor.review?.config).toEqual({ showVersionColumn: false });
  });

  it('guides an all-modes number to a hidden View control and hides the list hint for a number', () => {
    const number: Definition = {
      name: 'planVersion',
      component: { class: 'SimpleInputComponent', config: { type: 'number' } },
      model: { class: 'SimpleInputModel' },
    };
    const unavailable = setup(FormConfigFilesEdit, 'PDFListComponent', {}, [number]);
    expect(unavailable.versionHelp).toContain('split the field');
    expect(unavailable.versionHelp).toContain('Hidden number for PDF history');
    const available = setup(FormConfigFilesEdit, 'PDFListComponent', {}, [
      {
        ...number,
        constraints: { allowModes: ['view'] },
      },
    ]);
    available.chooseVersionSource('planVersion');
    expect(available.versionHelp).toBe('');
  });

  it('reviews and undoes an attachment-only change without editing the field config', async () => {
    const editor = setup(FormConfigFilesEdit, 'FileUploadComponent');
    editor.listed = false;
    await editor.check();
    expect(validates.calls.mostRecent().args[1].attachmentFields).toEqual([]);
    expect(editor.review?.summary.at(-1)).toContain('won’t be attached');
    editor.apply();
    const edit: StructureEdit = commit.calls.mostRecent().args[0];
    const undo = edit.apply();
    expect(draft.attachmentFields).toEqual([]);
    expect(draft.componentDefinitions[0].component.config).toBeUndefined();
    undo();
    expect(draft.attachmentFields).toEqual(['answer']);
  });

  it('rejects a shared name collision and inserts only the reference and local overrides', async () => {
    const shared: SharedField[] = [
      {
        name: 'person',
        componentClass: 'GroupComponent',
        layoutClass: 'DefaultLayout',
        label: 'Person',
        path: ['person'],
        children: [{ label: 'Email', path: ['person', 'email'], children: [] }],
      },
    ];
    draft = {
      name: 'draft',
      componentDefinitions: [
        { name: 'contact', component: { class: 'GroupComponent' } },
        { name: 'title', component: { class: 'SimpleInputComponent' } },
      ],
    };
    const nodes = outline(draft.componentDefinitions);
    const operation = jasmine.createSpy('preflight').and.resolveTo(undefined);
    const context = {
      action: 'below',
      formName: 'draft',
      reusableFields: { person: shared },
      catalog: [],
      current: () => ({ draft, nodes, generation: 1 }),
      translate: (value: string) => value,
      label: (node: { definition: { name: string } }) => node.definition.name,
      commit,
      preflight: operation,
    } as unknown as ArrangementContext;
    const fixture = TestBed.createComponent(FormConfigReusablePicker);
    fixture.componentRef.setInput('context', context);
    fixture.componentRef.setInput('location', { slot: 'root', after: nodes[0].definition });
    fixture.detectChanges();
    const editor = fixture.componentInstance;
    editor.select('person');
    editor.caption = '';
    await editor.check();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#fc-reuse-caption').getAttribute('aria-invalid')).toBe('true');
    editor.caption = 'Person';
    editor.groupName = 'contact';
    await editor.check();
    expect(editor.issue).toContain('“contact” already uses');
    expect(operation).not.toHaveBeenCalled();
    expect(draft.componentDefinitions.map(row => row.name)).toEqual(['contact', 'title']);

    editor.groupName = 'supervisor';
    editor.caption = 'Supervisor';
    validates.and.resolveTo({
      findings: [],
      translations: {},
      sharedFields: {
        '/componentDefinitions/1': {
          applied: [
            {
              ...shared[0],
              label: 'Supervisor',
              path: ['supervisor'],
              children: [{ label: 'Email', path: ['supervisor', 'email'], children: [] }],
            },
          ],
        },
      },
    });
    await editor.check();
    expect(operation).toHaveBeenCalledTimes(1);
    expect(editor.paths(editor.review!.fields).at(-1)?.path).toBe('supervisor / email');
    editor.apply();
    const undo = (commit.calls.mostRecent().args[0] as StructureEdit).apply();
    expect(draft.componentDefinitions[1]).toEqual({
      name: 'supervisor',
      overrides: { reusableFormName: 'person' },
      component: {
        class: 'ReusableComponent',
        config: {
          label: 'Supervisor',
          componentDefinitions: [
            {
              name: 'person',
              component: { class: 'GroupComponent' },
              overrides: { replaceName: 'supervisor' },
              layout: { class: 'DefaultLayout', config: { label: 'Supervisor' } },
            },
          ],
        },
      },
    });
    undo();
    expect(draft.componentDefinitions.map(row => row.name)).toEqual(['contact', 'title']);
  });
});
