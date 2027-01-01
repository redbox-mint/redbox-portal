import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldModel, ModifyOptions } from '@researchdatabox/portal-ng-common';
import {
  RadioInputComponentName,
  RadioInputFieldComponentDefinitionFrame,
  RadioInputModelName,
  RadioInputModelValueType,
  RadioOption,
} from '@researchdatabox/sails-ng-common';
import { OptionInputBaseComponent } from './option-input-base.component';

export class RadioInputModel extends FormFieldModel<RadioInputModelValueType> {
  protected override logName = RadioInputModelName;
}

@Component({
  selector: 'redbox-radio',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <fieldset
        [attr.aria-labelledby]="layoutLabelId"
        [attr.aria-describedby]="layoutErrorDescription"
        [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
      >
        @for (opt of options; track $index) {
          <div class="form-check">
            <input
              type="radio"
              class="form-check-input"
              [attr.name]="this.getOptionName($index)"
              [name]="this.getOptionName($index)"
              [attr.value]="opt.value"
              [value]="opt.value"
              [checked]="isOptionSelected(opt.value)"
              [attr.required]="isRequired ? '' : null"
              [attr.aria-required]="isRequired ? 'true' : null"
              [attr.disabled]="isOptionDisabled(opt) ? true : null"
              [id]="this.getOptionId(opt)"
              [attr.id]="this.getOptionId(opt)"
              (change)="onOptionChange(opt)"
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
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RadioInputComponent extends OptionInputBaseComponent<
  RadioInputModelValueType,
  RadioOption,
  RadioInputFieldComponentDefinitionFrame['config'],
  RadioInputFieldComponentDefinitionFrame
> {
  protected override logName: string = RadioInputComponentName;

  /**
   * The model associated with this component.
   */
  @Input() public override model?: RadioInputModel;

  protected override async initData(): Promise<void> {
    // Validate the component definition; options and tooltip are read from the config on demand.
    this.getOptionInputConfig(RadioInputComponentName);
    this.trackDisabledChoices();
  }

  public isOptionSelected(optionValue: RadioOption['value']): boolean {
    return this.formControl?.value === optionValue;
  }

  public onOptionChange(option: RadioOption): void {
    if (this.isOptionDisabled(option)) {
      return;
    }
    this.setControlValue(option.value);
  }

  override get isDisabled(): boolean {
    return super.isDisabled || this.model?.isDisabled || false;
  }

  override setDisabled(disabled: boolean, opts?: ModifyOptions) {
    super.setDisabled(disabled);
    this.model?.setDisabled(disabled, { emitEvent: false, onlySelf: true });
  }
}
