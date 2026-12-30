import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldBaseComponent, FormFieldCompMapEntry, FormFieldModel } from '@researchdatabox/portal-ng-common';
import {
  TextAreaComponentName,
  TextAreaFieldComponentConfig,
  TextAreaModelName,
} from '@researchdatabox/sails-ng-common';
import { isUndefined as _isUndefined, isEmpty as _isEmpty } from 'lodash-es';

export class TextAreaModel extends FormFieldModel<string> {
  protected override logName = TextAreaModelName;
}

@Component({
  selector: 'redbox-textarea',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <textarea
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
        [title]="tooltip | i18next"
        [rows]="rows"
        [cols]="cols"
        [placeholder]="placeholder | i18next"
      ></textarea>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TextAreaComponent extends FormFieldBaseComponent<string> {
  protected override logName = TextAreaComponentName;
  public tooltip: string = '';
  public rows: number | string | undefined = undefined;
  public cols: number | string | undefined = undefined;
  public placeholder: string | undefined = '';

  /**
   * Override to set additional properties required by the wrapper component.
   *
   * @param formFieldCompMapEntry
   */
  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    this.tooltip = this.getStringProperty('tooltip');
    let textareaConfig = this.componentDefinition?.config as TextAreaFieldComponentConfig;
    let defaultConfig = new TextAreaFieldComponentConfig();
    const cfg = _isUndefined(textareaConfig) || _isEmpty(textareaConfig) ? defaultConfig : textareaConfig;
    this.rows = cfg.rows || defaultConfig.rows;
    this.cols = cfg.cols || defaultConfig.cols;
    this.placeholder = cfg.placeholder || defaultConfig.placeholder;
  }

  /**
   * The model associated with this component.
   */
  @Input() public override model?: TextAreaModel;
}
