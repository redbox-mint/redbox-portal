import { AbstractControl } from '@angular/forms';
import { isEqual } from 'lodash-es';
import { FormComponentEventBus } from './form-component-event-bus.service';
import { createFieldValueChangedEvent, FormComponentEventType } from './form-component-event.types';
import { FormComponentEventBaseProducerConsumer, FormComponentEventBindingOptions } from './form-component-base-event-producer-consumer';
import { silentWritesFor, publishControlValueNotification, ValueNotificationCause } from '../control-value-notifications';

/**
 * Wires `FormFieldBaseComponent` instances to the `FormComponentEventBus`.
 *
 * Designed to be owned by `FormBaseWrapperComponent`, which creates components dynamically.
 * 
 * Currently, it will emit the following:
 *
 * 'valueChange' events when the value of the form control changes. These events will be published in both general channel, and in the specific channel for the component, identified by the `name` config property.
 *
 * TODO:
 *
 * 'metadataChange' events when the metadata of the form control changes. These events will be published in both general channel, and in the specific channel for the component, identified by the `name` config property.
 */
export class FormComponentValueChangeEventProducer extends FormComponentEventBaseProducerConsumer {
	private previousValue: unknown;

	constructor(eventBus: FormComponentEventBus) {
		super(eventBus);
		this.previousValue = undefined;
	}
	/**
	 * Connect the producer to a component instance. Replaces any existing subscription.
	 */
	bind(options: FormComponentEventBindingOptions): void {
		this.destroy();
		this.options = options;
		const control: AbstractControl | undefined = options.definition?.model?.formControl ?? options.component?.model?.formControl;
		if (!control) {
			this.logDebug(`FormComponentChangeEventProducer: No form control found for component '${options.component?.formFieldConfigName()}'. Change events will not be published.`, options.definition);
			return;
		}

		const fieldId = this.resolveFieldId(options);
		if (!fieldId) {
			this.logDebug(`FormComponentChangeEventProducer: Unable to resolve field ID for component '${options.component?.formFieldConfigName()}'. Change events will not be published.`, options.definition);
			return;
		}

		this.previousValue = structuredClone(control.value);

		const sub = control.valueChanges.subscribe(value => {
			publishControlValueNotification(control, cause => {
				this.publishValueChanged(value, cause);
			});
		});
		sub.add(silentWritesFor(control).subscribe(() => {
			this.previousValue = structuredClone(control.value);
		}));
		this.subscriptions.set(FormComponentEventType.FIELD_VALUE_CHANGED, sub);
		this.subscriptions.set(FormComponentEventType.FORM_DEFINITION_READY, 
			this.eventBus.select$(FormComponentEventType.FORM_DEFINITION_READY).subscribe(() => {
				this.previousValue = structuredClone(control.value);
				// On form ready, publish the initial value
				this.publishInitialValue(control.value);
			})
		);
	}

	private publishInitialValue(value: unknown): void {
		const fieldId = this.fieldId;
		if (!fieldId) {
			return;
		}
		const baseEvent = createFieldValueChangedEvent({
			fieldId,
			formScopeId: (this.options?.formComponent ?? this.formComponent)?.eventScopeId,
			value,
			sourceId: FormComponentEventType.FORM_DEFINITION_READY
		});

		this.eventBus.publish(baseEvent);
	}
  private isExplicitReimport(fieldId: string, value: unknown): boolean {
    const component = this.options?.component;
    if (!value || !component || !('explicitSelection' in component) || component.explicitSelection !== value) {
      return false;
    }
    const form = this.options?.formComponent ?? this.formComponent;
    return form?.formDefMap?.formConfig?.behaviours?.some(behaviour => {
      if (behaviour.enabled === false || (behaviour.conditionKind ?? 'jsonpointer') !== 'jsonpointer') return false;
      const { jsonPointer, event } = this.getEventJSONPointerCondition(behaviour.condition);
      return jsonPointer === fieldId && (event === '*' || event === FormComponentEventType.FIELD_VALUE_CHANGED) &&
        behaviour.actions.some(action => action.type === 'emitEvent' && action.config.reimportOnReselect);
    }) ?? false;
  }

	/**
	 * Tear down active subscriptions.
	 */
	override destroy(): void {
		super.destroy();
		this.previousValue = undefined;
	}
	/**
	 * 
	 * Publishes value changed events to both the general and scoped event buses.
	 * 
	 * @param value 
	 * @param cause handlers whose writes caused this change
	 * @returns 
	 */
	private publishValueChanged(value: unknown, cause: ValueNotificationCause = {}): void {
		const fieldId = this.fieldId;
		if (!fieldId) {
			return;
		}

    const previousValue = this.previousValue;

    // Compare contents so replacing a control with an equivalent value does not notify dependants.
    if (isEqual(value, previousValue) && !this.isExplicitReimport(fieldId, value)) {
      return;
    }
    const valueClone = structuredClone(value);
    const previousValueClone = structuredClone(previousValue);

    // The general channel uses sourceId="*" to indicate broadcast
    const baseEvent = createFieldValueChangedEvent({
      fieldId,
      formScopeId: (this.options?.formComponent ?? this.formComponent)?.eventScopeId,
      value: valueClone,
      previousValue: previousValueClone,
      sourceId: "*",
      ...cause
    });

		this.eventBus.publish(baseEvent);

    const scopedEvent = createFieldValueChangedEvent({
      fieldId,
      formScopeId: (this.options?.formComponent ?? this.formComponent)?.eventScopeId,
      value: valueClone,
      previousValue: previousValueClone,
      sourceId: fieldId,
      ...cause
    });

    this.eventBus.scoped(fieldId)?.publish(scopedEvent);
    this.previousValue = valueClone;
  }
}
