import { TestBed } from '@angular/core/testing';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { FormService } from '../form.service';
import { FormComponentEventBus } from '../form-state';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { SimpleInputComponent } from './simple-input.component';
import { SaveButtonComponent } from './save-button.component';
import { SuggestedValidationSummaryFieldComponent } from './suggested-validation-summary.component';
import { GroupFieldComponent } from './group.component';
import { TabComponent, TabComponentLayout, TabContentComponent } from './tab.component';
import { ValidationSummaryFieldComponent } from './validation-summary.component';
import { TranslationService } from '@researchdatabox/portal-ng-common';

describe('SuggestedValidationSummaryFieldComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        SimpleInputComponent: SimpleInputComponent,
        SaveButtonComponent: SaveButtonComponent,
        ValidationSummaryFieldComponent: ValidationSummaryFieldComponent,
        SuggestedValidationSummaryFieldComponent: SuggestedValidationSummaryFieldComponent,
        GroupFieldComponent: GroupFieldComponent,
        TabComponent: TabComponent,
        TabComponentLayout: TabComponentLayout,
        TabContentComponent: TabContentComponent,
      },
    });
  });

  it('should create component', () => {
    const fixture = TestBed.createComponent(SuggestedValidationSummaryFieldComponent);
    expect(fixture.componentInstance).toBeDefined();
  });

  it('renders HTML lineage and field labels as plain text without nested links', async () => {
    const translations = TestBed.inject(TranslationService) as any;
    translations.translationMap['@recommended-field-label'] =
      'See <a href="https://example.org" target="_blank">DFAT &amp; Australia&#39;s partners</a>';
    const { fixture } = await createFormAndWaitForReady(
      {
        name: 'suggested-html-labels',
        componentDefinitions: [
          {
            name: 'group',
            model: { class: 'GroupModel', config: { defaultValue: {} } },
            layout: { class: 'DefaultLayout', config: { label: '<b>Research</b>' } },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [recommendedFieldDefinition('', { include: ['recommended'], exclude: ['all'] })],
              },
            },
          },
          suggestedSummaryDefinition(),
        ],
      },
      { editMode: true }
    );
    const link = (fixture.nativeElement as HTMLElement).querySelector('.validation-summary-item a');
    expect(link?.textContent).toBe("Research - See DFAT & Australia's partners");
    expect(link?.querySelector('a')).toBeNull();
    expect(link?.textContent).not.toContain('<a href');
    expect(link?.getAttribute('data-suggested-validation-summary-message')).toBe('@recommended-field-label');
  });

  it('should render no panel when no suggestion failures exist and showWhenValid is false', async () => {
    const { fixture } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: 'complete',
        suggestedGroups: { include: ['recommended'], exclude: ['all'] },
      }),
      { editMode: true }
    );

    const nativeEl: HTMLElement = fixture.nativeElement;
    expect(nativeEl.querySelector('div.alert-warning')).toBeNull();
    expect(nativeEl.querySelector('div.alert-info')).toBeNull();
  });

  it('should render the localized completion message when no suggestion failures exist and showWhenValid is true', async () => {
    const { fixture } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: 'complete',
        suggestedGroups: { include: ['recommended'], exclude: ['all'] },
        suggestedSummaryConfig: { showWhenValid: true },
      }),
      { editMode: true }
    );

    const panel = fixture.nativeElement.querySelector('div.alert-info');

    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain('@dmpt-form-suggested-validation-summary-complete');
  });

  it('should render a warning panel for failing validators in the configured suggested group', async () => {
    const { fixture } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: '',
        suggestedGroups: { include: ['recommended'], exclude: ['all'] },
      }),
      { editMode: true }
    );

    const nativeEl: HTMLElement = fixture.nativeElement;
    const panel = nativeEl.querySelector('div.alert-warning');
    const link = panel?.querySelector('a[data-suggested-validation-summary-id="form-item-id-recommended-field"]');
    const errorItem = panel?.querySelector(
      'li[data-suggested-validation-error-class="required"][data-suggested-validation-error-message="@validator-error-required"]'
    );

    expect(panel).toBeTruthy();
    expect(link).toBeTruthy();
    expect(errorItem).toBeTruthy();
    expect(panel?.textContent).toContain('@dmpt-form-suggested-validation-summary-header');
    expect(panel?.querySelector('.suggested-validation-summary__footer')).toBeNull();
  });

  it('should not make the form invalid or mutate control errors when only suggested validators fail', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: '',
        suggestedGroups: { include: ['recommended'], exclude: ['all'] },
      }),
      { editMode: true }
    );

    const recommendedEntry = fixture.componentInstance.componentDefArr[0];
    const control = recommendedEntry.model?.formControl;

    expect(formComponent.form!.valid).toBeTrue();
    expect(control?.errors).toBeNull();
  });

  it('should not disable an operation save when only suggested validators fail', async () => {
    const config = baseSuggestedFormConfig({
      suggestedValue: '',
      suggestedGroups: { include: ['recommended'], exclude: ['all'] },
      includeSaveButton: true,
    });
    const saveConfig = config.componentDefinitions[2].component?.config as Record<string, unknown>;
    saveConfig['operation'] = 'submit';
    saveConfig['enabledValidationGroups'] = ['all', 'submit'];
    const { fixture, formComponent } = await createFormAndWaitForReady(config, { editMode: true });
    const eventBus = TestBed.inject(FormComponentEventBus);
    const events: any[] = [];
    const sub = eventBus.select$('form.save.requested').subscribe(event => events.push(event));
    spyOn(formComponent, 'saveForm').and.stub();

    try {
      const control = fixture.componentInstance.componentDefArr[0].model?.formControl;
      control?.setValue('still valid for hard validators');
      control?.setValue('');
      formComponent.form!.markAsDirty();
      fixture.detectChanges();
      await fixture.whenStable();

      const saveButton = fixture.nativeElement.querySelector('redbox-form-save-button button') as HTMLButtonElement;
      expect(formComponent.form!.valid).toBeTrue();
      expect(saveButton.disabled).toBeFalse();

      saveButton.click();
      await fixture.whenStable();
      expect(events[0].operation).toBe('submit');
      expect(events[0].enabledValidationGroups).toEqual(['all', 'submit']);
    } finally {
      sub.unsubscribe();
    }
  });

  it('should support includeTabLabel through inherited label rendering', async () => {
    const { fixture } = await createFormAndWaitForReady(
      {
        ...baseSuggestedFormConfig({
          suggestedValue: '',
          suggestedGroups: { include: ['recommended'], exclude: ['all'] },
        }),
        componentDefinitions: [
          {
            name: 'main_tab',
            layout: {
              class: 'TabLayout',
              config: {
                buttonSectionCssClass: 'nav',
                tabPaneCssClass: 'tab-pane',
                tabPaneActiveCssClass: 'active',
              },
            },
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  {
                    name: 'details_tab',
                    layout: { class: 'TabContentLayout', config: { label: '@details-tab-label' } },
                    component: {
                      class: 'TabContentComponent',
                      config: {
                        componentDefinitions: [
                          recommendedFieldDefinition('', { include: ['recommended'], exclude: ['all'] }),
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
          suggestedSummaryDefinition({ includeTabLabel: true }),
        ],
      },
      { editMode: true }
    );

    const link = fixture.nativeElement.querySelector(
      'a[data-suggested-validation-summary-id="form-item-id-recommended-field"]'
    );
    expect(link?.textContent).toContain('@details-tab-label');
  });

  it('should ignore validators from groups not listed in component config', async () => {
    const { fixture } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: '',
        suggestedGroups: { include: ['otherRecommendation'], exclude: ['all'] },
      }),
      { editMode: true }
    );

    expect(fixture.nativeElement.querySelector('div.alert-warning')).toBeNull();
    const summaryComponent = fixture.componentInstance.componentDefArr[1]
      .component as SuggestedValidationSummaryFieldComponent;
    expect(await summaryComponent.allValidationErrorsDisplay()).toEqual([]);
  });

  it('should ignore disabled controls when suggested validators fail', async () => {
    const config = baseSuggestedFormConfig({
      suggestedValue: '',
      suggestedGroups: { include: ['recommended'], exclude: ['all'] },
    });
    config.componentDefinitions[0].model!.config!.disabled = true;

    const { fixture } = await createFormAndWaitForReady(config, { editMode: true });

    const control = fixture.componentInstance.componentDefArr[0].model?.formControl;
    const summaryComponent = fixture.componentInstance.componentDefArr[1]
      .component as SuggestedValidationSummaryFieldComponent;

    expect(control?.disabled).toBeTrue();
    expect(await summaryComponent.allValidationErrorsDisplay()).toEqual([]);
    expect(fixture.nativeElement.querySelector('div.alert-warning')).toBeNull();
  });

  it('should reuse cached suggested validator instances and errors between unchanged reads', async () => {
    const { fixture } = await createFormAndWaitForReady(
      baseSuggestedFormConfig({
        suggestedValue: '',
        suggestedGroups: { include: ['recommended'], exclude: ['all'] },
      }),
      { editMode: true }
    );
    const formService = TestBed.inject(FormService);
    const validatorsSupport = (
      formService as unknown as {
        validatorsSupport: { createFormValidatorInstancesFromMapping: (...args: unknown[]) => unknown };
      }
    ).validatorsSupport;
    const createValidatorsSpy = spyOn(validatorsSupport, 'createFormValidatorInstancesFromMapping').and.callThrough();
    const summaryComponent = fixture.componentInstance.componentDefArr[1]
      .component as SuggestedValidationSummaryFieldComponent;
    const callsBeforeReads = createValidatorsSpy.calls.count();

    expect((await summaryComponent.allValidationErrorsDisplay()).length).toBe(1);
    expect((await summaryComponent.allValidationErrorsDisplay()).length).toBe(1);
    expect(createValidatorsSpy.calls.count()).toBe(callsBeforeReads);
  });

  it('should include form component errors', async () => {
    const formConfig = baseSuggestedFormConfig({
      suggestedValue: '',
      suggestedGroups: { include: ['recommended'], exclude: ['all'] },
    });
    formConfig.validators = [
      {
        class: 'different-values',
        config: { controlNames: ['recommended_field', 'recommended_field'] },
        groups: { include: ['recommended'], exclude: ['all'] },
      },
      {
        class: 'different-values',
        config: { controlNames: ['recommended_field', 'recommended_field'] },
        groups: { include: ['recommended'], exclude: ['all'] },
        targetField: { angularComponents: ['recommended_field'] },
      },
    ];

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true });

    // Trigger 'queueValidationErrorsRefresh' by making a change to the form.
    const control = fixture.componentInstance.componentDefArr[0].model?.formControl;
    control?.setValue('change value');
    control?.setValue('');
    formComponent.form!.markAsDirty();
    fixture.detectChanges();
    await fixture.whenStable();

    const summaryComponent = fixture.componentInstance.componentDefArr[1]
      .component as SuggestedValidationSummaryFieldComponent;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(await summaryComponent.allValidationErrorsDisplay()).toEqual([
      {
        id: null,
        message: '@validator-error-form-level',
        errors: [
          {
            class: 'different-values',
            message: '@validator-error-different-field-values',
            params: {
              controlNames: ['recommended_field', 'recommended_field'],
              controlCount: 2,
              valueCount: 1,
              values: [''],
            },
          },
        ],
        lineagePaths: {
          formConfig: [],
          dataModel: [],
          angularComponents: [],
          layout: [],
          angularComponentsJsonPointer: '',
          layoutJsonPointer: '',
        },
      },
      {
        id: 'form-item-id-recommended-field',
        message: '@recommended-field-label',
        errors: [
          { class: 'required', message: '@validator-error-required', params: { required: true, actual: '' } },
          {
            class: 'different-values',
            message: '@validator-error-different-field-values',
            params: {
              controlNames: ['recommended_field', 'recommended_field'],
              controlCount: 2,
              valueCount: 1,
              values: [''],
            },
            targetField: { angularComponents: ['recommended_field'] },
          },
        ],
        lineagePaths: {
          formConfig: ['componentDefinitions', 0],
          dataModel: ['recommended_field'],
          angularComponents: ['recommended_field'],
          layout: ['recommended_field-layout'],
          angularComponentsJsonPointer: '/recommended_field',
          layoutJsonPointer: '/recommended_field-layout',
        },
      },
    ]);
    expect(fixture.nativeElement.querySelector('div.alert-warning')).toBeTruthy();
  });
});

function baseSuggestedFormConfig(options: {
  suggestedValue: string;
  suggestedGroups: { include?: string[]; exclude?: string[] };
  includeSaveButton?: boolean;
  suggestedSummaryConfig?: Record<string, unknown>;
}): FormConfigFrame {
  const componentDefinitions: FormConfigFrame['componentDefinitions'] = [
    recommendedFieldDefinition(options.suggestedValue, options.suggestedGroups),
    suggestedSummaryDefinition(options.suggestedSummaryConfig),
  ];

  if (options.includeSaveButton) {
    componentDefinitions.push({
      name: 'save_button',
      component: {
        class: 'SaveButtonComponent',
        config: {
          label: 'Save',
        },
      },
    });
  }

  return {
    name: 'testing',
    debugValue: true,
    domElementType: 'form',
    defaultComponentConfig: {
      defaultComponentCssClasses: 'row',
    },
    editCssClasses: 'redbox-form form',
    enabledValidationGroups: ['all'],
    validationGroups: {
      all: { description: 'All hard validations', initialMembership: 'all' },
      recommended: { description: 'Recommended fields', initialMembership: 'none' },
      otherRecommendation: { description: 'Other recommended fields', initialMembership: 'none' },
    },
    componentDefinitions,
  };
}

function recommendedFieldDefinition(
  value: string,
  groups: { include?: string[]; exclude?: string[] }
): FormConfigFrame['componentDefinitions'][number] {
  return {
    name: 'recommended_field',
    layout: {
      class: 'DefaultLayout',
      config: {
        label: '@recommended-field-label',
      },
    },
    model: {
      class: 'SimpleInputModel',
      config: {
        value,
        validators: [
          {
            class: 'required',
            groups,
          },
        ],
      },
    },
    component: {
      class: 'SimpleInputComponent',
    },
  };
}

function suggestedSummaryDefinition(config?: Record<string, unknown>): FormConfigFrame['componentDefinitions'][number] {
  return {
    name: 'suggested_validation_summary_1',
    component: {
      class: 'SuggestedValidationSummaryComponent',
      config: {
        enabledValidationGroups: ['recommended'],
        ...config,
      },
    },
  };
}
