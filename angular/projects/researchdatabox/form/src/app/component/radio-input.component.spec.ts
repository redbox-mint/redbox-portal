import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { By } from '@angular/platform-browser';
import { RadioInputComponent } from './radio-input.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { TestBed } from '@angular/core/testing';

describe('RadioInputComponent', () => {
  let translationService: any;

  beforeEach(async () => {
    ({ translationService } = await createTestbedModule({
      declarations: { RadioInputComponent: RadioInputComponent },
    }));
    translationService.getCurrentLanguage = jasmine.createSpy('getCurrentLanguage').and.returnValue('en');
  });

  it('should create component', () => {
    let fixture = TestBed.createComponent(RadioInputComponent);
    let component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('reveals only the unanswered radio group that loses focus', async () => {
    const formConfig: FormConfigFrame = {
      name: 'radio-blur-validation',
      componentDefinitions: ['target', 'sibling'].map(name => ({
        name,
        component: {
          class: 'RadioInputComponent',
          config: {
            options: [
              { label: 'Option 1', value: 'option1' },
              { label: 'Option 2', value: 'option2' },
            ],
          },
        },
        model: { class: 'RadioInputModel', config: { value: null, validators: [{ class: 'required' }] } },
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
    expect(target.value).toBeNull();
    expect(target.invalid).toBeTrue();
    expect(sibling.untouched).toBeTrue();
    expect(element.querySelector('input:checked')).toBeNull();
    expect(element.querySelectorAll('.rb-form-field-error-summary').length).toBe(1);
    expect(Array.from(targetInputs).every(input => input.classList.contains('is-invalid'))).toBeTrue();
    expect(Array.from(siblingInputs).some(input => input.classList.contains('is-invalid'))).toBeFalse();
  });

  it('should render RadioInput component with options', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'radio_test',
          model: {
            class: 'RadioInputModel',
            config: {
              value: 'option1',
            },
          },
          component: {
            class: 'RadioInputComponent',
            config: {
              options: [
                { label: 'Option 1', value: 'option1' },
                { label: 'Option 2', value: 'option2' },
                { label: 'Option 3', value: 'option3' },
              ],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);

    const compiled = fixture.nativeElement as HTMLElement;

    // Check that the first option is selected by default
    const checkedRadio = compiled.querySelector('input[type="radio"]:checked') as HTMLInputElement;
    expect(checkedRadio).toBeTruthy();
    expect(checkedRadio.id).toEqual('radio_test-option1');

    // Check that all options have proper label bindings
    const radioInputs = compiled.querySelectorAll('input[type="radio"]');
    expect(radioInputs.length).toEqual(3);
    const labels = compiled.querySelectorAll<HTMLLabelElement>('label');
    expect(labels.length).toEqual(3);
    expect(labels[0].getAttribute('for')).toEqual('radio_test-option1');
    expect(labels[1].getAttribute('for')).toEqual('radio_test-option2');
    expect(labels[2].getAttribute('for')).toEqual('radio_test-option3');
  });

  it('should resolve language-map labels for options', async () => {
    translationService.translationMap = translationService.translationMap || {};
    translationService.translationMap['@radio-language-label'] = 'English Label';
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
          name: 'radio_lang_test',
          model: {
            class: 'RadioInputModel',
            config: {
              value: 'option1',
            },
          },
          component: {
            class: 'RadioInputComponent',
            config: {
              options: [{ label: '@radio-language-label', value: 'option1' }],
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const labels = compiled.querySelectorAll<HTMLLabelElement>('label');
    expect(labels.length).toBeGreaterThan(0);
    expect(labels[0].getAttribute('for')).toEqual('radio_lang_test-option1');
  });

  it('should render disabled options', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'radio_disabled_test',
          model: {
            class: 'RadioInputModel',
            config: {
              value: 'legacy',
            },
          },
          component: {
            class: 'RadioInputComponent',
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
    const legacyInput = compiled.querySelector<HTMLInputElement>('#radio_disabled_test-legacy');
    const activeInput = compiled.querySelector<HTMLInputElement>('#radio_disabled_test-active');

    expect(legacyInput).toBeTruthy();
    if (!legacyInput) {
      throw new Error('Expected legacy radio input to be present');
    }

    expect(legacyInput?.disabled).toBeTrue();
    expect(legacyInput?.checked).toBeTrue();

    expect(activeInput).toBeTruthy();
    if (!activeInput) {
      throw new Error('Expected active radio input to be present');
    }

    legacyInput.checked = false;
    legacyInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.get('radio_disabled_test')?.value).toBe('legacy');

    activeInput.checked = true;
    activeInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.get('radio_disabled_test')?.value).toBe('active');
  });

  it('should disable all options when the field is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'radio_field_disabled_test',
          model: {
            class: 'RadioInputModel',
            config: {
              value: 'legacy',
            },
          },
          component: {
            class: 'RadioInputComponent',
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
    const component = fixture.debugElement.query(By.directive(RadioInputComponent))
      .componentInstance as RadioInputComponent;
    const compiled = fixture.nativeElement as HTMLElement;
    const activeInput = compiled.querySelector<HTMLInputElement>('#radio_field_disabled_test-active');
    const legacyInput = compiled.querySelector<HTMLInputElement>('#radio_field_disabled_test-legacy');

    component.setDisabled(true, { emitEvent: false, onlySelf: true });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.isDisabled).toBeTrue();
    expect((formComponent as any).form.get('radio_field_disabled_test')?.disabled).toBeTrue();
    expect(activeInput?.disabled).toBeTrue();
    expect(legacyInput?.disabled).toBeTrue();

    component.onOptionChange({ label: 'Active', value: 'active' });
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.get('radio_field_disabled_test')?.value).toBe('legacy');
  });

  it('should deselect option when using setValue with null', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'radio_field_set_test',
          model: {
            class: 'RadioInputModel',
            config: {
              value: 'legacy',
            },
          },
          component: {
            class: 'RadioInputComponent',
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
    const component = fixture.debugElement.query(By.directive(RadioInputComponent))
      .componentInstance as RadioInputComponent;
    const compiled = fixture.nativeElement as HTMLElement;
    const activeInput = compiled.querySelector<HTMLInputElement>('#radio_field_set_test-active');
    const legacyInput = compiled.querySelector<HTMLInputElement>('#radio_field_set_test-legacy');

    component.model?.setValue(null);

    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.value?.radio_field_set_test).toEqual(null);
    expect(component?.model?.getValue()).toEqual(null);
    expect(component?.formControl?.value).toEqual(null);
    expect(activeInput?.checked).toBeFalse();
    expect(legacyInput?.checked).toBeFalse();
  });

  it('should render options and tooltip changed after initialisation', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_radio_dynamic_options',
      debugValue: false,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'radio_dynamic_options',
          model: {
            class: 'RadioInputModel',
            config: {
              validators: [],
            },
          },
          component: {
            class: 'RadioInputComponent',
            config: {
              options: [],
              tooltip: 'original tooltip',
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const component = fixture.debugElement.query(By.directive(RadioInputComponent))
      .componentInstance as RadioInputComponent;

    component.setProperty('options', [
      { label: 'Chief investigator', value: 'Chief investigator' },
      { label: 'Supervisor', value: 'Supervisor' },
    ]);
    component.setProperty('tooltip', 'updated tooltip');
    fixture.detectChanges();
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    const labels = compiled.querySelectorAll<HTMLLabelElement>('label');
    expect(Array.from(labels).map(label => label.textContent?.trim())).toEqual(['Chief investigator', 'Supervisor']);
    const radioInputs = compiled.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radioInputs[0].title).toEqual('updated tooltip');
  });
});
