import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, EventEmitter, Input, Output, OnChanges, SimpleChanges } from '@angular/core';
import type { FormAnswerKind, FormEditorLayout } from '@researchdatabox/sails-ng-common';
import { isObject } from './form-config-draft';
import type { Finding } from './form-config-api.service';
import { FormConfigSettingsBase } from './form-config-settings-base';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';
import { FormConfigTextSettings } from './form-config-text-settings.component';
import { FormConfigDateSettings } from './form-config-date-settings.component';
import { FormConfigContentSettings } from './form-config-content-settings.component';
import { FormConfigLayoutSettings } from './form-config-layout-settings.component';

@Component({
  selector: 'form-config-common-settings',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    FormConfigTranslationPicker,
    FormConfigTextSettings,
    FormConfigDateSettings,
    FormConfigContentSettings,
    FormConfigLayoutSettings,
  ],
  templateUrl: './form-config-common-settings.component.html',
  styles: ':host { display: grid; min-width: 0; gap: 8px; }',
})
export class FormConfigCommonSettings extends FormConfigSettingsBase implements OnChanges {
  @Input({ required: true }) group!: 'guidance' | 'field' | 'visibility';
  @Input() answerKind?: FormAnswerKind;
  @Input() warning?: Finding;
  @Input() warningMessage = '';
  @Input() sampleRetained = false;
  @Output() readonly resetSample = new EventEmitter<void>();
  @Output() readonly ready = new EventEmitter<void>();
  @Input() checking = false;
  @Output() readonly repair = new EventEmitter<Finding>();
  @Input() canUndoRepair = false;
  @Output() readonly undoRepair = new EventEmitter<void>();
  @Input() layouts: readonly FormEditorLayout[] = [];
  @Input() active = false;
  @Input() label = '';

  get dropdown(): boolean {
    return this.item?.componentClass === 'DropdownInputComponent';
  }
  @Input() labelDescription = '';
  @Input() labelInvalid = false;
  @Input() labelsDiffer = false;
  @Output() readonly labelChange = new EventEmitter<string>();
  @Output() readonly syncLabels = new EventEmitter<void>();
  pendingLayout?: string;

  constructor() {
    super();
    afterNextRender(() => this.ready.emit());
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['node']?.previousValue?.definition !== changes['node']?.currentValue?.definition) {
      this.pendingLayout = undefined;
    }
  }

  get settings() {
    return this.item.settings;
  }
  get canReadOnly() {
    return this.answerKind !== undefined || !!(this.settings?.readOnly && this.item.modelClass);
  }
  get conditionalReadonly() {
    return this.definition.expressions?.some(
      rule =>
        isObject(rule['config']) &&
        (rule['config']['target'] === 'component.readonly' || rule['config']['target'] === 'field.readonly')
    );
  }
  get layout() {
    return this.definition.layout?.config;
  }
  get action() {
    return this.settings?.caption === 'component';
  }
  get layoutDefault() {
    return this.template ? 'RepeatableElementLayout' : (this.item.layoutClass ?? 'DefaultLayout');
  }
  get effectiveLayout() {
    return this.definition.layout?.class ?? this.layoutDefault;
  }
  get layoutName() {
    return this.layouts.find(item => item.class === this.effectiveLayout)?.label ?? this.effectiveLayout;
  }
  get defaultLayoutName() {
    return this.layouts.find(item => item.class === this.layoutDefault)?.label ?? this.layoutDefault;
  }
  get template() {
    return !!this.node.parent && !this.node.siblings;
  }
  get caption() {
    return this.layouts.some(layout => layout.class === this.effectiveLayout && layout.caption);
  }
  get layoutChoices() {
    if (this.template) return [];
    return this.layouts.filter(
      layout =>
        this.settings?.layouts?.includes(layout.class) &&
        (layout.class !== 'ActionRowLayout' ||
          this.effectiveLayout === layout.class ||
          (this.node.children.length > 0 &&
            this.node.children.every(child =>
              [
                'SaveButtonComponent',
                'CancelButtonComponent',
                'DeleteButtonComponent',
                'TabNavButtonComponent',
              ].includes(child.definition.component.class)
            )))
    );
  }
  get canUseDefaultLayout() {
    return (
      this.layoutChoices.some(item => item.class === this.layoutDefault) && this.supportsLayout(this.effectiveLayout)
    );
  }
  get canHelp() {
    return (
      this.caption &&
      (!this.action || !!this.layout?.label || this.layout?.['helpText'] !== undefined) &&
      (this.effectiveLayout !== 'InlineLayout' || !!this.layout?.label)
    );
  }
  get layoutTooltip() {
    return this.caption && !!this.layout?.label;
  }
  get componentTooltip() {
    return this.settings?.tooltip && !this.config.booleanMode;
  }
  get tooltip() {
    return this.string(
      (this.componentTooltip && this.config['tooltip']) || (this.layoutTooltip && this.layout?.['tooltip'])
    );
  }
  get tooltipMismatch() {
    return (
      this.layoutTooltip &&
      this.componentTooltip &&
      this.config['tooltip'] !== undefined &&
      this.layout?.['tooltip'] !== undefined &&
      this.config['tooltip'] !== this.layout?.['tooltip']
    );
  }
  get showField() {
    return this.config['visible'] !== false && this.layout?.visible !== false;
  }
  get inheritedHidden() {
    for (let parent = this.node.parent; parent; parent = parent.parent) {
      if (
        parent.definition.component.config?.['visible'] === false ||
        parent.definition.layout?.config?.visible === false
      )
        return true;
    }
    return false;
  }
  get expressionVisibility() {
    for (let field: typeof this.node | undefined = this.node; field; field = field.parent) {
      if (
        field.definition.expressions?.some(rule => /(?:field|component|layout)\.visible\b/.test(JSON.stringify(rule)))
      )
        return true;
    }
    return false;
  }

  string(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  private layoutSetting(key: string, value: unknown): boolean {
    if (value === undefined && !this.definition.layout) return false;
    return this.write((this.definition.layout ??= {}), key, value);
  }

  help(value: string): void {
    if (this.layoutSetting('helpText', value || undefined)) this.changed.emit();
  }

  tooltipChange(value: string): void {
    const setting = value || undefined;
    const componentChanged = this.componentTooltip && this.write(this.definition.component, 'tooltip', setting);
    const layoutChanged = this.layoutTooltip && this.layoutSetting('tooltip', setting);
    if (componentChanged || layoutChanged) this.changed.emit();
  }

  wrapperLabel(value: string): void {
    if (this.layoutSetting('label', value || undefined)) this.changed.emit();
  }

  setVisible(visible: boolean): void {
    const component = this.definition.component;
    const configChanged =
      (!visible || this.config['visible'] === false) && this.write(component, 'visible', visible ? undefined : false);
    const layoutChanged =
      this.settings?.visible &&
      (!visible || this.layout?.visible === false) &&
      this.layoutSetting('visible', visible ? undefined : false);
    if (configChanged || layoutChanged) this.changed.emit();
  }

  supportsLayout(layout: string): boolean {
    return this.layoutChoices.some(item => item.class === layout);
  }

  proposeLayout(value: string): void {
    if (value === (this.definition.layout?.class ?? '')) return;
    if ((value === 'ActionRowLayout' || this.effectiveLayout === 'ActionRowLayout') && this.effectiveLayout !== value) {
      this.pendingLayout = value;
    } else {
      this.setLayout(value);
    }
  }

  setLayout(value: string): void {
    this.pendingLayout = undefined;
    if (value) (this.definition.layout ??= {}).class = value;
    else if (this.definition.layout) {
      delete this.definition.layout.class;
      if (!Object.keys(this.definition.layout.config ?? {}).length) delete this.definition.layout;
    }
    this.changed.emit();
  }
}
