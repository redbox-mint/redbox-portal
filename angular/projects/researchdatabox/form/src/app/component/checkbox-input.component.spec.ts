import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { By } from '@angular/platform-browser';
import { CheckboxInputComponent } from './checkbox-input.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { TestBed } from '@angular/core/testing';

describe('CheckboxInputComponent', () => {
  let translationService: any;

  beforeEach(async () => {
    ({ translationService } = await createTestbedModule({
      declarations: { CheckboxInputComponent: CheckboxInputComponent },
    }));
    translationService.getCurrentLanguage = jasmine.createSpy('getCurrentLanguage').and.returnValue('en');
  });

  it('applies expression option restrictions without clearing a checked disabled option', async () => {
    const config: FormConfigFrame = {
      name: 'option-lock',
      componentDefinitions: [
        {
          name: 'choice',
          model: { class: 'CheckboxInputModel', config: { value: ['a'] } },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              multipleValues: true,
              options: [
                { label: 'A', value: 'a' },
                { label: 'B', value: 'b' },
              ],
            },
          },
          expressions: [
            {
              name: 'allowed',
              config: {
                target: 'component.enabledOptionValues',
                template: '["b"]',
                hasTemplate: true,
                runOnFormReady: true,
              },
            },
          ],
        },
      ],
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(config, { editMode: true }, undefined, {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/',
          callable: () => ['b'],
        },
      ],
    });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    const inputs = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(inputs[0].disabled).toBeTrue();
    expect(inputs[0].checked).toBeTrue();
    expect(inputs[1].disabled).toBeFalse();
    expect(formComponent.form!.get('choice')!.value).toEqual(['a']);
    fixture.destroy();
  });

  it('should create component', () => {
    const fixture = TestBed.createComponent(CheckboxInputComponent);
    const component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('reveals only the unanswered checkbox group that loses focus', async () => {
    const formConfig: FormConfigFrame = {
      name: 'checkbox-blur-validation',
      componentDefinitions: ['target', 'sibling'].map(name => ({
        name,
        component: {
          class: 'CheckboxInputComponent',
          config: {
            options: [
              { label: 'Option 1', value: 'option1' },
              { label: 'Option 2', value: 'option2' },
            ],
          },
        },
        model: { class: 'CheckboxInputModel', config: { value: [], validators: [{ class: 'required' }] } },
        layout: { class: 'DefaultLayout', config: { label: name } },
      })),
    };
    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { oid: '', editMode: true });
    const element: HTMLElement = fixture.nativeElement;
    const targetInputs = element.querySelectorAll<HTMLInputElement>('input[name="target"]');
    const siblingInputs = element.querySelectorAll<HTMLInputElement>('input[name="sibling"]');
    const target = formComponent.form!.get('target')!;
    const sibling = formComponent.form!.get('sibling')!;
    expect(targetInputs.length).toBe(2);
    expect(siblingInputs.length).toBe(2);
    expect(target.invalid && sibling.invalid).toBeTrue();
    expect(target.untouched && sibling.untouched).toBeTrue();
    expect(element.querySelector('.rb-form-field-error-summary, .is-invalid')).toBeNull();

    // Exercise the DOM binding without depending on headless browser focus state.
    targetInputs[0].dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(target.touched).toBeTrue();
    expect(target.pristine).toBeTrue();
    expect(target.value).toEqual([]);
    expect(target.invalid).toBeTrue();
    expect(sibling.untouched).toBeTrue();
    expect(element.querySelector('input:checked')).toBeNull();
    expect(element.querySelectorAll('.rb-form-field-error-summary').length).toBe(1);
    expect(Array.from(targetInputs).every(input => input.classList.contains('is-invalid'))).toBeTrue();
    expect(Array.from(siblingInputs).some(input => input.classList.contains('is-invalid'))).toBeFalse();
  });

  it('keeps unanswered distinct from No and retains a checkbox for Must be checked', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady({
      name: 'boolean-required',
      enabledValidationGroups: [],
      componentDefinitions: ['required', 'requiredTrue'].map(rule => ({
        name: rule,
        component: { class: 'CheckboxInputComponent', config: { booleanMode: true } },
        model: { class: 'CheckboxInputModel', config: { validators: [{ class: rule }] } },
      })),
    });
    const host = fixture.nativeElement as HTMLElement;
    const [yes, no] = host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(yes.checked).toBeFalse();
    expect(no.checked).toBeFalse();
    const required = formComponent.form?.get('required');
    expect(required?.hasError('required')).toBeTrue();
    no.click();
    fixture.detectChanges();
    expect(required?.value).toBeFalse();
    expect(required?.errors).toBeNull();
    const mustBeChecked = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(mustBeChecked?.getAttribute('aria-required')).toBe('true');
    expect(formComponent.form?.get('requiredTrue')?.hasError('requiredTrue')).toBeTrue();
  });

  it('should render Checkbox input component', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'checkbox_test',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: ['b'],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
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

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const selectEls = compiled.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked');
    expect(selectEls.length).toEqual(1);
    const selectedText = selectEls[0].id;
    expect(selectedText).toEqual('checkbox_test-b');
  });

  it('should allow selecting multiple options when multipleValues is enabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'checkbox_test_multiple',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: [],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              multipleValues: true,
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

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const checkboxEls = compiled.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');

    checkboxEls[0].checked = true;
    checkboxEls[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();

    checkboxEls[1].checked = true;
    checkboxEls[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const checked = compiled.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked');
    expect(checked.length).toEqual(2);
  });

  it('should render and store a boolean for no-option legacy toggles', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'project-hdr',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: false,
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: true,
              multipleValues: false,
              options: [],
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const checkbox = compiled.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;

    expect(checkbox).not.toBeNull();
    expect(checkbox?.checked).toBeFalse();

    checkbox!.checked = true;
    checkbox!.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(component.formControl?.value).toBeTrue();
    expect(checkbox?.checked).toBeTrue();
  });

  it('renders one labelled checkbox for a legacy yes/no field with multiple options', async () => {
    const formConfig: FormConfigFrame = {
      name: 'test',
      defaultComponentConfig: { defaultComponentCssClasses: 'row' },
      componentDefinitions: [
        {
          name: 'confirm',
          model: { class: 'CheckboxInputModel', config: { value: false } },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: true,
              options: [
                { label: 'First', value: 'first' },
                { label: 'Second', value: 'second' },
              ],
            },
          },
        },
      ],
    };
    const { fixture } = await createFormAndWaitForReady(formConfig);
    const inputs = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    expect(inputs.length).toBe(1);
    expect(inputs[0].labels?.[0].textContent?.trim()).toBe('First');
    inputs[0].click();
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;
    expect(component.formControl?.value).toBeTrue();
  });

  it('should render the legacy toggle when booleanMode changes after initialisation', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_checkbox_dynamic_boolean_mode',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'checkbox_dynamic_boolean_mode',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: false,
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: false,
              options: [],
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;

    expect(fixture.nativeElement.querySelector('input[type="checkbox"]')).toBeNull();

    component.setProperty('booleanMode', true);
    fixture.detectChanges();
    await fixture.whenStable();

    const checkbox = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.id).toEqual('checkbox_dynamic_boolean_mode-true');
  });

  it('should resolve language-map labels for options', async () => {
    translationService.translationMap = translationService.translationMap || {};
    translationService.translationMap['@checkbox-language-label'] = 'English Label';
    spyOn(translationService, 't').and.callFake((key: string) => translationService.translationMap[key] ?? key);
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'checkbox_lang_test',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: [],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [{ label: '@checkbox-language-label', value: 'en' }],
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const labels = compiled.querySelectorAll<HTMLLabelElement>('label');
    expect(labels.length).toBeGreaterThan(0);
    expect(labels[0].getAttribute('for')).toEqual('checkbox_lang_test-en');
  });

  it('should render disabled options and not toggle them', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'checkbox_disabled_test',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: ['legacy'],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { label: 'Active', value: 'active' },
                { label: 'Legacy', value: 'legacy', disabled: true },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const legacyInput = compiled.querySelector<HTMLInputElement>('#checkbox_disabled_test-legacy');
    expect(legacyInput).toBeTruthy();
    if (!legacyInput) {
      throw new Error('Expected legacy input to be present');
    }
    expect(legacyInput?.disabled).toBeTrue();
    expect(legacyInput?.checked).toBeTrue();

    legacyInput.checked = false;
    legacyInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.value?.checkbox_disabled_test).toEqual(['legacy']);
  });

  it('should disable all options when the field is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'checkbox_field_disabled_test',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: ['legacy'],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { label: 'Active', value: 'active' },
                { label: 'Legacy', value: 'legacy' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;
    const compiled = fixture.nativeElement as HTMLElement;
    const activeInput = compiled.querySelector<HTMLInputElement>('#checkbox_field_disabled_test-active');
    const legacyInput = compiled.querySelector<HTMLInputElement>('#checkbox_field_disabled_test-legacy');

    component.setDisabled(true, { emitEvent: false, onlySelf: true });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.isDisabled).toBeTrue();
    expect((formComponent as any).form.get('checkbox_field_disabled_test')?.disabled).toBeTrue();
    expect(activeInput?.disabled).toBeTrue();
    expect(legacyInput?.disabled).toBeTrue();

    component.onOptionChange(true, { label: 'Active', value: 'active' });
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.get('checkbox_field_disabled_test')?.value).toEqual(['legacy']);
  });

  it('should uncheck all options when using setValue with null', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'checkbox_field_set_test',
          model: {
            class: 'CheckboxInputModel',
            config: {
              value: ['legacy', 'active'],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [
                { label: 'Active', value: 'active' },
                { label: 'Legacy', value: 'legacy' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;
    const compiled = fixture.nativeElement as HTMLElement;
    const activeInput = compiled.querySelector<HTMLInputElement>('#checkbox_field_set_test-active');
    const legacyInput = compiled.querySelector<HTMLInputElement>('#checkbox_field_set_test-legacy');

    component.model?.setValue(null);

    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.value?.checkbox_field_set_test).toEqual(null);
    expect(component?.model?.getValue()).toEqual(null);
    expect(component?.formControl?.value).toEqual(null);
    expect(activeInput?.checked).toBeFalse();
    expect(legacyInput?.checked).toBeFalse();
  });

  it('should render options and tooltip changed after initialisation', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_checkbox_dynamic_options',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'checkbox_dynamic_options',
          model: {
            class: 'CheckboxInputModel',
            config: {
              validators: [],
            },
          },
          component: {
            class: 'CheckboxInputComponent',
            config: {
              options: [],
              tooltip: 'original tooltip',
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxInputComponent))
      .componentInstance as CheckboxInputComponent;

    component.setProperty('options', [
      { label: 'Alpha', value: 'a' },
      { label: 'Bravo', value: 'b' },
    ]);
    component.setProperty('tooltip', 'updated tooltip');
    fixture.detectChanges();
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    const checkboxInputs = compiled.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(Array.from(checkboxInputs).map(input => input.id)).toEqual([
      'checkbox_dynamic_options-a',
      'checkbox_dynamic_options-b',
    ]);
    expect(checkboxInputs[0].title).toEqual('updated tooltip');
  });
});
