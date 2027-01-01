import type { FormComponentDefinitionOutline } from '@researchdatabox/sails-ng-common';
import {
  Component,
  Type,
  Input,
  ViewChild,
  OnDestroy,
  inject,
  Injector,
  Signal,
  HostBinding,
  ChangeDetectionStrategy,
  DestroyRef,
} from '@angular/core';
import { FormBaseWrapperDirective } from './base-wrapper.directive';

import { set as _set, get as _get } from 'lodash-es';
import { FormFieldBaseComponent, FormFieldCompMapEntry } from '@researchdatabox/portal-ng-common';
import {
  KeyValueStringNested,
  FormFieldComponentStatus,
  FormConstructionError,
  PublishDataLocationRefreshComponentName,
  RecordMetadataRetrieverComponentName,
} from '@researchdatabox/sails-ng-common';
import { FormComponentEventBus } from '../form-state/events/form-component-event-bus.service';
import { FormComponentValueChangeEventProducer } from '../form-state/events/form-component-change-event-producer';
import { FormComponentValueChangeEventConsumer } from '../form-state/events/form-component-change-event-consumer';
import { FormComponentSyncSourceEventConsumer } from '../form-state/events/form-component-sync-source-event-consumer';
import { FormComponentUIAttributeChangeEventProducer } from '../form-state/events/form-component-ui-attribute-change-event-producer';
import { FormComponentUIAttributeChangeEventConsumer } from '../form-state/events/form-component-ui-attribute-change-event-consumer';
import { FormComponentItemSelectEventProducer } from '../form-state/events/form-component-item-select-event-producer';
import { FormComponentItemSelectEventConsumer } from '../form-state/events/form-component-item-select-event-consumer';
import { FormComponent } from '../form.component';
import { FormService } from '../form.service';

const VALUE_CHANGE_CONSUMER_EXCLUDED_COMPONENTS = new Set<string>([
  RecordMetadataRetrieverComponentName,
  PublishDataLocationRefreshComponentName,
]);

/**
 * Form Component Wrapper.
 *
 * This component is used to instantiate a form field based on the provided configuration.
 * It is meant to be a a thin wrapper around the individual form component,
 * offering the FormComponent and layout components an abstraction,
 * rather than individual components.
 *
 * For simplicity, the wrapper component extends the FormFieldBaseComponent,
 * which provides the basic functionality for form components.
 *
 * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
 *
 */
@Component({
  selector: 'redbox-form-base-wrapper',
  template: `
    <ng-template redboxFormBaseWrapper></ng-template>
    @if (renderProvenanceBadge && metadataPointer) {
      <redbox-generation-provenance-badge [metadataPointer]="metadataPointer" />
    }

    @if (usesSampleVocabulary) {
      <p class="small text-muted">{{ 'form-preview-sample-results' | i18next }}</p>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class FormBaseWrapperComponent<ValueType> extends FormFieldBaseComponent<ValueType> implements OnDestroy {
  protected override logName = 'FormBaseWrapperComponent';
  @Input() componentClass?: typeof FormFieldBaseComponent<ValueType>;
  @Input() defaultComponentConfig?: KeyValueStringNested = null;
  public renderProvenanceBadge = false;

  @ViewChild(FormBaseWrapperDirective, { static: true }) formFieldDirective!: FormBaseWrapperDirective;

  private readonly formService = inject(FormService);
  protected get usesSampleVocabulary(): boolean {
    const component = this.formFieldCompMapEntry?.compConfigJson.component;
    const config = component?.config;
    return (
      this.formService.isDraftPreview &&
      !!config &&
      'vocabRef' in config &&
      !!config.vocabRef &&
      ['DropdownInputComponent', 'CheckboxInputComponent', 'RadioInputComponent', 'CheckboxTreeComponent'].includes(
        component?.class ?? ''
      ) &&
      !this.formFieldCompMapEntry?.layoutRef
    );
  }

  private readonly eventBus = inject(FormComponentEventBus);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly valueChangeEventProducer = new FormComponentValueChangeEventProducer(this.eventBus);
  private readonly valueChangeEventConsumer = new FormComponentValueChangeEventConsumer(this.eventBus);
  private readonly syncSourceEventConsumer = new FormComponentSyncSourceEventConsumer(this.eventBus);
  private readonly uiAttributeChangeEventProducer = new FormComponentUIAttributeChangeEventProducer(this.eventBus);
  private readonly uiAttributeChangeEventConsumer = new FormComponentUIAttributeChangeEventConsumer(this.eventBus);
  private readonly itemSelectEventProducer = new FormComponentItemSelectEventProducer(this.eventBus);
  private readonly itemSelectEventConsumer = new FormComponentItemSelectEventConsumer(this.eventBus);

  public get componentRef() {
    return this.formFieldCompMapEntry?.layoutRef || this.formFieldCompMapEntry?.componentRef || null;
  }

  public get metadataPointer(): string {
    const path = this.formFieldCompMapEntry?.lineagePaths?.dataModel ?? [];
    return path.length > 0
      ? `/${path.map(part => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`
      : '';
  }

  @HostBinding('attr.data-metadata-pointer')
  public get hostMetadataPointer(): string | null {
    return this.metadataPointer || null;
  }

  @HostBinding('attr.data-form-field')
  get hostFieldName(): string | null {
    return this.formFieldCompMapEntry?.compConfigJson?.name ?? null;
  }

  @HostBinding('attr.data-form-field-path')
  get hostFieldPath(): string | null {
    const lineage = this.formFieldCompMapEntry?.lineagePaths?.angularComponents;
    return this.formService.isDraftPreview && lineage?.length ? JSON.stringify(lineage) : null;
  }

  @HostBinding('attr.data-form-definition-pointer')
  get hostDefinitionPointer(): string | null {
    const config = this.formFieldCompMapEntry?.compConfigJson as FormComponentDefinitionOutline | undefined;
    return this.formService.isDraftPreview ? (config?.previewDefinition?.pointer ?? null) : null;
  }

  @HostBinding('attr.data-form-data-path')
  get hostFormDataPath(): string | null {
    const path = this.formFieldCompMapEntry?.lineagePaths?.dataModel;
    return this.formService.isDraftPreview && path ? JSON.stringify(path.map(String)) : null;
  }

  @HostBinding('style.display')
  public get hostDisplay(): string | null {
    const layoutVisible = this.formFieldCompMapEntry?.compConfigJson?.layout?.config?.visible;
    const componentVisible = this.formFieldCompMapEntry?.compConfigJson?.component?.config?.visible;
    return (layoutVisible ?? true) && (componentVisible ?? true) ? null : 'none';
  }

  public async initWrapperComponent(
    formFieldCompMapEntry?: FormFieldCompMapEntry,
    omitLayout: boolean = false
  ): Promise<FormFieldBaseComponent<ValueType> | null> {
    if (this.destroyRef.destroyed) return null;
    this.loggerService.debug(
      `${this.logName}: Starting initWrapperComponent for '${this.formFieldConfigName()}'.`,
      this.formFieldCompMapEntry
    );

    // Ensure the initialisation details are available.
    if (!formFieldCompMapEntry) {
      throw new Error(`${this.logName}: formFieldCompMapEntry is null.`);
    }

    // Store the form field details.
    this.formFieldCompMapEntry = formFieldCompMapEntry;
    // Layouts create a second wrapper around the same field. Render provenance only
    // on the inner wrapper that owns the actual control.
    this.renderProvenanceBadge = omitLayout;
    const componentName = this.formFieldConfigName();
    this.loggerService.debug(
      `${this.logName}: Starting initWrapperComponent for '${componentName}'.`,
      this.formFieldCompMapEntry
    );
    this.componentClass = this.formFieldCompMapEntry.componentClass as typeof FormFieldBaseComponent<ValueType>;

    // If the wrapper has already been initialised, provide the component instance.
    // TODO: Does this make sense, when a different formFieldCompMapEntry might have been provided and set above?
    if (this.status() == FormFieldComponentStatus.READY) {
      return (this.componentRef?.instance as FormFieldBaseComponent<ValueType>) || null;
    }

    // Ensure the component class is available.
    if (!this.componentClass) {
      this.loggerService.error(`${this.logName}: componentClass is not defined. Cannot initialize the component.`);
      return null;
    }

    // Wait until after the view has been initialized and formFieldDirective is available.
    await this.untilViewIsInitialised();
    if (this.destroyRef.destroyed) return null;

    // Obtain the reference to the view container.
    const viewContainerRef = this.formFieldDirective.viewContainerRef;
    viewContainerRef.clear();
    if (!viewContainerRef) {
      throw new Error(`${this.logName}: ViewContainerRef is not provided. Cannot initialize the component.`);
    }

    // Select which class to use.
    const compClass = omitLayout ? this.componentClass : this.formFieldCompMapEntry?.layoutClass || this.componentClass;
    // TODO: can typescript typeof be converted to angular Type?
    //       Casting to unknown then to the angular Type is bit odd?
    const comClassTyped = compClass as unknown as Type<FormFieldBaseComponent<ValueType>>;

    const pointer = (formFieldCompMapEntry.compConfigJson as FormComponentDefinitionOutline)?.previewDefinition
      ?.pointer;
    const located = (error: unknown) =>
      typeof pointer === 'string' && !(error instanceof FormConstructionError)
        ? new FormConstructionError(pointer, error)
        : error;
    const compRef = (() => {
      try {
        return viewContainerRef.createComponent(comClassTyped);
      } catch (error) {
        throw located(error);
      }
    })();

    // Provide the default css classes to the new component instance.
    if (this.defaultComponentConfig && this.formFieldCompMapEntry?.compConfigJson?.component) {
      const defaultCss = _get(this.defaultComponentConfig, 'defaultComponentCssClasses', '');
      _set(this.formFieldCompMapEntry, 'compConfigJson.component.config.defaultComponentCssClasses', defaultCss);
    }

    // Store a reference to the component instance.
    let isLayout = false;
    if (compClass == this.formFieldCompMapEntry?.layoutClass) {
      this.formFieldCompMapEntry.layoutRef = compRef;
      isLayout = true;
    } else {
      this.formFieldCompMapEntry.componentRef = compRef;
    }

    // Initialise the component.
    try {
      await compRef.instance.initComponent(this.formFieldCompMapEntry);
      if (this.destroyRef.destroyed) return null;
      if (compRef.instance.status() === FormFieldComponentStatus.ERROR && pointer !== undefined) {
        this.getFormComponent.reportPreviewFailure(pointer);
      }
    } catch (error) {
      throw located(error);
    }

    // Bind the change event producer if applicable.
    if (this.shouldAttachValueChangeProducer(this.formFieldCompMapEntry, compRef.instance)) {
      this.valueChangeEventProducer.formComponent = this.getFormComponent;
      this.valueChangeEventProducer.bind({
        isLayout: isLayout,
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    }

    if (this.shouldAttachSyncSourceConsumer(this.formFieldCompMapEntry, compRef.instance)) {
      this.syncSourceEventConsumer.formComponent = this.getFormComponent;
      this.syncSourceEventConsumer.bind({
        isLayout: isLayout,
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    } else if (this.shouldAttachValueChangeConsumer(this.formFieldCompMapEntry, compRef.instance)) {
      this.valueChangeEventConsumer.formComponent = this.getFormComponent;
      this.valueChangeEventConsumer.bind({
        isLayout: isLayout,
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    }

    // Bind the UI attribute change event producer alongside the value producer.
    if (this.shouldAttachUIAttributeChangeProducer(this.formFieldCompMapEntry, compRef.instance)) {
      this.uiAttributeChangeEventProducer.formComponent = this.getFormComponent;
      this.uiAttributeChangeEventProducer.bind({
        isLayout: isLayout,
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    }

    // Bind the item select event producer if applicable.
    if (this.shouldAttachItemSelectProducer(this.formFieldCompMapEntry, compRef.instance)) {
      this.itemSelectEventProducer.formComponent = this.getFormComponent;
      this.itemSelectEventProducer.bind({
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
        injector: this.injector,
      });
    }

    // Bind the item select event consumer if applicable.
    if (this.shouldAttachItemSelectConsumer(this.formFieldCompMapEntry, compRef.instance)) {
      this.itemSelectEventConsumer.formComponent = this.getFormComponent;
      this.itemSelectEventConsumer.bind({
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    }

    if (this.shouldAttachUIAttributeChangeConsumer(this.formFieldCompMapEntry, compRef.instance)) {
      this.uiAttributeChangeEventConsumer.formComponent = this.getFormComponent;
      this.uiAttributeChangeEventConsumer.bind({
        isLayout: isLayout,
        component: compRef.instance,
        definition: this.formFieldCompMapEntry,
      });
    }

    this.loggerService.debug(
      `${this.logName}: Finished initComponent for '${componentName}'.`,
      this.formFieldCompMapEntry
    );

    // Set the host binding CSS classes for the wrapper element.
    const wrapperCssClasses = this.formFieldCompMapEntry.compConfigJson?.component?.config?.wrapperCssClasses;
    if (!omitLayout && wrapperCssClasses !== undefined && typeof wrapperCssClasses === 'string') {
      this.hostBindingCssClasses = wrapperCssClasses;
    }

    // After the component is initialised, this wrapper is now ready.
    this.status.set(FormFieldComponentStatus.READY);
    return compRef.instance;
  }

  ngOnDestroy() {
    this.valueChangeEventProducer.destroy();
    this.valueChangeEventConsumer.destroy();
    this.syncSourceEventConsumer.destroy();
    this.uiAttributeChangeEventProducer.destroy();
    this.uiAttributeChangeEventConsumer.destroy();
    this.itemSelectEventProducer.destroy();
    this.itemSelectEventConsumer.destroy();
    const compRef = this.componentRef;
    // Clean up the dynamically created component when the wrapper is destroyed
    if (compRef) {
      compRef.destroy();
    }
  }

  protected override initHostBindingCssClasses() {
    // do nothing
  }

  /**
   *
   * Returns true if this isn't a layout.
   *
   * TODO: Improve to have more explicit control over when to attach the producer.
   *
   * @param entry
   * @param instance
   * @returns
   */
  private shouldAttachValueChangeProducer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    return !!entry && entry.component === instance;
  }
  /**
   *
   * Returns true if is a component.
   *
   * TODO: Improve to have more explicit control over when to attach the consumer.
   *
   * @param entry
   * @param instance
   * @returns
   */
  private shouldAttachValueChangeConsumer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    if (!entry || entry.component !== instance) {
      return false;
    }
    // These components publish synthetic/broadcast events themselves rather than
    // participating in the default model-driven value producer wiring.
    return !VALUE_CHANGE_CONSUMER_EXCLUDED_COMPONENTS.has(entry.compConfigJson?.component?.class ?? '');
  }

  /**
   * When syncSources are declared, attach the guarded sync-source consumer
   * instead of the default value change consumer.
   */
  private shouldAttachSyncSourceConsumer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    if (!entry || entry.component !== instance) {
      return false;
    }

    const syncSources = entry.compConfigJson?.component?.config?.syncSources;
    return Array.isArray(syncSources) && syncSources.length > 0;
  }

  /**
   *
   * Returns true for both component and layout, as both can have UI attributes that need to be listened to.
   *
   * TODO: Improve to have more explicit control over when to attach the producer.
   *
   * @param entry
   * @param instance
   * @returns
   */
  private shouldAttachUIAttributeChangeProducer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    return !!entry && (entry.component === instance || entry.layout === instance);
  }
  /**
   *
   * Returns true if is a component.
   *
   * TODO: Improve to have more explicit control over when to attach the consumer.
   *
   * @param entry
   * @param instance
   * @returns
   */
  private shouldAttachUIAttributeChangeConsumer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    return !!entry && (entry.component === instance || entry.layout === instance);
  }

  /**
   * Returns true if the component exposes a `selectedItem` signal.
   */
  private shouldAttachItemSelectProducer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    if (!entry || entry.component !== instance) {
      return false;
    }
    return !!(instance as unknown as { selectedItem?: Signal<unknown> }).selectedItem;
  }

  /**
   * Returns true if the component's config includes an `onItemSelect` definition.
   */
  private shouldAttachItemSelectConsumer(
    entry: FormFieldCompMapEntry | undefined,
    instance: FormFieldBaseComponent<ValueType>
  ): boolean {
    if (!entry || entry.component !== instance) {
      return false;
    }
    return !!entry.compConfigJson?.component?.config?.onItemSelect;
  }

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }
}
