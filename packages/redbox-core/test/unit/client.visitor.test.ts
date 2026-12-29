import jsonata from 'jsonata';
import { TemplateFormConfigVisitor } from '../../src/visitor/template.visitor';
import { Services as Templates } from '../../src/pages/Templates';
import {
  FormConfigFrame,
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFormComponentDefinitionOutline,
  QuestionTreeMeta,
  QuestionTreeOutcome,
  QuestionTreeOutcomeInfoKey,
  QuestionTreeQuestion,
  RepeatableFieldComponentConfigFrame,
  handlebarsCompile,
  generatedRulePair,
  type FormExpressionsConfigFrame,
  type GeneratedRuleCondition,
  type ProjectedViewRuleData,
  SimpleInputFormComponentDefinitionFrame,
  consoleLogger,
} from '@researchdatabox/sails-ng-common';
import { formConfigExample1 } from './example-data';
import { ClientFormConfigVisitor } from '../../src/visitor/client.visitor';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { VocabInlineFormConfigVisitor } from '../../src/forms/VocabInlineFormConfigVisitor';
import { JsonTypeDefSchemaFormConfigVisitor } from '../../src/visitor/json-type-def.visitor';
import { reusableFormDefinitions, buildRelatedObjectsFieldDefinition } from '../../src/config/reusableFormDefinitions.config';
import { FormSaveInputError, mergeFormSaveMetadata } from '../../src/utilities/FormSaveMetadata';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));

describe('Client Visitor', async () => {
  it('keeps opted-in view visibility rules through construction and client processing', async () => {
    const constructed = await new ConstructFormConfigVisitor(consoleLogger).start({
      formMode: 'view',
      data: {
        name: 'saved-visibility',
        componentDefinitions: [
          {
            name: 'answer',
            component: { class: 'SimpleInputComponent', config: {} },
            model: { class: 'SimpleInputModel', config: {} },
            expressions: [
              { name: 'legacy', config: { target: 'component.visible', template: 'formData.answer' } },
              {
                name: 'saved',
                config: {
                  target: 'component.visible',
                  template: 'runtimeContext.record.metadata.answer',
                  runInViewMode: true,
                  runOnFormReady: true,
                },
              },
              { name: 'write', config: { target: 'model.value', template: '42', runInViewMode: true } },
            ],
          },
        ],
      },
    });
    const result = await new ClientFormConfigVisitor(consoleLogger).start({
      form: constructed,
      formMode: 'view',
      userRoles: ['Researcher'],
    });
    expect(result.componentDefinitions[0].component.class).to.equal('ContentComponent');
    expect(result.componentDefinitions[0].expressions).to.have.length(1);
    expect(result.componentDefinitions[0].expressions?.[0]).to.deep.equal({
      name: 'saved',
      config: { target: 'component.visible', template: 'runtimeContext.record.metadata.answer', hasTemplate: true, runInViewMode: true, runOnFormReady: true },
    });
  });

  for (const nested of [false, true]) {
    for (const value of ['malformed-role-secret', [{ public: 'visible', restricted: 'malformed-role-secret' }], 42, null]) {
      for (const mode of ['view', 'edit']) {
        it(`round2 fails closed for malformed retained group nested=${nested}, mode=${mode}, value=${JSON.stringify(value)}`, async () => {
          const { buildNestedViewForm, nestedViewFixture } = require('../fixtures/nested-view-metadata.fixtures');
          const { data, metadata } = nestedViewFixture(true);
          if (nested) metadata.parent.nested = value;
          else metadata.parent = value;
          const form = await buildNestedViewForm(data, mode, ['Researcher'], metadata);
          const parent = form.componentDefinitions[0];
          const group = nested ? parent.component.config.componentDefinitions.find((field: { name?: string }) => field.name === 'nested') : parent;
          if (mode === 'view') {
            expect(group.model.config).not.to.have.property('value');
            expect(JSON.stringify(form)).not.to.contain('malformed-role-secret');
          } else {
            expect(group.model.config.value).to.deep.equal(value);
          }
        });
      }
    }
  }

  it('omits server-only validation operation policy from client form payloads', async function () {
    const constructVisitor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructVisitor.start({
      data: {
        name: 'operation-policy-privacy',
        componentDefinitions: [],
        validationOperations: {
          publish: {
            label: '@publish',
            description: '@publish-description',
            enabledValidationGroups: ['publish', 'required'],
            roles: ['Librarians'],
            allowedTargetSteps: ['published'],
          },
        },
      },
      formMode: 'edit',
    });
    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const clientForm = await visitor.start({ form: constructed, formMode: 'edit' });

    expect(clientForm).not.to.have.property('validationOperations');
    expect(JSON.stringify(clientForm)).not.to.contain('Librarians');
    expect(JSON.stringify(clientForm)).not.to.contain('"publish"');
    expect(JSON.stringify(clientForm)).not.to.contain('"required"');
  });

  it('identifies only exact adjacent rule pairs on the projected field in Edit and View', async () => {
    const pair = generatedRulePair('show-when', 'show-when-source', [
      { path: ['source'], kind: 'string', comparison: 'is', answer: 'yes' },
    ]) as FormExpressionsConfigFrame[];
    for (const mode of ['edit', 'view'] as const) {
      const data: FormConfigFrame = {
        name: 'generated-rule-pairs',
        componentDefinitions: [
          { name: 'pruned', component: { class: 'SimpleInputComponent' }, constraints: { denyModes: [mode] } },
          {
            name: 'source',
            component: { class: 'SimpleInputComponent' },
            constraints: { allowModes: ['edit', 'view'] },
          },
          {
            name: 'target',
            component: { class: 'SimpleInputComponent' },
            constraints: { allowModes: ['edit', 'view'] },
            expressions: [
              {
                name: 'legacy',
                description: 'Authored operation',
                config: { target: 'field.visible', template: 'true' },
              },
              ...structuredClone(pair),
            ],
          },
          {
            name: 'legacy-target',
            component: { class: 'SimpleInputComponent' },
            constraints: { allowModes: ['edit', 'view'] },
            expressions: [
              { ...structuredClone(pair[0]), description: 'Keep this authored description' },
              structuredClone(pair[1]),
            ],
          },
          {
            name: 'authored-flag-target',
            component: { class: 'SimpleInputComponent' },
            constraints: { allowModes: ['edit', 'view'] },
            expressions: [{ ...pair[0], config: { ...pair[0].config, hasTemplate: false } }, structuredClone(pair[1])],
          },
          {
            name: 'custom-rule-target',
            component: { class: 'SimpleInputComponent' },
            constraints: { allowModes: ['edit', 'view'] },
            expressions: [
              Object.assign({}, pair[0], { custom: 'Keep this pair in Advanced' }),
              structuredClone(pair[1]),
            ],
          },
        ],
      };
      const constructed = await new ConstructFormConfigVisitor(consoleLogger).start({ data, formMode: mode });
      const projected = await new ClientFormConfigVisitor(consoleLogger).start({ form: constructed, formMode: mode });
      expect(projected.componentDefinitions.map((node) => node.name)).to.deep.equal([
        'source',
        'target',
        'legacy-target',
        'authored-flag-target',
        'custom-rule-target',
      ]);
      expect(projected.componentDefinitions[1]).to.have.property('generatedRulePairs').deep.equal([1]);
      expect(projected.componentDefinitions[2]).not.to.have.property('generatedRulePairs');
      expect(projected.componentDefinitions[3]).not.to.have.property('generatedRulePairs');
      expect(projected.componentDefinitions[3].expressions?.[0].config.hasTemplate).to.equal(true);
      expect(projected.componentDefinitions[4]).not.to.have.property('generatedRulePairs');
      expect(projected.componentDefinitions.slice(2).map((node) => node.expressions?.length)).to.deep.equal([2, 2, 2]);
      expect(data.componentDefinitions[2]).not.to.have.property('generatedRulePairs');
    }
  });

  it('compiles visibility rules on default View displays against the saved answer shape', async () => {
    const pair = generatedRulePair('show-when', 'show-when-materials', [
      { path: ['materials'], kind: 'code-list', comparison: 'includes', answer: 'other' },
      { path: ['yes'], kind: 'boolean', comparison: 'is', answer: true },
    ]) as FormExpressionsConfigFrame[];
    const data: FormConfigFrame = {
      name: 'all-modes-visibility',
      componentDefinitions: [
        {
          name: 'materials',
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { label: 'Other', value: 'other' },
                { label: 'Archive', value: 'archive' },
              ],
            },
          },
        },
        { name: 'yes', component: { class: 'CheckboxInputComponent', config: { booleanMode: true } } },
        {
          name: 'restricted',
          constraints: { authorization: { allowRoles: ['Admin'] } },
          component: { class: 'SimpleInputComponent' },
        },
        { name: 'details', component: { class: 'SimpleInputComponent' }, expressions: pair },
        {
          name: 'raw',
          component: { class: 'TextAreaComponent' },
          expressions: [
            {
              name: 'raw-visibility',
              config: { target: 'layout.visible', template: '$lookup(formData, "restricted") = "yes"' },
            },
          ],
        },
      ],
    };
    for (const userRoles of [['Admin'], ['Researcher']]) {
      for (const [materials, yes, expected] of [
        [['other'], true, true],
        [['archive'], true, false],
        [['other'], false, false],
      ] as const) {
        const form = await new ConstructFormConfigVisitor(consoleLogger).start({
          data: structuredClone(data),
          formMode: 'view',
          record: { materials: [...materials], yes, details: 'Saved answer', restricted: 'yes' },
        });
        const projected = await new ClientFormConfigVisitor(consoleLogger).start({ form, formMode: 'view', userRoles });
        const target = projected.componentDefinitions.find((node) => node.name === 'details')!;
        expect(target.component.class).to.equal('ContentComponent');
        expect(target.component.config).to.have.property('content', 'Saved answer');
        expect(target).to.have.property('generatedRulePairs').deep.equal([0]);
        expect(target.expressions?.map((rule) => rule.name)).to.deep.equal(pair.map((rule) => rule.name));
        expect(
          projected.componentDefinitions.find((node) => node.name === 'raw')?.expressions?.[0].config,
        ).to.have.property('target', 'layout.visible');
        const saved = (projected as ProjectedViewRuleData).viewRuleData;
        expect(saved).to.deep.equal({ materials, yes, ...(userRoles[0] === 'Admin' ? { restricted: 'yes' } : {}) });
        expect(await jsonata(target.expressions![0].config.condition!).evaluate({ formData: saved })).to.equal(
          expected,
        );
        const entries = await new TemplateFormConfigVisitor(consoleLogger).start({ form: projected });
        const failures: unknown[] = [];
        const mapping = new Templates.Template(consoleLogger).buildClientMapping(entries, (entry) =>
          failures.push(entry),
        );
        expect(failures).to.be.empty;
        expect(mapping).not.to.be.empty;
        expect(entries.filter((entry) => entry.key.at(-1) === 'condition')).to.have.length(2);
      }
    }
  });

  it('keeps Edit-only visibility and read-only rules out of View', async () => {
    const conditions: GeneratedRuleCondition[] = [
      { path: ['source'], kind: 'string', comparison: 'is', answer: 'yes' },
    ];
    const rules = [
      ...generatedRulePair('show-when', 'show-when-source', conditions, true),
      ...generatedRulePair('read-only-when', 'read-only-when-source', conditions),
    ] as FormExpressionsConfigFrame[];
    for (const formMode of ['edit', 'view'] as const) {
      const form = await new ConstructFormConfigVisitor(consoleLogger).start({
        data: {
          name: 'edit-only-rules',
          componentDefinitions: [
            { name: 'source', component: { class: 'SimpleInputComponent' } },
            {
              name: 'target',
              constraints: { allowModes: ['edit', 'view'] },
              component: { class: 'SimpleInputComponent' },
              expressions: rules,
            },
          ],
        },
        formMode,
        record: { source: 'yes' },
      });
      const projected = await new ClientFormConfigVisitor(consoleLogger).start({ form, formMode });
      expect(projected.componentDefinitions[1].expressions?.length ?? 0).to.equal(formMode === 'edit' ? 4 : 0);
      expect(projected).not.to.have.property('viewRuleData');
    }
  });

  it('preserves date-only model configuration and calendar values for the browser', async function () {
    const constructed = await new ConstructFormConfigVisitor(consoleLogger).start({
      formMode: 'edit',
      data: {
        name: 'calendar-date-config',
        componentDefinitions: [
          {
            name: 'date',
            component: { class: 'DateInputComponent', config: { dateFormat: 'DD/MM/YYYY' } },
            model: { class: 'DateInputModel', config: { dateOnly: true, defaultValue: '2026-09-17' } },
          },
        ],
      },
    });
    const clientForm = await new ClientFormConfigVisitor(consoleLogger).start({ form: constructed, formMode: 'edit' });
    expect(clientForm.componentDefinitions[0].model?.config).to.include({ dateOnly: true, value: '2026-09-17' });
    expect(clientForm.componentDefinitions[0].component.class).to.equal('DateInputComponent');
  });

  describe('Repeatable Component', async () => {
    it(`should preserve repeatable zero-row config in client output`, async function () {
      const args: FormConfigFrame = {
        name: 'repeatable-config-preserve',
        componentDefinitions: [
          {
            name: 'legacy_repeatable',
            component: {
              class: 'RepeatableComponent',
              config: {
                addButtonShow: false,
                allowZeroRows: true,
                hideWhenZeroRows: true,
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'SimpleInputComponent',
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const repeatableConfig = actual.componentDefinitions[0].component.config as RepeatableFieldComponentConfigFrame;

      expect(repeatableConfig.addButtonShow).to.equal(false);
      expect(repeatableConfig.allowZeroRows).to.equal(true);
      expect(repeatableConfig.hideWhenZeroRows).to.equal(true);
    });

    it('should propagate syncSources through sharedPopulateFieldComponentConfig', async () => {
      const args: FormConfigFrame = {
        name: 'repeatable-sync-sources-preserve',
        componentDefinitions: [
          {
            name: 'contributor_dmp_permissions',
            component: {
              class: 'RepeatableComponent',
              config: {
                syncSources: [
                  {
                    fieldName: 'contributor_ci_rhd',
                    visibilityConditionField: 'project-type',
                    visibilityConditionValues: ['@dmpt-project-type-rhd-val'],
                  },
                  {
                    fieldName: 'contributor_ci_not_rhd',
                    visibilityConditionField: 'project-type',
                    visibilityConditionValues: ['@dmpt-project-type-staff-val', '@dmpt-project-type-other-val'],
                  },
                ],
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'SimpleInputComponent',
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const repeatableConfig = actual.componentDefinitions[0].component.config as RepeatableFieldComponentConfigFrame;

      expect(repeatableConfig.syncSources).to.deep.equal([
        {
          fieldName: 'contributor_ci_rhd',
          visibilityConditionField: 'project-type',
          visibilityConditionValues: ['@dmpt-project-type-rhd-val'],
        },
        {
          fieldName: 'contributor_ci_not_rhd',
          visibilityConditionField: 'project-type',
          visibilityConditionValues: ['@dmpt-project-type-staff-val', '@dmpt-project-type-other-val'],
        },
      ]);
    });

    it('should keep numeric-like string values in repeatable group data', async function () {
      const args: FormConfigFrame = {
        name: 'repeatable-group-numeric-like',
        componentDefinitions: [
          {
            name: 'dc:subject_anzsrc:for-2008',
            model: {
              class: 'RepeatableModel',
              config: {
                defaultValue: [
                  {
                    'rdf:resource': 'http://purl.org/asc/1297.0/2008/seo/960808',
                    type: 'for',
                    name: '960808 - Marine Flora, Fauna and Biodiversity',
                    label: 'Marine Flora, Fauna and Biodiversity',
                    notation: '960808',
                    geneaology: ['96', '9608'],
                  },
                ],
              },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                addButtonShow: false,
                allowZeroRows: true,
                hideWhenZeroRows: true,
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'SimpleInputComponent' },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'rdf:resource',
                          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'type',
                          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'label',
                          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'notation',
                          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'geneaology',
                          component: {
                            class: 'RepeatableComponent',
                            config: {
                              addButtonShow: false,
                              allowZeroRows: true,
                              hideWhenZeroRows: true,
                              elementTemplate: {
                                name: '',
                                component: {
                                  class: 'SimpleInputComponent',
                                  config: { type: 'hidden' },
                                },
                                model: {
                                  class: 'SimpleInputModel',
                                  config: {},
                                },
                              },
                            },
                          },
                          model: {
                            class: 'RepeatableModel',
                            config: {},
                          },
                        },
                      ],
                    },
                  },
                  model: {
                    class: 'GroupModel',
                    config: {},
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const value = actual.componentDefinitions?.[0]?.model?.config?.value as any[];

      expect(value).to.have.length(1);
      expect(value[0]).to.containSubset({
        'rdf:resource': 'http://purl.org/asc/1297.0/2008/seo/960808',
        type: 'for',
        name: '960808 - Marine Flora, Fauna and Biodiversity',
        label: 'Marine Flora, Fauna and Biodiversity',
        notation: '960808',
        geneaology: ['96', '9608'],
      });
    });

    it('should map legacy value property to name for repeatable group rows', async function () {
      const args: FormConfigFrame = {
        name: 'repeatable-group-legacy-value-key',
        componentDefinitions: [
          {
            name: 'dc:subject_anzsrc:for-2008',
            model: {
              class: 'RepeatableModel',
              config: {
                defaultValue: [
                  {
                    value: '960808 - Marine Flora, Fauna and Biodiversity',
                    notation: '960808',
                  },
                ],
              },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                addButtonShow: false,
                allowZeroRows: true,
                hideWhenZeroRows: true,
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'SimpleInputComponent' },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                        {
                          name: 'notation',
                          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                      ],
                    },
                  },
                  model: {
                    class: 'GroupModel',
                    config: {},
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const value = actual.componentDefinitions?.[0]?.model?.config?.value as any[];

      expect(value).to.have.length(1);
      expect(value[0]).to.containSubset({
        name: '960808 - Marine Flora, Fauna and Biodiversity',
        notation: '960808',
      });
    });

    it('should hide repeatable layout at zero rows when hideWhenZeroRows is true', async function () {
      const args: FormConfigFrame = {
        name: 'repeatable-zero-row-layout-hidden',
        componentDefinitions: [
          {
            name: 'legacy_repeatable',
            model: {
              class: 'RepeatableModel',
              config: {
                defaultValue: [],
              },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                visible: true,
                addButtonShow: false,
                allowZeroRows: true,
                hideWhenZeroRows: true,
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'SimpleInputComponent' },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                      ],
                    },
                  },
                  model: {
                    class: 'GroupModel',
                    config: {},
                  },
                },
              },
            },
            layout: {
              class: 'DefaultLayout',
              config: {
                visible: true,
                label: 'Repeatable Legacy',
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const repeatable = actual.componentDefinitions?.[0];

      expect(repeatable.component?.config?.visible).to.equal(false);
      expect(repeatable.layout?.config?.visible).to.equal(false);
    });

    it('should normalize null repeatable rows and null new entry values', async function () {
      const args: FormConfigFrame = {
        name: 'repeatable-null-values',
        componentDefinitions: [
          {
            name: 'legacy_repeatable',
            model: {
              class: 'RepeatableModel',
              config: {
                defaultValue: [null],
              },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'SimpleInputComponent' },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                      ],
                    },
                  },
                  model: {
                    class: 'GroupModel',
                    config: {
                      // @ts-ignore: testing that null is normalised
                      newEntryValue: null,
                    },
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        formMode: 'edit',
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      const repeatable = actual.componentDefinitions?.[0];
      const repeatableValue = repeatable?.model?.config?.value as unknown[] | undefined;
      const repeatableConfig = repeatable?.component?.config as RepeatableFieldComponentConfigFrame | undefined;
      const newEntryValue = repeatableConfig?.elementTemplate?.model?.config?.newEntryValue;

      expect(repeatableValue).to.have.length(1);
      expect(repeatableValue?.[0]).to.deep.equal({});
      expect(newEntryValue).to.deep.equal({});
    });

    it('should update repeatable data model that includes json type def optional properties', async () => {
      const args: FormConfigFrame = {
        name: 'update-repeatable-with-jsontypedef-optional-properties',
        componentDefinitions: [
          {
            name: 'repeatable1',
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'TypeaheadInputComponent', config: { valueMode: 'optionObject' } },
                        },
                        {
                          name: 'dataRecord',
                          component: {
                            class: 'RecordSelectorComponent',
                            config: {
                              label: '@dataPublication-selector-label',
                              columnTitle: 'Record title',
                              recordType: 'dataRecord',
                              workflowState: '',
                              filterMode: 'regex',
                              filterFields: ['metadata.title'],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data: args,
        reusableFormDefs: reusableFormDefinitions,
        formMode: 'edit',
        record: {
          repeatable1: [
            {
              name: { label: 'name_label', value: 'name_value', sourceType: 'namedQuery' },
              dataRecord: { oid: 'abc123', title: 'ABC 123 Title' },
            },
          ],
        },
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({
        form: constructed,
        reusableFormDefs: reusableFormDefinitions,
        formMode: 'edit',
      });

      expect(actual).to.containSubset({
        componentDefinitions: [
          {
            name: 'repeatable1',
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'TypeaheadInputComponent', config: { valueMode: 'optionObject' } },
                        },
                        {
                          name: 'dataRecord',
                          component: {
                            class: 'RecordSelectorComponent',
                          },
                        },
                      ],
                    },
                  },
                  model: { class: 'GroupModel', config: { newEntryValue: {} } },
                },
              },
            },
            model: {
              class: 'RepeatableModel',
              config: {
                value: [
                  {
                    name: { label: 'name_label', value: 'name_value', sourceType: 'namedQuery' },
                    dataRecord: { oid: 'abc123', title: 'ABC 123 Title' },
                  },
                ],
              },
            },
          },
        ],
      });
    });
  });

  describe('Repeatable view mode data retention (#4284)', async () => {
    const dateFormat = 'DD/MM/YYYY';
    const recordRows = [
      {
        title: 'Initial planning',
        startDate: '2026-01-15',
        categories: ['a', 'b'],
      },
      {
        title: 'Final review',
        startDate: '2026-02-20',
        categories: ['b'],
      },
    ];

    const buildData = (
      entriesName = 'entries',
      childDefinitions: any[] = [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
        {
          name: 'startDate',
          component: { class: 'DateInputComponent', config: { dateFormat } },
          model: { class: 'DateInputModel', config: {} },
        },
        {
          name: 'categories',
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' },
              ],
              multipleValues: true,
            },
          },
          model: { class: 'CheckboxInputModel', config: {} },
        },
      ],
      repeatableDefinition: Record<string, unknown> = {}
    ): FormConfigFrame => ({
      name: 'repeatable-view-mode-data-retention',
      componentDefinitions: [
        {
          name: entriesName,
          ...repeatableDefinition,
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: childDefinitions,
                  },
                },
                model: { class: 'GroupModel', config: {} },
              },
            },
          },
          model: { class: 'RepeatableModel', config: {} },
        },
      ],
    });

    const constructAndVisit = async (
      data: FormConfigFrame,
      record: Record<string, unknown>,
      userRoles: string[] = [],
      formMode: 'edit' | 'view' = 'view'
    ): Promise<FormConfigFrame> => {
      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data,
        formMode,
        reusableFormDefs: reusableFormDefinitions,
        record,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      return await visitor.start({
        form: constructed,
        formMode,
        userRoles,
        reusableFormDefs: reusableFormDefinitions,
      });
    };

    it('projects free-text and selected grants in edit and view repeatable groups', async () => {
      const mintText = ['string', 'null', { items: ['string'] }] as const;
      const data = buildData('entries', [{
        name: 'foaf:fundedBy_vivo:Grant',
        component: {
          class: 'TypeaheadInputComponent',
          config: {
            sourceType: 'namedQuery',
            queryId: 'activity_title',
            labelField: 'title',
            valueField: 'dc_title',
            requireSelection: false,
            valueMode: 'optionObject',
            freeTextValueMode: 'string',
            optionObjectFields: {
              title: 'title', folio: 'folio', description: 'description', summary: 'summary',
              refId: 'refId', keyword: 'keyword', startDate: 'startDate', endDate: 'endDate',
              organization: 'organization', fundingSource: 'fundingSource', rmId: 'rmId', dc_title: 'dc_title',
            },
            optionObjectPropertyTypes: {
              grant_number: mintText, foaf_name: mintText, dc_identifier: mintText,
              known_ids: mintText, repository_name: mintText, label: mintText,
            },
          },
        },
        model: { class: 'TypeaheadInputModel' },
      }]);
      const field = 'foaf:fundedBy_vivo:Grant';
      const selected = { title: 'Selected grant', dc_title: 'Historical title', grant_number: ['G-1'] };
      const entries = [{ [field]: 'Manual grant' }, { [field]: { ...selected, unlisted: 'omit' } }];
      const expected = [{ [field]: 'Manual grant' }, { [field]: selected }];

      const edit = await constructAndVisit(data, { entries }, [], 'edit');
      expect(edit.componentDefinitions[0].model?.config?.value).to.deep.equal(expected);

      const view = await constructAndVisit(data, { entries });
      const { content, template } = view.componentDefinitions[0].component.config as { content: unknown; template: string };
      expect(content).to.deep.equal(expected);
      const rendered = handlebarsCompile(template)({ content });
      expect(rendered).to.contain('Manual grant').and.to.contain('Selected grant');
    });

    it('saves and reopens declared hidden contributor values in edit and view repeatable groups', async () => {
      const data = buildData('entries', [{
        name: 'contributor',
        component: {
          class: 'SimpleInputComponent',
          config: { type: 'hidden', hiddenValueTypes: ['string', 'object', 'null'] },
        },
        model: { class: 'SimpleInputModel' },
      }]);
      const constructed = await new ConstructFormConfigVisitor(consoleLogger).start({ data, formMode: 'edit' });
      const saveSchema = await new JsonTypeDefSchemaFormConfigVisitor(consoleLogger).start({ form: constructed, forFormSave: true });
      const submitted = { entries: [{ contributor: { name: 'A' } }, { contributor: 'text' }] };
      const stored = mergeFormSaveMetadata(undefined, submitted, saveSchema);
      expect(stored).to.deep.equal(submitted);

      const edit = await constructAndVisit(data, stored, [], 'edit');
      expect(edit.componentDefinitions[0].model?.config?.value).to.deep.equal(submitted.entries);

      const view = await constructAndVisit(data, stored);
      expect(view.componentDefinitions[0].component.config).to.have.property('content').that.deep.equals(submitted.entries);
      expect(() => mergeFormSaveMetadata(undefined, { entries: [{ contributor: 42 }] }, saveSchema))
        .to.throw(FormSaveInputError, 'entries.0.contributor');
    });

    it('keeps an unchanged historical hidden row when an unrelated field is edited', async () => {
      const data: FormConfigFrame = {
        name: 'hidden-direct-element',
        componentDefinitions: [
          { name: 'title', component: { class: 'SimpleInputComponent', config: {} }, model: { class: 'SimpleInputModel', config: {} } },
          {
            name: 'contributors',
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  component: { class: 'SimpleInputComponent', config: { type: 'hidden', hiddenValueTypes: ['object', 'null'] } },
                  model: { class: 'SimpleInputModel', config: {} },
                },
              },
            },
            model: { class: 'RepeatableModel', config: {} },
          },
        ],
      } as FormConfigFrame;
      const constructed = await new ConstructFormConfigVisitor(consoleLogger).start({ data, formMode: 'edit' });
      const saveSchema = await new JsonTypeDefSchemaFormConfigVisitor(consoleLogger).start({ form: constructed, forFormSave: true });
      // Stored before the field declared object-only values.
      const stored = { title: 'Old', contributors: ['legacy string'] };

      expect(mergeFormSaveMetadata(stored, { title: 'New', contributors: ['legacy string'] }, saveSchema))
        .to.deep.equal({ title: 'New', contributors: ['legacy string'] });
      expect(() => mergeFormSaveMetadata(stored, { title: 'New', contributors: ['legacy string', 'new string'] }, saveSchema))
        .to.throw(FormSaveInputError);
    });

    it('should retain grouped repeatable row data when transforming to content in view mode', async function () {
      const actual = await constructAndVisit(buildData(), { entries: recordRows });
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: unknown; template?: string };

      expect(component.component.class).to.equal('ContentComponent');
      expect(config.content).to.deep.equal(recordRows);
      expect(config.template).to.contain('(get this "title" "")');
      expect(config.template).to.contain('formatDate');
      expect(config.template).to.contain('startDate');
      expect(config.template).to.contain(dateFormat);
      expect(config.template).to.contain('categories');
    });

    it('should prune constrained grouped repeatable row data in view mode', async function () {
      const data = buildData('entries', [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
        {
          name: 'startDate',
          constraints: { allowModes: ['edit'] },
          component: { class: 'DateInputComponent', config: { dateFormat } },
          model: { class: 'DateInputModel', config: {} },
        },
        {
          name: 'categories',
          constraints: { authorization: { allowRoles: ['Admin'] } },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' },
              ],
              multipleValues: true,
            },
          },
          model: { class: 'CheckboxInputModel', config: {} },
        },
      ]);

      const actual = await constructAndVisit(data, { entries: recordRows }, ['Librarian']);
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: Array<Record<string, unknown>>; template?: string };

      expect(config.content).to.deep.equal([{ title: 'Initial planning' }, { title: 'Final review' }]);
      expect(config.content?.every(row => 'title' in row)).to.equal(true);
      expect(config.content?.every(row => !('startDate' in row))).to.equal(true);
      expect(config.content?.every(row => !('categories' in row))).to.equal(true);
      expect(config.template).to.not.contain('(get this "startDate"');
      expect(config.template).to.not.contain('(get this "categories"');
    });

    it('should retain grouped repeatable model data when explicit view mode skips repeatable transform', async function () {
      const actual = await constructAndVisit(
        buildData('entries', undefined, { constraints: { allowModes: ['view'] } }),
        { entries: recordRows }
      );
      const component = actual.componentDefinitions[0];
      const stringifiedComponent = JSON.stringify(component);
      const stringifiedDefinitions = JSON.stringify(actual.componentDefinitions);

      expect(component.component.class).to.equal('RepeatableComponent');
      expect(stringifiedComponent).to.not.contain('SimpleInputComponent');
      expect(stringifiedComponent).to.not.contain('DateInputComponent');
      expect(stringifiedComponent).to.not.contain('CheckboxInputComponent');
      expect(component.model?.config?.value).to.deep.equal(recordRows);
      expect(stringifiedDefinitions).to.not.contain('constraints');
      expect(stringifiedDefinitions).to.not.contain('formModeClasses');
    });

    it('should strip empty overrides after replaceName inside explicit view repeatable templates', async function () {
      const rows = [{ displayTitle: 'Explicit first title' }, { displayTitle: 'Explicit second title' }];
      const data = buildData(
        'entries',
        [
          {
            name: 'legacyTitle',
            constraints: { allowModes: ['view'] },
            overrides: { replaceName: 'displayTitle' },
            component: { class: 'SimpleInputComponent', config: {} },
            model: { class: 'SimpleInputModel', config: {} },
          },
        ],
        { constraints: { allowModes: ['view'] } }
      );
      const repeatable = data.componentDefinitions[0];
      (repeatable.component.config as RepeatableFieldComponentConfigFrame).elementTemplate.constraints = {
        allowModes: ['view'],
      };

      const actual = await constructAndVisit(data, { entries: rows });
      const stringifiedDefinitions = JSON.stringify(actual.componentDefinitions);

      expect(actual.componentDefinitions[0].component.class).to.equal('RepeatableComponent');
      expect(actual.componentDefinitions[0].model?.config?.value).to.deep.equal(rows);
      expect(stringifiedDefinitions).to.not.contain('overrides');
      expect(stringifiedDefinitions).to.not.contain('constraints');
      expect(stringifiedDefinitions).to.not.contain('formModeClasses');
    });

    it('should apply an explicit element view override without a default transform', async function () {
      const data = buildData('entries', undefined, { constraints: { allowModes: ['view'] } });
      const repeatable = data.componentDefinitions[0];
      const elementTemplate = (repeatable.component.config as RepeatableFieldComponentConfigFrame).elementTemplate;
      elementTemplate.constraints = { allowModes: ['view'] };
      elementTemplate.overrides = { formModeClasses: { view: { component: 'ContentComponent' } } };

      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data,
        formMode: 'view',
        reusableFormDefs: reusableFormDefinitions,
        record: { entries: recordRows },
      });
      const constructedElement = (
        constructed.componentDefinitions[0].component.config as RepeatableFieldComponentConfigFrame
      ).elementTemplate;
      expect(constructedElement.component.class).to.equal('GroupComponent');

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const formOverride = (visitor as unknown as { formOverride: { defaultTransforms: Record<string, unknown> } })
        .formOverride;
      delete formOverride.defaultTransforms.GroupComponent;
      const actual = await visitor.start({
        form: constructed,
        formMode: 'view',
        reusableFormDefs: reusableFormDefinitions,
      });
      const actualElement = (actual.componentDefinitions[0].component.config as RepeatableFieldComponentConfigFrame)
        .elementTemplate;

      expect(actualElement.component.class).to.equal('ContentComponent');
      expect(JSON.stringify(actualElement)).to.not.contain('overrides');
    });

    it('should post-process expressions on an identity view override', async function () {
      const data: FormConfigFrame = {
        name: 'identity-view-override',
        componentDefinitions: [
          {
            name: 'details',
            constraints: { allowModes: ['view'] },
            overrides: { formModeClasses: { view: { component: 'GroupComponent' } } },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'title',
                    component: { class: 'SimpleInputComponent', config: {} },
                    model: { class: 'SimpleInputModel', config: {} },
                  },
                ],
              },
            },
            model: { class: 'GroupModel', config: {} },
            expressions: [
              {
                name: 'details-expression',
                config: {
                  template: 'true',
                  conditionKind: 'jsonpointer',
                  condition: '/source::field.value.changed',
                  target: 'field.visible',
                },
              },
            ],
          },
        ],
      };

      const actual = await constructAndVisit(data, {});
      const expression = actual.componentDefinitions[0].expressions?.[0];

      expect(expression?.config.hasTemplate).to.equal(true);
      expect(JSON.stringify(actual.componentDefinitions[0])).to.not.contain('overrides');
    });

    it('should retain replaceName row data and template references inside grouped repeatable templates', async function () {
      const rows = [{ displayTitle: 'Renamed first title' }, { displayTitle: 'Renamed second title' }];
      const data = buildData('entries', [
        {
          name: 'legacyTitle',
          overrides: { replaceName: 'displayTitle' },
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: {} },
        },
      ]);

      const actual = await constructAndVisit(data, { entries: rows });
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: Array<Record<string, unknown>>; template?: string };

      expect(config.content).to.deep.equal(rows);
      expect(config.content?.every(row => 'displayTitle' in row)).to.equal(true);
      expect(config.content?.every(row => !('legacyTitle' in row))).to.equal(true);
      expect(config.template).to.contain('(get this "displayTitle" "")');
    });
  });

  describe('Custom view templates and url leaf rendering', async () => {
    const constructAndVisit = async (
      data: FormConfigFrame,
      record: Record<string, unknown>
    ): Promise<FormConfigFrame> => {
      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data,
        formMode: 'view',
        reusableFormDefs: reusableFormDefinitions,
        record,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      return await visitor.start({
        form: constructed,
        formMode: 'view',
        reusableFormDefs: reusableFormDefinitions,
      });
    };

    const buildRepeatableData = (
      childDefinitions: any[],
      repeatableDefinition: Record<string, unknown> = {}
    ): FormConfigFrame => ({
      name: 'custom-view-templates-and-url-leaf-rendering',
      componentDefinitions: [
        {
          name: 'entries',
          ...repeatableDefinition,
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: childDefinitions,
                  },
                },
                model: { class: 'GroupModel', config: {} },
              },
            },
          },
          model: { class: 'RepeatableModel', config: {} },
        },
      ],
    });

    it('should replace a top-level view template while retaining generated content', async function () {
      const actual = await constructAndVisit(
        {
          name: 'custom-view-template-top-level',
          componentDefinitions: [
            {
              name: 'title',
              overrides: { formModeClasses: { view: { template: '<h1>{{content}}</h1>' } } },
              component: { class: 'SimpleInputComponent', config: {} },
              model: { class: 'SimpleInputModel', config: {} },
            },
          ],
        },
        { title: 'Custom Title' }
      );
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: unknown; template?: string };

      expect(component.component.class).to.equal('ContentComponent');
      expect(config.template).to.equal('<h1>{{content}}</h1>');
      expect(config.content).to.equal('Custom Title');
    });

    it('should prune constrained repeatable row data when replacing the view template', async function () {
      const template = '<ul>{{#each content}}<li>{{get this "title" ""}}</li>{{/each}}</ul>';
      const actual = await constructAndVisit(
        buildRepeatableData(
          [
            {
              name: 'title',
              component: { class: 'SimpleInputComponent', config: {} },
              model: { class: 'SimpleInputModel', config: {} },
            },
            {
              name: 'secret',
              constraints: { allowModes: ['edit'] },
              component: { class: 'SimpleInputComponent', config: {} },
              model: { class: 'SimpleInputModel', config: {} },
            },
          ],
          { overrides: { formModeClasses: { view: { template } } } }
        ),
        {
          entries: [
            { title: 'First title', secret: 'First secret' },
            { title: 'Second title', secret: 'Second secret' },
          ],
        }
      );
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: Array<Record<string, unknown>>; template?: string };

      expect(component.component.class).to.equal('ContentComponent');
      expect(config.template).to.equal(template);
      expect(config.content).to.deep.equal([{ title: 'First title' }, { title: 'Second title' }]);
      expect(config.content?.every(row => 'title' in row)).to.equal(true);
      expect(config.content?.every(row => !('secret' in row))).to.equal(true);
    });

    it('should render url leaves as links inside generated repeatable table templates', async function () {
      const actual = await constructAndVisit(
        buildRepeatableData([
          {
            name: 'website',
            component: { class: 'SimpleInputComponent', config: { type: 'url' } },
            model: { class: 'SimpleInputModel', config: {} },
          },
        ]),
        {
          entries: [{ website: 'https://example.org' }, { website: 'https://example.com' }],
        }
      );
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: Array<Record<string, unknown>>; template?: string };

      expect(component.component.class).to.equal('ContentComponent');
      expect(config.template).to.contain('target="_blank"');
      expect(config.template).to.contain('<a href="{{default (get this "website" "") ""}}"');
      const renderedTemplate = handlebarsCompile(config.template)({
        content: [{ website: 'https://example.org' }, { website: 'https://example.com' }],
      });
      expect(renderedTemplate).to.contain(
        '<a href="https://example.org" target="_blank" rel="noopener noreferrer">https://example.org</a>'
      );
      expect(renderedTemplate).to.contain(
        '<a href="https://example.com" target="_blank" rel="noopener noreferrer">https://example.com</a>'
      );
      expect(config.content).to.deep.equal([{ website: 'https://example.org' }, { website: 'https://example.com' }]);
    });

    it('should render standalone url leaves as links in view mode', async function () {
      const actual = await constructAndVisit(
        {
          name: 'standalone-url-leaf',
          componentDefinitions: [
            {
              name: 'website',
              component: { class: 'SimpleInputComponent', config: { type: 'url' } },
              model: { class: 'SimpleInputModel', config: {} },
            },
          ],
        },
        { website: 'https://example.org' }
      );
      const component = actual.componentDefinitions[0];
      const config = component.component.config as { content?: unknown; template?: string };

      expect(component.component.class).to.equal('ContentComponent');
      expect(config.template).to.contain('target="_blank"');
      expect(config.template).to.contain('href="{{default content ""}}"');
      expect(config.content).to.equal('https://example.org');
    });

    it('should retain hidden simple input in view mode', async function () {
      const actual = await constructAndVisit(
        {
          name: 'form',
          componentDefinitions: [
            {
              name: 'legacyId',
              overrides: {
                formModeClasses: {
                  view: {
                    component: 'SimpleInputComponent',
                  },
                },
              },
              component: {
                class: 'SimpleInputComponent',
                config: {
                  visible: false,
                  label: 'legacyId',
                  type: 'hidden',
                },
              },
              model: {
                class: 'SimpleInputModel',
              },
              layout: {
                class: 'DefaultLayout',
                config: {
                  visible: false,
                  label: 'legacyId',
                  labelRequiredStr: '*',
                  helpTextVisible: false,
                },
              },
            },
          ],
        },
        {}
      );

      const simpleInput = actual.componentDefinitions[0] as SimpleInputFormComponentDefinitionFrame;
      expect(simpleInput.overrides).to.equal(undefined);
      expect(simpleInput.model?.class).to.equal('SimpleInputModel');
      expect(simpleInput.component.class).to.equal('SimpleInputComponent');
      expect(simpleInput.component.config?.visible).to.be.false;
      expect(simpleInput.component.config?.label).to.equal('legacyId');
      expect(simpleInput.component.config?.type).to.equal('hidden');
      expect(simpleInput.layout?.class).to.equal('DefaultLayout');
      expect(simpleInput.layout?.config?.visible).to.be.false;
      expect(simpleInput.layout?.config?.label).to.equal('legacyId');
    });

    it('should remove overrides in edit mode', async function () {
      const data: FormConfigFrame = {
        name: 'form',
        componentDefinitions: [
          {
            name: 'legacyId',
            overrides: {
              formModeClasses: {
                view: {
                  component: 'SimpleInputComponent',
                },
              },
            },
            component: {
              class: 'SimpleInputComponent',
              config: {
                visible: false,
                label: 'legacyId',
                type: 'hidden',
              },
            },
            model: {
              class: 'SimpleInputModel',
            },
            layout: {
              class: 'DefaultLayout',
              config: {
                visible: false,
                label: 'legacyId',
                labelRequiredStr: '*',
                helpTextVisible: false,
              },
            },
          },
        ],
      };
      const formMode = 'edit';
      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({
        data,
        formMode,
        reusableFormDefs: reusableFormDefinitions,
      });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({
        form: constructed,
        formMode,
        reusableFormDefs: reusableFormDefinitions,
      });

      const simpleInput = actual.componentDefinitions[0] as SimpleInputFormComponentDefinitionFrame;
      expect(simpleInput.overrides).to.equal(undefined);
      expect(simpleInput.model?.class).to.equal('SimpleInputModel');
      expect(simpleInput.component.class).to.equal('SimpleInputComponent');
      expect(simpleInput.component.config?.visible).to.be.false;
      expect(simpleInput.component.config?.label).to.equal('legacyId');
      expect(simpleInput.component.config?.type).to.equal('hidden');
      expect(simpleInput.layout?.class).to.equal('DefaultLayout');
      expect(simpleInput.layout?.config?.visible).to.be.false;
      expect(simpleInput.layout?.config?.label).to.equal('legacyId');
    });
  });

  it(`should create full example form config`, async function () {
    const args = formConfigExample1;

    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      data: args,
      formMode: 'edit',
      reusableFormDefs: reusableFormDefinitions,
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed });

    const stringified = JSON.stringify(actual);

    expect(stringified).to.not.contain('constraints');
    expect(stringified).to.not.contain('defaultValue');

    // top-level form config components
    const formCompDefs = actual.componentDefinitions;
    expect(formCompDefs).to.have.length(4);

    // tab count
    const formCompDefFirstTabs = actual.componentDefinitions[0].component;
    if (formCompDefFirstTabs.class !== 'TabComponent' || !formCompDefFirstTabs.config?.tabs) {
      throw new Error('Expected configured tabs');
    }
    const { tabs } = formCompDefFirstTabs.config;
    expect(tabs).to.have.length(2);

    const [tabFirst, tabSecond] = tabs;
    expect(tabFirst.component.class).to.eql('TabContentComponent');
    expect(tabFirst.component.config?.componentDefinitions).to.have.length(15);
    expect(tabSecond.component.class).to.eql('TabContentComponent');
    expect(tabSecond.component.config?.componentDefinitions).to.have.length(3);
  });

  const cases: {
    title: string;
    args: FormConfigFrame;
    expected: FormConfigFrame | {};
  }[] = [
    {
      title: 'create empty form config',
      args: { name: '', componentDefinitions: [] },
      expected: {},
    },
    {
      title: 'create basic form config',
      args: {
        name: 'basic-form',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        componentDefinitions: [
          {
            name: 'text_1',
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'text_2',
            layout: {
              class: 'DefaultLayout',
              config: {
                label: 'TextField with default wrapper defined',
                helpText: 'This is a help text',
              },
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world 2!',
              },
            },
            component: {
              class: 'SimpleInputComponent',
            },
            constraints: {
              authorization: {
                allowRoles: [],
              },
              allowModes: [],
            },
            expressions: [
              {
                name: 'text_2_text_1_expr',
                config: {
                  template: `value & "__suffix"`,
                  conditionKind: 'jsonpointer',
                  condition: `/text_1::field.value.changed`,
                  target: `model.value`,
                  runOnFormReady: false,
                },
              },
              {
                name: 'text_2_no_template_expr',
                config: {
                  operation: 'testing',
                  conditionKind: 'jsonpointer',
                  condition: `/text_1::field.value.changed`,
                  target: `model.value`,
                  runOnFormReady: false,
                },
              },
            ],
          },
        ],
      },
      expected: {
        name: 'basic-form',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        serverSyncOnSave: 'preserveLocalEdits',
        enabledValidationGroups: ['all'],
        validators: [],
        validationGroups: {
          all: { description: 'Validate all fields with validators.', initialMembership: 'all' },
          none: { description: 'Validate none of the fields.', initialMembership: 'none' },
        },
        componentDefinitions: [
          {
            name: 'text_1',
            component: {
              class: 'SimpleInputComponent',
              config: {
                autofocus: false,
                disabled: false,
                editMode: true,
                placeholder: '',
                readonly: false,
                type: 'text',
                visible: true,
              },
            },
            model: { class: 'SimpleInputModel', config: {} },
          },
          {
            name: 'text_2',
            layout: {
              class: 'DefaultLayout',
              config: {
                autofocus: false,
                cssClassesMap: {},
                disabled: false,
                editMode: true,
                helpTextVisible: false,
                helpTextVisibleOnInit: false,
                label: 'TextField with default wrapper defined',
                labelRequiredStr: '*',
                readonly: false,
                visible: true,
                helpText: 'This is a help text',
              },
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                value: 'hello world 2!',
              },
            },
            component: {
              class: 'SimpleInputComponent',
              config: {
                autofocus: false,
                disabled: false,
                editMode: true,
                placeholder: '',
                readonly: false,
                type: 'text',
                visible: true,
              },
            },
            expressions: [
              {
                name: 'text_2_text_1_expr',
                config: {
                  hasTemplate: true,
                  conditionKind: 'jsonpointer',
                  condition: `/text_1::field.value.changed`,
                  target: `model.value`,
                  template: `value & "__suffix"`,
                  runOnFormReady: false,
                },
              },

              {
                name: 'text_2_no_template_expr',
                config: {
                  hasTemplate: false,
                  operation: 'testing',
                  conditionKind: 'jsonpointer',
                  condition: `/text_1::field.value.changed`,
                  target: `model.value`,
                  runOnFormReady: false,
                },
              },
            ],
          },
        ],
      },
    },
    {
      title: 'remove the component because the user does not have the required roles',
      args: {
        name: 'remove-item-constraint-roles',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        componentDefinitions: [
          {
            name: 'text_1',
            component: {
              class: 'SimpleInputComponent',
            },
          },
          {
            name: 'text_2',
            layout: {
              class: 'DefaultLayout',
              config: {
                label: 'TextField with default wrapper defined',
                helpText: 'This is a help text',
              },
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world 2!',
              },
            },
            component: {
              class: 'SimpleInputComponent',
            },
            constraints: {
              authorization: {
                allowRoles: ['Admin', 'Librarians'],
              },
              allowModes: [],
            },
          },
        ],
      },
      expected: {
        name: 'remove-item-constraint-roles',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        serverSyncOnSave: 'preserveLocalEdits',
        enabledValidationGroups: ['all'],
        validators: [],
        validationGroups: {
          all: { description: 'Validate all fields with validators.', initialMembership: 'all' },
          none: { description: 'Validate none of the fields.', initialMembership: 'none' },
        },
        componentDefinitions: [
          {
            name: 'text_1',
            component: {
              class: 'SimpleInputComponent',
              config: {
                autofocus: false,
                disabled: false,
                editMode: true,
                placeholder: '',
                readonly: false,
                type: 'text',
                visible: true,
              },
            },
            model: { class: 'SimpleInputModel', config: {} },
          },
        ],
      },
    },
    {
      title: 'remove the component because the client does not have the required mode',
      args: {
        name: 'remove-item-constraint-mode',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        componentDefinitions: [
          {
            name: 'text_1',
            component: {
              class: 'SimpleInputComponent',
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                validators: [{ class: 'required' }],
              },
            },
          },
          {
            name: 'text_2',
            layout: {
              class: 'DefaultLayout',
              config: {
                label: 'TextField with default wrapper defined',
                helpText: 'This is a help text',
              },
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world 2!',
              },
            },
            component: {
              class: 'SimpleInputComponent',
            },
            constraints: {
              authorization: {
                allowRoles: [],
              },
              allowModes: ['edit'],
            },
          },
        ],
      },
      expected: {
        name: 'remove-item-constraint-mode',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        serverSyncOnSave: 'preserveLocalEdits',
        enabledValidationGroups: ['all'],
        validators: [],
        validationGroups: {
          all: { description: 'Validate all fields with validators.', initialMembership: 'all' },
          none: { description: 'Validate none of the fields.', initialMembership: 'none' },
        },
        componentDefinitions: [
          {
            name: 'text_1',
            component: {
              class: 'SimpleInputComponent',
              config: {
                autofocus: false,
                disabled: false,
                editMode: true,
                placeholder: '',
                readonly: false,
                type: 'text',
                visible: true,
              },
            },
            model: {
              class: 'SimpleInputModel',
              config: {
                validators: [{ class: 'required' }],
              },
            },
          },
        ],
      },
    },
    {
      title: 'remove the components nested in repeatable and group components when the constraints are not met',
      args: {
        name: 'remove-items-constrains-nested',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        componentDefinitions: [
          {
            name: 'repeatable_group_1',
            model: {
              class: 'RepeatableModel',
              config: {
                defaultValue: [
                  {
                    text_1: 'hello world from repeating groups',
                    text_2: 'hello world 2!',
                    repeatable_for_admin: ['hello world from repeatable for admin'],
                    removed_group: { removed_group_text: 'hello world 1!' },
                  },
                ],
              },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  model: {
                    class: 'GroupModel',
                    config: {
                      newEntryValue: {
                        text_1: 'hello world 1!',
                        text_2: 'repeatable_group_1 elementTemplate text_2 default',
                      },
                    },
                  },
                  component: {
                    class: 'GroupComponent',
                    config: {
                      wrapperCssClasses: 'col',
                      componentDefinitions: [
                        {
                          // requires mode edit, so expect to be removed
                          name: 'text_1',
                          model: {
                            class: 'SimpleInputModel',
                            config: {},
                          },
                          component: { class: 'SimpleInputComponent' },
                          constraints: { allowModes: ['edit'] },
                        },
                        {
                          name: 'text_2',
                          model: {
                            class: 'SimpleInputModel',
                            config: {},
                          },
                          component: { class: 'SimpleInputComponent' },
                        },
                        {
                          // elementTemplate requires role 'Admin', so repeatable is removed
                          name: 'repeatable_for_admin',
                          model: { class: 'RepeatableModel', config: {} },
                          component: {
                            class: 'RepeatableComponent',
                            config: {
                              elementTemplate: {
                                name: '',
                                model: {
                                  class: 'SimpleInputModel',
                                  config: {},
                                },
                                component: { class: 'SimpleInputComponent' },
                                constraints: { authorization: { allowRoles: ['Admin'] } },
                              },
                            },
                          },
                        },
                        {
                          // all group components are removed, so group is removed
                          name: 'removed_group',
                          model: {
                            class: 'GroupModel',
                            config: {},
                          },
                          component: {
                            class: 'GroupComponent',
                            config: {
                              wrapperCssClasses: 'col',
                              componentDefinitions: [
                                {
                                  // requires mode edit, so expect to be removed
                                  name: 'removed_group_text',
                                  model: {
                                    class: 'SimpleInputModel',
                                    config: {},
                                  },
                                  component: { class: 'SimpleInputComponent' },
                                  constraints: { allowModes: ['edit'] },
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                  layout: {
                    class: 'RepeatableElementLayout',
                    config: { hostCssClasses: 'row align-items-start' },
                  },
                  // requires mode view, so is kept
                  constraints: { authorization: { allowRoles: [] }, allowModes: ['view'] },
                },
              },
            },
            layout: {
              class: 'DefaultLayout',
              config: {
                label: 'Repeatable TextField with default wrapper defined',
                helpText: 'Repeatable component help text',
              },
            },
          },
        ],
      },
      expected: {
        name: 'remove-items-constrains-nested',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        serverSyncOnSave: 'preserveLocalEdits',
        enabledValidationGroups: ['all'],
        validators: [],
        validationGroups: {
          all: { description: 'Validate all fields with validators.', initialMembership: 'all' },
          none: { description: 'Validate none of the fields.', initialMembership: 'none' },
        },
        componentDefinitions: [
          {
            name: 'repeatable_group_1',
            model: {
              class: 'RepeatableModel',
              config: { value: [{ text_2: 'hello world 2!' }] },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                addButtonShow: true,
                allowZeroRows: false,
                autofocus: false,
                disabled: false,
                editMode: true,
                readonly: false,
                hideWhenZeroRows: false,
                visible: true,
                elementTemplate: {
                  name: '',
                  model: {
                    class: 'GroupModel',
                    config: {
                      newEntryValue: {
                        text_2: 'repeatable_group_1 elementTemplate text_2 default',
                      },
                    },
                  },
                  component: {
                    class: 'GroupComponent',
                    config: {
                      autofocus: false,
                      disabled: false,
                      editMode: true,
                      readonly: false,
                      visible: true,
                      wrapperCssClasses: 'col',
                      componentDefinitions: [
                        // <-- requires mode edit, so expect to be removed
                        {
                          name: 'text_2',
                          model: {
                            class: 'SimpleInputModel',
                            config: {},
                          },
                          component: {
                            class: 'SimpleInputComponent',
                            config: {
                              autofocus: false,
                              disabled: false,
                              editMode: true,
                              placeholder: '',
                              readonly: false,
                              type: 'text',
                              visible: true,
                            },
                          },
                        },
                        // <-- requires role 'Admin', so is removed
                      ],
                    },
                  },
                  layout: {
                    class: 'RepeatableElementLayout',
                    config: {
                      alignment: 'end',
                      hostCssClasses: 'row align-items-start',
                      containerCssClass: 'rb-form-action-row',
                      compact: false,
                      autofocus: false,
                      cssClassesMap: {},
                      disabled: false,
                      editMode: true,
                      helpTextVisible: false,
                      helpTextVisibleOnInit: false,
                      labelRequiredStr: '*',
                      readonly: false,
                      slotCssClass: 'rb-form-action-slot',
                      visible: true,
                      wrap: true,
                    },
                  },
                  // <-- requires mode view, so is kept, constraints removed
                },
              },
            },
            layout: {
              class: 'DefaultLayout',
              config: {
                label: 'Repeatable TextField with default wrapper defined',
                helpText: 'Repeatable component help text',
                autofocus: false,
                cssClassesMap: {},
                disabled: false,
                editMode: true,
                helpTextVisible: false,
                helpTextVisibleOnInit: false,
                labelRequiredStr: '*',
                readonly: false,
                visible: true,
              },
            },
          },
        ],
      },
    },
  ];
  cases.forEach(({ title, args, expected }) => {
    it(`should ${title}`, async function () {
      const constructor = new ConstructFormConfigVisitor(consoleLogger);
      const constructed = await constructor.start({ data: args, formMode: 'edit' });

      const visitor = new ClientFormConfigVisitor(consoleLogger);
      const actual = await visitor.start({ form: constructed });
      expect(actual).to.eql(expected);
    });
  });

  it(`should result in an empty form config due to roles`, async function () {
    const formConfig: FormConfigFrame = {
      name: 'basic-form',
      type: 'rdmp',
      debugValue: true,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'text_2',
          layout: {
            class: 'DefaultLayout',
            config: {
              label: 'TextField with default wrapper defined',
              helpText: 'This is a help text',
            },
          },
          model: {
            class: 'SimpleInputModel',
            config: {
              defaultValue: 'hello world 2!',
            },
          },
          component: {
            class: 'SimpleInputComponent',
          },
          constraints: {
            authorization: {
              allowRoles: ['Admin'],
            },
            allowModes: [],
          },
        },
      ],
    };

    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      data: formConfig,
      formMode: 'edit',
      record: { text_2: 'text_2_value' },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({
      form: constructed,
      formMode: 'view',
      userRoles: ['Librarian'],
    });
    expect(actual).to.eql({});
  });

  it('should support denyRoles to hide fields from users with denied roles', async function () {
    const formConfig: FormConfigFrame = {
      name: 'role-test-form',
      componentDefinitions: [
        {
          name: 'researcher_only_field',
          layout: {
            class: 'DefaultLayout',
            config: { label: 'Researcher Only' },
          },
          model: {
            class: 'SimpleInputModel',
            config: { defaultValue: 'res' },
          },
          component: {
            class: 'SimpleInputComponent',
            config: { readonly: true },
          },
          constraints: {
            authorization: {
              allowRoles: ['Researcher'],
              denyRoles: ['Admin', 'Librarians'],
            },
          },
        },
        {
          name: 'deny_only_field',
          layout: {
            class: 'DefaultLayout',
            config: { label: 'Denied for Admin' },
          },
          model: {
            class: 'SimpleInputModel',
            config: { defaultValue: 'deny-only' },
          },
          component: {
            class: 'SimpleInputComponent',
            config: { readonly: false },
          },
          constraints: {
            authorization: {
              denyRoles: ['Admin'],
            },
          },
        },
        {
          name: 'admin_edit_field',
          layout: {
            class: 'DefaultLayout',
            config: { label: 'Admin Edit' },
          },
          model: {
            class: 'SimpleInputModel',
            config: { defaultValue: 'admin' },
          },
          component: {
            class: 'SimpleInputComponent',
            config: { readonly: false },
          },
          constraints: {
            authorization: {
              allowRoles: ['Admin', 'Librarians'],
            },
          },
        },
      ],
    };

    // 1. User with only Researcher role: should see both non-Admin fields, but not admin_edit_field
    const constructor1 = new ConstructFormConfigVisitor(consoleLogger);
    const constructed1 = await constructor1.start({ data: structuredClone(formConfig), formMode: 'edit' });
    const visitor1 = new ClientFormConfigVisitor(consoleLogger);
    const actual1 = await visitor1.start({ form: constructed1, formMode: 'edit', userRoles: ['Researcher'] });
    const fieldNames1 = actual1.componentDefinitions?.map((c: any) => c.name) ?? [];
    expect(fieldNames1).to.deep.equal(['researcher_only_field', 'deny_only_field']);

    // 2. User with Admin (has all roles including Researcher): should see admin_edit_field, but NOT researcher_only_field
    const constructor2 = new ConstructFormConfigVisitor(consoleLogger);
    const constructed2 = await constructor2.start({ data: structuredClone(formConfig), formMode: 'edit' });
    const visitor2 = new ClientFormConfigVisitor(consoleLogger);
    const actual2 = await visitor2.start({
      form: constructed2,
      formMode: 'edit',
      userRoles: ['Admin', 'Librarians', 'Researcher'],
    });
    const fieldNames2 = actual2.componentDefinitions?.map((c: any) => c.name) ?? [];
    expect(fieldNames2).to.deep.equal(['admin_edit_field']);

    // 3. User with Librarians + Researcher: should see the deny-only and admin fields, but NOT researcher_only_field
    const constructor3 = new ConstructFormConfigVisitor(consoleLogger);
    const constructed3 = await constructor3.start({ data: structuredClone(formConfig), formMode: 'edit' });
    const visitor3 = new ClientFormConfigVisitor(consoleLogger);
    const actual3 = await visitor3.start({
      form: constructed3,
      formMode: 'edit',
      userRoles: ['Librarians', 'Researcher'],
    });
    const fieldNames3 = actual3.componentDefinitions?.map((c: any) => c.name) ?? [];
    expect(fieldNames3).to.deep.equal(['deny_only_field', 'admin_edit_field']);
  });

  it('should inherit denyRoles from nested group components', async function () {
    const formConfig: FormConfigFrame = {
      name: 'nested-role-test-form',
      componentDefinitions: [
        {
          name: 'restricted_group',
          layout: {
            class: 'DefaultLayout',
            config: { label: 'Restricted group' },
          },
          model: {
            class: 'GroupModel',
            config: {},
          },
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'nested_field',
                  layout: {
                    class: 'DefaultLayout',
                    config: { label: 'Nested field' },
                  },
                  model: {
                    class: 'SimpleInputModel',
                    config: { defaultValue: 'nested' },
                  },
                  component: {
                    class: 'SimpleInputComponent',
                    config: {},
                  },
                },
              ],
            },
          },
          constraints: {
            authorization: {
              denyRoles: ['Admin'],
            },
          },
        },
      ],
    };

    const constructor1 = new ConstructFormConfigVisitor(consoleLogger);
    const constructed1 = await constructor1.start({ data: structuredClone(formConfig), formMode: 'edit' });
    const visitor1 = new ClientFormConfigVisitor(consoleLogger);
    const actual1 = await visitor1.start({ form: constructed1, formMode: 'edit', userRoles: ['Researcher'] });
    const group = actual1.componentDefinitions?.[0] as any;
    expect(group?.name).to.equal('restricted_group');
    expect(group?.component?.config?.componentDefinitions?.map((c: any) => c.name)).to.deep.equal(['nested_field']);

    const constructor2 = new ConstructFormConfigVisitor(consoleLogger);
    const constructed2 = await constructor2.start({ data: structuredClone(formConfig), formMode: 'edit' });
    const visitor2 = new ClientFormConfigVisitor(consoleLogger);
    const actual2 = await visitor2.start({ form: constructed2, formMode: 'edit', userRoles: ['Admin'] });
    expect(actual2).to.eql({});
  });

  it(`should keep transformed accordion in view mode`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'main_tab',
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  {
                    name: 'tab1',
                    component: {
                      class: 'TabContentComponent',
                      config: { componentDefinitions: [] },
                    },
                  },
                ],
              },
            },
            layout: { class: 'TabLayout', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    expect(actual.componentDefinitions[0].component.class).to.eql('AccordionComponent');
  });

  it(`should prune edit-only repeatables nested in transformed tabs for view mode`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      record: { finalKeywords: ['alpha', 'beta'] },
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'main_tab',
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  {
                    name: 'tab1',
                    component: {
                      class: 'TabContentComponent',
                      config: {
                        componentDefinitions: [
                          {
                            name: 'finalKeywords',
                            constraints: {
                              authorization: { allowRoles: [] },
                              allowModes: ['edit'],
                            },
                            component: {
                              class: 'RepeatableComponent',
                              config: {
                                elementTemplate: {
                                  name: '',
                                  component: { class: 'SimpleInputComponent', config: {} },
                                  model: { class: 'SimpleInputModel', config: {} },
                                },
                              },
                            },
                            model: {
                              class: 'RepeatableModel',
                              config: {},
                            },
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
            layout: { class: 'TabLayout', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    const accordion = actual.componentDefinitions[0];
    expect(accordion.component.class).to.eql('AccordionComponent');
    const panel = (accordion.component.config as any).panels?.[0];
    const nested = panel?.component?.config?.componentDefinitions ?? [];
    expect(nested).to.have.length(0);
  });

  it(`should keep explicit view repeatables in view mode`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      record: { actions: ['Edit this plan', 'Create a data record from this plan'] },
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'actions',
            constraints: {
              authorization: { allowRoles: [] },
              allowModes: ['view'],
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: '',
                  component: { class: 'ContentComponent', config: { template: '<div>{{content}}</div>' } },
                },
              },
            },
            model: {
              class: 'RepeatableModel',
              config: {},
            },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    expect(actual.componentDefinitions[0].component.class).to.eql('RepeatableComponent');
  });

  it(`should prune edit-only repeatables in view mode before view transforms`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'project',
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'dc:subject_anzsrc:for-2008',
                    constraints: {
                      authorization: { allowRoles: [] },
                      allowModes: ['edit'],
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: '',
                          component: {
                            class: 'GroupComponent',
                            config: {
                              componentDefinitions: [
                                {
                                  name: 'name',
                                  component: { class: 'SimpleInputComponent', config: {} },
                                  model: { class: 'SimpleInputModel', config: {} },
                                },
                              ],
                            },
                          },
                          model: { class: 'GroupModel', config: {} },
                        },
                      },
                    },
                    model: { class: 'RepeatableModel', config: {} },
                  },
                ],
              },
            },
            model: { class: 'GroupModel', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    expect(actual.componentDefinitions ?? []).to.have.length(0);
  });

  it(`should omit non-renderable fields from group view transforms`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'contributor',
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'name',
                    component: { class: 'SimpleInputComponent', config: {} },
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'Mrs First01 Last01' } },
                    layout: { class: 'DefaultLayout', config: { label: 'Name' } },
                  },
                  {
                    name: 'email',
                    component: { class: 'SimpleInputComponent', config: {} },
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'first01.last01@example.com' } },
                    layout: { class: 'DefaultLayout', config: { label: 'Email' } },
                  },
                  {
                    name: 'given_name',
                    component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'First01' } },
                    layout: { class: 'DefaultLayout', config: { visible: false } },
                  },
                  {
                    name: 'family_name',
                    component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'Last01' } },
                    layout: { class: 'DefaultLayout', config: { visible: false } },
                  },
                  {
                    name: 'nickname',
                    component: { class: 'SimpleInputComponent', config: {} },
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'Nick01' } },
                    layout: { class: 'DefaultLayout', config: { label: 'Nickname', visible: false } },
                  },
                ],
              },
            },
            model: { class: 'GroupModel', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    const transformed = actual.componentDefinitions[0];

    expect(transformed.component.class).to.equal('ContentComponent');
    const template = (transformed.component.config as { template?: string }).template ?? '';
    expect(template).to.contain('Name');
    expect(template).to.contain('Email');
    expect(template).to.not.contain('given_name');
    expect(template).to.not.contain('family_name');
    expect(template).to.not.contain('Nickname');
    expect(template).to.not.contain('nickname');
  });

  it(`should keep action row groups in view mode`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'view',
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'actions',
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'edit_link',
                    component: {
                      class: 'ContentComponent',
                      config: {
                        template: '<a class="btn btn-info">Edit this plan</a>',
                      },
                    },
                    layout: { class: 'InlineLayout', config: {} },
                  },
                ],
              },
            },
            model: {
              class: 'GroupModel',
              config: {},
            },
            layout: { class: 'ActionRowLayout', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    expect(actual.componentDefinitions[0].component.class).to.eql('GroupComponent');
    expect(actual.componentDefinitions[0].layout?.class).to.eql('ActionRowLayout');
  });

  it(`should keep tab in edit mode`, async function () {
    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      formMode: 'edit',
      data: {
        name: 'form',
        componentDefinitions: [
          {
            name: 'main_tab',
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  {
                    name: 'tab1',
                    component: {
                      class: 'TabContentComponent',
                      config: { componentDefinitions: [] },
                    },
                  },
                ],
              },
            },
            layout: { class: 'TabLayout', config: {} },
          },
        ],
      },
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'edit' });
    expect(actual.componentDefinitions[0].component.class).to.eql('TabComponent');
  });

  it('should build the expected form config with question tree', async () => {
    const availableOutcomes: QuestionTreeOutcome[] = [
      { value: 'value1', label: '@outcomes-value1' },
      { value: 'value2', label: '@outcomes-value2' },
    ];
    const availableMeta: QuestionTreeMeta = {
      prop2: {
        value1: '@outcomes-prop2-value1',
        value2: '@outcomes-prop2-value2',
      },
    };
    const questions: QuestionTreeQuestion[] = [
      {
        id: 'question_1',
        answersMin: 1,
        answersMax: 1,
        answers: [{ value: 'yes' }, { value: 'no' }],
        rules: { op: 'true' },
      },
      {
        id: 'question_2',
        answersMin: 1,
        answersMax: 2,
        answers: [{ value: 'yes' }, { value: 'no' }],
        rules: { op: 'in', q: 'question_1', a: ['no'] },
      },
      {
        id: 'question_3',
        answersMin: 1,
        answersMax: 2,
        answers: [{ value: 'yes' }, { value: 'maybe' }, { value: 'no' }],
        rules: { op: 'in', q: 'question_2', a: ['yes'] },
      },
      {
        id: 'question_4',
        answersMin: 1,
        answersMax: 1,
        answers: [
          {
            value: 'yes',
            label: '@answer-yes',
            outcome: 'value1',
            meta: { prop2: 'value2' },
          },
          {
            value: 'no',
            label: 'No',
            outcome: 'value2',
            meta: { prop2: 'value2' },
          },
        ],
        rules: {
          op: 'or',
          args: [
            {
              op: 'and',
              args: [
                { op: 'in', q: 'question_1', a: ['no'] },
                { op: 'in', q: 'question_2', a: ['no'] },
              ],
            },
            {
              op: 'and',
              args: [
                { op: 'only', q: 'question_1', a: ['no'] },
                { op: 'notin', q: 'question_2', a: ['no'] },
                { op: 'in', q: 'question_3', a: ['no', 'maybe'] },
              ],
            },
          ],
        },
      },
    ];
    const formConfig: FormConfigFrame = {
      name: 'form',
      componentDefinitions: [
        {
          name: 'questiontree_1',
          component: {
            class: 'QuestionTreeComponent',
            config: {
              availableOutcomes,
              availableMeta,
              questions,
              componentDefinitions: [],
            },
          },
        },
      ],
    };
    const expected: FormConfigFrame = {
      name: 'form',
      componentDefinitions: [
        {
          name: 'questiontree_1',
          component: {
            class: 'QuestionTreeComponent',
            config: {
              availableOutcomes,
              availableMeta,
              questions,
              componentDefinitions: [
                {
                  name: 'question_1',
                  component: {
                    class: 'RadioInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: '@questiontree_1-item-question_1-yes-label' },
                        { value: 'no', label: '@questiontree_1-item-question_1-no-label' },
                      ],
                    },
                  },
                  layout: {
                    class: 'DefaultLayout',
                    config: {
                      helpText: '@questiontree_1-item-question_1-help',
                      visible: true,
                    },
                  },
                },
                {
                  name: 'question_2',
                  component: {
                    class: 'CheckboxInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: '@questiontree_1-item-question_2-yes-label' },
                        { value: 'no', label: '@questiontree_1-item-question_2-no-label' },
                      ],
                    },
                  },
                  layout: {
                    class: 'DefaultLayout',
                    config: {
                      helpText: '@questiontree_1-item-question_2-help',
                      visible: false,
                    },
                  },
                },
                {
                  name: 'question_3',
                  component: {
                    class: 'CheckboxInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: '@questiontree_1-item-question_3-yes-label' },
                        { value: 'maybe', label: '@questiontree_1-item-question_3-maybe-label' },
                        { value: 'no', label: '@questiontree_1-item-question_3-no-label' },
                      ],
                    },
                  },
                  layout: {
                    class: 'DefaultLayout',
                    config: {
                      helpText: '@questiontree_1-item-question_3-help',
                      visible: false,
                    },
                  },
                },
                {
                  name: 'question_4',
                  component: {
                    class: 'RadioInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: '@answer-yes' },
                        { value: 'no', label: 'No' },
                      ],
                    },
                  },
                  layout: {
                    class: 'DefaultLayout',
                    config: {
                      helpText: '@questiontree_1-item-question_4-help',
                      visible: false,
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    };

    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      data: formConfig,
      formMode: 'edit',
      reusableFormDefs: reusableFormDefinitions,
    });

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed });

    expect(actual).to.containSubset(expected);
    const questionTree = actual.componentDefinitions[0] as QuestionTreeFormComponentDefinitionOutline;
  });

  it('should transform question tree answers to content in view mode', async () => {
    const formConfig: FormConfigFrame = {
      name: 'question-tree-view-transform',
      componentDefinitions: [
        {
          name: 'questiontree_1',
          model: {
            class: 'QuestionTreeModel',
            config: {
              defaultValue: {
                question_1: 'no',
                question_2: ['yes', 'maybe'],
                [QuestionTreeOutcomeInfoKey]: {
                  outcome: { value: 'restricted', label: '@outcome-restricted' },
                  meta: [],
                },
              },
            },
          },
          component: {
            class: 'QuestionTreeComponent',
            config: {
              availableOutcomes: [{ value: 'restricted', label: '@outcome-restricted' }],
              availableMeta: {},
              questions: [
                {
                  id: 'question_1',
                  label: 'Primary question',
                  answersMin: 1,
                  answersMax: 1,
                  answers: [
                    { value: 'yes', label: 'Yes' },
                    { value: 'no', label: 'No' },
                  ],
                  rules: { op: 'true' },
                },
                {
                  id: 'question_2',
                  answersMin: 1,
                  answersMax: 2,
                  answers: [
                    { value: 'yes', label: 'Yes' },
                    {
                      value: 'maybe',
                      label: '@questiontree_1-data-not-from-or-about-individuals-data-about-individuals-label',
                    },
                    { value: 'no', label: 'No' },
                  ],
                  rules: { op: 'in', q: 'question_1', a: ['no'] },
                },
              ],
              componentDefinitions: [],
            },
          },
        },
      ],
    };

    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      data: formConfig,
      formMode: 'view',
      reusableFormDefs: reusableFormDefinitions,
    });

    const constructedQuestionTree = constructed.componentDefinitions[0];
    if (constructedQuestionTree.model?.config) {
      constructedQuestionTree.model.config.value = {
        [QuestionTreeOutcomeInfoKey]: {
          outcome: { value: 'restricted', label: '@outcome-restricted' },
          meta: [],
        },
      };
    }
    const constructedQuestions =
      (constructedQuestionTree.component.config as QuestionTreeFieldComponentDefinitionOutline['config'])
        ?.componentDefinitions ?? [];
    const questionOne = constructedQuestions.find(component => component.name === 'question_1');
    const questionTwo = constructedQuestions.find(component => component.name === 'question_2');
    if (questionOne?.model?.config) {
      questionOne.model.config.value = 'no';
    }
    if (questionTwo?.model?.config) {
      questionTwo.model.config.value = ['yes', 'maybe'];
    }

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const actual = await visitor.start({ form: constructed, formMode: 'view' });
    const transformed = actual.componentDefinitions[0];

    expect(transformed.component.class).to.equal('ContentComponent');
    expect(transformed.component.config).to.containSubset({
      content: [
        {
          questionLabel: 'Primary question',
          answerLabel: 'No',
        },
        {
          questionLabel: '@questiontree_1-item-question_2-label',
          answerLabels: [
            { label: 'Yes' },
            { label: '@questiontree_1-data-not-from-or-about-individuals-data-about-individuals-label' },
          ],
        },
      ],
    });
    expect((transformed.component.config as { template?: string }).template).to.contain('rb-view-group');
  });

  it('should construct the question tree config', async () => {
    // question tree component with 3 questions
    // question_1 is the start,
    // question_2 shows only when question_1 is "no", and has an outcome & meta
    // question_3 shows only when question_2 is "yes
    const serverFormConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: true,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'questiontree_1',
          model: { class: 'QuestionTreeModel', config: {} },
          component: {
            class: 'QuestionTreeComponent',
            config: {
              availableOutcomes: [
                { value: 'outcome1', label: '@outcomes-value1' },
                { value: 'outcome2', label: '@outcomes-value2' },
              ],
              availableMeta: {
                prop2: {
                  prop2Value1: '@outcomes-prop2-value1',
                  prop2Value2: '@outcomes-prop2-value2',
                },
              },
              questions: [
                {
                  id: 'question_1',
                  answersMin: 1,
                  answersMax: 1,
                  answers: [{ value: 'yes' }, { value: 'no' }],
                  rules: { op: 'true' },
                },
                {
                  id: 'question_2',
                  answersMin: 1,
                  answersMax: 2,
                  answers: [{ value: 'yes' }, { value: 'no', meta: { prop2: 'prop2Value1' }, outcome: 'outcome1' }],
                  rules: { op: 'in', q: 'question_1', a: ['no'] },
                },
                {
                  id: 'question_3',
                  answersMin: 1,
                  answersMax: 1,
                  answers: [{ value: 'yes' }, { value: 'no' }],
                  rules: { op: 'in', q: 'question_2', a: ['yes'] },
                },
              ],
              componentDefinitions: [
                {
                  name: 'question_1',
                  model: {
                    class: 'RadioInputModel',
                  },
                  component: {
                    class: 'RadioInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: 'Yes' },
                        { value: 'no', label: 'No' },
                      ],
                    },
                  },
                },
                {
                  name: 'question_2',
                  model: {
                    class: 'CheckboxInputModel',
                  },
                  component: {
                    class: 'CheckboxInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: 'Yes' },
                        { value: 'no', label: 'No' },
                      ],
                      multipleValues: true,
                    },
                  },
                },
                {
                  name: 'question_3',
                  model: {
                    class: 'RadioInputModel',
                  },
                  component: {
                    class: 'RadioInputComponent',
                    config: {
                      options: [
                        { value: 'yes', label: 'Yes' },
                        { value: 'no', label: 'No' },
                      ],
                    },
                  },
                },
                {
                  name: QuestionTreeOutcomeInfoKey,
                  component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
                  model: { class: 'SimpleInputModel', config: {} },
                },
              ],
            },
          },
        },
        {
          name: 'data-classification-item-outcome',
          component: { class: 'SimpleInputComponent', config: {} },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
          expressions: [
            {
              // Set the component value to the question tree outcome label
              name: `data-classification-item-outcome-expr`,
              config: {
                template: `formData.questiontree_1.${QuestionTreeOutcomeInfoKey}.outcome.($.label ? $.label : $.value)`,
                conditionKind: 'jsonpointer',
                condition: `/questiontree_1::field.value.changed`,
                target: `model.value`,
              },
            },
          ],
        },
        {
          name: 'data-classification-item-outcome-details',
          component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
          model: { class: 'SimpleInputModel', config: {} },
          expressions: [
            {
              // Set the component value to the question tree outcome meta, using only the labels for each property.

              /*
              template:
    $map(formData.questiontree_1.`questiontree-outcome-info`.meta[], function ($v, $i, $a) {
      $v.$merge($keys().($entry := $lookup($v, $);{
      $: $entry.label ? $entry.label : $entry.value
    }))
    })

              converts data:
    {
      "formData": {
        "questiontree_1": {
          "question_1": "no",
          "question_2": "no",
          "question_3": null,
          "questiontree-outcome-info": {
            "outcome": {"value": "outcome2", "label": "@outcomes-value2"}, "meta": [
              {
                "outcome": {"value": "outcome2", "label": "@outcomes-value2"},
                "prop2": {"value": "prop2Value2", "label": "@outcomes-prop2-value2"}
              },
              {
                "outcome": {"value": "outcome1", "label": "@outcomes-value1"},
                "prop2": {"value": "prop2Value1", "label": null}
              }
            ]
          }
        }
      }
    }
              to output:
    [
    {
      "outcome": "@outcomes-value2",
      "prop2": "@outcomes-prop2-value2"
    },
    {
      "outcome": "@outcomes-value1",
      "prop2": "prop2Value1"
    }
    ]
               */
              name: `data-classification-item-outcome-details-expr`,
              config: {
                template: `$map(formData.questiontree_1.\`${QuestionTreeOutcomeInfoKey}\`.meta[], function ($v, $i, $a) {
                    $v.$merge($keys().($entry := $lookup($v, $);{
                    $: $entry.label ? $entry.label : $entry.value'
                }))
                })`,
                conditionKind: 'jsonpointer',
                condition: `/questiontree_1::field.value.changed`,
                target: `model.value`,
              },
            },
          ],
        },
      ],
    };

    const constructor = new ConstructFormConfigVisitor(consoleLogger);
    const constructed = await constructor.start({
      data: serverFormConfig,
      formMode: 'edit',
      reusableFormDefs: reusableFormDefinitions,
    });

    const vocabVisitor = new VocabInlineFormConfigVisitor(consoleLogger, { defaultBrand: () => 'default', getEntries: async () => null });
    await vocabVisitor.resolveVocabs(constructed, 'default');

    const visitor = new ClientFormConfigVisitor(consoleLogger);
    const result = await visitor.start({ form: constructed });
    expect(result.componentDefinitions).to.have.length(3);
    const qt = result.componentDefinitions[0] as QuestionTreeFormComponentDefinitionOutline;
    expect(qt.component.config?.componentDefinitions).to.have.length(4);
  });

  it('should construct the related publications fields', async () => {
    const data: FormConfigFrame = {
      name: 'related-objects-test',
      componentDefinitions: [
        ...buildRelatedObjectsFieldDefinition({
          fieldName: 'related_publications',
          fieldLabel: '@dmpt-related-publication',
          fieldHelp: '@dmpt-related-publication-help',
          titleLabel: '@dataPublication-related-publication-title',
          titlePlaceholder: 'Full citation or publication title',
          urlLabel: '@dataPublication-related-publication-url',
          urlPlaceholder: 'https://doi.org/...',
          notesLabel: '@dataPublication-related-publication-notes',
          notesPlaceholder: 'Open access, in press, or other context',
        }),
      ],
    };
    const expected: FormConfigFrame = {
      name: 'related-objects-test',
      componentDefinitions: [
        {
          component: {
            class: 'RepeatableComponent',
            config: {
              addButtonShow: true,
              allowZeroRows: false,
              elementTemplate: {
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        component: {
                          class: 'SimpleInputComponent',
                          config: {
                            label: '@dataPublication-related-publication-title',
                            placeholder: 'Full citation or publication title',
                            type: 'text',
                            wrapperCssClasses: 'rb-form-related-link-inline__field',
                          },
                        },
                        layout: {
                          class: 'InlineLayout',
                          config: { label: '@dataPublication-related-publication-title' },
                        },
                        model: { class: 'SimpleInputModel' },
                        name: 'related_title',
                      },
                      {
                        component: {
                          class: 'SimpleInputComponent',
                          config: {
                            label: '@dataPublication-related-publication-url',
                            placeholder: 'https://doi.org/...',
                            type: 'text',
                            wrapperCssClasses: 'rb-form-related-link-inline__field',
                          },
                        },
                        layout: {
                          class: 'InlineLayout',
                          config: { label: '@dataPublication-related-publication-url' },
                        },
                        model: { class: 'SimpleInputModel' },
                        name: 'related_url',
                      },
                      {
                        component: {
                          class: 'TextAreaComponent',
                          config: {
                            cols: 20,
                            label: '@dataPublication-related-publication-notes',
                            placeholder: 'Open access, in press, or other context',
                            rows: 1,
                            wrapperCssClasses: 'rb-form-related-link-inline__field',
                          },
                        },
                        layout: {
                          class: 'InlineLayout',
                          config: { label: '@dataPublication-related-publication-notes' },
                        },
                        model: { class: 'TextAreaModel' },
                        name: 'related_notes',
                      },
                    ],
                    hostCssClasses: 'rb-form-related-link-inline',
                  },
                },
                layout: {
                  class: 'RepeatableElementLayout',
                  config: {
                    alignment: 'end',
                    containerCssClass: 'rb-form-action-row',
                    hostCssClasses: 'rb-form-action-row-layout',
                    slotCssClass: 'rb-form-action-slot',
                  },
                },
                model: {
                  class: 'GroupModel',
                  config: { newEntryValue: {} },
                },
                name: '',
              },
            },
          },
          layout: {
            class: 'DefaultLayout',
            config: { helpText: '@dmpt-related-publication-help', label: '@dmpt-related-publication' },
          },
          model: { class: 'RepeatableModel' },
          name: 'related_publications',
        },
      ],
    };

    const constructVisitor = new ConstructFormConfigVisitor(consoleLogger);
    const constructForm = await constructVisitor.start({
      data,
      formMode: 'edit',
      reusableFormDefs: reusableFormDefinitions,
    });
    // expect(constructForm).to.containSubset(expected);

    const clientFormVisitor = new ClientFormConfigVisitor(consoleLogger);
    const clientForm = await clientFormVisitor.start({
      form: constructForm,
      formMode: 'edit',
      reusableFormDefs: reusableFormDefinitions,
    });

    expect(clientForm).to.containSubset(expected);
  });
});
