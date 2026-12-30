import { isEqual } from 'lodash-es';
import { FormFieldBaseComponent, FormFieldModel, LoggerService } from '@researchdatabox/portal-ng-common';
import {
  FormExpressionsTargetComponentPrefix,
  FormExpressionsTargetFieldDisabled,
  FormExpressionsTargetFieldReadonly,
  FormExpressionsTargetFieldVisible,
  FormExpressionsTargetLayoutPrefix,
  FormExpressionsTargetModelDisabled,
  FormExpressionsTargetModelValue,
  FormExpressionsTargetValidationGroups,
  toBoolean,
} from '@researchdatabox/sails-ng-common';
import { FormComponentEventBus } from './events/form-component-event-bus.service';
import { createFormValidationGroupsChangeRequestEvent } from './events/form-component-event.types';
import {
  ControlSetValueOptions,
  isTypeFormValidationGroupsChangeRequestInfo,
  setControlValue,
} from './custom-set-value.control';
import { CustomDisplaySyncComponentLike, syncComponentDisplayFromModel } from './custom-display-sync.control';
import { ValueNotificationCause, withExpressionValueNotifications } from './control-value-notifications';

/**
 * The pieces of a form field that expression targets can mutate.
 *
 * Component expressions build this from their bound component
 * (`FormComponentBaseEventConsumer`), while form behaviours build it from a
 * resolved `FormFieldCompMapEntry` — both expose the same `model`, `component`
 * and `layout` objects, which is what lets the two features share one target
 * vocabulary.
 */
export interface ExpressionTargetHost {
  model?: FormFieldModel<unknown>;
  component?: FormFieldBaseComponent<unknown>;
  layout?: FormFieldBaseComponent<unknown>;
  /**
   * Component used for display sync after `model.value` writes. Component
   * expressions pass their bound component instance here; defaults to
   * `component` when not provided.
   */
  displayComponent?: CustomDisplaySyncComponentLike | null;
}

export interface ApplyExpressionTargetContext {
  isActive?: () => boolean;
  replaceImportedRows?: ControlSetValueOptions['replaceImportedRows'];
  onlyImportedRows?: boolean;
  eventBus: Pick<FormComponentEventBus, 'publish'>;
  logger: LoggerService;
  broadcastFormStatus?: () => void;
  /** fieldId attached to published validation-groups change-request events. */
  eventFieldId?: string;
  /**
   * Handlers attached to value notifications from a `model.value` write. A
   * handler skips events it caused, so write cycles stop after one pass.
   */
  cause?: ValueNotificationCause;
}

/**
 * Apply an expression target mutation to a field host.
 *
 * Supported targets:
 * - `model.value` → the model's form control value (value change notification + display sync)
 * - `model.disabled` → the model's disabled state
 * - `layout.[prop]` / `component.[prop]` → arbitrary layout/component property
 * - `field.visible` → convenience: `component.visible` + `layout.visible`
 * - `field.disabled` → convenience: `component.disabled` + `layout.disabled` + `model.disabled`
 * - `form.enabledValidationGroups` → publish a validation-groups change request
 *
 * Callers own any publish gating for `form.enabledValidationGroups` (component
 * expressions only publish for scoped events); this helper publishes
 * unconditionally. A behaviour whose condition matches the published
 * change-request event can re-trigger itself, so behaviour authors should
 * scope conditions accordingly.
 */
export async function applyExpressionTarget(
  target: string,
  targetValue: unknown,
  host: ExpressionTargetHost,
  ctx: ApplyExpressionTargetContext
): Promise<void> {
  if (ctx.isActive?.() === false) return;
  if (target === FormExpressionsTargetModelValue) {
    // The model.value property must be handled specially.
    if (host.model?.formControl && (ctx.replaceImportedRows || !isEqual(host.model.formControl.value, targetValue))) {
      const control = host.model.formControl;
      await withExpressionValueNotifications(
        control,
        async options => {
          // Validate once, retaining Angular's asynchronous validation events.
          await setControlValue(
            control,
            targetValue,
            ctx.replaceImportedRows
              ? {
                  ...options,
                  replaceImportedRows: true,
                  onlyImportedRows: ctx.onlyImportedRows,
                  isCurrent: ctx.isActive,
                }
              : options
          );
        },
        ctx.cause
      );
      if (ctx.isActive?.() === false) return;
      await syncComponentDisplayFromModel(host.displayComponent ?? host.component);
      // Propagate populated values to dependent fields, then refresh form status
      // after asynchronous custom-control/display updates have completed.
      if (ctx.isActive?.() !== false) ctx.broadcastFormStatus?.();
    }
  } else if (target === FormExpressionsTargetModelDisabled) {
    // The model.disabled property must be handled specially.
    const disabled = toBoolean(targetValue);
    const control = host.model?.formControl;
    const wasDisabled = control?.disabled;
    host.model?.setDisabled?.(disabled, { emitEvent: false, onlySelf: true });
    host.displayComponent?.requestRender?.();
    if (control && control.disabled !== wasDisabled) {
      if (ctx.isActive?.() !== false) ctx.broadcastFormStatus?.();
    }
  } else if (target.startsWith(FormExpressionsTargetLayoutPrefix)) {
    const name = target.substring(FormExpressionsTargetLayoutPrefix.length);
    host.layout?.setProperty?.(name, targetValue);
  } else if (target.startsWith(FormExpressionsTargetComponentPrefix)) {
    const name = target.substring(FormExpressionsTargetComponentPrefix.length);
    host.component?.setProperty?.(name, targetValue);
  } else if (target === FormExpressionsTargetFieldVisible) {
    const name = 'visible';
    const visible = toBoolean(targetValue);
    host.component?.setProperty?.(name, visible);
    host.layout?.setProperty?.(name, visible);
  } else if (target === FormExpressionsTargetFieldReadonly) {
    host.component?.setRuntimeReadonly(toBoolean(targetValue));
  } else if (target === FormExpressionsTargetFieldDisabled) {
    const name = 'disabled';
    const disabled = toBoolean(targetValue);
    host.component?.setProperty?.(name, disabled);
    host.layout?.setProperty?.(name, disabled);
    const control = host.model?.formControl;
    const wasDisabled = control?.disabled;
    host.model?.setDisabled?.(disabled, { emitEvent: false, onlySelf: true });
    host.displayComponent?.requestRender?.();
    if (control && control.disabled !== wasDisabled) {
      if (ctx.isActive?.() !== false) ctx.broadcastFormStatus?.();
    }
  } else if (target === FormExpressionsTargetValidationGroups) {
    if (isTypeFormValidationGroupsChangeRequestInfo(targetValue)) {
      ctx.eventBus.publish(
        createFormValidationGroupsChangeRequestEvent({
          // Create a broadcast event, as this event is intended as a general broadcast.
          sourceId: '*',
          fieldId: ctx.eventFieldId,
          ...targetValue,
        })
      );
    } else {
      ctx.logger.error(
        `applyExpressionTarget: Invalid value '${targetValue}' for expression target ${FormExpressionsTargetValidationGroups}, expected {initial?: '[value]', groups: {include?: string[], exclude?: string[]}}.`,
        { target, targetValue }
      );
    }
  } else {
    ctx.logger.warn(`applyExpressionTarget: Unknown target '${target}' in expression config.`, { target, targetValue });
  }
}
