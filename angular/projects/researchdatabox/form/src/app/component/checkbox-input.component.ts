import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldModel } from '@researchdatabox/portal-ng-common';
import {
  CheckboxOption,
  isActiveRequiredRule,
  CheckboxInputModelValueType,
  CheckboxInputComponentName,
  CheckboxInputModelName,
  CheckboxInputFieldComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';
import { OptionInputBaseComponent } from './option-input-base.component';

export class CheckboxInputModel extends FormFieldModel<CheckboxInputModelValueType> {
  protected override logName = CheckboxInputModelName;
}

@Component({
  selector: 'redbox-checkbox',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      @if (yesNoAnswers) {
        <fieldset
          [attr.aria-labelledby]="layoutLabelId"
          [attr.aria-describedby]="layoutErrorDescription"
          [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
          [disabled]="isOptionDisabled(options[0])"
        >
          @for (answer of booleanAnswers; track answer.value) {
            <label class="form-check">
              <input
                type="radio"
                class="form-check-input"
                [name]="getOptionName(0)"
                [checked]="formControl.value === answer.value"
                [required]="isRequired"
                [attr.aria-invalid]="!isValid ? 'true' : null"
                [attr.aria-describedby]="layoutErrorDescription"
                (blur)="formControl.markAsTouched()"
                [class.is-invalid]="showInvalidState"
                (change)="onOptionChange(answer.value, options[0])"
              />
              {{ answer.label | i18next }}
            </label>
          }
        </fieldset>
      } @else {
        <fieldset
          [attr.aria-labelledby]="layoutLabelId"
          [attr.aria-describedby]="layoutErrorDescription"
          [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
        >
          @for (opt of options; track $index) {
            <div class="form-check">
              <!-- Checkbox groups share one control value, so selection is driven manually instead of binding each input with formControl. -->
              <input
                type="checkbox"
                class="form-check-input"
                [attr.name]="this.getOptionName($index)"
                [name]="this.getOptionName($index)"
                [attr.value]="opt.value"
                [id]="this.getOptionId(opt)"
                [attr.id]="this.getOptionId(opt)"
                [checked]="isOptionSelected(opt.value)"
                [attr.aria-required]="booleanMode && isRequired ? 'true' : null"
                [attr.disabled]="isOptionDisabled(opt) ? true : null"
                (change)="onOptionChange($any($event.target).checked, opt)"
                [class.is-valid]="showValidState"
                [attr.aria-invalid]="!isValid ? 'true' : null"
                [attr.aria-describedby]="layoutErrorDescription"
                (blur)="formControl.markAsTouched()"
                [class.is-invalid]="showInvalidState"
                [title]="tooltip | i18next"
              />
              <label class="form-check-label" [attr.for]="getOptionId(opt)">
                {{ opt.label | i18next }}
              </label>
            </div>
          }
        </fieldset>
      }
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class CheckboxInputComponent extends OptionInputBaseComponent<
  CheckboxInputModelValueType,
  CheckboxOption,
  CheckboxInputFieldComponentDefinitionFrame['config'],
  CheckboxInputFieldComponentDefinitionFrame
> {
  protected override logName = CheckboxInputComponentName;

  public get multipleValues(): boolean {
    return this.getBooleanProperty('multipleValues', true);
  }

  public get booleanMode(): boolean {
    return this.getBooleanProperty('booleanMode', false);
  }

  readonly booleanAnswers = [
    { value: true, label: '@form-confirm-dialog-yes' },
    { value: false, label: '@form-confirm-dialog-no' },
  ];

  get yesNoAnswers(): boolean {
    if (!this.booleanMode) return false;
    const rules = this.model?.validators ?? [];
    const blocking = this.model?.blockingValidators() ?? rules;
    return (
      rules.some(rule => rule.class === 'required' && isActiveRequiredRule(rule)) &&
      !blocking.some(rule => rule.class === 'requiredTrue' && isActiveRequiredRule(rule))
    );
  }

  public override get options(): CheckboxOption[] {
    const options = super.options;
    return this.booleanMode ? [options[0] ?? { label: this.label || this.name || '', value: 'true' }] : options;
  }

  public override set options(value: CheckboxOption[]) {
    super.options = value;
  }

  /**
   * The model associated with this component.
   */
  @Input() public override model?: CheckboxInputModel;

  protected override async initData(): Promise<void> {
    // Validate the component definition; the remaining properties are read from the config on demand.
    this.getOptionInputConfig(CheckboxInputComponentName);
    this.trackDisabledChoices(() => (this.booleanMode ? [] : this.options));
  }

  /**
   * Check whether an option is selected based on the current control value and multipleValues configuration.
   */
  public isOptionSelected(optionValue: CheckboxOption['value']): boolean {
    const currentValue = this.formControl?.value;
    if (this.booleanMode) {
      return currentValue === true;
    }
    if (this.multipleValues) {
      const currentArray = Array.isArray(currentValue) ? currentValue : [];
      return currentArray.includes(optionValue);
    } else {
      return currentValue === optionValue;
    }
  }

  /**
   * Toggle option selection. Supports array values (multi-select) and single value based on multipleValues configuration.
   */
  public onOptionChange(checked: boolean, option: CheckboxOption): void {
    if (this.isOptionDisabled(option)) {
      return;
    }
    const optionValue = option.value;
    const currentValue = this.formControl?.value;
    if (this.booleanMode) {
      this.setControlValue(checked);
      return;
    }
    if (this.multipleValues) {
      const currentArray = Array.isArray(currentValue) ? currentValue : [];
      const nextValue: CheckboxInputModelValueType = checked
        ? currentArray.includes(optionValue)
          ? currentArray
          : [...currentArray, optionValue]
        : currentArray.filter(value => value !== optionValue);
      this.setControlValue(nextValue);
    } else {
      const nextValue: CheckboxInputModelValueType = checked ? optionValue : '';
      this.setControlValue(nextValue);
    }
  }
}
