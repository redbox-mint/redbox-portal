import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldModel } from '@researchdatabox/portal-ng-common';
import {
  DropdownInputComponentName,
  DropdownInputFieldComponentDefinitionFrame,
  DropdownInputModelName,
  DropdownInputModelValueType,
  DropdownOption,
} from '@researchdatabox/sails-ng-common';
import { OptionInputBaseComponent } from './option-input-base.component';

export class DropdownInputModel extends FormFieldModel<DropdownInputModelValueType> {
  protected override logName = DropdownInputModelName;
}

@Component({
  selector: 'redbox-dropdown',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      @if (hasReadonlyLock && !formControl?.disabled) {
        <input
          type="text"
          class="form-control"
          readonly
          [value]="selectedLabel | i18next"
          [attr.aria-labelledby]="layoutLabelId"
          [attr.aria-describedby]="layoutErrorDescription"
          [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
          [title]="tooltip | i18next"
        />
      } @else {
        <select
          [formControl]="formControl"
          class="form-select"
          [attr.aria-labelledby]="layoutLabelId"
          [attr.aria-describedby]="layoutErrorDescription"
          [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
          [attr.required]="isRequired ? '' : null"
          [attr.aria-required]="isRequired ? 'true' : null"
          [attr.aria-invalid]="!isValid ? 'true' : null"
          [class.is-valid]="showValidState"
          [class.is-invalid]="showInvalidState"
          [title]="tooltip | i18next"
        >
          <option value="" [disabled]="isRequired">
            {{ placeholder || blankOption?.label || 'select-item' | i18next }}
          </option>
          @for (opt of options; track opt.value) {
            @if (typeof opt.value !== 'string') {
              <option [ngValue]="opt.value" [disabled]="isOptionDisabled(opt)">{{ opt.label | i18next }}</option>
            } @else if (opt.value !== '') {
              <option [value]="opt.value" [disabled]="isOptionDisabled(opt)">{{ opt.label | i18next }}</option>
            }
          }
        </select>
      }
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class DropdownInputComponent extends OptionInputBaseComponent<
  DropdownInputModelValueType,
  DropdownOption,
  DropdownInputFieldComponentDefinitionFrame['config'],
  DropdownInputFieldComponentDefinitionFrame
> {
  protected override logName = DropdownInputComponentName;

  protected override async initData(): Promise<void> {
    // Validate the component definition; options, tooltip and placeholder are read from the config on demand.
    this.getOptionInputConfig(DropdownInputComponentName);
    this.trackDisabledChoices();
    if (this.formControl?.value == null) this.formControl?.setValue('', { emitEvent: false });
    else this.formControl?.updateValueAndValidity({ emitEvent: false });
  }

  protected get selectedLabel(): string {
    const value = this.formControl?.value;
    return (
      this.options.find(option => option.value === value)?.label ?? (Array.isArray(value) ? '' : String(value ?? ''))
    );
  }

  protected get blankOption(): DropdownOption | undefined {
    return this.options.find(option => option.value === '');
  }

  /**
   * The model associated with this component.
   */
  @Input() public override model?: DropdownInputModel;
}
