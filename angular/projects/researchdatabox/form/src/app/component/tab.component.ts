import {
  Component,
  DestroyRef,
  ElementRef,
  ViewChild,
  ViewContainerRef,
  ComponentRef,
  inject,
  Injector,
  HostBinding,
  ChangeDetectionStrategy,
  signal,
} from '@angular/core';
import { AbstractControl, FormArray, FormGroup } from '@angular/forms';
import { FormFieldBaseComponent, FormFieldCompMapEntry } from '@researchdatabox/portal-ng-common';
import {
  FormConfigFrame,
  guessType,
  isTypeFieldDefinitionName,
  isTypeFormComponentDefinitionName,
  TabComponentName,
  TabContentComponentName,
  TabContentFieldComponentDefinitionFrame,
  TabContentFormComponentDefinitionFrame,
  TabFieldComponentConfigFrame,
  TabFieldComponentDefinitionFrame,
  TabFieldLayoutConfig,
  TabFieldLayoutDefinitionFrame,
  TabLayoutName,
} from '@researchdatabox/sails-ng-common';
import { find as _find } from 'lodash-es';
import { FormComponent } from '../form.component';
import { FormBaseWrapperComponent } from './base-wrapper.component';
import { FormComponentsMap, FormService } from '../form.service';
import { DefaultLayoutComponent } from './default-layout.component';

/**
 * TabLayout Component. Responsible for UI management.
 *
 * Note: Tab and related components will always be visible.
 */
@Component({
  selector: 'redbox-form-tab-layout',
  template: `
    <div [class]="resolvedLayoutConfig.tabShellCssClass">
      <div [class]="resolvedLayoutConfig.tabNavWrapperCssClass">
        <div
          #tabList
          [class]="resolvedLayoutConfig.buttonSectionCssClass"
          role="tablist"
          [attr.aria-orientation]="resolvedLayoutConfig.buttonSectionAriaOrientation"
        >
          @if (initialSelectionDone) {
            @for (tab of tabInstance?.tabs ?? []; track $index) {
              <button
                class="nav-link"
                [class.active]="tabInstance && tab.name == tabInstance.selectedTabId"
                [attr.id]="tabInstance?.panelKey($index) + '-tab-button'"
                [attr.data-preview-tab]="tabFormService.isDraftPreview ? tab.name : null"
                type="button"
                role="tab"
                [attr.aria-selected]="tabInstance && tab.name == tabInstance.selectedTabId"
                [attr.aria-controls]="tabInstance?.panelKey($index) + '-tab-content'"
                [attr.tabindex]="tab.name === tabInstance?.selectedTabId ? 0 : -1"
                [innerHTML]="translateLabel(tab.layout?.config?.buttonLabel)"
                (click)="selectTab(tab.name ?? '')"
                (keydown)="moveTabFocus($event, tabList, $index)"
              ></button>
            }
          }
        </div>
      </div>
      <div [class]="resolvedLayoutConfig.tabPanelWrapperCssClass">
        <ng-container #componentContainer></ng-container>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TabComponentLayout extends DefaultLayoutComponent<undefined> {
  protected override logName = TabLayoutName;
  protected readonly tabFormService = inject(FormService);
  public override componentDefinition?: TabFieldLayoutDefinitionFrame;

  protected get tabConfig(): TabFieldComponentConfigFrame {
    const component = this.formFieldCompMapEntry?.compConfigJson?.component;
    if (!component || !isTypeFieldDefinitionName<TabFieldComponentDefinitionFrame>(component, component.class)) {
      throw new Error(`Invalid tabConfig ${JSON.stringify(component)}`);
    }
    return component?.config || { tabs: [] };
  }

  protected get tabInstance(): TabComponent | null {
    const instance = this.formFieldCompMapEntry?.componentRef?.instance;

    // The tab component layout is created before the tab component,
    // so the component ref instance can be undefined.
    if (this.isTabComponent(instance)) {
      return instance;
    } else if (instance !== undefined) {
      // Warn if there is an instance, but it is not the expected instance.
      this.loggerService.warn(`${this.logName}: Expected instance to be TabComponent, but instance was:`, instance);
    }
    return null;
  }

  protected get resolvedLayoutConfig(): TabFieldLayoutConfig {
    const defaults = new TabFieldLayoutConfig();
    return {
      ...defaults,
      ...(this.componentDefinition?.config ?? {}),
    };
  }

  private isTabComponent(item: unknown): item is TabComponent {
    if (item === undefined || item === null) {
      return false;
    }

    const i = item as TabComponent;

    // Check for presence of the expected properties.
    // This used to use instanceof, but that was unreliable.
    const hasTabs = guessType(i.tabs) === 'array';
    const hasSelectedTabId = ['null', 'string'].includes(guessType(i.selectedTabId));
    const hasSelectTab = guessType(i.selectTab) === 'function';

    return hasTabs && hasSelectedTabId && hasSelectTab;
  }

  @HostBinding('id') get hostId(): string {
    return this.formFieldCompMapEntry?.compConfigJson?.name || '';
  }

  protected initialSelectionDone = false;

  protected override async setComponentReady(): Promise<void> {
    await super.setComponentReady();
    if (this.wrapperComponentRef) {
      this.wrapperComponentRef.location.nativeElement.style.flexGrow = '1';
    }
    try {
      if (
        !this.initialSelectionDone &&
        this.tabInstance &&
        this.tabInstance.tabs.length > 0 &&
        this.tabInstance.wrapperRefs.length === this.tabInstance.tabs.length &&
        this.tabInstance.selectedTabId
      ) {
        const tabId = this.tabInstance.selectedTabId;
        this.selectTab(tabId);
        this.initialSelectionDone = true;
      }
    } catch (error) {
      this.loggerService.error(`${this.logName}: Error during initial tab selection`, error);
    }
  }

  public selectTab(tabId: string) {
    const selectionResult = this.tabInstance?.selectTab(tabId);
    if (
      selectionResult &&
      (selectionResult.changed || selectionResult.errorType === TabSelectionErrorType.ALREADY_SELECTED)
    ) {
      this.loggerService.debug(`${this.logName}: Tab selection changed`, selectionResult);
      // remove the 'show active' classes from all tabs
      selectionResult.wrappers?.forEach((instance: FormBaseWrapperComponent<unknown>) => {
        instance.hostBindingCssClasses = this.resolvedLayoutConfig.tabPaneCssClass;
      });
      // add the 'show active' class to the selected tab
      if (selectionResult.selectedWrapper !== null && selectionResult.selectedWrapper !== undefined) {
        selectionResult.selectedWrapper.hostBindingCssClasses =
          `${this.resolvedLayoutConfig.tabPaneCssClass} ${this.resolvedLayoutConfig.tabPaneActiveCssClass}`.trim();
      }
    }
  }

  protected translateLabel(label?: string): string {
    return this.formService.translate(label);
  }

  protected moveTabFocus(event: KeyboardEvent, list: HTMLElement, index: number): void {
    if (event.key === 'Tab') {
      // Make the selected tab the starting point for native sequential focus, even after arrowing elsewhere.
      list.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
      return;
    }
    const vertical = this.resolvedLayoutConfig.buttonSectionAriaOrientation === 'vertical';
    const count = list.children.length;
    let next: number;
    switch (event.key) {
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      case vertical ? 'ArrowUp' : 'ArrowLeft':
        next = (index - 1 + count) % count;
        break;
      case vertical ? 'ArrowDown' : 'ArrowRight':
        next = (index + 1) % count;
        break;
      default:
        return;
    }
    event.preventDefault();
    (list.children.item(next) as HTMLButtonElement | null)?.focus();
  }
}

/**
 * Tab Component
 *
 * Manages the individual tab content/panes within the tab.
 *
 */
@Component({
  selector: 'redbox-form-tab',
  template: ` <ng-container #tabsContainer /> `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TabComponent extends FormFieldBaseComponent<undefined> {
  protected override logName = TabComponentName;
  tabs: TabContentFormComponentDefinitionFrame[] = [];
  private readonly selectedTab = signal<string | null>(null);
  get selectedTabId(): string | null {
    return this.selectedTab();
  }
  set selectedTabId(value: string | null) {
    this.selectedTab.set(value);
  }
  wrapperRefs: ComponentRef<FormBaseWrapperComponent<unknown>>[] = [];
  componentInstances: any[] = [];
  componentFormMapEntries: FormFieldCompMapEntry[] = [];
  @ViewChild('tabsContainer', { read: ViewContainerRef, static: true }) private tabsContainer!: ViewContainerRef;
  protected formService = inject(FormService);
  public override componentDefinition?: TabFieldComponentDefinitionFrame;

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected get tabConfig(): TabFieldComponentConfigFrame {
    return this.componentDefinition?.config || { tabs: [] };
  }

  protected override async initData() {
    // Authorization pruning preserves config indexes with empty placeholders.
    // They have no component/pane and must not become unnamed navigation tabs.
    this.tabs = (this.tabConfig.tabs ?? []).filter(tab => !!tab?.component);
  }

  /**
   * Initializes all tab wrappers, merges their form controls into the parent map, and selects an initial tab.
   *
   * - Defers tab selection until every tab is created and initialized to avoid flashes of content.
   * - If multiple tabs are configured with `selected: true`, the last one encountered wins; this behavior is intentional
   *   but may be reconsidered if a warning or first-selected preference is desired.
   * - Falls back to selecting the first tab when none are explicitly marked as selected.
   */
  protected override async setComponentReady(): Promise<void> {
    await this.untilViewIsInitialised();
    this.loggerService.debug(`${this.logName}: Initializing TabComponent with ${this.tabs.length} tabs.`);
    this.tabsContainer.clear();
    const configuredTabs = this.tabConfig.tabs ?? [];
    let selectedTabName = null;
    for (let index = 0; index < this.tabs.length; index++) {
      const tab = this.tabs[index];
      const configIndex = configuredTabs.indexOf(tab);
      const tabWrapperRef = this.tabsContainer.createComponent(FormBaseWrapperComponent<null>);
      // Keep positional names stable when an earlier tab has been pruned.
      tab.name = `${tab.name || configIndex}`;
      // Ensure tab is hidden immediately upon creation to prevent flash of content
      tabWrapperRef.instance.hostBindingCssClasses = 'd-none';
      tabWrapperRef.changeDetectorRef.detectChanges();

      const fieldMapDefEntry: FormFieldCompMapEntry = {
        componentClass: TabContentComponent,
        compConfigJson: tab,
        lineagePaths: this.formService.buildLineagePaths(this.formFieldCompMapEntry?.lineagePaths, {
          angularComponents: [tab?.name],
          layout: [`${tab?.name}-layout`],
          dataModel: [],
          // Compiled templates retain the original server-config index.
          formConfig: ['component', 'config', 'tabs', configIndex],
        }),
      };

      try {
        await tabWrapperRef.instance.initWrapperComponent(fieldMapDefEntry, false);
      } catch (error) {
        this.loggerService.error(`${this.logName}: Error initializing tab wrapper component`, error);
      }

      this.componentFormMapEntries.push(fieldMapDefEntry);
      this.wrapperRefs.push(tabWrapperRef);
      // append the tab's content pane together
      this.componentInstances.push(...(fieldMapDefEntry.component?.formFieldBaseComponents || []));
      // Merge the tab content `formControlMap` into the main model map
      if (fieldMapDefEntry.formControlMap && this.formFieldCompMapEntry != null) {
        if (this.formFieldCompMapEntry?.formControlMap == null) {
          this.formFieldCompMapEntry.formControlMap = {};
        }
        for (const [name, control] of Object.entries(fieldMapDefEntry.formControlMap)) {
          const existing = this.formFieldCompMapEntry.formControlMap[name];
          if (!existing || (this.isCompositeControl(control) && !this.isCompositeControl(existing))) {
            this.formFieldCompMapEntry.formControlMap[name] = control;
          }
        }
      }
      // Note: the last tab with `selected` true will take precedence
      if (tab.component?.config?.selected) {
        selectedTabName = tab.name;
      }
    }
    // A record link may request a particular tab (the legacy portal contract is
    // `?focusTabId=<tab name>`). Only honour it when it names a tab in this
    // container; malformed or unrelated values must not leave the form with no
    // selected tab.
    const requestedTabId = this.getFormComponent.getRequestParam('focusTabId');
    const requestedTabName =
      typeof requestedTabId === 'string' && this.tabs.some(tab => tab.name === requestedTabId) ? requestedTabId : null;

    // Note: selection is deferred to the layout component to avoid flashes and incorrect display of content. For now, we just set the selectedTabId here for the layout to pick up.
    // This will select the first tab if none are marked as selected.
    this.selectedTabId = requestedTabName ?? selectedTabName ?? this.tabs[0]?.name ?? null;
    await super.setComponentReady();
  }

  public selectTab(tabId: string): TabSelectionResult {
    this.loggerService.debug(`${this.logName}: Selecting tab with ID: ${tabId}`);
    const selectionResult: TabSelectionResult = {
      changed: false,
      errorType: TabSelectionErrorType.NONE,
      selectedWrapper: null,
      wrappers: this.wrapperRefs.map(ref => ref.instance),
    };
    if (tabId === this.selectedTabId) {
      this.loggerService.warn(`${this.logName}: Tab with ID ${tabId} is already selected.`);
      const alreadySelected = this.wrapperRefs.find(
        ref => ref.instance.formFieldCompMapEntry?.compConfigJson?.name === tabId
      );
      if (alreadySelected) this.applyTabPaneClasses(alreadySelected);
      selectionResult.errorType = TabSelectionErrorType.ALREADY_SELECTED;
      selectionResult.selectedWrapper = alreadySelected ? alreadySelected.instance : null;
      return selectionResult;
    }
    const tab = this.tabs.find(t => t.name === tabId);
    if (!tab) {
      this.loggerService.error(`${this.logName}: Tab with ID ${tabId} not found.`);
      selectionResult.errorType = TabSelectionErrorType.INVALID_TAB;
      return selectionResult;
    }
    const wrapperInst = _find(this.wrapperRefs, (ref: ComponentRef<FormBaseWrapperComponent<unknown>>) => {
      return ref.instance.formFieldCompMapEntry?.compConfigJson?.name === tabId;
    });
    if (!wrapperInst) {
      this.loggerService.warn(`${this.logName}: Wrapper instance not found for tab ID: ${tabId}`);
      selectionResult.errorType = TabSelectionErrorType.INVALID_TAB;
      return selectionResult;
    }

    this.selectedTabId = tabId;
    this.tabs.forEach(currentTab => {
      if (currentTab.component?.config) {
        currentTab.component.config.selected = currentTab.name === tabId;
      }
    });
    this.applyTabPaneClasses(wrapperInst);
    selectionResult.changed = true;
    selectionResult.selectedWrapper = wrapperInst.instance;
    return selectionResult;
  }

  public panelKey(index: number): string | undefined {
    const instance = this.wrapperRefs[index]?.instance.formFieldCompMapEntry?.componentRef?.instance;
    return instance instanceof TabContentComponent ? instance.panelKey : (this.tabs[index]?.name ?? undefined);
  }

  private applyTabPaneClasses(selectedWrapperRef: ComponentRef<FormBaseWrapperComponent<unknown>>): void {
    this.wrapperRefs.forEach(wrapperRef => {
      const isSelected = wrapperRef === selectedWrapperRef;
      const paneCssClasses = this.getPaneCssClasses();
      wrapperRef.instance.hostBindingCssClasses = isSelected
        ? `${paneCssClasses.tabPaneCssClass} ${paneCssClasses.tabPaneActiveCssClass}`.trim()
        : paneCssClasses.tabPaneCssClass;
      wrapperRef.changeDetectorRef.detectChanges();
      const panel = wrapperRef.instance.formFieldCompMapEntry?.componentRef?.instance;
      if (panel instanceof TabContentComponent) panel.setPanelSelected(isSelected);
    });
  }

  private getPaneCssClasses(): { tabPaneCssClass: string; tabPaneActiveCssClass: string } {
    const defaults = new TabFieldLayoutConfig();
    const layoutRef = this.formFieldCompMapEntry?.layoutRef;
    const layoutConfig = (layoutRef?.instance as TabComponentLayout | undefined)?.componentDefinition?.config;
    return {
      tabPaneCssClass: layoutConfig?.tabPaneCssClass ?? defaults.tabPaneCssClass ?? '',
      tabPaneActiveCssClass: layoutConfig?.tabPaneActiveCssClass ?? defaults.tabPaneActiveCssClass ?? '',
    };
  }

  public override get formFieldBaseComponents(): FormFieldBaseComponent<unknown>[] {
    return this.componentInstances;
  }

  public override get formFieldCompMapEntries(): FormFieldCompMapEntry[] {
    return this.componentFormMapEntries;
  }

  public get activeTabId(): string | null {
    return this.selectedTabId;
  }

  private isCompositeControl(control: AbstractControl): boolean {
    return control instanceof FormArray || control instanceof FormGroup;
  }

  @HostBinding('id') get hostId(): string {
    return `${this.name}_tab-content`;
  }
}

/**
 * TabContent Component.
 *
 * Manages the content area of a tab.
 */
@Component({
  selector: 'redbox-form-tab-content',
  host: { role: 'tabpanel', '[attr.aria-labelledby]': "panelKey + '-tab-button'" },
  template: `
    @if (formService.isDraftPreview && tab?.layout?.config?.buttonLabel; as label) {
      <h2 class="visually-hidden" [innerHTML]="formService.translate(label)"></h2>
    }
    <ng-container #componentContainer></ng-container>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TabContentComponent extends FormFieldBaseComponent<undefined> {
  protected override logName = TabContentComponentName;
  public override componentDefinition?: TabContentFieldComponentDefinitionFrame;
  tab?: TabContentFormComponentDefinitionFrame;
  panelKey = '';
  @ViewChild('componentContainer', {
    read: ViewContainerRef,
    static: false,
  })
  componentsDefinitionsContainerRef?: ViewContainerRef;
  protected formService = inject(FormService);
  componentRefs: ComponentRef<FormBaseWrapperComponent<unknown>>[] = [];
  private componentInstances: any[] = [];
  protected formDefMap?: FormComponentsMap;
  private readonly panel = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly destroyRef = inject(DestroyRef);
  private panelObserver?: MutationObserver;

  setPanelSelected(selected: boolean): void {
    this.panelObserver?.disconnect();
    this.panelObserver = undefined;
    if (!selected) {
      this.panel.removeAttribute('tabindex');
      return;
    }

    const refresh = () => {
      const controls = this.panel.querySelectorAll<HTMLElement>(
        'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, [tabindex], [contenteditable]'
      );
      const hasTabStop = Array.from(controls).some(
        control =>
          (control.tabIndex >= 0 ||
            (control.tabIndex === -1 && !control.hasAttribute('tabindex') && control.isContentEditable)) &&
          !control.matches(':disabled') &&
          !control.closest('[inert], [hidden]') &&
          control.getClientRects().length &&
          getComputedStyle(control).visibility === 'visible'
      );
      if (hasTabStop) this.panel.removeAttribute('tabindex');
      else if (this.panel.tabIndex !== 0) this.panel.tabIndex = 0;
    };

    const observer = new MutationObserver(refresh);
    this.panelObserver = observer;
    observer.observe(this.panel, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'hidden',
        'inert',
        'disabled',
        'tabindex',
        'href',
        'type',
        'open',
        'contenteditable',
      ],
    });
    for (let parent = this.panel.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert'] });
    }
    refresh();
  }

  constructor() {
    super();
    this.destroyRef.onDestroy(() => this.panelObserver?.disconnect());
  }

  protected override async initData() {
    const formCompDef = this.formFieldCompMapEntry?.compConfigJson;
    if (
      isTypeFormComponentDefinitionName<TabContentFormComponentDefinitionFrame>(formCompDef, TabContentComponentName)
    ) {
      this.tab = formCompDef;
      if (!this.tab) {
        this.loggerService.error(`${this.logName}: No tab defined in component configuration.`);
        return;
      }
      // Tab names are local to their tab set. Keep the first panel's existing ID
      // and disambiguate later panels with the same name.
      const base = this.tab.name ?? '';
      this.panelKey = base;
      for (let suffix = 2; ; suffix++) {
        const existing = this.panel.ownerDocument.getElementById(this.hostId);
        if (!existing || existing === this.panel) break;
        this.panelKey = base + '-' + suffix;
      }
    }
  }

  protected override async setComponentReady(): Promise<void> {
    await this.untilViewIsInitialised();
    if (this.componentsDefinitionsContainerRef === null || this.componentsDefinitionsContainerRef === undefined) {
      throw new Error(`${this.logName}: componentsDefinitionsContainer is not defined.`);
    }
    const formConfig = this.formComponentRef.formDefMap?.formConfig;
    const formComponentName = this.formFieldCompMapEntry?.compConfigJson?.name ?? '';
    const compFormConfig: FormConfigFrame = {
      name: `form-config-generated-tab-${formComponentName}`,
      componentDefinitions: this.tab?.component?.config?.componentDefinitions || [],
      defaultComponentConfig: formConfig?.defaultComponentConfig,
      // Use the current enabledValidationGroups for creating the component.
      // Subsequent updates will use the FormComponent's enabledValidationGroups property.
      enabledValidationGroups: this.formComponentRef.enabledValidationGroups,
      validationGroups: this.formComponentRef.validationGroups,
    };

    const parentLineagePaths = this.formService.buildLineagePaths(this.formFieldCompMapEntry?.lineagePaths, {
      angularComponents: [],
      layout: [],
      dataModel: [],
      formConfig: ['component', 'config', 'componentDefinitions'],
    });
    this.formDefMap = await this.formService.createFormComponentsMap(compFormConfig, parentLineagePaths);
    this.inheritReadonly(this.formDefMap.components);
    if (this.formDefMap !== null && this.formDefMap != undefined) {
      for (const formFieldDef of this.formDefMap.components) {
        const componentRef = this.componentsDefinitionsContainerRef.createComponent(FormBaseWrapperComponent<unknown>);
        await componentRef.instance.initWrapperComponent(formFieldDef);
        this.componentRefs.push(componentRef);
        this.componentInstances.push(componentRef.instance?.componentRef?.instance);
      }

      const groupedByNameMap = this.formService.groupComponentsByName(this.formDefMap);
      if (this.formFieldCompMapEntry !== null && this.formFieldCompMapEntry !== undefined) {
        // Populate the `formControlMap` with the controls of the content components.
        this.formFieldCompMapEntry.formControlMap = groupedByNameMap.withFormControl;
      }
    }

    this.loggerService.debug(`${this.logName}: TabContentComponent is ready for tab: ${this.tab?.name}.`);
    await super.setComponentReady();
  }

  protected get formComponentRef(): FormComponent {
    return this.formComponent;
  }

  public override get formFieldBaseComponents(): FormFieldBaseComponent<unknown>[] {
    return this.componentInstances;
  }

  public override get formFieldCompMapEntries(): FormFieldCompMapEntry[] {
    return this.formDefMap?.components || [];
  }

  @HostBinding('id') get hostId(): string {
    return this.panelKey + '-tab-content';
  }
}

/**
 * Represents the error types that can occur during tab selection.
 */
export enum TabSelectionErrorType {
  NONE,
  INVALID_TAB,
  ALREADY_SELECTED,
}

/**
 * Represents the result of a tab selection change.
 */
export interface TabSelectionResult {
  changed: boolean;
  selectedWrapper: FormBaseWrapperComponent<unknown> | null;
  wrappers: FormBaseWrapperComponent<unknown>[] | null;
  errorType: TabSelectionErrorType;
}
