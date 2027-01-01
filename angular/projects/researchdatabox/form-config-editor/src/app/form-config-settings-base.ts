import { Directive, EventEmitter, Input, Output } from '@angular/core';
import type { FormEditorSetting } from '@researchdatabox/sails-ng-common';
import type { ComponentCatalogItem } from './form-config-api.service';
import type { Definition, Node } from './form-config-draft';

export type SettingsError = { key: string; message: string };

@Directive()
export abstract class FormConfigSettingsBase {
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) item!: ComponentCatalogItem;
  @Input() translations: Readonly<Record<string, string>> = {};
  @Input() errors: ReadonlyMap<string, string> | undefined;
  @Output() readonly defaultChanged = new EventEmitter<void>();
  @Output() readonly changed = new EventEmitter<void>();
  @Output() readonly validation = new EventEmitter<SettingsError>();

  get definition(): Definition {
    return this.node.definition;
  }
  get config() {
    return this.definition.component.config ?? {};
  }
  get controls() {
    return this.item.settings?.controls ?? [];
  }

  component(key: string, value: unknown): void {
    this.validation.emit({ key, message: '' });
    if (this.write(this.definition.component, key, value)) this.changed.emit();
  }

  protected write(target: { config?: Record<string, unknown> }, key: string, value: unknown): boolean {
    if (target.config?.[key] === value) return false;
    if (value === undefined) delete target.config?.[key];
    else (target.config ??= {})[key] = value;
    return true;
  }

  get defaultKey(): 'defaultValue' | 'newEntryValue' | undefined {
    if (
      !this.item.settings?.defaultAnswer ||
      (this.definition.model && this.definition.model.class !== this.item.modelClass)
    )
      return undefined;
    if (this.node.parent && !this.node.siblings) return 'newEntryValue';
    for (let parent = this.node.parent; parent; parent = parent.parent) {
      if (parent.parent && !parent.siblings) return undefined;
    }
    return 'defaultValue';
  }

  get answer(): unknown {
    return this.defaultKey && this.definition.model?.config?.[this.defaultKey];
  }

  setAnswer(value: unknown): void {
    const key = this.defaultKey;
    this.validation.emit({ key: 'default-answer', message: '' });
    if (!key || !this.item.modelClass) return;
    if (value === undefined && !this.definition.model) return;
    const model = (this.definition.model ??= { class: this.item.modelClass });
    if (this.write(model, key, value)) {
      if (key === 'defaultValue') this.defaultChanged.emit();
      this.changed.emit();
    }
  }
}

function hasInvalidPathCharacter(value: string): boolean {
  if (/[\\{}]/.test(value)) return true;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 32) return true;
  }
  return false;
}

export function portalRelativePath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || /\s/.test(value) || hasInvalidPathCharacter(value))
    return false;
  try {
    const decoded = decodeURIComponent(value);
    return !decoded.startsWith('//') && !hasInvalidPathCharacter(decoded);
  } catch {
    return false;
  }
}

export function isLegacySetting(setting: FormEditorSetting, value: unknown): boolean {
  return value !== undefined && !setting.options?.some(([candidate]) => value === candidate);
}
