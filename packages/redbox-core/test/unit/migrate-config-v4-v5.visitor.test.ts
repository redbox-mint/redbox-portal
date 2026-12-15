import path from 'path';
import jsonata from 'jsonata';
import {
  MigrationV4ToV5FormConfigVisitor,
  migrateDataClassification,
  migrateFormConfigFile,
  migrateFormConfigVerify,
  reusableFormDefinitions,
} from '../../src';
import { consoleLogger as testingLogger } from '@researchdatabox/sails-ng-common';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));

describe('Migrate v4 to v5 Visitor', async () => {
  const relPath = path.relative(path.join(__dirname, 'packages/sails-ng-common'), __dirname);

  describe('full migration', async () => {
    beforeEach(() => {
      (globalThis as any).sails = { config: { auth: { defaultBrand: 'default' } } };
      (globalThis as any).VocabularyService = {
        getEntries: async () => ({
          entries: [
            { label: 'Open', value: 'open' },
            { label: 'Closed', value: 'closed' },
          ],
        }),
      };
    });

    afterEach(() => {
      delete (globalThis as any).sails;
      delete (globalThis as any).VocabularyService;
    });

    // Full form config migration tests
    [
      {
        in: 'support/ng19-forms-migration/inputFiles/test-only-dataRecord-1.0-draft.js',
      },
      {
        in: 'support/ng19-forms-migration/inputFiles/test-only-tab-citation-1.0.js',
      },
    ].forEach((item: { in: string }) => {
      it(`should migrate from ${item.in}`, async function () {
        const inputFile = path.resolve(relPath, item.in);

        const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
        const actual = await migrateFormConfigFile(visitor, inputFile);
        expect(actual.migrated).to.not.be.empty;
        expect(actual.tsContent).to.not.be.empty;

        const serialised = JSON.stringify(actual);
        expect(serialised).to.not.contain('v4ClassName "ANDSVocab"');

        await migrateFormConfigVerify(actual.migrated, testingLogger);
      });
    });

    // Data classification to question tree migration tests.
    [
      {
        in: 'support/ng19-forms-migration/inputFiles/definition.js',
      },
    ].forEach((item: { in: string }) => {
      it(`should migrate data classification from ${item.in} to question tree config`, async function () {
        const inputFile = path.resolve(relPath, item.in);

        const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
        const actual = migrateDataClassification(visitor, inputFile);
        expect(actual.formConfig).to.not.be.empty;
        expect(actual.migratedConfig).to.not.be.empty;

        const serialised = JSON.stringify(actual);
        expect(serialised).to.not.contain('v4ClassName "ANDSVocab"');

        await migrateFormConfigVerify(actual.formConfig, testingLogger);
      });
    });
  });

  it('preserves a legacy TextField maxLength as an input limit and validator', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'input-length-migration',
        fields: [
          { class: 'TextField', definition: { name: 'shortName', maxLength: 8 } },
          { class: 'TextField', definition: { name: 'name' } },
        ],
      },
    });

    const [limited, unlimited] = migrated.componentDefinitions;
    expect(limited.component.class).to.equal('SimpleInputComponent');
    expect(limited.component.config).to.have.property('maxLength', 8);
    expect(limited.model?.config?.validators).to.deep.include({ class: 'maxLength', config: { maxLength: 8 } });
    expect(JSON.parse(JSON.stringify(unlimited.component.config))).not.to.have.property('maxLength');
  });

  it('maps MarkdownTextArea to RichTextEditor with markdown output format', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'rich-text-migration',
        fields: [
          {
            class: 'MarkdownTextArea',
            compClass: 'MarkdownTextAreaComponent',
            definition: {
              name: 'description',
              label: 'Description',
              rows: '6',
            },
          },
        ],
      },
    });

    expect((migrated.componentDefinitions ?? []).length).to.be.greaterThan(0);
    const field =
      (migrated.componentDefinitions ?? []).find(component => component?.name === 'description') ??
      migrated.componentDefinitions[0];
    expect(field.component.class).to.equal('RichTextEditorComponent');
    expect(field.model?.class).to.equal('RichTextEditorModel');
    expect((field.component.config as Record<string, unknown>)?.outputFormat).to.equal('markdown');
  });

  it('normalizes legacy top-level form css classes to rb-form classes', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-css-migration',
        viewCssClasses: 'row col-md-offset-1 col-md-10',
        editCssClasses: 'row col-md-12',
        fields: [],
      },
    });

    expect(migrated.viewCssClasses).to.equal('redbox-form form rb-form-view');
    expect(migrated.editCssClasses).to.equal('redbox-form form rb-form-edit');
  });

  it('adds save status immediately before the validation summary', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-status-summary-migration',
        fields: [],
      },
    });

    const saveStatusIndex = migrated.componentDefinitions.findIndex(component => component.name === 'save_status');
    const validationSummaryIndex = migrated.componentDefinitions.findIndex(
      component => component.name === 'validation_summary'
    );

    expect(saveStatusIndex).to.be.greaterThan(-1);
    expect(validationSummaryIndex).to.equal(saveStatusIndex + 1);
    const saveStatus = migrated.componentDefinitions[saveStatusIndex].component;
    expect(saveStatus.class).to.equal('SaveStatusComponent');
    expect(saveStatus.config ?? {}).not.to.have.property('showClientValidationFailure');
    expect(migrated.componentDefinitions[validationSummaryIndex].component.class).to.equal(
      'ValidationSummaryComponent'
    );
    expect(migrated.componentDefinitions[validationSummaryIndex].constraints).to.deep.equal({
      authorization: { allowRoles: [], denyRoles: [] },
      allowModes: [],
    });
  });

  it('omits the legacy form-render-complete test marker', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-render-complete-marker-migration',
        fields: [
          {
            class: 'Container',
            definition: {
              id: 'form-render-complete',
              label: 'Test',
              fields: [
                {
                  class: 'Container',
                  compClass: 'TextBlockComponent',
                  definition: {
                    value: 'will be empty',
                    type: 'span',
                  },
                },
              ],
            },
          },
          {
            class: 'TextField',
            definition: {
              name: 'title',
              label: 'Test',
            },
          },
        ],
      },
    });

    expect(migrated.componentDefinitions.some(component => component.name === 'form-render-complete')).to.equal(false);
    expect(migrated.componentDefinitions.some(component => component.name === 'title')).to.equal(true);
    expect(JSON.stringify(migrated)).to.not.contain('will be empty');
  });

  it('omits sparse legacy field entries while migrating nested retriever subscriptions', async function () {
    const warnings: string[] = [];
    const testLogger = {
      ...testingLogger,
      warn: (message: unknown) => warnings.push(String(message ?? '')),
    };
    const visitor = new MigrationV4ToV5FormConfigVisitor(testLogger);
    const migrated = await visitor.start({
      data: {
        name: 'sparse-field-migration',
        fields: [
          {
            class: 'TabOrAccordionContainer',
            compClass: 'TabOrAccordionContainerComponent',
            definition: {
              id: 'mainTab',
              fields: [
                {
                  class: 'Container',
                  definition: {
                    id: 'about',
                    label: 'About',
                    fields: [
                      {
                        class: 'RecordMetadataRetriever',
                        compClass: 'RecordMetadataRetrieverComponent',
                        definition: {
                          name: 'rdmpGetter',
                        },
                      },
                      ,
                      {
                        class: 'TextField',
                        definition: {
                          name: 'title',
                          subscribe: {
                            rdmpGetter: {
                              onValueUpdate: [
                                {
                                  action: 'utilityService.getPropertyFromObject',
                                  field: 'title',
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const serialised = JSON.stringify(migrated);
    expect(serialised).to.not.contain('v4ClassName ""');
    expect(serialised).to.contain('"name":"title"');
    expect(warnings.some(msg => msg.includes('Omitting empty legacy field entry'))).to.equal(true);
  });

  it('applies checkbox tree migration edge-case fallbacks and coercions', async function () {
    const warnings: string[] = [];
    const testLogger = {
      ...testingLogger,
      warn: (message: unknown) => warnings.push(String(message ?? '')),
    };
    const visitor = new MigrationV4ToV5FormConfigVisitor(testLogger);
    const migrated = await visitor.start({
      data: {
        name: 'checkbox-tree-edge',
        fields: [
          {
            class: 'ANDSVocab',
            compClass: 'ANDSVocabComponent',
            definition: {
              name: 'dc:subject_anzsrc:for',
              leafOnly: 'definitely',
              maxDepth: 'not-a-number',
              regex: '[',
              value: { bad: 'shape' },
            },
          },
        ],
      },
    });
    expect(migrated.componentDefinitions).to.have.length.greaterThan(0);
    const migratedField = migrated.componentDefinitions[0];
    const migratedFieldConfig = migratedField.component.config as Record<string, unknown> | undefined;
    expect(migratedField.component.class).to.equal('CheckboxTreeComponent');
    expect(migratedFieldConfig?.vocabRef).to.equal(undefined);
    expect(migratedFieldConfig?.leafOnly).to.equal(true);
    expect(migratedFieldConfig?.maxDepth).to.equal(undefined);
    expect(migratedFieldConfig?.labelTemplate).to.equal('{{default (split notation "/" -1) notation}} - {{label}}');
    expect(migratedField.model?.class).to.equal('CheckboxTreeModel');
    expect(Array.isArray(migratedField.model?.config?.defaultValue)).to.equal(true);
    expect((migratedField.model?.config?.defaultValue as unknown[]).length).to.equal(0);
    expect(warnings.some(msg => msg.includes('missing vocabId/vocabRef'))).to.equal(true);
    expect(warnings.some(msg => msg.includes("malformed 'leafOnly'"))).to.equal(true);
    expect(warnings.some(msg => msg.includes("invalid 'maxDepth'"))).to.equal(true);
    expect(warnings.some(msg => msg.includes('malformed regex'))).to.equal(true);
    expect(warnings.some(msg => msg.includes('coerced non-array default value'))).to.equal(true);
  });

  it('migrates no-option legacy toggles to boolean checkboxes', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-toggle-migration',
        fields: [
          {
            class: 'Toggle',
            compClass: 'ToggleComponent',
            definition: {
              name: 'embargoByDate',
              defaultValue: false,
              label: '@dataPublication-embargoEnabled',
              controlType: 'checkbox',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('CheckboxInputComponent');
    expect(migratedField.model?.class).to.equal('CheckboxInputModel');
    expect(migratedField.component.config).to.deep.include({
      options: [],
      booleanMode: true,
      multipleValues: false,
    });
    // The legacy boolean default is representable now that the model accepts booleans,
    // so the field starts unticked and saves false rather than null.
    expect((migratedField.model?.config as Record<string, unknown>)?.defaultValue).to.equal(false);
  });

  it('backtick quotes non-identifier property names in migrated subscribe templates', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-subscribe-migration',
        fields: [
          {
            class: 'RecordMetadataRetriever',
            compClass: 'RecordMetadataRetrieverComponent',
            definition: { name: 'rdmpGetter' },
          },
          {
            class: 'Toggle',
            compClass: 'ToggleComponent',
            definition: {
              name: 'project-hdr',
              controlType: 'checkbox',
              subscribe: {
                rdmpGetter: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'project-hdr' }],
                },
              },
            },
          },
          {
            class: 'TextArea',
            compClass: 'TextAreaComponent',
            definition: {
              name: 'description',
              subscribe: {
                rdmpGetter: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'description' }],
                },
              },
            },
          },
        ],
      },
    });

    const templateFor = (name: string) =>
      migrated.componentDefinitions.find(item => item.name === name)?.expressions?.[0]?.config?.template;

    // `event.value["project-hdr"]` is a JSONata filter predicate, so it would return the
    // whole source object instead of the property.
    expect(templateFor('project-hdr')).to.equal('event.value.`project-hdr`');
    expect(templateFor('description')).to.equal('event.value.description');

    const source = { event: { value: { 'project-hdr': true, description: 'a description' } } };
    expect(await jsonata(templateFor('project-hdr') as string).evaluate(source)).to.equal(true);
    expect(await jsonata(templateFor('description') as string).evaluate(source)).to.equal('a description');
  });

  it('backtick quotes non-identifier property names in migrated subscribe templates', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-subscribe-migration',
        fields: [
          {
            class: 'RecordMetadataRetriever',
            compClass: 'RecordMetadataRetrieverComponent',
            definition: { name: 'rdmpGetter' },
          },
          {
            class: 'Toggle',
            compClass: 'ToggleComponent',
            definition: {
              name: 'project-hdr',
              controlType: 'checkbox',
              subscribe: {
                rdmpGetter: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'project-hdr' }],
                },
              },
            },
          },
          {
            class: 'TextArea',
            compClass: 'TextAreaComponent',
            definition: {
              name: 'description',
              subscribe: {
                rdmpGetter: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'description' }],
                },
              },
            },
          },
        ],
      },
    });

    const templateFor = (name: string) =>
      migrated.componentDefinitions.find(item => item.name === name)?.expressions?.[0]?.config?.template;

    // `event.value["project-hdr"]` is a JSONata filter predicate, so it would return the
    // whole source object instead of the property.
    expect(templateFor('project-hdr')).to.equal('event.value.`project-hdr`');
    expect(templateFor('description')).to.equal('event.value.description');

    const source = { event: { value: { 'project-hdr': true, description: 'a description' } } };
    expect(await jsonata(templateFor('project-hdr') as string).evaluate(source)).to.equal(true);
    expect(await jsonata(templateFor('description') as string).evaluate(source)).to.equal('a description');
  });

  it('migrates legacy selection options to arrays for dropdown and checkbox inputs', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'legacy-selection-options',
        fields: [
          {
            class: 'SelectionField',
            compClass: 'DropdownFieldComponent',
            definition: {
              name: 'retention',
              options: [
                { value: '', label: '@empty' },
                { value: 'permanent', label: '@permanent' },
              ],
            },
          },
          {
            class: 'SelectionField',
            compClass: 'SelectionFieldComponent',
            definition: {
              name: 'notes',
              controlType: 'checkbox',
              options: [{ value: 'heritage', label: '@heritage' }],
            },
          },
        ],
      },
    });

    const dropdown = migrated.componentDefinitions.find(component => component.name === 'retention');
    const checkbox = migrated.componentDefinitions.find(component => component.name === 'notes');
    expect(dropdown?.component.class).to.equal('DropdownInputComponent');
    expect(checkbox?.component.class).to.equal('CheckboxInputComponent');
    expect((dropdown?.component.config as Record<string, unknown>)?.options).to.deep.equal([
      { label: '@empty', value: '', disabled: undefined },
      { label: '@permanent', value: 'permanent', disabled: undefined },
    ]);
    expect((checkbox?.component.config as Record<string, unknown>)?.options).to.deep.equal([
      { label: '@heritage', value: 'heritage', disabled: undefined },
    ]);
  });

  it('builds nested component JSON pointers without regex-based trailing slash trimming', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger) as unknown as {
      buildNestedComponentJsonPointer(containerPointer: string, componentName: string): string;
    };

    expect(visitor.buildNestedComponentJsonPointer('', 'child')).to.equal('/child');
    expect(visitor.buildNestedComponentJsonPointer('/', 'child')).to.equal('/child');
    expect(visitor.buildNestedComponentJsonPointer('/parent/', 'child')).to.equal('/parent/child');
    expect(visitor.buildNestedComponentJsonPointer('/parent//', 'child')).to.equal('/parent/child');
  });

  it('maps LinkValueComponent to ContentComponent with a legacy-compatible link template', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'link-value-migration',
        fields: [
          {
            class: 'LinkValueComponent',
            definition: {
              name: 'citation_url',
              label: '@dataPublication-citation-url',
              help: '@dataPublication-citation-url-help',
              type: 'text',
              target: '_self',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions.find(component => component.name === 'citation_url-link-value');
    const hiddenBindingField = migrated.componentDefinitions.find(component => component.name === 'citation_url');
    expect(migratedField).to.not.equal(undefined);
    expect(hiddenBindingField).to.not.equal(undefined);
    const migratedFieldResolved = migratedField!;
    const hiddenBindingFieldResolved = hiddenBindingField!;
    const componentConfig = migratedFieldResolved.component.config as Record<string, unknown>;
    expect(migratedFieldResolved.name).to.equal('citation_url-link-value');
    expect(migratedFieldResolved.component.class).to.equal('ContentComponent');
    expect(migratedFieldResolved.model).to.equal(undefined);
    expect(componentConfig?.label).to.equal(undefined);
    expect((migratedFieldResolved.layout?.config as Record<string, unknown>)?.label).to.equal(undefined);
    expect((migratedFieldResolved.layout?.config as Record<string, unknown>)?.helpText).to.equal(undefined);
    expect(componentConfig?.content).to.deep.equal({
      label: '@dataPublication-citation-url',
      valuePath: 'citation_url',
      target: '_self',
    });
    expect(componentConfig?.template).to.equal(
      '{{#if (get formData content.valuePath "")}}<li class="key-value-pair padding-bottom-10">{{#if content.label}}<span class="key">{{t content.label}}</span>{{/if}}<span class="value"><a href="{{get formData content.valuePath ""}}" target="{{default content.target "_blank"}}">{{get formData content.valuePath ""}}</a></span></li>{{/if}}'
    );
    expect(hiddenBindingFieldResolved.name).to.equal('citation_url');
    expect(hiddenBindingFieldResolved.component.class).to.equal('SimpleInputComponent');
    expect(hiddenBindingFieldResolved.constraints?.allowModes).to.deep.equal(['view']);
    expect((hiddenBindingFieldResolved.component.config as Record<string, unknown>)?.type).to.equal('hidden');
    expect((hiddenBindingFieldResolved.component.config as Record<string, unknown>)?.visible).to.equal(false);
  });

  it('defaults migrated LinkValueComponent link targets to _blank when the legacy definition omits target', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'link-value-default-target-migration',
        fields: [
          {
            class: 'LinkValueComponent',
            definition: {
              name: 'landing_page',
              label: 'Landing page',
              type: 'text',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions.find(component => component.name === 'landing_page-link-value');
    expect(migratedField).to.not.equal(undefined);

    const componentConfig = migratedField!.component.config as Record<string, unknown>;
    expect(componentConfig?.content).to.deep.equal({
      label: 'Landing page',
      valuePath: 'landing_page',
    });
    expect(componentConfig?.template).to.contain('target="{{default content.target "_blank"}}"');
  });

  it('maps HtmlRawComponent to ContentComponent', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'html-raw-migration',
        fields: [
          {
            class: 'HtmlRaw',
            compClass: 'HtmlRawComponent',
            definition: {
              name: 'raw_html',
              value: '@dataPublication-data-manager',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    expect(migratedField.model).to.equal(undefined);
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.content).to.equal('@dataPublication-data-manager');
    expect(componentConfig.template).to.equal('<div>{{{t content}}}</div>');
  });

  it('maps legacy VocabField to TypeaheadInput with value coercion', async function () {
    const warnings: string[] = [];
    const testLogger = {
      ...testingLogger,
      warn: (message: unknown) => warnings.push(String(message ?? '')),
    };
    const visitor = new MigrationV4ToV5FormConfigVisitor(testLogger);
    const migrated = await visitor.start({
      data: {
        name: 'typeahead-edge',
        fields: [
          {
            class: 'VocabField',
            compClass: 'VocabFieldComponent',
            definition: {
              name: 'contributor',
              sourceType: 'query',
              vocabQueryId: 'lookup-contributor',
              titleFieldName: 'displayName',
              storeLabelOnly: false,
              disableEditAfterSelect: true,
              forceClone: true,
            },
            value: 'Jane Doe',
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('TypeaheadInputComponent');
    expect(migratedField.model?.class).to.equal('TypeaheadInputModel');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.sourceType).to.equal('namedQuery');
    expect(componentConfig.queryId).to.equal('lookup-contributor');
    expect(componentConfig.labelField).to.equal('displayName');
    expect(componentConfig.valueMode).to.equal('optionObject');
    expect(componentConfig.readOnlyAfterSelect).to.equal(true);

    const modelConfig = migratedField.model?.config as Record<string, unknown>;
    expect(modelConfig).to.not.equal(undefined);
    expect(warnings.some(msg => msg.includes("dropped legacy property 'forceClone'"))).to.equal(true);
  });

  it('migrates static typeahead options and prefers legacy options over staticOptions', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'typeahead-static-options',
        fields: [
          {
            class: 'VocabField',
            compClass: 'VocabFieldComponent',
            definition: {
              name: 'contributorRole',
              sourceType: 'static',
              titleFieldName: 'name',
              valueFieldName: 'id',
              options: [
                'Researcher',
                { name: 'Data steward', id: 'steward' },
                { label: 'Librarian', value: 'librarian' },
              ],
              staticOptions: [{ label: 'Should not be used', value: 'ignore' }],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('TypeaheadInputComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.sourceType).to.equal('static');

    const staticOptions = componentConfig.staticOptions as Array<Record<string, unknown>>;
    expect(staticOptions).to.deep.equal([
      { label: 'Researcher', value: 'Researcher' },
      { label: 'Data steward', value: 'steward' },
      { label: 'Librarian', value: 'librarian' },
    ]);
  });

  it('omits legacy ParameterRetriever fields and logs the runtime-context replacement', async function () {
    const warnings: string[] = [];
    const testLogger = {
      ...testingLogger,
      warn: (message: unknown) => warnings.push(String(message ?? '')),
    };
    const visitor = new MigrationV4ToV5FormConfigVisitor(testLogger);
    const migrated = await visitor.start({
      data: {
        name: 'parameter-retriever-migration',
        fields: [
          {
            class: 'ParameterRetriever',
            compClass: 'ParameterRetrieverComponent',
            definition: {
              name: 'parameterRetriever',
              label: 'Legacy Param',
            },
          },
          {
            class: 'TextField',
            definition: {
              name: 'title',
              label: 'Title',
            },
          },
        ],
      },
    });

    expect((migrated.componentDefinitions ?? []).some(component => component?.name === 'parameterRetriever')).to.equal(
      false
    );
    expect((migrated.componentDefinitions ?? []).some(component => component?.name === 'title')).to.equal(true);
    expect(warnings.some(msg => msg.includes("ParameterRetriever 'parameterRetriever'"))).to.equal(true);
    expect(warnings.some(msg => msg.includes('requestParams runtime context'))).to.equal(true);
  });

  it('maps legacy RecordMetadataRetriever subscriptions into fetch expressions and downstream listeners', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'record-metadata-retriever-migration',
        fields: [
          {
            class: 'ParameterRetriever',
            compClass: 'ParameterRetrieverComponent',
            definition: {
              name: 'parameterRetriever',
              parameterName: 'dataRecordOid',
            },
          },
          {
            class: 'RecordMetadataRetriever',
            compClass: 'RecordMetadataRetrieverComponent',
            definition: {
              name: 'dataRecordGetter',
              subscribe: {
                parameterRetriever: {
                  onValueUpdate: [{ action: 'publishMetadata' }],
                },
                dataRecord: {
                  relatedObjectSelected: [{ action: 'publishMetadata' }],
                },
              },
            },
          },
          {
            class: 'TextField',
            definition: {
              name: 'title',
              subscribe: {
                dataRecordGetter: {
                  onValueUpdate: [
                    {
                      action: 'utilityService.getPropertyFromObject',
                      field: 'title',
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    });

    const retriever = migrated.componentDefinitions.find(component => component.name === 'dataRecordGetter');
    expect(retriever?.component.class).to.equal('RecordMetadataRetrieverComponent');
    expect(retriever?.model).to.equal(undefined);
    expect(retriever?.component?.config?.visible).to.equal(false);
    expect(retriever?.component?.config?.label).to.equal(undefined);
    expect(retriever?.layout?.config?.visible).to.equal(false);
    expect(retriever?.layout?.config?.label).to.equal(undefined);
    expect(retriever?.expressions).to.deep.include({
      name: 'fetchOnFormReady-dataRecordOid',
      description: 'Fetch metadata on form load using request params',
      config: {
        runOnFormReady: true,
        conditionKind: 'jsonata_query',
        condition: '$exists(runtimeContext.requestParams.dataRecordOid)',
        operation: 'fetchMetadata',
        hasTemplate: true,
        template: 'runtimeContext.requestParams.dataRecordOid',
      },
    });
    expect(retriever?.expressions).to.deep.include({
      name: 'fetchOnRelatedObjectSelected-dataRecord',
      description: 'Fetch metadata when dataRecord changes',
      config: {
        conditionKind: 'jsonpointer',
        runOnFormReady: false,
        condition: '/dataRecord::field.value.changed',
        operation: 'fetchMetadata',
        hasTemplate: true,
        template:
          '$exists(event.value.oid) ? event.value.oid : ($exists(event.value.redboxOid) ? event.value.redboxOid : event.value)',
      },
    });

    const titleField = migrated.componentDefinitions.find(component => component.name === 'title');
    expect(titleField?.expressions).to.deep.include({
      name: 'dataRecordGetter-title-title',
      description: 'Populate title from dataRecordGetter metadata',
      config: {
        conditionKind: 'jsonpointer',
        runOnFormReady: false,
        condition: '/dataRecordGetter::field.value.changed',
        target: 'model.value',
        hasTemplate: true,
        template: 'event.value.title',
      },
    });
  });

  it('migrates legacy PDFList fields to PDFListComponent and survives visitor verification', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'pdf-list-migration',
        fields: [
          {
            class: 'PDFList',
            compClass: 'PDFListComponent',
            definition: {
              name: 'planPdf',
              startsWith: 'rdmp-pdf',
              recentPdfLimit: 3,
              showVersionCounter: true,
              showVersionColumn: true,
              versionColumnValueField: 'planVersion',
              versionColumnLabelKey: 'Version ',
              useVersionLabelForFileName: true,
              downloadBtnLabel: '@download-current',
              downloadPreviousBtnLabel: '@download-previous',
              downloadPrefix: 'rdmp',
              fileNameTemplate: '<%= versionLabel %>.pdf',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    const componentConfig = migratedField.component.config as Record<string, unknown>;

    expect(migratedField.component.class).to.equal('PDFListComponent');
    expect(migratedField.model?.class).to.equal('PDFListModel');
    expect(componentConfig?.startsWith).to.equal('rdmp-pdf');
    expect(componentConfig?.recentPdfLimit).to.equal(3);
    expect(componentConfig?.showVersionCounter).to.equal(true);
    expect(componentConfig?.showVersionColumn).to.equal(true);
    expect(componentConfig?.versionColumnValueField).to.equal('planVersion');
    expect(componentConfig?.versionColumnLabelKey).to.equal('Version ');
    expect(componentConfig?.useVersionLabelForFileName).to.equal(true);
    expect(componentConfig?.downloadBtnLabel).to.equal('@download-current');
    expect(componentConfig?.downloadPreviousBtnLabel).to.equal('@download-previous');
    expect(componentConfig?.downloadPrefix).to.equal('rdmp');
    expect(componentConfig?.fileNameTemplate).to.equal('{{versionLabel}}.pdf');
    expect(migratedField.layout?.config?.label).to.equal(undefined);

    await migrateFormConfigVerify(migrated, testingLogger);
  });

  it('maps legacy RecordMetadataRetriever request-param fetch expressions inside tab content containers', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'record-metadata-retriever-tab-migration',
        fields: [
          {
            class: 'TabOrAccordionContainer',
            compClass: 'TabOrAccordionContainerComponent',
            definition: {
              id: 'main_tab',
              label: 'Main tab',
              fields: [
                {
                  class: 'Container',
                  definition: {
                    id: 'aim',
                    label: 'Aim',
                    fields: [
                      {
                        class: 'ParameterRetriever',
                        compClass: 'ParameterRetrieverComponent',
                        definition: {
                          name: 'parameterRetriever',
                          parameterName: 'rdmpOid',
                        },
                      },
                      {
                        class: 'TextField',
                        definition: {
                          name: 'rdmp',
                        },
                      },
                      {
                        class: 'RecordMetadataRetriever',
                        compClass: 'RecordMetadataRetrieverComponent',
                        definition: {
                          name: 'rdmpGetter',
                          subscribe: {
                            parameterRetriever: {
                              onValueUpdate: [{ action: 'publishMetadata' }],
                            },
                            rdmp: {
                              relatedObjectSelected: [{ action: 'publishMetadata' }],
                            },
                          },
                        },
                      },
                      {
                        class: 'TextField',
                        definition: {
                          name: 'aim_project_name',
                          subscribe: {
                            rdmpGetter: {
                              onValueUpdate: [
                                {
                                  action: 'utilityService.getPropertyFromObject',
                                  field: 'title',
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const findByName = (components: any[], name: string): any => {
      for (const component of components ?? []) {
        if (component?.name === name) {
          return component;
        }
        const nestedTabs = component?.component?.config?.tabs ?? [];
        const nestedTabHit = findByName(nestedTabs, name);
        if (nestedTabHit) {
          return nestedTabHit;
        }
        const nestedComponents = component?.component?.config?.componentDefinitions ?? [];
        const nestedComponentHit = findByName(nestedComponents, name);
        if (nestedComponentHit) {
          return nestedComponentHit;
        }
      }
      return undefined;
    };

    const findPointerByName = (components: any[], name: string, parentPointer = ''): string | undefined => {
      for (const component of components ?? []) {
        const currentPointer = `${parentPointer}/${component?.name}`;
        if (component?.name === name) {
          return currentPointer;
        }
        const nestedTabs = component?.component?.config?.tabs ?? [];
        const nestedTabHit = findPointerByName(nestedTabs, name, currentPointer);
        if (nestedTabHit) {
          return nestedTabHit;
        }
        const nestedComponents = component?.component?.config?.componentDefinitions ?? [];
        const nestedComponentHit = findPointerByName(nestedComponents, name, currentPointer);
        if (nestedComponentHit) {
          return nestedComponentHit;
        }
      }
      return undefined;
    };

    const retriever = findByName(migrated.componentDefinitions as any[], 'rdmpGetter');
    const targetField = findByName(migrated.componentDefinitions as any[], 'aim_project_name');
    const retrieverPointer = findPointerByName(migrated.componentDefinitions as any[], 'rdmpGetter');
    const sourcePointer = findPointerByName(migrated.componentDefinitions as any[], 'rdmp');

    expect(retriever?.component.class).to.equal('RecordMetadataRetrieverComponent');
    expect(retriever?.component?.config?.visible).to.equal(false);
    expect(retriever?.component?.config?.label).to.equal(undefined);
    expect(retriever?.layout?.config?.visible).to.equal(false);
    expect(retriever?.layout?.config?.label).to.equal(undefined);
    expect(retriever?.expressions).to.deep.include({
      name: 'fetchOnFormReady-rdmpOid',
      description: 'Fetch metadata on form load using request params',
      config: {
        runOnFormReady: true,
        conditionKind: 'jsonata_query',
        condition: '$exists(runtimeContext.requestParams.rdmpOid)',
        operation: 'fetchMetadata',
        hasTemplate: true,
        template: 'runtimeContext.requestParams.rdmpOid',
      },
    });
    expect(retriever?.expressions).to.deep.include({
      name: 'fetchOnRelatedObjectSelected-rdmp',
      description: 'Fetch metadata when rdmp changes',
      config: {
        conditionKind: 'jsonpointer',
        runOnFormReady: false,
        condition: `${sourcePointer}::field.value.changed`,
        operation: 'fetchMetadata',
        hasTemplate: true,
        template:
          '$exists(event.value.oid) ? event.value.oid : ($exists(event.value.redboxOid) ? event.value.redboxOid : event.value)',
      },
    });
    expect(targetField?.expressions).to.deep.include({
      name: 'rdmpGetter-aim_project_name-title',
      description: 'Populate aim_project_name from rdmpGetter metadata',
      config: {
        conditionKind: 'jsonpointer',
        runOnFormReady: false,
        condition: `${retrieverPointer}::field.value.changed`,
        target: 'model.value',
        hasTemplate: true,
        template: 'event.value.title',
      },
    });
  });

  it('omits the form-ready RecordMetadataRetriever fetch expression when parameter metadata is missing', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'record-metadata-retriever-without-parameter',
        fields: [
          {
            class: 'RecordMetadataRetriever',
            compClass: 'RecordMetadataRetrieverComponent',
            definition: {
              name: 'rdmpGetter',
              subscribe: {
                parameterRetriever: {
                  onValueUpdate: [{ action: 'publishMetadata' }],
                },
              },
            },
          },
        ],
      },
    });

    const retriever = migrated.componentDefinitions.find(component => component.name === 'rdmpGetter');
    const expressions = retriever?.expressions ?? [];
    expect(expressions.some(expr => expr.name.startsWith('fetchOnFormReady-'))).to.equal(false);
  });

  it('maps RepeatableVocabComponent to RepeatableComponent with Typeahead elementTemplate', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'repeatable-vocab-edge',
        fields: [
          {
            class: 'RepeatableContainer',
            compClass: 'RepeatableVocabComponent',
            definition: {
              name: 'foaf:fundedBy_foaf:Agent',
              label: '@dmpt-foaf:fundedBy_foaf:Agent',
              help: '@dmpt-foaf:fundedBy_foaf:Agent-help',
              fields: [
                {
                  class: 'VocabField',
                  definition: {
                    disableEditAfterSelect: false,
                    vocabQueryId: 'fundingBody',
                    sourceType: 'query',
                    titleFieldArr: ['dc_description'],
                    stringLabelToField: 'dc_description',
                    placeHolder: '@lookup-placeholder-text',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('RepeatableComponent');
    expect(migratedField.model?.class).to.equal('RepeatableModel');

    const repeatableConfig = migratedField.component.config as Record<string, unknown>;
    const elementTemplate = repeatableConfig.elementTemplate as Record<string, unknown>;
    expect(elementTemplate).to.not.equal(undefined);
    expect(elementTemplate.name).to.equal('');
    expect((elementTemplate.component as Record<string, unknown>).class).to.equal('TypeaheadInputComponent');
    expect((elementTemplate.model as Record<string, unknown>).class).to.equal('TypeaheadInputModel');
    expect((elementTemplate.layout as Record<string, unknown>).class).to.equal('RepeatableElementLayout');

    const typeaheadConfig = (elementTemplate.component as Record<string, unknown>).config as Record<string, unknown>;
    expect(typeaheadConfig.sourceType).to.equal('namedQuery');
    expect(typeaheadConfig.queryId).to.equal('fundingBody');
    expect(typeaheadConfig.labelField).to.equal('dc_description');
  });

  it('preserves canSort on migrated repeatable components', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'repeatable-sortable',
        fields: [
          {
            class: 'RepeatableContainer',
            compClass: 'RepeatableTextfieldComponent',
            definition: {
              name: 'sortable_people',
              canSort: true,
              fields: [
                {
                  class: 'TextField',
                  definition: {
                    name: 'name',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect((migratedField.component.config as Record<string, unknown>).canSort).to.equal(true);
  });

  it('maps legacy external VocabField to external TypeaheadInput config', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'typeahead-external',
        fields: [
          {
            class: 'VocabField',
            compClass: 'VocabFieldComponent',
            definition: {
              name: 'dc:coverage_dc:identifier',
              sourceType: 'external',
              provider: 'geonamesCountries',
              resultArrayProperty: 'response.docs',
              titleFieldArr: ['utf8_name'],
              fieldNames: ['utf8_name'],
              stringLabelToField: 'utf8_name',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('TypeaheadInputComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.sourceType).to.equal('external');
    expect(componentConfig.provider).to.equal('geonamesCountries');
    expect(componentConfig.resultArrayProperty).to.equal('response.docs');
    expect(componentConfig.labelField).to.equal('utf8_name');
    expect(componentConfig.valueField).to.equal('utf8_name');
  });

  it('maps RepeatableContributor layout label from definition name when label is missing on both parent and child', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'repeatable-contributor-label-fallback',
        fields: [
          {
            class: 'RepeatableContributor',
            compClass: 'RepeatableContributorComponent',
            definition: {
              name: 'contributor_oi',
              fields: [
                {
                  class: 'ContributorField',
                  definition: {
                    help: '@dmpt-people-tab-otherdatacreators-help',
                    nameColHdr: '@dmpt-people-tab-name-hdr',
                    emailColHdr: '@dmpt-people-tab-email-hdr',
                    orcidColHdr: '@dmpt-people-tab-orcid-hdr',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('RepeatableComponent');
    expect(migratedField.layout?.class).to.equal('DefaultLayout');
    expect((migratedField.layout?.config as Record<string, unknown>)?.label).to.equal('contributor_oi');
  });

  it('maps RepeatableContributor layout label from inner field label when parent label is missing', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'repeatable-contributor-label-inner-fallback',
        fields: [
          {
            class: 'RepeatableContributor',
            compClass: 'RepeatableContributorComponent',
            definition: {
              name: 'contributor_oi',
              fields: [
                {
                  class: 'ContributorField',
                  definition: {
                    label: '@dmpt-people-tab-otherdatacreators',
                    help: '@dmpt-people-tab-otherdatacreators-help',
                    nameColHdr: '@dmpt-people-tab-name-hdr',
                    emailColHdr: '@dmpt-people-tab-email-hdr',
                    orcidColHdr: '@dmpt-people-tab-orcid-hdr',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('RepeatableComponent');
    expect(migratedField.layout?.class).to.equal('DefaultLayout');
    expect((migratedField.layout?.config as Record<string, unknown>)?.label).to.equal(
      '@dmpt-people-tab-otherdatacreators'
    );
  });

  it('maps legacy ContributorField with forceLookupOnly to the lookup-only reusable definition', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'contributor-force-lookup-only',
        fields: [
          {
            class: 'ContributorField',
            definition: {
              name: 'contributor_ci',
              forceLookupOnly: true,
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ReusableComponent');
    expect(migratedField.overrides).to.deep.equal({
      reusableFormName: 'standard-contributor-fields-lookup-only-group',
    });
    expect(migratedField.layout).to.equal(undefined);
  });

  it('maps legacy split-name contributors to the citation contributor definition', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'citation-contributor',
        fields: [
          {
            class: 'ContributorField',
            definition: {
              name: 'creator',
              splitNames: true,
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ReusableComponent');
    expect(migratedField.overrides).to.deep.equal({
      reusableFormName: 'citation-contributor-fields-with-title-family-given-group',
    });
    expect(migratedField.layout).to.equal(undefined);
  });

  it('defines lookup-only contributor reusable fields with required selection and readonly email', async function () {
    const lookupOnlyFields = reusableFormDefinitions['standard-contributor-fields-lookup-only'];
    expect(lookupOnlyFields).to.have.length(3);
    const compactLookupOnlyFields = reusableFormDefinitions['standard-contributor-fields-lookup-only-name-email'];
    expect(compactLookupOnlyFields.map(field => field.name)).to.deep.equal([
      'standard_contributor_field_name',
      'standard_contributor_field_email',
      'standard_contributor_field_orcid',
    ]);

    const nameField = lookupOnlyFields[0];
    if (nameField.component?.class === 'ReusableComponent') {
      expect(nameField.component?.config?.componentDefinitions).to.have.length(1);
      expect(
        (nameField.component?.config?.componentDefinitions?.[0].component.config as Record<string, unknown>)
          ?.requireSelection
      ).to.be.true;
    } else {
      expect((nameField.component?.config as Record<string, unknown>)?.requireSelection).to.be.true;
    }

    const emailField = lookupOnlyFields[1];
    if (emailField.component?.class === 'ReusableComponent') {
      expect(emailField.component?.config?.componentDefinitions).to.have.length(1);
      expect(
        (emailField.component?.config?.componentDefinitions?.[0].component.config as Record<string, unknown>)?.readonly
      ).to.be.true;
    } else {
      expect((emailField.component?.config as Record<string, unknown>)?.requireSelection).to.be.true;
    }

    const withTitleGroup = reusableFormDefinitions['standard-contributor-fields-with-title-lookup-only-group'];
    expect(withTitleGroup).to.have.length(1);
    expect(
      (
        (withTitleGroup[0].component?.config as Record<string, unknown>)?.componentDefinitions as Array<
          Record<string, unknown>
        >
      )?.[0]?.overrides
    ).to.deep.equal({
      reusableFormName: 'standard-contributor-fields-with-title-lookup-only',
    });
  });

  it('defines citation contributor reusable fields with family and given names', async function () {
    const citationContributor = reusableFormDefinitions['citation-contributor-fields-with-title-family-given-group'];
    expect(citationContributor).to.have.length(1);

    const group = citationContributor[0];
    expect(group.name).to.equal('citation_contributor_fields_with_title_family_given_group');
    expect(group.component?.class).to.equal('GroupComponent');
    expect((group.component?.config as Record<string, unknown>)?.hostCssClasses).to.contain(
      'rb-form-contributor-inline'
    );

    const fields = (group.component?.config as Record<string, unknown>)?.componentDefinitions as Array<any>;
    expect(fields.map(field => field.name)).to.deep.equal([
      'citation_contributor_field_title',
      'citation_contributor_field_family_name',
      'given_name',
      'citation_contributor_field_email',
      'citation_contributor_field_orcid',
    ]);

    const titleOverride = fields[0].component.config.componentDefinitions[0];
    expect(titleOverride.overrides).to.deep.equal({ replaceName: 'honorific' });
    expect(titleOverride.component.config.onItemSelect).to.deep.equal({ rawPath: 'metadata.title' });

    const familyNameOverride = fields[1].component.config.componentDefinitions[0];
    expect(familyNameOverride.overrides).to.deep.equal({ replaceName: 'family_name' });
    expect(familyNameOverride.component.config.onItemSelect).to.deep.equal({ rawPath: 'metadata.familyName' });
    expect(familyNameOverride.layout.config.label).to.equal('@dmpt-people-family-hdr');

    expect(fields[2].name).to.equal('given_name');
    expect(fields[2].component.config.onItemSelect).to.deep.equal({ rawPath: 'metadata.givenName' });
    expect(fields[2].layout.config.label).to.equal('@dmpt-people-given-hdr');
  });

  it('maps legacy MapField to MapComponent and normalizes config/value', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'map-migration',
        fields: [
          {
            class: 'MapField',
            compClass: 'MapComponent',
            definition: {
              name: 'map_coverage',
              leafletOptions: {
                center: [-24.67, 134.07],
                zoom: 5,
              },
              drawOptions: {
                draw: {
                  marker: {},
                  polygon: {},
                  polyline: false,
                  rectangle: {},
                },
                edit: {},
              },
            },
            value: {},
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('MapComponent');
    expect(migratedField.model?.class).to.equal('MapModel');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.center).to.deep.equal([-24.67, 134.07]);
    expect(componentConfig.zoom).to.equal(5);
    expect(componentConfig.coordinatePrecision).to.equal(15);
    expect(componentConfig.enabledModes).to.deep.equal(['point', 'polygon', 'rectangle', 'circle', 'select']);
    const modelConfig = migratedField.model?.config as Record<string, unknown>;
    expect(modelConfig.defaultValue).to.deep.equal({
      type: 'FeatureCollection',
      features: [],
    });
  });

  it('enables select tooling by default when legacy map has no edit config', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'map-migration-no-edit',
        fields: [
          {
            class: 'MapField',
            compClass: 'MapComponent',
            definition: {
              name: 'map_coverage',
              drawOptions: {
                draw: {
                  marker: {},
                  polygon: {},
                  polyline: {},
                  rectangle: {},
                },
              },
            },
            value: {},
          },
        ],
      },
    });

    const componentConfig = migrated.componentDefinitions[0].component.config as Record<string, unknown>;
    expect(componentConfig.enabledModes).to.deep.equal([
      'point',
      'polygon',
      'linestring',
      'rectangle',
      'circle',
      'select',
    ]);
  });

  it('omits select tooling when legacy map explicitly disables editing', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'map-migration-edit-false',
        fields: [
          {
            class: 'MapField',
            compClass: 'MapComponent',
            definition: {
              name: 'map_coverage',
              drawOptions: {
                draw: {
                  marker: {},
                  polygon: {},
                  polyline: false,
                  rectangle: false,
                },
                edit: false,
              },
            },
            value: {},
          },
        ],
      },
    });

    const componentConfig = migrated.componentDefinitions[0].component.config as Record<string, unknown>;
    expect(componentConfig.enabledModes).to.deep.equal(['point', 'polygon', 'circle']);
  });

  it('migrates ButtonBarContainer as expected', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'button-bar-migration',
        fields: [
          {
            class: 'ButtonBarContainer',
            compClass: 'ButtonBarContainerComponent',
            definition: {
              name: 'buttons',
              fields: [
                {
                  class: 'SaveButton',
                  definition: { name: 'save' },
                },
                {
                  class: 'Spacer',
                  definition: { name: 'spacer' },
                },
                {
                  class: 'CancelButton',
                  definition: { name: 'cancel' },
                },
              ],
            },
          },
        ],
      },
    });

    expect(migrated.componentDefinitions).to.have.length.greaterThan(0);
    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('GroupComponent');
    expect(migratedField.model?.class).to.equal('GroupModel');
    expect(migratedField.layout?.class).to.equal('ActionRowLayout');

    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.hostCssClasses).to.be.undefined;

    const childComponents = componentConfig.componentDefinitions as any[];
    expect(childComponents).to.have.length(2);
    expect(childComponents[0].name).to.equal('save');
    expect(childComponents[0].layout?.class).to.equal('InlineLayout');
    expect(childComponents[0].layout?.config?.label).to.be.undefined;
    expect(childComponents[1].name).to.equal('cancel');
    expect(childComponents[1].layout?.class).to.equal('InlineLayout');
    expect(childComponents[1].layout?.config?.label).to.be.undefined;
    expect(childComponents.find(c => c.name === 'spacer')).to.be.undefined;

    const modelConfig = migratedField.model?.config as Record<string, unknown>;
    expect(modelConfig.disabled).to.be.true;
  });

  it('migrates SaveButton operation intent and validation options', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'save-button-target-step-migration',
        fields: [
          {
            class: 'SaveButton',
            definition: {
              name: 'save-and-submit',
              operation: 'submit',
              targetStep: 'queued',
              enabledValidationGroups: ['all', 'transitionDraftToSubmitted'],
              disableWhenInvalid: false,
              disableWhenPristine: true,
            },
          },
          { class: 'SaveButton', definition: { name: 'save-draft' } },
        ],
      },
    });

    expect(migrated.componentDefinitions).to.have.length.greaterThan(0);
    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('SaveButtonComponent');
    const migratedConfig = migratedField.component.config as Record<string, unknown>;
    expect(migratedConfig.operation).to.equal('submit');
    expect(migratedConfig.targetStep).to.equal('queued');
    expect(migratedConfig.enabledValidationGroups).to.deep.equal(['all', 'transitionDraftToSubmitted']);
    expect(migratedConfig.disableWhenInvalid).to.equal(false);
    expect(migratedConfig.disableWhenPristine).to.equal(true);
    expect((migrated.componentDefinitions[1].component.config as Record<string, unknown>).disableWhenPristine).to.be.undefined;
  });

  it('migrates the legacy workspace selector and preserves its configuration', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'workspace-selector-migration',
        fields: [
          {
            class: 'WorkspaceSelectorField',
            compClass: 'WorkspaceSelectorComponent',
            definition: {
              name: 'workspace-selector',
              open: '@open-workspace',
              saveFirst: '@save-first',
              displayType: 'cards',
              shouldSaveForm: false,
              allowAddTemplate: '<%= imports.rdmp ? "true" : "false" %>',
              defaultSelection: [{ name: 'gitlab', label: 'GitLab' }],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('WorkspaceSelectorComponent');
    expect(migratedField.model).to.be.undefined;
    expect(migratedField.layout).to.be.undefined;
    expect(migratedField.component.config).to.include({
      open: '@open-workspace',
      saveFirst: '@save-first',
      displayType: 'cards',
      shouldSaveForm: false,
      allowAddTemplate: '<%= imports.rdmp ? "true" : "false" %>',
    });
    expect((migratedField.component.config as any).defaultSelection).to.deep.equal([
      { name: 'gitlab', label: 'GitLab' },
    ]);
  });

  it('maps AnchorOrButton links to ContentComponent anchor links with InlineLayout', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'anchor-or-button-migration',
        fields: [
          {
            class: 'Container',
            compClass: 'GenericGroupComponent',
            definition: {
              name: 'link_group',
              fields: [
                {
                  class: 'AnchorOrButton',
                  definition: {
                    name: 'edit_link',
                    label: '@dmp-edit-record-link',
                    value: '/@branding/@portal/record/edit/@oid',
                    cssClasses: 'btn btn-info',
                    controlType: 'anchor',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const group = migrated.componentDefinitions[0];
    const groupConfig = group.component.config as Record<string, unknown>;
    const childComponents = groupConfig.componentDefinitions as any[];
    expect(childComponents).to.have.length(1);
    expect(childComponents[0].component.class).to.equal('ContentComponent');
    expect(childComponents[0].component.config?.label).to.be.undefined;
    expect(childComponents[0].component.config?.template).to.equal(
      '<a href="{{concat "/" branding "/" portal "/record/edit/" oid}}" class="{{content.cssClasses}}">{{t content.label}}</a>'
    );
    expect(childComponents[0].layout?.class).to.equal('InlineLayout');
  });

  it('maps legacy delete button redirectLocation tokens to a Handlebars template', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'delete-button-migration',
        fields: [
          {
            class: 'SaveButton',
            definition: {
              name: 'confirmDelete',
              label: 'Delete this record',
              closeOnSave: true,
              redirectLocation: '/@branding/@portal/dashboard/dataPublication',
              isDelete: true,
            },
          },
        ],
      },
    });

    expect(migrated.componentDefinitions[0].component.class).to.equal('DeleteButtonComponent');
    const deleteButtonConfig = migrated.componentDefinitions[0].component.config as any;
    expect(deleteButtonConfig?.closeOnDelete).to.be.true;
    expect(deleteButtonConfig?.redirectLocation).to.equal(
      '{{concat "/" branding "/" portal "/dashboard/dataPublication"}}'
    );
  });

  it('maps legacy form-inline groups to ActionRowLayout with InlineLayout children', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'inline-group-migration',
        fields: [
          {
            class: 'Container',
            compClass: 'GenericGroupComponent',
            definition: {
              name: 'actions',
              cssClasses: 'form-inline',
              fields: [
                {
                  class: 'AnchorOrButton',
                  definition: {
                    name: 'edit_link',
                    label: '@dmp-edit-record-link',
                  },
                },
                {
                  class: 'PDFList',
                  definition: {
                    name: 'pdf',
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const group = migrated.componentDefinitions[0];
    const groupConfig = group.component.config as Record<string, unknown>;
    const childComponents = groupConfig.componentDefinitions as any[];

    expect(group.layout?.class).to.equal('ActionRowLayout');
    const groupLayoutConfig = (group.layout?.config ?? {}) as Record<string, unknown>;
    expect(groupLayoutConfig.alignment).to.equal('start');
    expect(groupLayoutConfig.compact).to.equal(true);
    expect(groupLayoutConfig.containerCssClass).to.contain('rb-form-action-row--legacy-inline');
    expect(group.overrides?.formModeClasses?.view?.component).to.equal('GroupComponent');
    expect(childComponents).to.have.length(2);
    expect(childComponents[0].layout?.class).to.equal('InlineLayout');
    expect(childComponents[1].layout?.class).to.equal('InlineLayout');
  });

  it('uses Handlebars translation helper for migrated TextBlock translation keys', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-translation-key',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            definition: {
              name: 'welcome_text',
              value: '@dmpt-welcome-par2',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.content).to.equal('@dmpt-welcome-par2');
    expect(componentConfig.template).to.equal('<div>{{{t content}}}</div>');
  });

  it('uses heading wrapper from TextBlock type for heading content', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-heading-type',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            definition: {
              name: 'welcome_heading',
              value: '@dmpt-welcome-heading',
              type: 'h3',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.content).to.equal('@dmpt-welcome-heading');
    expect(componentConfig.template).to.equal('<h3>{{t content}}</h3>');
  });

  it('promotes legacy TextBlock heading help into layout label config', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-heading-help',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            definition: {
              name: 'temporal_heading',
              value: '@dataPublication-temporalcoverage-heading',
              help: '@dataPublication-temporalcoverage-heading-help',
              type: 'h4',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    const layoutConfig = migratedField.layout?.config as Record<string, unknown>;
    expect(componentConfig.content).to.equal('@dataPublication-temporalcoverage-heading');
    expect(componentConfig.template).to.equal('<span></span>');
    expect(layoutConfig.label).to.equal('@dataPublication-temporalcoverage-heading');
    expect(layoutConfig.helpText).to.equal('@dataPublication-temporalcoverage-heading-help');
    expect(layoutConfig.cssClassesMap).to.deep.equal({ label: 'h4-header' });
  });

  it('binds TextBlock heading content from formData when value is missing and definition.name is present', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-heading-name-binding',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            viewOnly: true,
            definition: {
              name: 'title',
              type: 'h1',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    const hiddenBindingField = migrated.componentDefinitions[1];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    const layoutConfig = migratedField.layout?.config as Record<string, unknown> | undefined;
    expect(migratedField.name).to.not.equal('title');
    expect(componentConfig.content).to.equal('title');
    expect(componentConfig.template).to.equal('<h1>{{get formData content ""}}</h1>');
    expect(layoutConfig?.label).to.equal(undefined);
    expect(hiddenBindingField.name).to.equal('title');
    expect(hiddenBindingField.component.class).to.equal('SimpleInputComponent');
    expect((hiddenBindingField.constraints as Record<string, unknown>)?.allowModes).to.deep.equal(['view']);
    expect(
      ((hiddenBindingField.constraints as Record<string, unknown>)?.authorization as Record<string, unknown>)
        ?.allowRoles
    ).to.deep.equal([]);
    expect((hiddenBindingField.component.config as Record<string, unknown>)?.type).to.equal('hidden');
    expect((hiddenBindingField.component.config as Record<string, unknown>)?.visible).to.equal(false);
    expect((hiddenBindingField.layout?.config as Record<string, unknown>)?.visible).to.equal(false);
  });

  it('maps view-only markdown text areas to ContentComponent in view overrides', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'markdown-view-only',
        fields: [
          {
            class: 'MarkdownTextArea',
            viewOnly: true,
            definition: {
              name: 'description',
              label: 'Description',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('RichTextEditorComponent');
    expect((migratedField.component.config as Record<string, unknown>)?.outputFormat).to.equal('markdown');
    expect((migratedField.constraints as Record<string, unknown>)?.allowModes).to.deep.equal(['view']);
    expect(migratedField.overrides?.formModeClasses?.view?.component).to.equal('ContentComponent');
  });

  it('keeps plain text TextBlock values as non-translated content templates', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-plain-text',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            definition: {
              name: 'welcome_text_plain',
              value: 'Welcome to the form',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    expect(componentConfig.content).to.equal('Welcome to the form');
    expect(componentConfig.template).to.equal('<div>{{{content}}}</div>');
  });

  it('promotes legacy TextBlock span label/help blocks into layout label config', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'text-block-span-label-help',
        fields: [
          {
            class: 'Container',
            compClass: 'TextBlockComponent',
            definition: {
              value: '@dmpt-people-tab-ci',
              help: '@dmpt-people-tab-ci-help',
              type: 'span',
              cssClasses: 'label-font',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('ContentComponent');
    const componentConfig = migratedField.component.config as Record<string, unknown>;
    const layoutConfig = migratedField.layout?.config as Record<string, unknown>;

    expect(componentConfig.content).to.equal('');
    expect(layoutConfig.label).to.equal('@dmpt-people-tab-ci');
    expect(layoutConfig.helpText).to.equal('@dmpt-people-tab-ci-help');
    expect(layoutConfig.cssClassesMap).to.deep.equal({ label: 'label-font' });
  });

  it('populates attachmentFields from FileUpload components', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'attachment-fields-migration',
        fields: [
          {
            class: 'DataLocation',
            compClass: 'DataLocationComponent',
            definition: {
              name: 'dataLocations',
            },
          },
          {
            class: 'RelatedFileUpload',
            compClass: 'RelatedFileUploadComponent',
            definition: {
              name: 'attachments',
            },
          },
          {
            class: 'TextField',
            definition: {
              name: 'title',
            },
          },
        ],
      },
    });

    expect(migrated.attachmentFields).to.be.an('array');
    expect(migrated.attachmentFields).to.include('dataLocations');
    expect(migrated.attachmentFields).to.include('attachments');
    expect(migrated.attachmentFields).to.not.include('title');
    expect(migrated.attachmentFields?.length).to.equal(2);
  });

  it('maps legacy DataLocation to DataLocationComponent with config fields', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'data-location-migration',
        fields: [
          {
            class: 'DataLocation',
            compClass: 'DataLocationComponent',
            definition: {
              name: 'dataLocations',
              allowUploadWithoutSave: true,
              locationAddText: 'Add another location',
              typeHeader: 'Type',
              locationHeader: 'Where',
              notesHeader: 'Notes',
              dataTypePlaceholder: 'Please select',
              columns: ['type', 'location'],
              notesEnabled: true,
              iscEnabled: true,
              defaultSelect: 'official',
              securityClassificationOptions: [{ label: 'Official', value: 'official' }],
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('DataLocationComponent');
    expect(migratedField.model?.class).to.equal('DataLocationModel');
    expect(migratedField.component.config).to.deep.include({
      allowUploadWithoutSave: true,
      locationAddText: 'Add another location',
      typeHeader: 'Type',
      locationHeader: 'Where',
      notesHeader: 'Notes',
      dataTypePlaceholder: 'Please select',
      notesEnabled: true,
      iscEnabled: true,
      defaultSelect: 'official',
    });
    expect((migratedField.component.config as any).columns).to.deep.equal(['type', 'location']);
    expect((migratedField.component.config as any).securityClassificationOptions).to.deep.equal([
      { label: 'Official', value: 'official' },
    ]);
  });

  it('maps legacy PublishDataLocationSelector to the v5 selector component', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'publish-data-location-selector-migration',
        fields: [
          {
            class: 'PublishDataLocationSelector',
            compClass: 'PublishDataLocationSelectorComponent',
            definition: {
              name: 'dataLocations',
              iscEnabled: true,
              notesEnabled: true,
              typeHeader: 'Type',
              locationHeader: 'Location',
              notesHeader: 'Notes',
              selectionCriteria: [{ isc: 'public', type: 'attachment' }],
              subscribe: {
                dataRecordGetter: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'dataLocations' }],
                },
                dataPubLocationRefresher: {
                  onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'dataLocations' }],
                },
              },
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('PublishDataLocationSelectorComponent');
    expect(migratedField.model?.class).to.equal('PublishDataLocationSelectorModel');
    expect(migratedField.component.config).to.deep.include({
      iscEnabled: true,
      notesEnabled: true,
      typeHeader: 'Type',
      locationHeader: 'Location',
      notesHeader: 'Notes',
    });
    expect((migratedField.component.config as any).selectionCriteria).to.deep.equal([
      { isc: 'public', type: 'attachment' },
    ]);
    expect(migratedField.expressions).to.deep.include.members([
      {
        name: 'dataRecordGetter-dataLocations-dataLocations',
        description: 'Populate dataLocations from dataRecordGetter metadata',
        config: {
          conditionKind: 'jsonpointer',
          runOnFormReady: false,
          condition: '/dataRecordGetter::field.value.changed',
          target: 'model.value',
          hasTemplate: true,
          template: 'event.value.dataLocations',
        },
      },
      {
        name: 'dataPubLocationRefresher-dataLocations-dataLocations',
        description: 'Populate dataLocations from dataPubLocationRefresher metadata',
        config: {
          conditionKind: 'jsonpointer',
          runOnFormReady: false,
          condition: '/dataPubLocationRefresher::field.value.changed',
          target: 'model.value',
          hasTemplate: true,
          template: 'event.value.dataLocations',
        },
      },
    ]);
  });

  it('uses the enclosing container path for migrated publish data location selector expressions', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'publish-data-location-selector-nested-migration',
        fields: [
          {
            class: 'Container',
            definition: {
              id: 'tab_data',
              fields: [
                {
                  class: 'RecordMetadataRetriever',
                  compClass: 'RecordMetadataRetrieverComponent',
                  definition: {
                    name: 'dataRecordGetter',
                  },
                },
                {
                  class: 'PublishDataLocationSelector',
                  compClass: 'PublishDataLocationSelectorComponent',
                  definition: {
                    name: 'dataLocations',
                    subscribe: {
                      dataRecordGetter: {
                        onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'dataLocations' }],
                      },
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const container = migrated.componentDefinitions[0];
    expect(container.component.class).to.equal('GroupComponent');
    const nestedField = (container.component.config as any).componentDefinitions.find(
      (component: Record<string, any>) => component.name === 'dataLocations'
    );
    expect(nestedField).to.not.equal(undefined);
    expect(nestedField.expressions).to.deep.include({
      name: 'dataRecordGetter-dataLocations-dataLocations',
      description: 'Populate dataLocations from dataRecordGetter metadata',
      config: {
        conditionKind: 'jsonpointer',
        runOnFormReady: false,
        condition: '/tab_data/dataRecordGetter::field.value.changed',
        target: 'model.value',
        hasTemplate: true,
        template: 'event.value.dataLocations',
      },
    });
  });

  it('resolves cross-tab publish data location selector sources to their real component path', async function () {
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'publish-data-location-selector-cross-tab-migration',
        fields: [
          {
            class: 'TabOrAccordionContainer',
            compClass: 'TabOrAccordionContainerComponent',
            definition: {
              id: 'mainTab',
              fields: [
                {
                  class: 'Container',
                  definition: {
                    id: 'about',
                    fields: [
                      {
                        class: 'RecordMetadataRetriever',
                        compClass: 'RecordMetadataRetrieverComponent',
                        definition: {
                          name: 'dataRecordGetter',
                        },
                      },
                    ],
                  },
                },
                {
                  class: 'Container',
                  definition: {
                    id: 'data',
                    fields: [
                      {
                        class: 'PublishDataLocationSelector',
                        compClass: 'PublishDataLocationSelectorComponent',
                        definition: {
                          name: 'dataLocations',
                          subscribe: {
                            dataRecordGetter: {
                              onValueUpdate: [
                                { action: 'utilityService.getPropertyFromObject', field: 'dataLocations' },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const mainTab = migrated.componentDefinitions[0];
    expect(mainTab.component.class).to.equal('TabComponent');
    const dataTab = ((mainTab.component.config as any).tabs as Array<Record<string, any>>).find(
      component => component.name === 'data'
    );
    expect(dataTab).to.not.equal(undefined);
    const nestedField = (dataTab!.component.config as any).componentDefinitions.find(
      (component: Record<string, any>) => component.name === 'dataLocations'
    );
    expect(nestedField).to.not.equal(undefined);
    expect(nestedField.expressions).to.deep.include.members([
      {
        name: 'dataRecordGetter-dataLocations-dataLocations',
        description: 'Populate dataLocations from dataRecordGetter metadata',
        config: {
          conditionKind: 'jsonpointer',
          runOnFormReady: false,
          condition: '/mainTab/about/dataRecordGetter::field.value.changed',
          target: 'model.value',
          hasTemplate: true,
          template: 'event.value.dataLocations',
        },
      },
    ]);
  });

  it('maps legacy PublishDataLocationRefresh to the v5 refresh component', async function () {
    // The migrated output must keep the button semantics without carrying
    // forward the old imperative-fetch implementation details.
    const visitor = new MigrationV4ToV5FormConfigVisitor(testingLogger);
    const migrated = await visitor.start({
      data: {
        name: 'publish-data-location-refresh-migration',
        fields: [
          {
            class: 'PublishDataLocationRefresh',
            compClass: 'PublishDataLocationRefreshComponent',
            definition: {
              name: 'dataPubLocationRefresherTrigger',
              label: '@refresh-attachments-text',
            },
          },
        ],
      },
    });

    const migratedField = migrated.componentDefinitions[0];
    expect(migratedField.component.class).to.equal('PublishDataLocationRefreshComponent');
    expect(migratedField.model).to.equal(undefined);
    expect((migratedField.component.config as Record<string, unknown>).label).to.equal('@refresh-attachments-text');
  });
});
