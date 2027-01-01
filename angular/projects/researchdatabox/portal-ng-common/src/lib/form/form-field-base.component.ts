import { isActiveRequiredRule } from '@researchdatabox/sails-ng-common';
import { FormFieldModel, ModifyOptions } from './base.model';
import { FormControl } from '@angular/forms';
import {
  Directive,
  HostBinding,
  ViewChild,
  signal,
  inject,
  TemplateRef,
  ViewContainerRef,
  ComponentRef,
  AfterViewInit,
  effect,
  EffectRef,
  Injector,
  ApplicationRef,
  DestroyRef,
  ChangeDetectorRef,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { LoggerService } from '../logger.service';
import { isEmpty as _isEmpty, get as _get, set as _set } from 'lodash-es';
import { UtilityService } from '../utility.service';
import type {
  FormComponentDefinitionFrame,
  LineagePaths,
  JSONataQuerySourceProperty,
  FormExpressionsConfigOutline,
  FormFieldComponentOrLayoutDefinition,
  FormValidatorComponentErrors,
} from '@researchdatabox/sails-ng-common';
import { FormFieldComponentStatus, toBoolean } from '@researchdatabox/sails-ng-common/runtime';

export interface FormFieldFocusRequestOptions {
  scroll?: boolean;
  scrollOptions?: ScrollIntoViewOptions;
}

let nextLabelableControlId = 0;

/**
 * Base class for form components. Data binding to a form field is optional.
 *
 * Notes:
 *  - No 'field' property to enforce type safety, i.e. avoid `any`
 *
 */
@Directive()
export class FormFieldBaseComponent<ValueType> implements AfterViewInit {
  protected logName: string = 'FormFieldBaseComponent';
  public name: string | null = '';
  public className: string = '';
  public model?: FormFieldModel<ValueType>;
  public componentDefinition?: FormFieldComponentOrLayoutDefinition;
  public formFieldCompMapEntry?: FormFieldCompMapEntry;
  private readonly runtimeReadonly = signal(false);
  private readonly authoredReadonlyChanged = signal(0);
  private readonly hostBindingCssClassesValue = signal<string | undefined>(undefined);

  public get hostBindingCssClasses(): string | undefined {
    return this.hostBindingCssClassesValue();
  }

  public set hostBindingCssClasses(value: string | undefined) {
    this.hostBindingCssClassesValue.set(value);
  }
  // The status of the component
  public status = signal<FormFieldComponentStatus>(FormFieldComponentStatus.INIT);

  @ViewChild('beforeContainer', { read: ViewContainerRef, static: false }) protected beforeContainer!: ViewContainerRef;
  @ViewChild('afterContainer', { read: ViewContainerRef, static: false })
  protected afterContainer?: ViewContainerRef | null;

  public expressions: any = {};

  /** The layout and input share one runtime map entry, including repeated fields. */
  public get labelableControlId(): string | undefined {
    const entry = this.formFieldCompMapEntry;
    const component = entry?.compConfigJson.component;
    if (
      !entry ||
      (component?.class !== 'SimpleInputComponent' && component?.class !== 'TextAreaComponent') ||
      (component.class === 'SimpleInputComponent' &&
        component.config &&
        'type' in component.config &&
        component.config.type === 'hidden')
    )
      return undefined;
    return (entry.labelableControlId ??= `redbox-input-${nextLabelableControlId++}`);
  }

  protected utilityService = inject(UtilityService);
  protected loggerService: LoggerService = inject(LoggerService);
  private readonly viewReadyInjector: Injector = inject(Injector);
  private readonly fieldDestroyRef = inject(DestroyRef);
  private readonly fieldChangeDetectorRef = inject(ChangeDetectorRef, { optional: true });
  private controlRenderSubscription?: Subscription;

  /**
   * For obtaining a reference to the FormComponent instance.
   * @private
   */
  private readonly appRef = inject(ApplicationRef);
  /**
   * Cache the reference to the FormComponent instance.
   * @private
   */
  private formComponentFromAppRef: any;

  /**
   * This method is called to initialize the component with the provided configuration.
   *
   * The framework expects the method to prepare the component for rendering, and at minimum, should prepare:
   *
   * - Any external/remote data sources
   * - The model responsible for the data binding
   * - Any static or dynamic styling or layout information, including CSS classes
   * - Any event handlers
   *
   * For more advanced use cases, override method to define the component init behavior. Just don't forget to call 'super.setComponentReady()' or change the status manually, when the component is ready.
   *
   * @param formFieldCompMapEntry
   */
  async initComponent(formFieldCompMapEntry: FormFieldCompMapEntry | null | undefined): Promise<void> {
    if (!formFieldCompMapEntry) {
      throw new Error(`${this.logName}: cannot initialise component because formFieldCompMapEntry was invalid.`);
    }
    try {
      // Create a method that children can override to set their own properties
      this.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
      // Layout templates may have been checked before their configuration arrived.
      this.requestRender();
      await this.initData();
      this.controlRenderSubscription?.unsubscribe();
      // Reactive forms do not notify OnPush views. Include touched/pristine and
      // validity changes as well as values, and stop observing destroyed fields.
      this.controlRenderSubscription = this.model?.formControl?.events
        .pipe(takeUntilDestroyed(this.fieldDestroyRef))
        .subscribe(() => this.requestRender());
      await this.initLayout();
      await this.initEventHandlers();
      // Create a method that children can override to prepare their state.
      await this.setComponentReady();
    } catch (error) {
      this.loggerService.error(
        `${this.logName}: initialise component failed for '${this.name}': ${error?.toString()}`,
        error
      );
      this.status.set(FormFieldComponentStatus.ERROR);
    } finally {
      this.requestRender();
    }
  }

  /** Notify the dynamically created field and its layout after async or external changes. */
  public requestRender(): void {
    if (this.fieldDestroyRef.destroyed) {
      return;
    }
    this.fieldChangeDetectorRef?.markForCheck();
    this.formFieldCompMapEntry?.component?.fieldChangeDetectorRef?.markForCheck();
    this.formFieldCompMapEntry?.layout?.fieldChangeDetectorRef?.markForCheck();
  }

  protected setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry) {
    if (!formFieldCompMapEntry) {
      throw new Error(`${this.logName}: cannot set component properties because formFieldCompMapEntry was invalid.`);
    }
    this.formFieldCompMapEntry = formFieldCompMapEntry;

    const name = this.formFieldConfigName();
    this.loggerService.debug(`${this.logName}: Initialise component for '${name}'.`, this.formFieldCompMapEntry);
    this.className = name;

    this.formFieldCompMapEntry.component = this;
    // TODO: use type narrowing instead of type assertion.
    this.model = this.formFieldCompMapEntry?.model as FormFieldModel<ValueType>;
    this.componentDefinition = this.formFieldCompMapEntry.compConfigJson?.component;
    this.expressions = this.formFieldCompMapEntry.compConfigJson?.expressions;
    this.runtimeReadonly.set(
      this.formFieldCompMapEntry.compConfigJson.expressions?.some(
        ({ config }: FormExpressionsConfigOutline) =>
          'target' in config &&
          config.target === 'field.readonly' &&
          'initialReadonly' in config &&
          config.initialReadonly === true
      ) ?? false
    );
    if (this.formFieldCompMapEntry.compConfigJson?.name) {
      this.name = this.formFieldCompMapEntry.compConfigJson.name;
    }

    // If the component is disabled, set the component to disabled again, after the model is available.
    // This allows components that have to link their model disabled property to
    // be initialised in the correct state.
    const isComponentDisabled = this.isDisabled;
    if (isComponentDisabled) {
      this.setDisabled(isComponentDisabled, { emitEvent: false, onlySelf: true });
    }
  }

  ngAfterViewInit() {
    this.loggerService.debug(`${this.logName}: View has initialised`, this.formFieldCompMapEntry);
    const s = this.status();
    // Gating the status update in case the component has been set to something else beforehand.
    if (s === FormFieldComponentStatus.INIT) {
      this.status.set(FormFieldComponentStatus.INIT_VIEW_READY);
    }
  }

  public viewInitialised(): boolean {
    return (
      this.status() === FormFieldComponentStatus.INIT_VIEW_READY || this.status() === FormFieldComponentStatus.READY
    );
  }

  public getBooleanProperty(name: string, defaultValue: boolean): boolean {
    return _get(this.componentDefinition?.config, name, defaultValue);
  }

  public getStringProperty(name: string): string {
    return _get(this.componentDefinition?.config, name, '');
  }

  public setProperty(name: string, value: unknown): void {
    // TODO: Can (and should) the name be restricted to only known / available properties?
    if (this.componentDefinition?.config) {
      if (name === 'disabled') {
        this.setDisabled(toBoolean(value));
      } else {
        if (name === 'readonly') value = toBoolean(value);
        const currentValue = _get(this.componentDefinition?.config, name);
        if (currentValue !== value) {
          _set(this.componentDefinition.config, name, value);
          if (name === 'readonly') this.authoredReadonlyChanged.update(version => version + 1);
          this.requestRender();
        }
      }
    }
  }

  get isVisible(): boolean {
    return this.componentDefinition?.config?.visible ?? true;
  }

  public setRuntimeReadonly(value: boolean): void {
    this.runtimeReadonly.set(value);
    this.requestRender();
  }

  get hasReadonlyLock(): boolean {
    this.authoredReadonlyChanged();
    return (
      this.formFieldCompMapEntry?.viewMode === true ||
      this.runtimeReadonly() ||
      toBoolean(this.componentDefinition?.config?.readonly) ||
      (this.formFieldCompMapEntry?.parentReadonly?.() ?? false)
    );
  }

  get isReadonly(): boolean {
    return this.hasReadonlyLock || (this.model?.isDisabled ?? false);
  }

  protected inheritReadonly(entries: FormFieldCompMapEntry[]): void {
    const parentReadonly = () => this.hasReadonlyLock;
    for (const entry of entries) entry.parentReadonly = parentReadonly;
  }

  /**
   * Get whether this component is disabled or not.
   */
  public get isDisabled(): boolean {
    return this.componentDefinition?.config?.disabled ?? false;
  }

  /**
   * Set this component to be disabled or enabled. Also updates the model.
   *
   * If a component needs to manage the model differently,
   * override this method in the component class.
   *
   * NOTE: Do not use isDisabled for HTML elements that are associated with an angular formControl.
   *       The formControl sets the disabled state on the HTML element DOM.
   *       This means that `[disabled]="isDisabled"` cannot be used together with `[formControl]="formControl"`.
   *
   * @param disabled True for disabled, false for enabled.
   * @param opts The modify options.
   */
  public setDisabled(disabled: boolean, opts?: ModifyOptions) {
    const isConfigDisabled = this.componentDefinition?.config?.disabled ?? false;
    const isModelDisabled = this?.model?.isDisabled ?? false;
    const hasFormControl = !!this.model?.formControl;
    if (hasFormControl && isConfigDisabled !== isModelDisabled) {
      this.loggerService.warn(
        `${this.logName}: component config disabled value '${isConfigDisabled}' does not match model disabled value '${isModelDisabled}'.`
      );
    }

    if (this.componentDefinition?.config) {
      this.componentDefinition.config.disabled = disabled;
    }
    this.model?.setDisabled(disabled, opts);
    this.requestRender();
  }

  get label(): string {
    return this.componentDefinition?.config?.label ?? '';
  }

  get layoutLabelId(): string | null {
    const entry = this.formFieldCompMapEntry;
    const path = entry?.lineagePaths?.angularComponentsJsonPointer;
    const layout = entry?.compConfigJson.layout;
    // Repeatable rows supply the input's accessible name directly because their layout has no label element.
    return layout?.class !== 'RepeatableElementLayout' && layout?.config?.label && path
      ? 'rb-field-label-' + encodeURIComponent(path)
      : null;
  }

  get layoutErrorId(): string | null {
    const entry = this.formFieldCompMapEntry;
    const path = entry?.lineagePaths?.angularComponentsJsonPointer;
    const layout = entry?.compConfigJson.layout?.class;
    return path && (layout === 'DefaultLayout' || layout === 'InlineLayout' || layout === 'RepeatableElementLayout')
      ? 'rb-field-errors-' + encodeURIComponent(path)
      : null;
  }

  get layoutErrorDescription(): string | null {
    return !this.formFieldCompMapEntry?.viewMode && this.model?.formControl?.errors ? this.layoutErrorId : null;
  }

  get accessibleFieldLabel(): string {
    return (
      this.formFieldCompMapEntry?.compConfigJson.layout?.config?.label ||
      this.label ||
      this.formFieldCompMapEntry?.repeatableItemLabel ||
      this.name ||
      ''
    );
  }

  /**
   * Get the FormComponent from the ApplicationRef components array.
   * @protected
   */
  protected get formComponent(): any {
    if (this.formComponentFromAppRef === undefined) {
      const components = this.appRef?.components;
      if (!components || components.length < 1) {
        throw new Error(`ApplicationRef contained no components, so cannot get FormComponent: ${components}.`);
      }

      const formComponent = components[0];
      if (!formComponent?.instance?.appName?.startsWith('Form::')) {
        throw new Error(`First component in ApplicationRef does not appear to be the FormComponent: ${formComponent}.`);
      }

      this.formComponentFromAppRef = formComponent;
    }
    const result = this.formComponentFromAppRef?.instance;
    return result;
  }

  /**
   * Retrieve or compute any data needed for the component.
   */
  protected async initData() {}
  /**
   * Prepare any layout-specific information, including CSS classes.
   */
  protected async initLayout() {
    this.initHostBindingCssClasses();
  }
  /**
   * Prepare the event handlers for this component.
   */
  protected async initEventHandlers() {}
  /**
   * Prepare the CSS classes for the host element.
   */
  protected initHostBindingCssClasses() {
    // If the component definition has default CSS classes, use them.
    if (this.componentDefinition?.config?.hostCssClasses !== undefined) {
      if (typeof this.componentDefinition.config.hostCssClasses === 'string') {
        // this.hostBindingCssClasses = { [this.componentDefinition.config.hostCssClasses]: true };
        this.hostBindingCssClasses = this.componentDefinition.config.hostCssClasses;
      }
    } else {
      if (this.componentDefinition?.config?.defaultComponentCssClasses) {
        if (typeof this.componentDefinition.config?.defaultComponentCssClasses === 'string') {
          // this.hostBindingCssClasses = { [this.componentDefinition.config?.defaultComponentCssClasses]: true };
          this.hostBindingCssClasses = this.componentDefinition.config?.defaultComponentCssClasses;
        } else {
          // Assuming it's already in the desired { [key: string]: boolean } format
          // this.hostBindingCssClasses = this.config.defaultComponentCssClasses;
        }
      } else {
        this.hostBindingCssClasses = undefined; // No default classes provided
        // this.hostBindingCssClasses = {}; // Initialize as empty object if no default classes
      }
    }
  }

  /**
   * The FormControl instance for this field.
   */
  get formControl(): FormControl<ValueType> {
    const control = this.model?.formControl;
    if (!control) {
      // Return a dummy control or throw, depending on desired behavior
      throw new Error(`${this.logName}: could not get form control from model for '${this.formFieldConfigName()}'.`);
    }
    // TODO: use type narrowing instead of type assertion.
    return control as FormControl<ValueType>;
  }

  get isRequired(): boolean {
    return (
      !this.formFieldCompMapEntry?.viewMode &&
      ((this.model?.blockingValidators() ?? this.model?.validators)?.some(isActiveRequiredRule) ?? false)
    );
  }

  get isValid(): boolean {
    return !!this.formFieldCompMapEntry?.viewMode || Object.keys(this.formControl?.errors ?? {}).length === 0;
  }

  protected get visibleValidationErrors(): FormValidatorComponentErrors[] | undefined {
    const entry = this.formFieldCompMapEntry;
    if (!entry?.model?.formControl) return undefined;
    return this.formComponent?.getVisibleFieldValidationErrors?.(entry);
  }

  /** Inline feedback waits for touch or a revealed failure. */
  get showValidationErrors(): boolean {
    return this.model?.formControl?.touched === true || (this.visibleValidationErrors?.length ?? 0) > 0;
  }

  get showInvalidState(): boolean {
    const errors = this.visibleValidationErrors;
    return errors ? errors.length > 0 : this.showValidationErrors && !this.isValid;
  }

  get showValidIndicator(): boolean {
    return this.getBooleanProperty('showValidIndicator', false);
  }

  get showValidState(): boolean {
    return !this.formFieldCompMapEntry?.viewMode && this.showValidIndicator && this.isValid && !this.showInvalidState;
  }

  // Use @HostBinding to bind to the host element's class attribute
  // This getter returns an object similar to what you'd pass to [ngClass]
  @HostBinding('class') public get hostClasses() {
    return this.hostBindingCssClasses;
  }

  /**
   * Get the template reference for the specified template name.
   *
   * @param templateName - The name of the template to retrieve.
   * @returns The TemplateRef instance or null if not found.
   */
  getTemplateRef(templateName: string): TemplateRef<any> | null {
    return this.formFieldCompMapEntry?.componentTemplateRefMap?.[templateName] ?? null;
  }
  /**
   * Convenience method to check if a template reference exists for the specified template name.
   */
  hasTemplateRef(templateName: string): boolean {
    return !_isEmpty(this.getTemplateRef(templateName));
  }

  /**
   * Set the component status to READY.
   */
  protected async setComponentReady() {
    this.loggerService.debug(
      `${this.logName}: At setComponentReady for component '${this.formFieldConfigName()}'`,
      this.formFieldCompMapEntry
    );
    this.status.set(FormFieldComponentStatus.READY);
  }

  isStatusReady(): boolean {
    return this.status() === FormFieldComponentStatus.READY;
  }

  protected untilViewIsInitialised(): Promise<void> {
    if (this.viewInitialised()) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      let effectRef: EffectRef | undefined;
      const timeout = setTimeout(() => {
        effectRef?.destroy();
        reject('Timeout waiting for untilViewIsInitialised');
      }, 2000);

      effectRef = effect(
        () => {
          if (this.viewInitialised()) {
            clearTimeout(timeout);
            effectRef?.destroy();
            resolve();
          }
        },
        { injector: this.viewReadyInjector }
      );
    });
  }

  /**
   * Get the child form field components.
   */
  public get formFieldBaseComponents(): FormFieldBaseComponent<unknown>[] {
    return [];
  }

  /**
   * Get the child form field component map entries.
   */
  public get formFieldCompMapEntries(): FormFieldCompMapEntry[] {
    return [];
  }

  public formFieldConfigName(defaultName?: string) {
    return this.utilityService.formFieldConfigName(this.formFieldCompMapEntry, defaultName);
  }

  public requestFocus(options: FormFieldFocusRequestOptions = {}): boolean {
    const target = this.getFocusTargetElement();
    if (!target) {
      return false;
    }

    const shouldScroll = options.scroll ?? true;
    if (shouldScroll && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView(
        options.scrollOptions ?? {
          behavior: 'smooth',
          block: 'center',
        }
      );
    }

    if (typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  protected getFocusTargetElement(): HTMLElement | null {
    const nativeElement =
      this.formFieldCompMapEntry?.componentRef?.location?.nativeElement ??
      this.formFieldCompMapEntry?.layoutRef?.location?.nativeElement;

    if (!(nativeElement instanceof HTMLElement)) {
      return null;
    }

    const focusable = nativeElement.querySelector(
      'input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled]),a[href]:not([disabled]),[tabindex]:not([tabindex="-1"])'
    );
    return focusable instanceof HTMLElement ? focusable : nativeElement;
  }
}

/**
 * The complete metadata data structure describing a form field component, including the necessary constructors to create and init the component and model.
 *
 * @export
 * @interface FormFieldCompMapEntry
 */
export interface FormFieldCompMapEntry {
  labelSuffix?: string;
  /** Runtime DOM identity only; never part of form config or record metadata. */
  labelableControlId?: string;
  name?: string;
  modelClass?: typeof FormFieldModel<unknown>;
  layoutClass?: typeof FormFieldBaseComponent<unknown>;
  componentClass?: typeof FormFieldBaseComponent<unknown>;
  compConfigJson: FormComponentDefinitionFrame;
  model?: FormFieldModel<unknown>;
  component?: FormFieldBaseComponent<unknown>;
  componentRef?: ComponentRef<FormFieldBaseComponent<unknown>>;
  layout?: FormFieldBaseComponent<unknown>;
  layoutRef?: ComponentRef<FormFieldBaseComponent<unknown>>;
  componentTemplateRefMap?: { [key: string]: TemplateRef<unknown> };
  // optional control map to support 'container' like components that don't have a model themselves
  formControlMap?: { [key: string]: FormControl };
  lineagePaths?: LineagePaths;
  repeatableItemLabel?: string;
  expressions?: FormExpressionsConfigOutline[];
  parentReadonly?: () => boolean;
  viewMode?: boolean;
}

/** Specialised interface for querying. */
export interface JSONataClientQuerySourceProperty extends JSONataQuerySourceProperty {
  // Placeholder for additional client-specific properties can be added here in the future
}
