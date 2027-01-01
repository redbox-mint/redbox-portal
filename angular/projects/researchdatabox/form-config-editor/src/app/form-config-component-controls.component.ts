import { NgTemplateOutlet } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import type { FormEditorSetting } from '@researchdatabox/sails-ng-common';
import { isLegacySetting, portalRelativePath, type SettingsError } from './form-config-settings-base';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';

@Component({
  selector: 'form-config-component-controls',
  standalone: true,
  imports: [NgTemplateOutlet, FormConfigTranslationPicker],
  templateUrl: './form-config-component-controls.component.html',
})
export class FormConfigComponentControls {
  @Input() owner: unknown;
  @Input({ required: true }) controls: readonly FormEditorSetting[] = [];
  @Input({ required: true }) values: Readonly<Record<string, unknown>> = {};
  @Input() translations: Readonly<Record<string, string>> = {};
  @Input() errors: ReadonlyMap<string, string> | undefined;
  @Output() readonly changed = new EventEmitter<{ key: string; value: unknown }>();
  @Output() readonly validation = new EventEmitter<SettingsError>();

  readonly legacy = isLegacySetting;
  get ordinary() {
    return this.controls.filter(setting => !setting.advanced);
  }
  get advanced() {
    return this.controls.filter(setting => setting.advanced);
  }

  advancedType(key: string, option: string): boolean {
    return key === 'type' && (option === 'password' || option === 'hidden');
  }

  string(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  change(key: string, value: unknown): void {
    this.changed.emit({ key, value });
  }

  numeric(setting: FormEditorSetting, input: HTMLInputElement): void {
    const { value, valueAsNumber, validity } = input;
    if (validity.badInput || (value && !validity.valid)) {
      const type = setting.control === 'integer' ? 'a whole number' : 'a number';
      this.validation.emit({ key: setting.key, message: `Enter ${type} of at least ${setting.minimum ?? 0}.` });
      return;
    }
    this.change(setting.key, value ? valueAsNumber : undefined);
  }

  path(key: string, value: string): void {
    if (value && !portalRelativePath(value)) {
      this.validation.emit({
        key,
        message: 'Enter a same-origin path beginning with a single slash, or clear the override.',
      });
      return;
    }
    this.change(key, value || undefined);
  }
}
