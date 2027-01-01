import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { DropdownInputComponent } from './dropdown-input.component';
import { SuggestedValidationSummaryFieldComponent } from './suggested-validation-summary.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { TestBed } from '@angular/core/testing';
import i18next from 'i18next';
import { FormService } from '../form.service';
import { applyExpressionTarget } from '../form-state/apply-expression-target';
import { FormComponentEventBus } from '../form-state/events/form-component-event-bus.service';
import { LoggerService } from '@researchdatabox/portal-ng-common';
import { By } from '@angular/platform-browser';

describe('DropdownInputComponent', () => {
  let translationService: any;

  beforeEach(async () => {
    ({ translationService } = await createTestbedModule({
      declarations: { DropdownInputComponent, SuggestedValidationSummaryFieldComponent },
    }));
    translationService.getCurrentLanguage = jasmine.createSpy('getCurrentLanguage').and.returnValue('en');
    translationService.translationMap = translationService.translationMap || {};
    translationService.t = jasmine
      .createSpy('t')
      .and.callFake((key: string) => translationService.translationMap[key] ?? key);
  });

  it('should create component', () => {
    const fixture = TestBed.createComponent(DropdownInputComponent);
    const component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('should render Dropdown input component', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'dropdown_test',
          model: {
            class: 'DropdownInputModel',
            config: {
              value: 'b',
            },
          },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: 'Alpha', value: 'a' },
                { label: 'Bravo', value: 'b' },
                { label: 'Charlie', value: 'c' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const selectEl = compiled.querySelector('select') as HTMLSelectElement;
    expect(selectEl).toBeTruthy();
    expect(selectEl.value).toBe('b');
    expect(formComponent.form?.get('dropdown_test')?.value).toEqual('b');
  });

  it('renders the selected label read-only and includes its unchanged answer in the save payload', async () => {
    const config: FormConfigFrame = {
      name: 'readonly-dropdown',
      componentDefinitions: [
        {
          name: 'sector',
          layout: { class: 'DefaultLayout', config: { label: 'Partner sector' } },
          component: {
            class: 'DropdownInputComponent',
            config: {
              label: 'Partner sector',
              options: [{ label: 'Industry', value: 'industry' }],
            },
          },
          model: { class: 'DropdownInputModel', config: { value: 'industry' } },
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(config);
    const root = fixture.nativeElement as HTMLElement;
    const service = TestBed.inject(FormService);
    const entry = formComponent.formDefMap!.completeGroupMap!['sector'];
    const context = { eventBus: TestBed.inject(FormComponentEventBus), logger: TestBed.inject(LoggerService) };
    const payload = () => service.recordFormPayload(formComponent.form, formComponent.formDefMap!.completeGroupMap);
    expect(root.querySelector('redbox-dropdown select')).toBeTruthy();
    expect(payload()).toEqual({ sector: 'industry' });

    // The legacy expression excludes the answer. The repaired equivalent locks editing.
    await applyExpressionTarget('field.disabled', true, entry, context);
    expect(payload()).toEqual({});
    await applyExpressionTarget('field.disabled', false, entry, context);
    await applyExpressionTarget('component.readonly', true, entry, context);
    fixture.detectChanges();
    const display = root.querySelector<HTMLInputElement>('redbox-dropdown input[readonly]')!;
    expect(display.value).toBe('Industry');
    expect(root.querySelector('redbox-dropdown select')).toBeNull();
    expect(document.getElementById(display.getAttribute('aria-labelledby')!)?.textContent).toContain('Partner sector');
    expect(entry.model?.formControl?.enabled).toBeTrue();
    expect(payload()).toEqual({ sector: 'industry' });

    await applyExpressionTarget('component.readonly', 'false', entry, context);
    fixture.detectChanges();
    expect(root.querySelector('redbox-dropdown select')).toBeTruthy();
    expect(payload()).toEqual({ sector: 'industry' });
  });

  it('should translate placeholder and option labels', async () => {
    if (!i18next.isInitialized) {
      await i18next.init({
        lng: 'en',
        fallbackLng: 'en',
        returnEmptyString: false,
        resources: {
          en: {
            translation: {},
          },
        },
      });
    }
    i18next.addResourceBundle(
      'en',
      'translation',
      {
        '@dropdown-placeholder': 'Choose one',
        '@dropdown-label-en': 'English Label',
      },
      true,
      true
    );
    await i18next.changeLanguage('en');

    translationService.translationMap['@dropdown-placeholder'] = 'Choose one';
    translationService.translationMap['@dropdown-label-en'] = 'English Label';

    const formConfig: FormConfigFrame = {
      name: 'testing_dropdown_translation',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'dropdown_lang_test',
          model: {
            class: 'DropdownInputModel',
            config: {
              value: 'en',
            },
          },
          component: {
            class: 'DropdownInputComponent',
            config: {
              placeholder: '@dropdown-placeholder',
              options: [{ label: '@dropdown-label-en', value: 'en' }],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const selectEl = compiled.querySelector('select') as HTMLSelectElement;
    expect(selectEl.options.length).toBe(2);
    expect(selectEl.options[0].text).toBe('Choose one');
    expect(selectEl.options[1].text).toBe('English Label');
    expect(formComponent.form?.get('dropdown_lang_test')?.value).toEqual('en');
    expect(selectEl.options[0].disabled).toBeFalse();
    selectEl.value = '';
    selectEl.dispatchEvent(new Event('change'));
    expect(formComponent.form?.get('dropdown_lang_test')?.value).toEqual('');
  });

  it('starts blank and emits the first real choice, changes, and clearing', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady({
      name: 'funding-dropdown',
      componentDefinitions: [
        {
          name: 'funding_body',
          model: { class: 'DropdownInputModel', config: {} },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: 'ARC', value: 'arc' },
                { label: 'NHMRC', value: 'nhmrc' },
              ],
            },
          },
        },
      ],
    });
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    const control = formComponent.form!.get('funding_body')!;
    expect(select.selectedIndex).toBe(0);
    expect(select.value).toBe('');
    expect(control.value).toBe('');
    expect(control.pristine).toBeTrue();
    expect(select.options[0].disabled).toBeFalse();

    const changes: string[] = [];
    control.valueChanges.subscribe(value => changes.push(value));
    for (const value of ['arc', 'nhmrc', '', 'arc']) {
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    expect(changes).toEqual(['arc', 'nhmrc', '', 'arc']);
    expect(control.value).toBe('arc');
  });

  it('renders the default answer projected by the server', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady({
      name: 'dropdown-with-default',
      componentDefinitions: [
        {
          name: 'funding_body',
          // The server delivers a new record's default as the model value.
          model: { class: 'DropdownInputModel', config: { value: 'nhmrc' } },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: 'ARC', value: 'arc' },
                { label: 'NHMRC', value: 'nhmrc' },
              ],
            },
          },
        },
      ],
    });
    expect(fixture.nativeElement.querySelector('select').value).toBe('nhmrc');
    expect(formComponent.form!.get('funding_body')!.value).toBe('nhmrc');
  });

  it('should default to the empty option when the model value is unset', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_dropdown_default_empty',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'dropdown_default_empty',
          model: {
            class: 'DropdownInputModel',
            config: {
              validators: [],
            },
          },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: 'Please select', value: '' },
                { label: 'Alpha', value: 'a' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const selectEl = compiled.querySelector('select') as HTMLSelectElement;

    expect(selectEl.selectedIndex).toBe(0);
    expect(selectEl.value).toBe('');
    expect(formComponent.form?.get('dropdown_default_empty')?.value).toBe('');
  });

  it('should preserve an empty-string option value on existing blank values', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_dropdown_existing_empty',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'dropdown_existing_empty',
          model: {
            class: 'DropdownInputModel',
            config: {
              value: '',
              validators: [],
            },
          },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: 'Please select', value: '' },
                { label: 'Less than 10 GB', value: 'lt10' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const selectEl = compiled.querySelector('select') as HTMLSelectElement;

    expect(selectEl.selectedIndex).toBe(0);
    expect(selectEl.value).toBe('');
    expect(formComponent.form?.get('dropdown_existing_empty')?.value).toBe('');
  });

  it('starts Required choices blank and retains a stored retired choice without satisfying Required', async () => {
    const disabled = { label: 'Retired', value: 'retired', disabled: true };
    const enabled = { label: 'Active', value: 'active' };
    const selection = (name: string, options: Array<typeof disabled | typeof enabled>, value?: string) => ({
      name,
      component: { class: 'DropdownInputComponent' as const, config: { options } },
      model: { class: 'DropdownInputModel' as const, config: { value, validators: [{ class: 'required' }] } },
      layout: { class: 'DefaultLayout' as const, config: { label: 'Funding source' } },
    });
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'testing_dropdown_disabled_defaults',
        componentDefinitions: [
          selection('fresh', [disabled, enabled]),
          selection('empty', [disabled]),
          selection('historical', [disabled, enabled], 'retired'),
          {
            ...selection('optional', [disabled]),
            model: {
              class: 'DropdownInputModel',
              config: { validators: [{ class: 'required', config: { required: false } }] },
            },
          },
        ],
        enabledValidationGroups: ['all'],
      },
      {
        oid: 'dropdown-defaults',
        recordType: 'rdmp',
        formName: 'testing_dropdown_disabled_defaults',
        editMode: true,
        downloadAndCreateOnInit: false,
      }
    );
    const [fresh, empty, historical] = fixture.nativeElement.querySelectorAll('select') as HTMLSelectElement[];
    const labelId = fresh.getAttribute('aria-labelledby');
    expect(labelId).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[id="' + labelId + '"]')?.textContent?.trim()).toBe('Funding source');
    expect(fresh.getAttribute('aria-required')).toBe('true');
    expect(fresh.value).toBe('');
    expect(fresh.options[0].disabled).toBeTrue();
    expect(empty.value).toBe('');
    expect(historical.value).toBe('retired');
    expect(historical.selectedOptions[0].disabled).toBeTrue();
    expect(formComponent.form?.get('fresh')?.hasError('required')).toBeTrue();
    fresh.value = 'active';
    fresh.dispatchEvent(new Event('change'));
    expect(formComponent.form?.get('fresh')?.errors).toBeNull();
    expect(formComponent.form?.get('empty')?.hasError('required')).toBeTrue();
    const historicalControl = formComponent.form?.get('historical');
    expect(historicalControl?.getError('required')?.message).toBe('@validator-error-required-retired-choice');
    historical.value = 'active';
    historical.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(historicalControl?.errors).toBeNull();
    const optional = fixture.debugElement.queryAll(By.directive(DropdownInputComponent)).at(-1)?.componentInstance;
    expect(optional.isRequired).toBeFalse();
    expect(formComponent.form?.get('optional')?.errors).toBeNull();
  });

  it('keeps advisory-only Required off the control when a save checks all blocking rules', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady({
      name: 'suggestions_only',
      enabledValidationGroups: [],
      validationGroups: {
        all: { description: '', initialMembership: 'all' },
        suggestions: { description: '', initialMembership: 'none' },
      },
      componentDefinitions: [
        {
          name: 'source',
          component: {
            class: 'DropdownInputComponent',
            config: {
              placeholder: 'Choose a source',
              options: [{ value: 'source', label: 'Source' }],
            },
          },
          model: {
            class: 'DropdownInputModel',
            config: {
              validators: [{ class: 'required', groups: { include: ['suggestions'], exclude: ['all'] } }],
            },
          },
        },
        {
          name: 'validationSuggestions',
          component: {
            class: 'SuggestedValidationSummaryComponent',
            config: { enabledValidationGroups: ['suggestions'] },
          },
        },
      ],
    });
    expect(formComponent.form?.get('source')?.errors).toBeNull();
    const component = fixture.debugElement.query(By.directive(DropdownInputComponent)).componentInstance;
    expect(component.isRequired).toBeFalse();
  });

  it('should render options added after initialisation', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_dropdown_dynamic_options',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'dropdown_dynamic_options',
          model: {
            class: 'DropdownInputModel',
            config: {
              validators: [],
            },
          },
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [],
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(DropdownInputComponent))
      .componentInstance as DropdownInputComponent;

    component.setProperty('options', [
      { label: 'Chief investigator', value: 'Chief investigator' },
      { label: 'Supervisor', value: 'Supervisor' },
    ]);
    component.setProperty('tooltip', 'updated tooltip');
    fixture.detectChanges();
    await fixture.whenStable();

    const selectEl = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    expect(selectEl.value).toBe('');
    expect(Array.from(selectEl.options).map(option => option.value)).toEqual(['', 'Chief investigator', 'Supervisor']);
    expect(selectEl.title).toEqual('updated tooltip');
  });
});
