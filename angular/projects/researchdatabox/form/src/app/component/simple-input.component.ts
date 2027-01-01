import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldBaseComponent, FormFieldCompMapEntry, FormFieldModel } from '@researchdatabox/portal-ng-common';
import {
  SimpleInputComponentName,
  SimpleInputFieldComponentConfig,
  SimpleInputModelName,
} from '@researchdatabox/sails-ng-common';
import { isUndefined as _isUndefined, isEmpty as _isEmpty } from 'lodash-es';

export class SimpleInputModel extends FormFieldModel<string> {
  protected override logName = SimpleInputModelName;
}

/**
 * The Simple Input Component.
 * Used for inputs of type text, email, hidden, number, password, search, tel, url.
 * Other input types have dedicated components.
 */
@Component({
  selector: 'redbox-simpleinput',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <input
        [type]="inputType"
        [formControl]="formControl"
        [attr.id]="labelableControlId"
        class="form-control"
        [attr.aria-labelledby]="layoutLabelId"
        [attr.aria-describedby]="layoutErrorDescription"
        [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
        [attr.required]="isRequired ? '' : null"
        [attr.aria-required]="isRequired ? 'true' : null"
        [attr.aria-invalid]="!isValid ? 'true' : null"
        [class.is-valid]="showValidState"
        [class.is-invalid]="showInvalidState"
        [readonly]="isReadonly"
        [attr.maxlength]="maxLength"
        [title]="tooltip | i18next"
        [placeholder]="placeholder | i18next"
      />
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class SimpleInputComponent extends FormFieldBaseComponent<string> {
  protected override logName = SimpleInputComponentName;
  public tooltip: string = '';
  public inputType: string = 'text';
  public placeholder: string | undefined = '';

  get maxLength(): number | null {
    const maxLength = (this.componentDefinition?.config as SimpleInputFieldComponentConfig | undefined)?.maxLength;
    return typeof maxLength === 'number' && Number.isInteger(maxLength) && maxLength > 0 ? maxLength : null;
  }

  /**
   * Override to set additional properties required by the wrapper component.
   *
   * @param formFieldCompMapEntry
   */
  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    this.tooltip = this.getStringProperty('tooltip');
    let simpleInputConfig = this.componentDefinition?.config as SimpleInputFieldComponentConfig;
    let defaultConfig = new SimpleInputFieldComponentConfig();
    const cfg = _isUndefined(simpleInputConfig) || _isEmpty(simpleInputConfig) ? defaultConfig : simpleInputConfig;
    this.inputType = cfg.type || defaultConfig.type || 'text';
    this.placeholder = cfg.placeholder || defaultConfig.placeholder;
  }

  public override setProperty(name: string, value: unknown): void {
    super.setProperty(name, value);
    if (name === 'type') {
      // Keep the native type and the layout's label eligibility in sync.
      this.inputType = this.getStringProperty('type') || 'text';
    }
  }

  /**
   * The model associated with this component.
   */
  @Input() public override model?: SimpleInputModel;
}
