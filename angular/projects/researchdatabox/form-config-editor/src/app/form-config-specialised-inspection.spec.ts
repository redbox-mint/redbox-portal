import type { ChangeDetectorRef } from '@angular/core';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigInspectionRaw } from './form-config-inspection-raw.component';
import { inspect as inspectVersions } from './form-config-versions-inspection';
import { inspect as inspectFile } from './form-config-files-inspection';
import { outline, type Node } from './form-config-draft';
import {
  inspectLookup,
  inspectFiles,
  inspectFormValidator,
  resolveValidatorField,
  type LookupProviders,
} from '@researchdatabox/sails-ng-common';

describe('Specialised inspection summaries', () => {
  const createRaw = () => new FormConfigInspectionRaw({} as ChangeDetectorRef);
  const providers: LookupProviders = {
    vocabulary: { subjects: { name: 'Subjects', fields: { label: 'Entry label', value: 'Entry code' } } },
    namedQuery: {
      ror: { name: 'Research Organization Registry', fields: { display_name: 'Organisation name' } },
      party: { name: 'Party records', fields: { 'metadata.fullName': 'Full name', 'metadata.orcid': 'ORCID' } },
      rdmp: { name: 'Plans', fields: { title: 'Project name', oid: 'ReDBox record identifier' } },
      funding: { name: 'Grants', fields: { title: 'Grant title' } },
    },
    external: {
      geonames: { name: 'GeoNames Places', fields: { utf8_name: 'Place name' }, resultPath: 'response.docs' },
      geonamesCountries: {
        name: 'GeoNames Countries',
        fields: { utf8_name: 'Country name' },
        resultPath: 'response.docs',
      },
    },
    service: { dataciteDois: { name: 'DataCite DOI search', fields: { label: 'Citation', value: 'DOI' } } },
  };

  const shapes: Array<[string, Record<string, unknown>, string, string]> = [
    ['static', {}, 'Option label', 'Option code'],
    ['vocabulary', { sourceType: 'vocabulary', vocabRef: 'subjects' }, 'Entry label', 'Entry code'],
    [
      'ROR',
      { sourceType: 'namedQuery', queryId: 'ror', labelField: 'display_name', valueField: 'display_name' },
      'Organisation name',
      'Organisation name',
    ],
    [
      'Party',
      { sourceType: 'namedQuery', queryId: 'party', labelField: 'metadata.fullName', valueField: 'metadata.orcid' },
      'Full name',
      'ORCID',
    ],
    [
      'RDMP',
      { sourceType: 'namedQuery', queryId: 'rdmp', labelField: 'title', valueField: 'oid' },
      'Project name',
      'ReDBox record identifier',
    ],
    [
      'Funding',
      { sourceType: 'namedQuery', queryId: 'funding', labelField: 'title', valueField: 'title' },
      'Grant title',
      'Grant title',
    ],
    [
      'Places',
      {
        sourceType: 'external',
        provider: 'geonames',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
        resultArrayProperty: 'response.docs',
      },
      'Place name',
      'Place name',
    ],
    [
      'Countries',
      {
        sourceType: 'external',
        provider: 'geonamesCountries',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
        resultArrayProperty: 'response.docs',
      },
      'Country name',
      'Country name',
    ],
    ['DataCite', { sourceType: 'service', serviceId: 'dataciteDois' }, 'Citation', 'DOI'],
  ];
  for (const [name, config, shown, stored] of shapes)
    it('shows the label and value used by ' + name, () => {
      expect(inspectLookup(config, providers)).toEqual(jasmine.objectContaining({ shown, stored }));
    });

  it('sends unrecognised source types and custom mappings to Advanced while preserving the source object', () => {
    const custom = {
      sourceType: 'external',
      provider: 'geonames',
      labelField: 'custom.foo',
      optionObjectFields: { label: 'value' },
      legacy: null,
    };
    const before = JSON.stringify(custom);
    expect(inspectLookup(custom, providers).advanced).toContain('custom result settings');
    expect(inspectLookup({ sourceType: 'undocumented' }, providers).advanced).toContain('unrecognised source type');
    expect(JSON.stringify(custom)).toBe(before);
  });

  it('uses effective object storage to decide whether the lookup accepts typed text', () => {
    const config = { requireSelection: false, valueMode: 'optionObject', labelField: 'display_name' };
    expect(inspectLookup({ ...config, optionObjectFields: { code: 'value' } })).toEqual(
      jasmine.objectContaining({
        selection: 'Choose a suggestion',
        selectionNote: 'Unlisted text is discarded. Leaving the field restores any previously selected suggestion.',
      })
    );
    expect(inspectLookup({ ...config, optionObjectFields: { name: ' display_name ', code: 'value' } }).selection).toBe(
      'Suggestions or free text'
    );
    expect(inspectLookup({ ...config, requireSelection: true, optionObjectFields: { name: 'label' } }).selection).toBe(
      'Choose a suggestion'
    );
  });

  it('resolves literal control names first, then nested control paths, for the stock demo rule shape', () => {
    const rule = { class: 'different-values', config: { controlNames: ['text_1_event', 'text_2'] } };
    const label = (path: readonly string[]) =>
      new Map([
        ['["text_1_event"]', 'First text'],
        ['["text_2"]', 'Second text'],
        ['["contacts.primary"]', 'Literal contact'],
        ['["contacts","primary"]', 'Primary'],
        ['["contacts","secondary"]', 'Secondary'],
      ]).get(JSON.stringify(path));
    expect(rule.config.controlNames.map(name => resolveValidatorField(rule, [name], label))).toEqual([
      'First text',
      'Second text',
    ]);
    expect(resolveValidatorField(rule, ['contacts.primary'], label)).toBe('Literal contact');
    expect(resolveValidatorField(rule, ['contacts.secondary'], label)).toBe('Secondary');
  });

  it('rejects invalid Raw JSON shapes and reports the source location before applying', () => {
    const draft = {
      validators: [{ class: 'required' }],
      componentDefinitions: [{ name: 'test', component: { class: 'SimpleInputComponent' } }],
    };
    const apply = jasmine.createSpy('applyInspectionJson').and.returnValue('');
    const editor = { draft, applyInspectionJson: apply } as unknown as FormConfigEditorComponent;
    for (const [pointer, text, message] of [
      ['/validators', 'null', 'Line 1, column 1. Enter a JSON array of validators.'],
      [
        '/validators',
        '[\n  {"class":"required"},\n  {}\n]',
        'Line 3, column 3. Enter a validator object with a class.',
      ],
      [
        '/validators/0',
        '{"class":"custom","config":3}',
        'Line 1, column 28. Validator settings must be a JSON object.',
      ],
      [
        '/componentDefinitions/0',
        '{"name":"test","component":{"class":" "}}',
        'Line 1, column 28. Enter a component object with a class.',
      ],
      ['/componentDefinitions/0', '{\n "name":\n}', 'Line 3, column 1. Enter valid JSON before applying.'],
    ]) {
      const raw = createRaw();
      raw.editor = editor;
      raw.pointer = pointer;
      raw.reset();
      raw.text = text;
      raw.apply();
      expect(raw.error).toBe(message);
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it('allows unchanged legacy JSON and changed entries for an unknown validator class', () => {
    const draft = { validators: [null] };
    const apply = jasmine.createSpy('applyInspectionJson').and.returnValue('');
    const raw = createRaw();
    raw.editor = { draft, applyInspectionJson: apply } as unknown as FormConfigEditorComponent;
    raw.pointer = '/validators';
    raw.reset();
    raw.apply();
    expect(apply).toHaveBeenCalledOnceWith('/validators', draft.validators, [null], undefined);
    raw.text = '[{"class":"local-check","config":{"extra":null}}]';
    raw.apply();
    expect(apply.calls.mostRecent().args[2]).toEqual([{ class: 'local-check', config: { extra: null } }]);
    raw.text = '[null,{"class":"local-check","config":{"extra":null}}]';
    raw.apply();
    expect(apply.calls.mostRecent().args[2]).toEqual([null, { class: 'local-check', config: { extra: null } }]);
  });

  const compare = { class: 'different-values', config: { controlNames: ['start', 'end'] } };
  const malformed = [
    [{ groups: [] }, 'include and exclude lists'],
    [{ groups: { include: 'all' } }, 'array of validation group names'],
    [{ groups: { exclude: [false] } }, 'available for this list'],
    [{ groups: { include: ['undeclared'] } }, 'available for this list'],
    [{ targetField: 42 }, 'field for the error location'],
    [{ targetField: {} }, 'field for the error location'],
    [{ targetField: { formConfig: ['componentDefinitions', -1] } }, 'non-empty field path'],
    [{ targetField: { dataModel: ['missing'] } }, 'refers to a field in this form'],
    [
      { targetField: { formConfig: ['componentDefinitions', 0], dataModel: ['end'] } },
      'refers to a field in this form',
    ],
    [{ message: false }, 'text message'],
    [{ config: { controlNames: ['start', 3] } }, 'field name'],
  ] as const;
  for (const [patch, message] of malformed) {
    it('rejects ' + JSON.stringify(patch) + ' from both validator cards without changing the draft or Undo', () => {
      const draft = {
        validators: [compare],
        componentDefinitions: ['start', 'end'].map(name => ({
          name,
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel' },
        })),
      };
      const undo = { kind: 'JSON change' };
      const apply = jasmine.createSpy('applyInspectionJson');
      const editor = { draft, structureUndo: undo, applyInspectionJson: apply } as unknown as FormConfigEditorComponent;
      for (const pointer of ['/validators/0', '/validators']) {
        const raw = createRaw();
        raw.editor = editor;
        raw.pointer = pointer;
        raw.reset();
        const rule = { ...compare, ...patch };
        const text = JSON.stringify(pointer === '/validators' ? [rule] : rule, null, 2);
        raw.text = text;
        raw.apply();
        expect(raw.error).toMatch(/^Line [1-9]\d*, column \d+\./);
        expect(raw.error).toContain(message);
        expect(raw.text).toBe(text);
      }
      expect(apply).not.toHaveBeenCalled();
      expect(draft.validators).toEqual([compare]);
      expect(editor.structureUndo).toBe(undo as never);
    });
  }

  it('accepts a declared group and an error target with consistent field paths', () => {
    const draft = {
      validators: [compare],
      validationGroups: { submit: {} },
      componentDefinitions: [
        { name: 'end', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
      ],
    };
    const apply = jasmine.createSpy('applyInspectionJson').and.returnValue('');
    const raw = createRaw();
    raw.editor = { draft, applyInspectionJson: apply } as unknown as FormConfigEditorComponent;
    raw.pointer = '/validators/0';
    raw.reset();
    raw.text = JSON.stringify({
      ...compare,
      groups: { include: ['submit'], exclude: ['all'] },
      targetField: {
        formConfig: ['componentDefinitions', 0],
        dataModel: ['end'],
        angularComponents: ['end'],
        layout: ['end-layout'],
      },
    });
    raw.apply();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(raw.error).toBe('');
  });

  it('describes a template-only View override as a custom display', () => {
    const nodes = outline([
      {
        name: 'display',
        component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel' },
        overrides: { formModeClasses: { view: { template: '<p>Custom text</p>' } } },
      },
    ]);
    const editor = {
      presentations: {
        [nodes[0].pointer]: {
          edit: { component: 'SimpleInputComponent' },
          view: { component: 'ContentComponent', template: true },
        },
      },
      nodeFindings: () => [],
      inspectionVersions: () => [],
      effectiveModes: () => ['edit', 'view'],
      allNodes: nodes,
      lineage: (node: Node) => [node],
      arrangementLabel: () => 'Short text',
      accessSummary: () => 'Everyone',
      catalogItem: () => ({ displayName: 'Text input' }),
    } as unknown as FormConfigEditorComponent;
    expect(inspectVersions({ node: nodes[0], editor }).sections[1].rows?.[0].value).toBe(
      'Custom View display (template)'
    );
    editor.presentations![nodes[0].pointer].view = { component: 'ContentComponent' };
    editor.presentations![nodes[0].pointer].edit = { component: 'ContentComponent' };
    expect(inspectVersions({ node: nodes[0], editor }).sections[0].rows?.[0].value).toBe('Read-only display');
    expect(inspectVersions({ node: nodes[0], editor }).sections[1].rows?.[0].value).toBe('Read-only display');
    editor.presentations![nodes[0].pointer].view = { component: 'SimpleInputComponent' };
    expect(inspectVersions({ node: nodes[0], editor }).sections[1].rows?.[0].value).toBe('Text input');
    expect(inspectFormValidator(compare).advanced).toBeFalse();
    expect(inspectFormValidator({ ...compare, config: { ...compare.config, custom: true } }).advanced).toBeTrue();
  });

  it('rejects layout and model overrides without a component before changing View JSON', () => {
    const field = {
      name: 'answer',
      component: { class: 'SimpleInputComponent' },
      model: { class: 'SimpleInputModel' },
      overrides: { formModeClasses: { view: {} } },
    };
    const apply = jasmine.createSpy('applyInspectionJson');
    const raw = createRaw();
    raw.editor = {
      draft: { componentDefinitions: [field] },
      applyInspectionJson: apply,
    } as unknown as FormConfigEditorComponent;
    raw.pointer = '/componentDefinitions/0';
    raw.reset();
    for (const view of [{ layout: 'DefaultLayout' }, { model: 'SimpleInputModel' }]) {
      raw.text = JSON.stringify({ ...field, overrides: { formModeClasses: { view } } }, null, 2);
      raw.apply();
      expect(raw.error).toMatch(/^Line \d+, column \d+\. Choose a component class for this transform/);
    }
    expect(apply).not.toHaveBeenCalled();
    expect(field.overrides.formModeClasses.view).toEqual({});
  });

  it('describes file timing, configured picker sources and PDF history', () => {
    expect(inspectFiles({ enabledSources: ['onedrive'], companionUrl: '/companion' }, false)).toEqual(
      jasmine.objectContaining({
        timing: 'After the first save',
        sources: ['Device', 'OneDrive'],
      })
    );
    expect(inspectFiles({ startsWith: 'plan-pdf', recentPdfLimit: 3, showVersionColumn: true }, true)).toEqual({
      family: 'plan-pdf',
      recent: 3,
      version: 'Shown',
    });
  });

  it('uses the saved attachment list for an upload without an explicit model', () => {
    const [node] = outline([{ name: 'uploads', component: { class: 'FileUploadComponent' } }]);
    const draft = { attachmentFields: ['uploads'] };
    const editor = {
      draft,
      translate: () => 'Maximum upload size: 1 GB per file',
      lineage: () => [node],
      accessSummary: () => 'Everyone',
    } as unknown as FormConfigEditorComponent;
    const storage = () => inspectFile({ node, editor }).sections[0].rows?.find(row => row.label === 'Storage')?.value;
    expect(storage()).toContain('Record attachments');
    draft.attachmentFields = [];
    expect(storage()).toBe('Files uploaded here won’t be attached to the record.');
  });

  it('reads a presence validator without inferring a template from a custom description', () => {
    const expression =
      "($present := function($v) { $type($v) = 'string' ? $length($trim($v)) > 0 : false }; $present(title) or $present(description))";
    expect(inspectFormValidator({ class: 'jsonata-expression', config: { expression } }).fields).toEqual([
      ['title'],
      ['description'],
    ]);
    expect(
      inspectFormValidator({
        class: 'jsonata-expression',
        config: { description: 'End date after Start date', expression: 'true' },
      }).advanced
    ).toBeTrue();
  });
});
