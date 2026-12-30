import { get as _get } from 'lodash-es';
import { FormResetEvent } from '@angular/forms';
import { FormComponentEventBus } from './form-component-event-bus.service';
import {
  FormComponentEventType,
  createFieldValueChangedEvent,
  FieldItemSelectedEvent,
  FormComponentEvent,
  FormComponentEventTypeValue,
} from './form-component-event.types';
import { FormComponentEventBaseConsumer } from './form-component-base-event-consumer';
import { FormComponentEventBindingOptions } from './form-component-base-event-producer-consumer';
import { FormExpressionsConfigFrame } from '@researchdatabox/sails-ng-common';
import { setControlValue } from '../custom-set-value.control';
import { FormFieldModel } from '@researchdatabox/portal-ng-common';

/**
 * Consumes `field.item.selected` events from the `FormComponentEventBus`.
 *
 * When a sibling typeahead field publishes an item selection, this consumer
 * extracts a value at `onItemSelect.rawPath` and writes it into the local
 * form control. Scope is limited to siblings sharing the same JSON Pointer
 * parent container.
 *
 * This narrow scope is deliberate: the consumer is a small compatibility layer
 * for sibling-field autofill and does not evaluate expressions. Cross-tree,
 * additive sync flows use the dedicated sync-source consumer instead.
 */
export class FormComponentItemSelectEventConsumer extends FormComponentEventBaseConsumer {
  protected override readonly consumedEventType: FormComponentEventTypeValue =
    FormComponentEventType.FIELD_ITEM_SELECTED;

  private onItemSelect?: { rawPath: string; clearValue?: unknown };
  private get ownPointer(): string | undefined {
    return this.options?.definition?.lineagePaths?.angularComponentsJsonPointer;
  }
  private selectionRevision = 0;

  constructor(eventBus: FormComponentEventBus) {
    super(eventBus);
  }

  /**
   * Override base bind to skip expression-based consumption.
   * Instead, subscribe directly and enforce the sibling-only contract in code.
   */
  override bind(options: FormComponentEventBindingOptions): void {
    this.destroy();
    this.options = options;
    // Wrappers supply the form through the inherited setter before binding.
    // Retain it when the binding only supplies the field definition.
    this.formComp = options.formComponent ?? this.formComp;

    const config = options.definition?.compConfigJson?.component?.config;
    this.onItemSelect = config?.onItemSelect;
    if (!this.onItemSelect) {
      return;
    }

    if (!this.ownPointer) {
      this.logDebug(
        'FormComponentItemSelectEventConsumer: No JSON pointer available. Item select events will not be consumed.'
      );
      return;
    }

    // Model is optional for some components
    const model: FormFieldModel<unknown> | undefined = options.definition?.model ?? options.component?.model;
    if (!model || !model?.formControl) {
      this.logDebug(
        `FormComponentItemSelectEventConsumer: No model or no form control found for component '${options.component?.formFieldConfigName()}'. Item select may or may not be properly consumed.`,
        options.definition
      );
    } else {
      this.model = model;
      // A reset can occur after the silent write but before its awaited setter
      // completes. Loaded values must retain their pristine/untouched state.
      this.subscriptions.set(
        'model.reset',
        model.formControl.events.subscribe(event => {
          if (event instanceof FormResetEvent) {
            this.selectionRevision += 1;
          }
        })
      );
    }

    const sub = this.eventBus
      .select$(FormComponentEventType.FIELD_ITEM_SELECTED)
      .subscribe((event: FieldItemSelectedEvent) => {
        if (this.isSiblingEvent(event)) {
          this.handleItemSelected(event);
        }
      });
    this.subscriptions.set('field.item.selected', sub);
  }

  override destroy(): void {
    this.selectionRevision += 1;
    super.destroy();
  }

  /**
   * Explicit no-op override — all consumption goes through handleItemSelected().
   */
  protected override async consumeEvent(
    _event: FormComponentEvent,
    _expression: FormExpressionsConfigFrame
  ): Promise<void> {
    // no-op: consumption is handled by handleItemSelected()
  }

  /**
   * Process a field.item.selected event from a sibling component.
   *
   * The control update is intentionally followed by a parent-group rebroadcast
   * so listeners attached to the containing object see the final selected row
   * value rather than a piecemeal child-field mutation.
   */
  protected async handleItemSelected(event: FieldItemSelectedEvent): Promise<void> {
    const control = this.model?.formControl;
    if (!control || !this.onItemSelect) {
      return;
    }
    const revision = ++this.selectionRevision;
    const parentControl = control.parent;
    const previousParentValue = parentControl ? this.cloneEventValue(parentControl.value) : undefined;

    const clearValue = this.onItemSelect.clearValue ?? null;

    if (event.selectedItem === null || event.selectedItem === undefined) {
      await setControlValue(control, clearValue, { emitEvent: false });
      if (revision !== this.selectionRevision) {
        return;
      }
      control.markAsDirty();
      control.markAsTouched();
      this.publishParentValueChanged(previousParentValue);
      this.formComp?.broadcastFormStatus();
      return;
    }

    const rawPath = this.onItemSelect.rawPath;
    const selectedItem = event.selectedItem as Record<string, unknown>;

    let resolved: unknown = undefined;
    if (selectedItem['raw'] !== undefined) {
      resolved = _get(selectedItem['raw'], rawPath);
    }
    if (resolved === undefined) {
      resolved = _get(selectedItem, rawPath);
    }
    if (resolved === undefined) {
      resolved = clearValue;
    }

    await setControlValue(control, resolved, { emitEvent: false });
    if (revision !== this.selectionRevision) {
      return;
    }
    control.markAsDirty();
    control.markAsTouched();
    this.publishParentValueChanged(previousParentValue);
    this.formComp?.broadcastFormStatus();
  }

  /**
   * Rebroadcast the containing group's final value after an item selection updates
   * sibling fields like email/orcid. This preserves selection-only sync behavior
   * for cross-tree expressions listening on the parent group JSON pointer.
   */
  private publishParentValueChanged(previousValue: unknown): void {
    const parentControl = this.model?.formControl?.parent;
    const ownPointer = this.ownPointer;
    if (!parentControl || !ownPointer) {
      return;
    }

    const parentPointer = this.getParentPointer(ownPointer);
    if (!parentPointer) {
      return;
    }

    const nextValue = this.cloneEventValue(parentControl.value);
    const scopedEvent = createFieldValueChangedEvent({
      fieldId: parentPointer,
      formScopeId: this.formComponent?.eventScopeId,
      value: nextValue,
      previousValue: previousValue === undefined ? undefined : this.cloneEventValue(previousValue),
      sourceId: parentPointer,
    });
    // Keep the row-scoped event for consumers that intentionally listen to this
    // exact group, and also publish the completed group value on the broadcast
    // channel so cross-tree expressions can react to sibling autofill (for
    // example, DMP permissions syncing the selected contributor email).
    this.eventBus.publish({
      ...scopedEvent,
      sourceId: '*',
    } as Omit<typeof scopedEvent, 'timestamp'>);
    this.eventBus.scoped(parentPointer).publish(scopedEvent as Omit<typeof scopedEvent, 'timestamp' | 'sourceId'>);
  }

  /**
   * Check whether the event's fieldId shares the same parent JSON pointer
   * as this consumer's own pointer (sibling scope).
   *
   * Keeping this boundary strict avoids surprising cross-tree writes for older
   * form configs that rely on item selection only affecting adjacent fields.
   */
  private isSiblingEvent(event: FieldItemSelectedEvent): boolean {
    const ownPointer = this.ownPointer;
    if (!ownPointer || !event.fieldId) {
      return false;
    }
    // Don't consume events from self
    if (event.fieldId === ownPointer) {
      return false;
    }
    const eventParent = this.getParentPointer(event.fieldId);
    const ownParent = this.getParentPointer(ownPointer);
    if (eventParent === null || ownParent === null) {
      return false;
    }
    return eventParent === ownParent;
  }

  /**
   * Extract the parent JSON pointer segment.
   * Returns null for empty, root-only ("/"), or no-slash pointers.
   */
  private getParentPointer(pointer: string): string | null {
    if (!pointer || pointer === '/') {
      return null;
    }
    const lastSlash = pointer.lastIndexOf('/');
    if (lastSlash <= 0) {
      return null;
    }
    return pointer.substring(0, lastSlash);
  }

  /**
   * Clone values before re-emitting them so the rebroadcast event cannot be
   * mutated by downstream listeners.
   */
  private cloneEventValue<ValueType>(value: ValueType): ValueType {
    return structuredClone(value);
  }
}
