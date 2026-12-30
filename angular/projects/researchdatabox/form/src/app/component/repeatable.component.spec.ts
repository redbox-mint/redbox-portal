import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { ValidationSummaryFieldComponent } from './validation-summary.component';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { ContentComponent } from './content.component';
import { SimpleInputComponent } from './simple-input.component';
import { RepeatableComponent, RepeatableElementLayoutComponent } from './repeatable.component';
import { GroupFieldComponent } from './group.component';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { FieldValueChangedEvent, FormComponentEventBus, FormComponentEventType } from '../form-state';
import { LoggerService } from '@researchdatabox/portal-ng-common';
import { applyExpressionTarget } from '../form-state/apply-expression-target';
import { resolveFieldByPointer } from '../form-state/behaviours/behaviour-field-resolver';
import { FormService } from '../form.service';
import { FormServerSyncService } from '../form-server-sync.service';
import { FormBaseWrapperComponent } from './base-wrapper.component';

function nestedCreatorsConfig(allowZeroRows = true): FormConfigFrame {
  return {
    name: 'nested_repeatable_initialization',
    componentDefinitions: [
      {
        name: 'creators',
        model: { class: 'RepeatableModel', config: { value: [] } },
        component: {
          class: 'RepeatableComponent',
          config: {
            allowZeroRows: true,
            elementTemplate: {
              name: '',
              model: { class: 'GroupModel', config: {} },
              component: {
                class: 'GroupComponent',
                config: {
                  componentDefinitions: [
                    {
                      name: 'affiliations',
                      model: { class: 'RepeatableModel', config: { value: [] } },
                      component: {
                        class: 'RepeatableComponent',
                        config: {
                          allowZeroRows,
                          elementTemplate: {
                            name: '',
                            model: { class: 'SimpleInputModel', config: {} },
                            component: { class: 'SimpleInputComponent' },
                          },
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
}

describe('RepeatableComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        SimpleInputComponent: SimpleInputComponent,
        ValidationSummaryFieldComponent: ValidationSummaryFieldComponent,
        ContentComponent: ContentComponent,
        RepeatableComponent: RepeatableComponent,
        RepeatableElementLayoutComponent: RepeatableElementLayoutComponent,
        GroupFieldComponent: GroupFieldComponent,
      },
    });
  });
  it('should create component', () => {
    let fixture = TestBed.createComponent(RepeatableComponent);
    let component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  for (const editMode of [false, true]) {
    it(`renders a Required repeatable answer in ${editMode ? 'Edit' : 'View'} mode`, async () => {
      const { fixture } = await createFormAndWaitForReady(
        {
          name: 'repeatable-required',
          componentDefinitions: [
            {
              name: 'answers',
              model: { class: 'RepeatableModel', config: { value: [''] } },
              component: {
                class: 'RepeatableComponent',
                config: {
                  elementTemplate: {
                    name: '',
                    constraints: { allowModes: ['edit', 'view'] },
                    layout: { class: 'RepeatableElementLayout', config: { label: 'Repeatable answer' } },
                    component: { class: 'SimpleInputComponent' },
                    model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
                  },
                },
              },
            },
          ],
        },
        {
          oid: 'repeatable-fixture',
          recordType: 'rdmp',
          editMode,
          formName: 'repeatable-required',
          downloadAndCreateOnInit: false,
        }
      );
      const root = fixture.nativeElement as HTMLElement;
      const input = root.querySelector('input[type=text]') as HTMLInputElement;
      expect(input.readOnly).toBe(!editMode);
      expect(input.getAttribute('aria-label')).toBe('Repeatable answer');
      expect(input.hasAttribute('aria-labelledby')).toBeFalse();
      expect(input.hasAttribute('aria-required')).toBe(editMode);
      expect(input.hasAttribute('aria-invalid')).toBe(editMode);
      expect(input.hasAttribute('aria-describedby')).toBe(editMode);
      if (editMode) {
        input.dispatchEvent(new FocusEvent('blur'));
        await fixture.whenStable();
      }
      expect(!!root.querySelector('redbox-field-error-summary [data-validation-error-message]')).toBe(editMode);
    });
  }

  it('locks repeatable rows and nested answers while preserving the save payload', async () => {
    const config: FormConfigFrame = {
      name: 'readonly-repeatable',
      componentDefinitions: [
        {
          name: 'sources',
          model: { class: 'RepeatableModel', config: { value: [{ title: 'Alpha' }, { title: 'Beta' }] } },
          expressions: [
            {
              name: 'converted-lock',
              config: {
                target: 'field.readonly',
                initialReadonly: true,
                template: 'true',
                condition: '/toggle::field.value.changed',
                runOnFormReady: false,
              },
            },
          ],
          component: {
            class: 'RepeatableComponent',
            config: {
              canSort: true,
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                model: { class: 'GroupModel' },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'title',
                        model: { class: 'SimpleInputModel' },
                        component: { class: 'SimpleInputComponent' },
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
    const { fixture, formComponent } = await createFormAndWaitForReady(config);
    const root = fixture.nativeElement as HTMLElement;
    const entries = formComponent.formDefMap!.completeGroupMap!;
    const repeatable = entries['sources'].component!;
    const payload = () => TestBed.inject(FormService).recordFormPayload(formComponent.form, entries);
    const inputs = () => Array.from(root.querySelectorAll<HTMLInputElement>('redbox-form-repeatable input[type=text]'));
    const buttons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('redbox-form-repeatable button'));
    expect(inputs().map(input => input.value)).toEqual(['Alpha', 'Beta']);
    expect(inputs().every(input => input.readOnly && !input.disabled)).toBeTrue();
    expect(buttons().length).toBeGreaterThan(2);
    expect(buttons().every(button => button.disabled)).toBeTrue();
    expect(payload()).toEqual({ sources: [{ title: 'Alpha' }, { title: 'Beta' }] });

    repeatable.setProperty('readonly', true);
    repeatable.setRuntimeReadonly(false);
    fixture.detectChanges();
    expect(inputs().every(input => input.readOnly)).toBeTrue();
    repeatable.setProperty('readonly', false);
    fixture.detectChanges();
    expect(inputs().every(input => !input.readOnly)).toBeTrue();
    expect(root.querySelector<HTMLButtonElement>('.rb-form-repeatable__add')!.disabled).toBeFalse();
    expect(payload()).toEqual({ sources: [{ title: 'Alpha' }, { title: 'Beta' }] });
  });

  it('updates descendant paths and emitted field identity after removing a preceding group row', async () => {
    const config: FormConfigFrame = {
      name: 'reindexed-groups',
      componentDefinitions: [
        {
          name: 'rows',
          model: { class: 'RepeatableModel', config: { value: [{ source: 'Alpha' }, { source: 'Beta' }] } },
          component: {
            class: 'RepeatableComponent',
            config: {
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                model: { class: 'GroupModel' },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'source',
                        model: { class: 'SimpleInputModel' },
                        component: { class: 'SimpleInputComponent' },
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
    const { fixture, formComponent } = await createFormAndWaitForReady(config);
    const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
    const survivor = repeatable.formFieldCompMapEntries[1].component?.formFieldCompMapEntries[0];
    const originalControl = survivor?.model?.formControl;
    fixture.nativeElement.querySelector('.rb-form-repeatable-item__remove')?.click();
    await fixture.whenStable();
    expect(repeatable.formFieldCompMapEntries.length).toBe(1);
    expect(survivor?.lineagePaths?.angularComponentsJsonPointer).toBe('/rows/0/source');
    expect(survivor?.lineagePaths?.dataModel).toEqual(['rows', '0', 'source']);
    const publish = spyOn(TestBed.inject(FormComponentEventBus), 'publish').and.callThrough();
    originalControl?.setValue('Beta edited');
    await fixture.whenStable();
    expect(formComponent.form?.getRawValue()).toEqual({ rows: [{ source: 'Beta edited' }] });
    expect(publish).toHaveBeenCalledWith(
      jasmine.objectContaining({ type: 'field.value.changed', fieldId: '/rows/0/source' })
    );
  });

  it('focuses the surviving invalid email from the summary after an earlier row is removed', async () => {
    const config: FormConfigFrame = {
      name: 'repeatable-summary-reindex',
      componentDefinitions: [
        {
          name: 'rows',
          model: {
            class: 'RepeatableModel',
            config: { value: [{ email: 'alpha@example.test' }, { email: 'invalid' }] },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                layout: { class: 'RepeatableElementLayout' },
                model: { class: 'GroupModel' },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'email',
                        layout: { class: 'DefaultLayout', config: { label: 'Contact email' } },
                        model: { class: 'SimpleInputModel', config: { validators: [{ class: 'email' }] } },
                        component: { class: 'SimpleInputComponent' },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        { name: 'errors', component: { class: 'ValidationSummaryComponent' } },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(config, { editMode: true });
    await formComponent.saveForm({ force: true });
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const focusSummary = async () => {
      const link = root.querySelector<HTMLAnchorElement>('a[data-validation-summary-id]')!;
      expect(link).not.toBeNull();
      link.focus();
      link.click();
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    };
    await focusSummary();
    expect(document.activeElement).toBe(root.querySelectorAll('input')[1]);
    root.querySelector<HTMLButtonElement>('.rb-form-repeatable-item__remove')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await focusSummary();
    expect(root.querySelectorAll('a[data-validation-summary-id]').length).toBe(1);
    expect(document.activeElement).toBe(root.querySelector('input'));
    const email = root.querySelector<HTMLInputElement>('input')!;
    email.value = 'survivor@example.test';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(formComponent.form?.getRawValue()).toEqual({ rows: [{ email: 'survivor@example.test' }] });
    expect(formComponent.form?.valid).toBeTrue();
  });
  it('finishes superseded row construction before applying the next replacement', fakeAsync(() => {
    let result!: Awaited<ReturnType<typeof createFormAndWaitForReady>>;
    void createFormAndWaitForReady({
      name: 'superseded-rows',
      componentDefinitions: [
        {
          name: 'titles',
          component: {
            class: 'RepeatableComponent',
            config: {
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                component: { class: 'SimpleInputComponent' },
                model: { class: 'SimpleInputModel' },
              },
            },
          },
          model: { class: 'RepeatableModel', config: { value: [] } },
        },
      ],
    }).then(value => {
      result = value;
    });
    flushMicrotasks();
    tick();
    const repeatable = result.formComponent.componentDefArr[0].component as RepeatableComponent;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let delayNext = true;
    // Capture the original before installing the spy. The fake supplies the actual component as the receiver.
    // oxlint-disable-next-line typescript/unbound-method
    const original = FormBaseWrapperComponent.prototype.initWrapperComponent;
    spyOn(FormBaseWrapperComponent.prototype, 'initWrapperComponent').and.callFake(async function (
      this: FormBaseWrapperComponent<unknown>,
      ...args
    ) {
      const component = await original.apply(this, args);
      if (delayNext) {
        delayNext = false;
        await gate;
      }
      return component;
    });
    let current = true;
    void repeatable.replaceAllElements(['Previous'], { isCurrent: () => current });
    flushMicrotasks();
    current = false;
    let completed = false;
    void repeatable.replaceAllElements(['Current']).then(() => {
      completed = true;
    });
    flushMicrotasks();
    expect(completed).toBeFalse();
    release();
    flushMicrotasks();
    tick();
    expect(completed).toBeTrue();
    expect(repeatable.model?.formControl?.getRawValue()).toEqual(['Current']);
    expect(repeatable.formFieldCompMapEntries.length).toBe(1);
    expect(result.fixture.nativeElement.querySelectorAll('redbox-form-repeatable input').length).toBe(1);
    result.fixture.destroy();
  }));

  it('should upsert array sync source values item by item', () => {
    const fixture = TestBed.createComponent(RepeatableComponent);
    const component = fixture.componentInstance as any;
    const syncSource = {
      fieldName: 'contributors',
      syncKey: 'email',
      blankCheckFields: ['name', 'email', 'username'],
      defaultTemplate: { username: null, role: 'View&Edit' },
    };

    const result = component.upsertSyncedSource(
      [{ name: 'Existing user', email: 'existing@example.com', role: 'View' }],
      [
        { name: 'Updated existing user', email: 'existing@example.com', username: 'existing-user' },
        { name: 'Alice Smith', email: 'alice@example.com' },
        { name: 'Bob Jones', email: 'bob@example.com' },
      ],
      syncSource
    );

    expect(result).toEqual([
      {
        name: 'Updated existing user',
        email: 'existing@example.com',
        username: 'existing-user',
        role: 'View',
      },
      { name: 'Alice Smith', email: 'alice@example.com', username: null, role: 'View&Edit' },
      { name: 'Bob Jones', email: 'bob@example.com', username: null, role: 'View&Edit' },
    ]);
  });

  it('should recognize nested repeatable source event paths', () => {
    const fixture = TestBed.createComponent(RepeatableComponent);
    const component = fixture.componentInstance as any;

    expect(
      component.isSyncSourceTriggerEvent({ fieldId: '/mainTab/project/contributors/0', type: 'field.value.changed' }, [
        { fieldName: 'contributors' },
      ])
    ).toBeTrue();
  });

  it('gives each row its own compiled rules and preserves the template mode', () => {
    const fixture = TestBed.createComponent(RepeatableComponent);
    const component = fixture.componentInstance as any;
    spyOnProperty(component, 'getFormComponent', 'get').and.returnValue({
      enabledValidationGroups: [],
      validationGroups: [],
    });
    const expressions = [{ name: 'show-field', config: { target: 'field.visible', template: 'false' } }];
    const template = { compConfigJson: { name: '', expressions }, expressions, viewMode: true };
    const first = component.createFieldNewMapEntry(template, undefined).defEntry;
    const second = component.createFieldNewMapEntry(template, undefined).defEntry;
    expect(first.expressions).toEqual(expressions);
    expect(first.expressions).toBe(first.compConfigJson.expressions);
    expect(first.expressions).not.toBe(second.expressions);
    expect(first.viewMode).toBeTrue();
  });

  for (const [description, value] of [
    ['object', { title: 'First' }],
    ['array', [{ title: 'First' }]],
  ] as const) {
    it(`should preserve ${description} values as content when creating repeatable entries`, () => {
      const fixture = TestBed.createComponent(RepeatableComponent);
      const component = fixture.componentInstance;
      spyOnProperty(component as any, 'getFormComponent', 'get').and.returnValue({
        enabledValidationGroups: [],
        validationGroups: [],
      });
      const templateEntry = {
        compConfigJson: {
          name: 'repeatable_content',
          component: {
            class: 'ContentComponent',
            config: {
              template: '{{content.title}}',
            },
          },
        },
      };

      const entry = (component as any).createFieldNewMapEntry(templateEntry, value);

      expect(entry.defEntry.compConfigJson.component.config.content).toBe(value);
    });
  }

  it('should render the repeatable and array components', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'repeatable_1',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['hello world from repeatable!'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'hello world from elementTemplate!',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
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
    };

    // act
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);

    // assert
    const compiled = fixture.nativeElement as HTMLElement;
    let inputElements = compiled.querySelectorAll('input[type="text"]');
    expect(inputElements).toHaveSize(1);

    // add another element
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    await repeatable?.appendNewElement();

    // Wait until the change detection has completed.
    await fixture.whenStable();

    // check that another element was added
    inputElements = compiled.querySelectorAll('input[type="text"]');
    expect(inputElements).toHaveSize(2);

    // Ensure lineage paths are as expected.
    expect(repeatable.formFieldCompMapEntries.length).toBe(2);
    expect(repeatable.formFieldCompMapEntries[0].lineagePaths).toEqual({
      angularComponents: ['repeatable_1', '0'],
      angularComponentsJsonPointer: '/repeatable_1/0',
      layout: ['repeatable_1-layout', '0'],
      layoutJsonPointer: '/repeatable_1-layout/0',
      dataModel: ['repeatable_1', '0'],
      formConfig: ['componentDefinitions', 0, 'component', 'config', 'elementTemplate'],
    });
  });

  it('should emit FORM_DEFINITION_CHANGED event when an element is appended', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'repeatable_1',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['initial value'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'element value',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
          layout: {
            class: 'DefaultLayout',
            config: {
              label: 'Repeatable TextField',
            },
          },
        },
      ],
    };

    // act - create the form
    const { fixture } = await createFormAndWaitForReady(formConfig);

    // Get the event bus and subscribe to FORM_DEFINITION_CHANGED events
    const eventBus = TestBed.inject(FormComponentEventBus) as FormComponentEventBus;
    const emittedEvents: any[] = [];
    const subscription = eventBus
      .select$(FormComponentEventType.FORM_DEFINITION_CHANGED)
      .subscribe((event: unknown) => {
        emittedEvents.push(event);
      });

    // Get the repeatable component
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;

    // append a new element
    await repeatable?.appendNewElement();
    await fixture.whenStable();

    // assert that the FORM_DEFINITION_CHANGED event was emitted
    expect(emittedEvents.length).toBeGreaterThan(0);
    expect(emittedEvents[0].type).toBe(FormComponentEventType.FORM_DEFINITION_CHANGED);
    expect(emittedEvents[0].sourceId).toBe('repeatable_1');

    // cleanup
    subscription.unsubscribe();
  });

  it('should mark the main form dirty when a repeatable item is removed', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_delete_dirty',
      componentDefinitions: [
        {
          name: 'repeatable_delete_dirty',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one', 'two'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    const repeatableEntries = (repeatable as any).compDefMapEntries as any[];
    const eventBus = TestBed.inject(FormComponentEventBus) as FormComponentEventBus;
    const emittedEvents: any[] = [];
    const subscription = eventBus
      .select$(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST)
      .subscribe((event: unknown) => {
        emittedEvents.push(event);
      });

    expect(formComponent.form?.dirty).toBeFalse();
    (repeatable as any).removeElementFn(repeatableEntries[0])();
    await fixture.whenStable();

    expect(emittedEvents.length).toBe(1);
    expect(emittedEvents[0].type).toBe(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST);
    expect(emittedEvents[0].fieldId).toBe('repeatable_delete_dirty');
    expect(emittedEvents[0].reason).toBe('repeatable.element.removed');
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.form?.pristine).toBeFalse();
    subscription.unsubscribe();
  });

  for (const scenario of [
    {
      name: 'updates retained rows',
      initial: ['one'],
      value: ['replacement'],
      expected: ['replacement'],
      allowZeroRows: false,
      dirty: false,
    },
    {
      name: 'replaces existing rows',
      value: ['replacement'],
      expected: ['replacement'],
      allowZeroRows: false,
      dirty: false,
    },
    { name: 'clears all rows', value: [], expected: [], allowZeroRows: true, dirty: false },
    { name: 'retains a default row when cleared', value: [], expected: [''], allowZeroRows: false, dirty: false },
    {
      name: 'preserves existing user edits',
      value: ['replacement'],
      expected: ['replacement'],
      allowZeroRows: false,
      dirty: true,
    },
    {
      name: 'does not notify when clearing an existing default row',
      initial: [''],
      value: [],
      expected: [''],
      allowZeroRows: false,
      dirty: false,
      unchanged: true,
    },
    {
      name: 'notifies when clearing a blank row with zero rows allowed',
      initial: [''],
      value: [],
      expected: [],
      allowZeroRows: true,
      dirty: false,
    },
  ]) {
    it(`expression prefill ${scenario.name} without changing dirty state`, async () => {
      const formConfig: FormConfigFrame = {
        name: 'testing_repeatable_expression_prefill',
        componentDefinitions: [
          {
            name: 'repeatable_prefill',
            model: { class: 'RepeatableModel', config: { value: scenario.initial ?? ['one', 'two'] } },
            component: {
              class: 'RepeatableComponent',
              config: {
                allowZeroRows: scenario.allowZeroRows,
                elementTemplate: {
                  name: '',
                  model: { class: 'SimpleInputModel', config: { value: '' } },
                  component: { class: 'SimpleInputComponent' },
                },
              },
            },
          },
        ],
      };
      const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
      const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
      const originalRows = [...repeatable.model!.formControl!.controls];
      const rowStatuses: string[] = [];
      if (scenario.name === 'updates retained rows') {
        originalRows[0].setAsyncValidators(() => Promise.resolve(null));
        originalRows[0].statusChanges.subscribe(status => rowStatuses.push(status));
      }
      const eventBus = TestBed.inject(FormComponentEventBus);
      const dirtyRequests = jasmine.createSpy('dirty request');
      const values: unknown[] = [];
      const dirtySub = eventBus.select$(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST).subscribe(dirtyRequests);
      const valueSub = eventBus.select$(FormComponentEventType.FIELD_VALUE_CHANGED).subscribe(event => {
        if (event.sourceId === '*' && event.fieldId === '/repeatable_prefill') values.push(event.value);
      });
      const validatedValues: unknown[] = [];
      repeatable.model?.formControl?.addValidators(control => {
        validatedValues.push(structuredClone(control.value));
        return null;
      });
      if (scenario.dirty) formComponent.form?.markAsDirty();
      expect(formComponent.form?.dirty).toBe(scenario.dirty);

      await applyExpressionTarget(
        'model.value',
        scenario.value,
        { model: repeatable.model, component: repeatable },
        {
          eventBus,
          logger: TestBed.inject(LoggerService),
        }
      );
      await fixture.whenStable();

      expect(repeatable.model?.getValue()).toEqual(scenario.expected);
      if (scenario.name === 'updates retained rows') {
        expect(repeatable.model?.formControl?.at(0)).toBe(originalRows[0]);
        expect(rowStatuses).toContain('VALID');
      }
      expect(values).toEqual(scenario.unchanged ? [] : [scenario.expected]);
      // Structural replacement validates once at its final row change. Retained
      // controls also refresh ancestors when their own value notifications fire.
      if (scenario.name !== 'updates retained rows') {
        expect(
          validatedValues.filter(value => JSON.stringify(value) === JSON.stringify(scenario.expected)).length
        ).toBe(1);
      }
      expect(dirtyRequests).not.toHaveBeenCalled();
      expect(formComponent.form?.dirty).toBe(scenario.dirty);
      dirtySub.unsubscribe();
      valueSub.unsubscribe();
    });
  }

  it("expression prefill publishes the final row's nested fields to the query source", async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_expression_prefill_nested',
      componentDefinitions: [
        {
          name: 'rows',
          model: { class: 'RepeatableModel', config: { value: [] } },
          component: {
            class: 'RepeatableComponent',
            config: {
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                model: { class: 'GroupModel', config: {} },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'title',
                        model: { class: 'SimpleInputModel', config: {} },
                        component: { class: 'SimpleInputComponent' },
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
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;

    await applyExpressionTarget(
      'model.value',
      [{ title: 'first' }, { title: 'second' }],
      {
        model: repeatable.model,
        component: repeatable,
      },
      {
        eventBus: TestBed.inject(FormComponentEventBus),
        logger: TestBed.inject(LoggerService),
      }
    );
    await fixture.whenStable();

    expect(resolveFieldByPointer('/rows/0/title', { formComponent })?.control.value).toBe('first');
    expect(resolveFieldByPointer('/rows/1/title', { formComponent })?.control.value).toBe('second');
  });

  it('suppresses unchanged disabled-row events while attributing the replacement to the write', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_disabled_prefill_attribution',
      componentDefinitions: [
        {
          name: 'rows',
          model: { class: 'RepeatableModel', config: { value: [{ title: 'old' }, { title: 'removed' }] } },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: { class: 'GroupModel', config: { value: {} } },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'title',
                        model: { class: 'SimpleInputModel', config: { value: '' } },
                        component: { class: 'SimpleInputComponent' },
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
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
    const eventBus = TestBed.inject(FormComponentEventBus);
    const ctx = { eventBus, logger: TestBed.inject(LoggerService) };
    await applyExpressionTarget('model.disabled', true, { model: repeatable.model, component: repeatable }, ctx);
    expect(repeatable.model?.formControl?.disabled).toBeTrue();
    const valueEvents: FieldValueChangedEvent[] = [];
    const sub = eventBus.select$(FormComponentEventType.FIELD_VALUE_CHANGED).subscribe(event => {
      if (event.sourceId === '*') valueEvents.push(event);
    });

    await applyExpressionTarget(
      'model.value',
      [{ title: 'new' }],
      { model: repeatable.model, component: repeatable },
      {
        ...ctx,
        cause: { expressionChain: ['prefill'] },
      }
    );
    await fixture.whenStable();
    sub.unsubscribe();

    expect(repeatable.model?.getValue()).toEqual([{ title: 'new' }]);
    // Disabling the new row does not change its value; the array replacement still notifies.
    expect(repeatable.model?.formControl?.at(0).disabled).toBeTrue();
    expect(valueEvents.filter(event => event.fieldId === '/rows/0')).toEqual([]);
    expect(valueEvents.filter(event => event.fieldId === '/rows')).toEqual([
      jasmine.objectContaining({
        value: [{ title: 'new' }],
        previousValue: [{ title: 'old' }, { title: 'removed' }],
        expressionChain: ['prefill'],
      }),
    ]);
  });

  it('should replace repeatable elements silently when emitEvent is false', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_silent_replace',
      componentDefinitions: [
        {
          name: 'repeatable_silent_replace',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one', 'two'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: '',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    const eventBus = TestBed.inject(FormComponentEventBus) as FormComponentEventBus;
    const definitionEvents: any[] = [];
    const dirtyEvents: any[] = [];
    const definitionSub = eventBus
      .select$(FormComponentEventType.FORM_DEFINITION_CHANGED)
      .subscribe((event: unknown) => {
        definitionEvents.push(event);
      });
    const dirtySub = eventBus.select$(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST).subscribe((event: unknown) => {
      dirtyEvents.push(event);
    });

    expect(formComponent.form?.dirty).toBeFalse();

    await repeatable.model?.formControl?.setCustomValue(['replacement'], { emitEvent: false });
    await fixture.whenStable();

    expect(repeatable.formFieldCompMapEntries.length).toBe(1);
    expect(repeatable.model?.getValue()).toEqual(['replacement']);
    expect(definitionEvents).toEqual([]);
    expect(dirtyEvents).toEqual([]);
    expect(formComponent.form?.dirty).toBeFalse();

    definitionSub.unsubscribe();
    dirtySub.unsubscribe();
  });

  it('does not publish detached group values while adopting server-normalized repeatable rows', async () => {
    const first = { family_name: 'Researcher', given_name: 'Alex', text_full_name: 'Alex Researcher' };
    const appended = { family_name: 'Vale', given_name: 'Nora', text_full_name: null };
    const citation = 'Researcher, Alex; Vale, Nora';
    const formConfig: FormConfigFrame = {
      name: 'grouped_repeatable_server_sync',
      componentDefinitions: [
        {
          name: 'creators',
          model: { class: 'RepeatableModel', config: { value: [first] } },
          component: {
            class: 'RepeatableComponent',
            config: {
              canSort: true,
              elementTemplate: {
                name: '',
                model: { class: 'GroupModel', config: {} },
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: ['family_name', 'given_name', 'text_full_name'].map(name => ({
                      name,
                      model: { class: 'SimpleInputModel', config: {} },
                      component: { class: 'SimpleInputComponent' },
                    })),
                  },
                },
              },
            },
          },
        },
        {
          name: 'citation_generated',
          model: { class: 'SimpleInputModel', config: { value: citation } },
          component: { class: 'SimpleInputComponent' },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
    await repeatable.appendNewElement(appended);
    await fixture.whenStable();
    const form = formComponent.form!;
    form.markAsPristine();
    const sent = structuredClone(form.getRawValue());
    const server = { ...sent, creators: [first, { ...appended, text_full_name: 'Nora Vale' }] };
    const valueEvents: any[] = [];
    const subscription = TestBed.inject(FormComponentEventBus)
      .select$(FormComponentEventType.FIELD_VALUE_CHANGED)
      .subscribe(event => {
        if (event.sourceId === '*' && event.fieldId?.startsWith('/creators')) {
          valueEvents.push(event);
          // A derived field must never see the partly rebuilt array. This is
          // the same input read used by scoped citation behaviours.
          form.get('citation_generated')!.setValue(
            form
              .getRawValue()
              .creators.map((creator: any) => `${creator.family_name}, ${creator.given_name}`)
              .join('; '),
            { emitEvent: false }
          );
          form.get('citation_generated')!.markAsDirty();
        }
      });
    try {
      const result = await TestBed.inject(FormServerSyncService).applyServerMetadata(
        sent,
        server,
        formComponent.formDefMap!,
        form,
        'preserveLocalEdits'
      );
      await fixture.whenStable();
      expect(result.patched).toContain('creators');
      expect(repeatable.model?.getValue()).toEqual(server.creators);
      expect(valueEvents).toEqual([]);
      expect(form.get('citation_generated')!.value).toBe(citation);
      expect(form.pristine).toBeTrue();
      const inputs = fixture.nativeElement.querySelectorAll('redbox-groupfield input');
      expect(Array.from(inputs as NodeListOf<HTMLInputElement>).map(input => input.value)).toEqual([
        'Researcher',
        'Alex',
        'Alex Researcher',
        'Vale',
        'Nora',
        'Nora Vale',
      ]);

      // Hydration must also establish the child's change-event baseline.
      // Clearing back to the template default is a real change after sync.
      form.get('creators.1.text_full_name')!.setValue(null);
      await fixture.whenStable();
      const cleared = valueEvents.filter(event => event.fieldId === '/creators/1/text_full_name');
      expect(cleared.length).toBe(1);
      expect(cleared[0]?.previousValue).toBe('Nora Vale');
      expect(cleared[0]?.value).toBeNull();
      form.get('creators.1.text_full_name')!.setValue('Nora Vale');
      await fixture.whenStable();
      expect(
        valueEvents.filter(event => event.fieldId === '/creators/1/text_full_name').at(-1)?.previousValue
      ).toBeNull();
      valueEvents.length = 0;

      // Ordinary author operations must still publish complete row values.
      const third = { family_name: 'Quill', given_name: 'Emil', text_full_name: null };
      await repeatable.appendNewElement(third);
      await fixture.whenStable();
      expect(valueEvents.some(event => event.fieldId === '/creators' && event.value.length === 3)).toBeTrue();
      expect(valueEvents.filter(event => event.fieldId !== '/creators')).toEqual([]);
      expect(repeatable.model?.getValue()).toEqual([...server.creators, third]);
    } finally {
      subscription.unsubscribe();
    }
  });

  it('initializes nested repeatables without publishing values from detached outer rows', async () => {
    const formConfig = nestedCreatorsConfig();
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
    const observed: any[] = [];
    const sub = TestBed.inject(FormComponentEventBus)
      .select$(FormComponentEventType.FIELD_VALUE_CHANGED)
      .subscribe(event => {
        if (event.sourceId === '*' && event.fieldId?.startsWith('/creators')) {
          observed.push({ event, creators: structuredClone(formComponent.form!.getRawValue().creators) });
        }
      });
    try {
      const row = { affiliations: ['University A', 'University B'] };
      await repeatable.appendNewElement(row);
      await fixture.whenStable();
      expect(repeatable.model?.getValue()).toEqual([row]);
      expect(observed.length).toBeGreaterThan(0);
      expect(observed.every(item => item.creators.length === 1)).toBeTrue();
      expect(observed.map(item => item.event.fieldId)).toEqual(['/creators']);
      formComponent.form!.get('creators.0.affiliations.0')!.setValue(null);
      await fixture.whenStable();
      const childEvent = observed.find(item => item.event.fieldId === '/creators/0/affiliations/0')?.event;
      expect(childEvent?.previousValue).toBe('University A');
      expect(childEvent?.value).toBeNull();
    } finally {
      sub.unsubscribe();
    }
  });

  for (const savedValue of [null, 'legacy', { name: 'invalid' }, 42]) {
    it(`normalizes a non-array nested repeatable ${JSON.stringify(savedValue)} to ready empty rows`, async () => {
      const { fixture, formComponent } = await createFormAndWaitForReady(nestedCreatorsConfig());
      const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
      await repeatable.appendNewElement({ affiliations: savedValue });
      await fixture.whenStable();
      const nested = repeatable.formFieldBaseComponents[0].formFieldBaseComponents[0] as RepeatableComponent;
      expect(nested.isStatusReady()).toBeTrue();
      expect(nested.formFieldCompMapEntries.length).toBe(0);
      expect(repeatable.model?.getValue()).toEqual([{ affiliations: [] }]);
      await nested.appendNewElement('University A');
      await fixture.whenStable();
      expect(repeatable.model?.getValue()).toEqual([{ affiliations: ['University A'] }]);
    });
  }

  it('creates a default nested row without modifying its incoming empty array', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(nestedCreatorsConfig(false));
    const repeatable = formComponent.componentDefArr[0].component as RepeatableComponent;
    const row = { affiliations: [] };
    await repeatable.appendNewElement(row);
    await fixture.whenStable();
    const nested = repeatable.formFieldBaseComponents[0].formFieldBaseComponents[0] as RepeatableComponent;
    expect(nested.isStatusReady()).toBeTrue();
    expect(nested.formFieldCompMapEntries.length).toBe(1);
    expect(nested.model?.getValue()).toEqual([null]);
    expect(row.affiliations).toEqual([]);
  });

  it('should throw a descriptive error when setCustomValue is used without a custom setter and the value length does not match', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_set_custom_value_fallback',
      componentDefinitions: [
        {
          name: 'repeatable_set_custom_value_fallback',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: '',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    const control = repeatable.model?.formControl as any;

    control.customValueSetter = undefined;

    await expectAsync(control.setCustomValue(['one', 'two'])).toBeRejectedWithError(
      'RepeatableFormArray.setCustomValue requires 1 values to match the current control count when no customValueSetter is registered, but received 2.'
    );
  });

  it('should render repeatable wrapper classes', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_css',
      componentDefinitions: [
        {
          name: 'repeatable_css',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one', 'two'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };
    const { fixture } = await createFormAndWaitForReady(formConfig);
    expect(fixture.nativeElement.querySelector('.rb-form-repeatable')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.rb-form-repeatable-item')).toBeTruthy();
  });

  it('should mark inline field repeatable items with a generic modifier class', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_inline_fields_css',
      componentDefinitions: [
        {
          name: 'repeatable_inline_fields_css',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                  config: {
                    hostCssClasses: 'rb-form-inline-fields rb-form-grid-cols-3',
                  },
                },
              },
            },
          },
        },
      ],
    };
    const { fixture } = await createFormAndWaitForReady(formConfig);

    expect(fixture.nativeElement.querySelector('.rb-form-repeatable-item--inline-fields')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.rb-form-grid-cols-3')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.rb-form-repeatable-item--contributor')).toBeFalsy();
  });

  it('should treat legacy contributor inline classes as inline field repeatable items', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_legacy_contributor_inline_css',
      componentDefinitions: [
        {
          name: 'repeatable_legacy_contributor_inline_css',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                  config: {
                    hostCssClasses: 'rb-form-contributor-inline',
                  },
                },
              },
            },
          },
        },
      ],
    };
    const { fixture } = await createFormAndWaitForReady(formConfig);

    expect(fixture.nativeElement.querySelector('.rb-form-repeatable-item--inline-fields')).toBeTruthy();
  });

  it('should support zero-row repeatables with hidden add button', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_zero_rows',
      componentDefinitions: [
        {
          name: 'repeatable_zero_rows',
          model: {
            class: 'RepeatableModel',
            config: {
              value: [],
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
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: '',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelectorAll('input[type="text"]')).toHaveSize(0);
    expect(compiled.querySelector('.rb-form-repeatable__add')).toBeFalsy();
  });

  it('should keep migrated legacy vocab repeatables ready when initialising nested group rows', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_legacy_vocab',
      componentDefinitions: [
        {
          name: 'dc:subject_anzsrc:for-2008',
          model: {
            class: 'RepeatableModel',
            config: {
              value: [
                {
                  'rdf:resource': 'http://purl.org/asc/1297.0/2008/for/060701',
                  type: 'for',
                  name: '060701 - Phycology (incl. Marine Grasses)',
                  label: 'Phycology (incl. Marine Grasses)',
                  notation: '060701',
                  geneaology: ['06', '0607'],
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
                            visible: false,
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

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;

    expect(repeatable.status()).toBe('READY');
    expect(repeatable.viewInitialised()).toBeTrue();
    expect(repeatable.model?.getValue()).toEqual([
      jasmine.objectContaining({
        name: '060701 - Phycology (incl. Marine Grasses)',
        notation: '060701',
        geneaology: ['06', '0607'],
      }),
    ]);
  });

  it('should render shared field error summary for repeatable element validation errors', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_validation',
      componentDefinitions: [
        {
          name: 'repeatable_validation',
          model: {
            class: 'RepeatableModel',
            config: {
              value: [''],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: '',
                    validators: [{ class: 'required' }],
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });
    expect(fixture.nativeElement.querySelector('.rb-form-field-error-summary')).toBeNull();
    formComponent.form!.markAllAsTouched();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('redbox-field-error-summary')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.rb-form-field-error-summary')).toBeTruthy();
  });

  it('hides remove button when only one repeatable item exists', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_single_item_remove',
      componentDefinitions: [
        {
          name: 'repeatable_single',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const removeButtons = fixture.nativeElement.querySelectorAll('.rb-form-repeatable-item__remove');
    expect(removeButtons.length).toBe(0);
  });

  it('shows remove buttons when repeatable item count is greater than one', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_multiple_item_remove',
      componentDefinitions: [
        {
          name: 'repeatable_multi',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    await repeatable.appendNewElement('two');
    await fixture.whenStable();

    const removeButtons = fixture.nativeElement.querySelectorAll('.rb-form-repeatable-item__remove');
    expect(removeButtons.length).toBe(2);
  });

  it('hides remove buttons again after removing back to one item', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_remove_back_to_one',
      componentDefinitions: [
        {
          name: 'repeatable_back_to_one',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    await repeatable.appendNewElement('two');
    await fixture.whenStable();

    const removeButton = fixture.nativeElement.querySelector('.rb-form-repeatable-item__remove') as HTMLButtonElement;
    removeButton.click();
    await fixture.whenStable();

    const removeButtons = fixture.nativeElement.querySelectorAll('.rb-form-repeatable-item__remove');
    expect(removeButtons.length).toBe(0);
  });

  it('shows remove button on single row when allowZeroRows is true', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_allow_zero_single_remove',
      componentDefinitions: [
        {
          name: 'repeatable_allow_zero',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
            },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const removeButtons = fixture.nativeElement.querySelectorAll('.rb-form-repeatable-item__remove');
    expect(removeButtons.length).toBe(1);
  });

  it('hides repeatable rows dynamically when the final row is deleted', fakeAsync(() => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_dynamic_hide',
      componentDefinitions: [
        {
          name: 'repeatable_dynamic_hide',
          model: {
            class: 'RepeatableModel',
            config: {
              value: ['one'],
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
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    let fixture: any;
    createFormAndWaitForReady(formConfig).then(result => {
      fixture = result.fixture;
    });
    flushMicrotasks();
    tick();

    let rowsContainer = fixture.nativeElement.querySelector('.rb-form-repeatable__items') as HTMLElement;
    expect(rowsContainer).toBeTruthy();
    expect(rowsContainer.classList.contains('d-none')).toBeFalse();

    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    repeatable.appendNewElement('two').then(() => {
      tick();
      flushMicrotasks();
      fixture.detectChanges();
    });
    tick();
    flushMicrotasks();

    let repeatableEntries = (repeatable as any).compDefMapEntries as any[];
    while (repeatableEntries.length > 0) {
      (repeatable as any).removeElementFn(repeatableEntries[0])();
      tick();
      flushMicrotasks();
      fixture.detectChanges();
      tick();
      repeatableEntries = (repeatable as any).compDefMapEntries as any[];
    }

    rowsContainer = fixture.nativeElement.querySelector('.rb-form-repeatable__items') as HTMLElement;
    expect(rowsContainer.classList.contains('d-none')).toBeTrue();
    expect(fixture.nativeElement.querySelectorAll('.rb-form-repeatable-item').length).toBe(0);
  }));

  it('should emit exactly one value change event when moving an element', fakeAsync(() => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_move_emit',
      componentDefinitions: [
        {
          name: 'repeatable_move',
          model: {
            class: 'RepeatableModel',
            config: { value: ['one', 'two', 'three'] },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              canSort: true,
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {},
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
        },
      ],
    };

    let fixture: any;
    createFormAndWaitForReady(formConfig).then(result => {
      fixture = result.fixture;
    });
    flushMicrotasks();
    tick();

    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;
    const formArray = repeatable.model?.getFormControl() as any;
    let emitCount = 0;
    const sub = formArray.valueChanges.subscribe(() => emitCount++);

    repeatable.moveElementFn((repeatable as any).compDefMapEntries[0], 1)();
    tick();
    flushMicrotasks();

    expect(emitCount).toBe(1);
    expect(formArray.value).toEqual(['two', 'one', 'three']);

    sub.unsubscribe();
  }));

  it('should disable add and remove buttons and model when the repeatable is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_disabled_buttons_also_disabled',
      componentDefinitions: [
        {
          name: 'repeatable_disabled',
          model: {
            class: 'RepeatableModel',
            config: { value: ['one'] },
          },
          component: {
            class: 'RepeatableComponent',
            config: {
              addButtonShow: true,
              allowZeroRows: true,
              hideWhenZeroRows: false,
              // Both component and layout need to be disabled.
              disabled: true,
              elementTemplate: {
                name: '',
                model: {
                  class: 'SimpleInputModel',
                  config: {
                    value: 'one',
                  },
                },
                component: {
                  class: 'SimpleInputComponent',
                },
              },
            },
          },
          layout: {
            class: 'RepeatableElementLayout',
            config: {
              // Both component and layout need to be disabled.
              disabled: true,
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const repeatable = fixture.componentInstance.componentDefArr[0].component as RepeatableComponent;

    expect(formComponent?.form?.disabled).toBeTrue();

    const inputElements = compiled.querySelectorAll('input[type="text"]') as NodeListOf<HTMLInputElement>;
    const addButtons = compiled.querySelectorAll('.rb-form-repeatable__add') as NodeListOf<HTMLButtonElement>;
    const removeButtons = compiled.querySelectorAll(
      '.rb-form-repeatable-item__remove'
    ) as NodeListOf<HTMLButtonElement>;

    expect(Array.from(inputElements).map(i => i.disabled)).toEqual([true]);
    expect(Array.from(addButtons).map(i => i.disabled)).toEqual([true]);
    expect(Array.from(removeButtons).map(i => i.disabled)).toEqual([true]);

    // set repeatable to be enabled
    repeatable.setDisabled(false);
    await fixture.whenStable();

    expect(Array.from(inputElements).map(i => i.disabled)).toEqual([false]);
    expect(Array.from(addButtons).map(i => i.disabled)).toEqual([false]);
    expect(Array.from(removeButtons).map(i => i.disabled)).toEqual([false]);
  });

  it('disables row actions while the repeatable control is locked at runtime', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_repeatable_runtime_lock',
      componentDefinitions: [
        {
          name: 'repeatable_locked',
          model: { class: 'RepeatableModel', config: { value: ['one', 'two'] } },
          component: {
            class: 'RepeatableComponent',
            config: {
              addButtonShow: true,
              allowZeroRows: true,
              elementTemplate: {
                name: '',
                model: { class: 'SimpleInputModel', config: { value: '' } },
                component: { class: 'SimpleInputComponent' },
              },
            },
          },
          layout: { class: 'RepeatableElementLayout' },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const removeDisabled = () =>
      Array.from(compiled.querySelectorAll('.rb-form-repeatable-item__remove') as NodeListOf<HTMLButtonElement>).map(
        button => button.disabled
      );
    const control = formComponent!.form!.get('repeatable_locked')!;
    expect(removeDisabled()).toEqual([false, false]);

    // Field locks such as read-only saved values disable the control without changing the config.
    control.disable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(removeDisabled()).toEqual([true, true]);
    expect((compiled.querySelector('.rb-form-repeatable__add') as HTMLButtonElement).disabled).toBeTrue();

    control.enable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(removeDisabled()).toEqual([false, false]);
  });
});
