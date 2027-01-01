import { Component } from '@angular/core';
import { FormConfigSettingsBase } from './form-config-settings-base';
import { FormConfigComponentControls } from './form-config-component-controls.component';
import type { Definition } from './form-config-draft';

@Component({
  selector: 'form-config-layout-settings',
  standalone: true,
  imports: [FormConfigComponentControls],
  templateUrl: './form-config-layout-settings.component.html',
})
export class FormConfigLayoutSettings extends FormConfigSettingsBase {
  get tabs() {
    return this.config.tabs?.filter(tab => tab.component.class === 'TabContentComponent') ?? [];
  }
  get selectedTabs() {
    return this.tabs.filter(tab => tab.component.config?.['selected'] === true);
  }
  get selectedTab() {
    return this.selectedTabs.at(-1);
  }
  get repeatable() {
    return this.item.componentClass === 'RepeatableComponent';
  }

  selectTab(value: string): void {
    const selected = value ? this.tabs[Number(value) - 1] : undefined;
    let changed = false;
    for (const tab of this.tabs) {
      changed = this.write(tab.component, 'selected', tab === selected ? true : undefined) || changed;
    }
    if (changed) this.changed.emit();
  }

  tabLabel(tab: Definition, index: number): string {
    const token =
      tab.layout?.config?.buttonLabel ??
      tab.layout?.config?.label ??
      tab.component.config?.label ??
      tab.name ??
      'Tab ' + (index + 1);
    return this.translations[token] ?? token;
  }
}
