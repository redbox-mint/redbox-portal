/**
 * Form Component Event Types
 *
 * Discriminated union of typed events for intra-form coordination.
 * Per R15.1–R15.17, naming convention: namespace.domain.action
 */

import type { AbstractControl } from '@angular/forms';
import { FormGroupStatus } from '../../form.component';
import {
  FormFieldValidationGroup,
  formValidationGroupsChangeInitial as sharedFormValidationGroupsChangeInitial,
  FormValidationGroupsChangeInitial as SharedFormValidationGroupsChangeInitial,
  RecordSaveResult,
  FormRuntimeAction,
  GenerationRunPhase,
  GenerationRunStatus,
} from '@researchdatabox/sails-ng-common';

/**
 * Base event interface with common properties
 */
export interface FormComponentEventBase {
  readonly type: string;
  readonly timestamp: number;
  readonly sourceId?: string;
  /** Behaviours that have already handled this explicitly emitted event chain. */
  readonly behaviourChain?: readonly number[];
  /** Expressions whose value writes caused this event; each expression skips events it caused. */
  readonly expressionChain?: readonly string[];
  /** An asynchronous source can invalidate a notification superseded by a newer result. */
  readonly isCurrent?: () => boolean;
  /** Identifies the form instance that owns the event. */
  readonly formScopeId?: string;
  readonly fieldId?: string;
  readonly origin?: 'user' | 'generation' | 'system';
  readonly correlationId?: string;
}

export interface FieldScopedEventBase extends FormComponentEventBase {
  readonly fieldId: string;
}

/**
 * Base for events that are able to trigger a redirect to another location.
 */
export interface RedirectLocationEventBase {
  /**
   * Redirect to this relative url.
   * Can contain context variables.
   */
  readonly redirectLocation?: string;
  /**
   * Wait this many seconds before the redirect.
   * This is mainly used to give time for a user to see the outcome of a form action before leaving the page.
   * Default is 3 seconds delay.
   */
  readonly redirectDelaySeconds?: number;
}

// Symbol keys keep the completion promises out of the cloned JSONata event context.
export const recordImportApplications = Symbol('recordImportApplications');

/**
 * Field value changed event
 * Published when a field's value changes
 */
export interface FieldValueChangedEvent extends FieldScopedEventBase {
  readonly type: 'field.value.changed';
  readonly value: any;
  readonly previousValue?: any;
  readonly recordImport?: 'changed-selection' | 'same-selection' | 'metadata-refresh' | 'no-import';
  readonly [recordImportApplications]?: {
    readonly changedSelection: boolean;
    readonly pending: Promise<void>[];
    readonly isCurrent?: () => boolean;
  };
}

/**
 * Form definition change request event
 * Published when a component requests a change to the form definition
 */
export interface FormDefinitionChangeRequestEvent extends FormComponentEventBase {
  readonly type: 'form.definition.change.request';
}

/**
 * Form definition changed event - a specialized event for notifying changes to the form definition (e.g. repeatable elements, etc. ). It is primarily used to rebuild the query source.
 */
export interface FormDefinitionChangedEvent extends FormComponentEventBase {
  readonly type: 'form.definition.changed';
}

/**
 * Form definition ready event - published when the form definition has been fully loaded and initialized.
 */
export interface FormDefinitionReadyEvent extends FormComponentEventBase {
  readonly type: 'form.definition.ready';
}

/**
 * Field UI attribute changed event
 * Published when field UI-bound properties (visibility, enabled state, etc.) change
 */
export interface FieldUIAttributeChangedEvent extends FieldScopedEventBase {
  readonly type: 'field.ui-attribute.changed';
  readonly meta: Record<string, any>;
}

/**
 * Field dependency trigger event
 * Published when a field change should trigger dependent field updates
 */
export interface FieldDependencyTriggerEvent extends FieldScopedEventBase {
  readonly type: 'field.dependency.trigger';
  readonly dependentFields: string[];
  readonly reason: string;
}

/**
 * Field focus request event
 * Published to request focus on a specific field
 */
export interface FieldFocusRequestEvent extends FieldScopedEventBase {
  readonly type: 'field.request.focus';
  readonly targetElementId?: string;
  readonly lineagePath?: Array<string | number>;
  readonly requestId?: string;
  readonly source?: string;
}

/**
 * Form validation broadcast event
 * Published when form-wide validation occurs
 */
export interface FormValidationBroadcastEvent extends FormComponentEventBase {
  readonly type: 'form.validation.broadcast';
  readonly isValid: boolean;
  readonly errors?: Record<string, string[]>;
  readonly status?: FormGroupStatus;
}

/**
 * The available approaches for changing the enabled form validation groups.
 *
 * Options:
 * - 'all': Every known / available validation group.
 * - 'none': An empty array / no validation groups.
 * - 'current': The existing state, allows for changes relative to the existing situation.
 * - 'empty': Deprecated alias for 'none'.
 */
export const formValidationGroupsChangeInitial = sharedFormValidationGroupsChangeInitial;
/**
 * The type for the available approaches for changing the enabled form validation groups.
 */
export type FormValidationGroupsChangeInitial = SharedFormValidationGroupsChangeInitial;

/**
 * Form validation groups change requested event.
 * Published when a component wants the enabled validation groups to be changed.
 */
export interface FormValidationGroupsChangeRequestEvent extends FormComponentEventBase {
  readonly type: 'form.validation.change.request';
  /**
   * Change step 1: The initial validation groups to enable.
   *
   * Defaults to "current".
   */
  readonly initial?: FormValidationGroupsChangeInitial;
  /**
   * Change step 2: The validation groups to include or exclude from the initial set of validation groups.
   *
   * No default, must be supplied.
   */
  readonly groups: FormFieldValidationGroup;
}

/**
 * Form dirty status request event
 * Published when a component requests the main form dirty/pristine state be updated
 */
export interface FormStatusDirtyRequestEvent extends FormComponentEventBase {
  readonly type: 'form.status.dirty.request';
  readonly fieldId?: string;
  /** Registered control that identifies both the edited field and its owning form. */
  readonly control?: AbstractControl;
  readonly reason?: string;
}

export interface SaveRedirectEventConfig extends RedirectLocationEventBase {
  readonly closeOnSave?: boolean;
  readonly focusTabOnCreate?: string;
}

export interface SaveOperationEventConfig {
  readonly force?: boolean;
  readonly enabledValidationGroups?: string[];
  /** Server-owned validation intent; client validation groups remain UX-only. */
  readonly operation?: string;
  readonly targetStep?: string;
}

/**
 * Form save requested event
 * Published by UI (e.g., SaveButton) to request a save
 */
export interface FormSaveRequestedEvent
  extends FormComponentEventBase, SaveOperationEventConfig, SaveRedirectEventConfig {
  readonly type: 'form.save.requested';
}

/**
 * Form save execute command event
 * Published by effects to instruct the component to execute saveForm
 */
export interface FormSaveExecuteEvent
  extends FormComponentEventBase, SaveOperationEventConfig, SaveRedirectEventConfig {
  readonly type: 'form.save.execute';
}

/**
 * Form save success event
 * Published when a save operation completed successfully
 */
export interface FormSaveSuccessEvent extends FormComponentEventBase, SaveRedirectEventConfig {
  readonly type: 'form.save.success';
  /** Whether the completed save created a new record or updated an existing one. */
  readonly operation?: 'create' | 'update';
  readonly savedData?: any;
  readonly oid?: string;
  readonly response?: Partial<RecordSaveResult> | null;
  readonly requestId?: string;
  /** Snapshot of the actual form state after eligible server synchronization. */
  readonly modelSnapshot?: Record<string, unknown>;
}

/**
 * Form save failure event
 * Published when a save operation failed
 */
export interface FormSaveFailureEvent extends FormComponentEventBase {
  readonly type: 'form.save.failure';
  readonly kind?: 'client-validation' | 'server-sync-review';
  /** Whether the failed/uncertain save targeted a new or existing record. */
  readonly operation?: 'create' | 'update';
  readonly error?: string;
  readonly response?: Partial<RecordSaveResult> | null;
  readonly requestId?: string;
}

export interface DeleteEventConfig extends RedirectLocationEventBase {
  readonly closeOnDelete?: boolean;
}

export interface FormDeleteRequestedEvent extends FormComponentEventBase, DeleteEventConfig {
  readonly type: 'form.delete.requested';
}

export interface FormDeleteExecuteEvent extends FormComponentEventBase, DeleteEventConfig {
  readonly type: 'form.delete.execute';
}

export interface FormDeleteSuccessEvent extends FormComponentEventBase, DeleteEventConfig {
  readonly type: 'form.delete.success';
  readonly oid?: string;
  readonly response?: any;
  readonly requestId?: string;
}

export interface FormDeleteFailureEvent extends FormComponentEventBase {
  readonly type: 'form.delete.failure';
  readonly error?: string;
  readonly requestId?: string;
}

/**
 * Field item selected event
 * Published when a user selects (or clears) an item in a typeahead or similar component.
 */
export interface FieldItemSelectedEvent extends FieldScopedEventBase {
  readonly type: 'field.item.selected';
  readonly selectedItem: unknown | null;
}

/**
 * A request to redirect to a new relative url.
 * Either 'redirectLocation' or 'historyDelta' are required.
 */
export interface FormRedirectRequestedEvent extends FormComponentEventBase, RedirectLocationEventBase {
  readonly type: 'form.redirect.requested';
  readonly afterDelete?: boolean;
  /**
   * Allows using the History.go interface to move forward and backward in the browser's session history.
   */
  readonly historyDelta?: number;
}

export interface FormRuntimeActionInvokedEvent extends FormComponentEventBase {
  readonly type: 'form.runtime-action.invoked';
  readonly action: FormRuntimeAction;
}

export interface GenerationLifecycleChangedEvent extends FormComponentEventBase {
  readonly type: 'generation.lifecycle.changed';
  readonly runId?: string;
  readonly status?: GenerationRunStatus;
  readonly phase?: GenerationRunPhase;
  readonly error?: string;
}

export interface GenerationPatchAppliedEvent extends FormComponentEventBase {
  readonly type: 'generation.patch.applied';
  readonly runId: string;
  readonly changedFieldIds: string[];
  readonly conflictFieldIds: string[];
}

/**
 * Discriminated union of all form component events
 */
export type FormComponentEvent =
  | FieldValueChangedEvent
  | FieldUIAttributeChangedEvent
  | FieldDependencyTriggerEvent
  | FieldFocusRequestEvent
  | FormValidationBroadcastEvent
  | FormValidationGroupsChangeRequestEvent
  | FormStatusDirtyRequestEvent
  | FormSaveRequestedEvent
  | FormSaveExecuteEvent
  | FormSaveSuccessEvent
  | FormSaveFailureEvent
  | FormDeleteRequestedEvent
  | FormDeleteExecuteEvent
  | FormDeleteSuccessEvent
  | FormDeleteFailureEvent
  | FormDefinitionChangeRequestEvent
  | FormDefinitionChangedEvent
  | FormDefinitionReadyEvent
  | FieldItemSelectedEvent
  | FormRedirectRequestedEvent
  | FormRuntimeActionInvokedEvent
  | GenerationLifecycleChangedEvent
  | GenerationPatchAppliedEvent;

/**
 * Event type literals for type-safe subscriptions (R15.17)
 */
export const FormComponentEventType = {
  FIELD_VALUE_CHANGED: 'field.value.changed' as const,
  FIELD_UI_ATTRIBUTE_CHANGED: 'field.ui-attribute.changed' as const,
  FORM_DEFINITION_CHANGE_REQUEST: 'form.definition.change.request' as const,
  FORM_DEFINITION_CHANGED: 'form.definition.changed' as const,
  FORM_DEFINITION_READY: 'form.definition.ready' as const,
  FIELD_DEPENDENCY_TRIGGER: 'field.dependency.trigger' as const,
  FIELD_FOCUS_REQUEST: 'field.request.focus' as const,
  FORM_VALIDATION_BROADCAST: 'form.validation.broadcast' as const,
  FORM_VALIDATION_CHANGE_REQUEST: 'form.validation.change.request' as const,
  FORM_STATUS_DIRTY_REQUEST: 'form.status.dirty.request' as const,
  FORM_SAVE_REQUESTED: 'form.save.requested' as const,
  FORM_SAVE_EXECUTE: 'form.save.execute' as const,
  FORM_SAVE_SUCCESS: 'form.save.success' as const,
  FORM_SAVE_FAILURE: 'form.save.failure' as const,
  FORM_DELETE_REQUESTED: 'form.delete.requested' as const,
  FORM_DELETE_EXECUTE: 'form.delete.execute' as const,
  FORM_DELETE_SUCCESS: 'form.delete.success' as const,
  FORM_DELETE_FAILURE: 'form.delete.failure' as const,
  FIELD_ITEM_SELECTED: 'field.item.selected' as const,
  FORM_REDIRECT_REQUESTED: 'form.redirect.requested' as const,
  FORM_RUNTIME_ACTION_INVOKED: 'form.runtime-action.invoked' as const,
  GENERATION_LIFECYCLE_CHANGED: 'generation.lifecycle.changed' as const,
  GENERATION_PATCH_APPLIED: 'generation.patch.applied' as const,
} as const;

export type FormComponentEventTypeValue = (typeof FormComponentEventType)[keyof typeof FormComponentEventType];

/**
 * Event type map for type-safe select operations
 *
 * TODO: Could the readonly type and FormComponentEventMap keys be replaced by FormComponentEventType.[key] for strings or typeof FormComponentEventType.[key] for types?
This would ensure that only known names can be used and enforce this at compile time.
 */
export interface FormComponentEventMap {
  'field.value.changed': FieldValueChangedEvent;
  'field.ui-attribute.changed': FieldUIAttributeChangedEvent;
  'form.definition.change.request': FormDefinitionChangeRequestEvent;
  'form.definition.changed': FormDefinitionChangedEvent;
  'form.definition.ready': FormDefinitionReadyEvent;
  'field.dependency.trigger': FieldDependencyTriggerEvent;
  'field.request.focus': FieldFocusRequestEvent;
  'form.validation.broadcast': FormValidationBroadcastEvent;
  'form.validation.change.request': FormValidationGroupsChangeRequestEvent;
  'form.status.dirty.request': FormStatusDirtyRequestEvent;
  'form.save.requested': FormSaveRequestedEvent;
  'form.save.execute': FormSaveExecuteEvent;
  'form.save.success': FormSaveSuccessEvent;
  'form.save.failure': FormSaveFailureEvent;
  'form.delete.requested': FormDeleteRequestedEvent;
  'form.delete.execute': FormDeleteExecuteEvent;
  'form.delete.success': FormDeleteSuccessEvent;
  'form.delete.failure': FormDeleteFailureEvent;
  'field.item.selected': FieldItemSelectedEvent;
  'form.redirect.requested': FormRedirectRequestedEvent;
  'form.runtime-action.invoked': FormRuntimeActionInvokedEvent;
  'generation.lifecycle.changed': GenerationLifecycleChangedEvent;
  'generation.patch.applied': GenerationPatchAppliedEvent;
}

/** Shared options bag for event helper factories */
export type FormComponentEventOptions<TEvent extends FormComponentEventBase> = Omit<TEvent, 'timestamp' | 'type'>;

/** Typed helper return excluding runtime timestamp */
export type FormComponentEventResult<TEvent extends FormComponentEventBase> = Omit<TEvent, 'timestamp'>;

/** Internal helper to compose typed event objects */
function createEventResult<TEvent extends FormComponentEventBase>(
  type: TEvent['type'],
  options: FormComponentEventOptions<TEvent>
): FormComponentEventResult<TEvent> {
  return {
    type,
    ...options,
  } as FormComponentEventResult<TEvent>;
}

/**
 * Helper factory for creating field value changed events (R15.15)
 */
export function createFieldValueChangedEvent(
  options: FormComponentEventOptions<FieldValueChangedEvent>
): FormComponentEventResult<FieldValueChangedEvent> {
  return createEventResult<FieldValueChangedEvent>(FormComponentEventType.FIELD_VALUE_CHANGED, options);
}

/**
 * Helper factory for creating field UI attribute changed events (R15.15)
 */
export function createFieldUIAttributeChangedEvent(
  options: FormComponentEventOptions<FieldUIAttributeChangedEvent>
): FormComponentEventResult<FieldUIAttributeChangedEvent> {
  return createEventResult<FieldUIAttributeChangedEvent>(FormComponentEventType.FIELD_UI_ATTRIBUTE_CHANGED, options);
}

/**
 * Helper factory for creating form definition change request events
 */
export function createFormDefinitionChangeRequestEvent(
  options: FormComponentEventOptions<FormDefinitionChangeRequestEvent>
): FormComponentEventResult<FormDefinitionChangeRequestEvent> {
  return createEventResult<FormDefinitionChangeRequestEvent>(
    FormComponentEventType.FORM_DEFINITION_CHANGE_REQUEST,
    options
  );
}

/**
 * Helper factory for creating form definition change
 * Helper factory for creating form definition changed events
 */
export function createFormDefinitionChangedEvent(
  options: FormComponentEventOptions<FormDefinitionChangedEvent>
): FormComponentEventResult<FormDefinitionChangedEvent> {
  return createEventResult<FormDefinitionChangedEvent>(FormComponentEventType.FORM_DEFINITION_CHANGED, options);
}

/**
 * Helper factory for creating form definition ready events
 */
export function createFormDefinitionReadyEvent(
  options: FormComponentEventOptions<FormDefinitionReadyEvent>
): FormComponentEventResult<FormDefinitionReadyEvent> {
  return createEventResult<FormDefinitionReadyEvent>(FormComponentEventType.FORM_DEFINITION_READY, options);
}

/**
 * Helper factory for creating field dependency trigger events (R15.15)
 */
export function createFieldDependencyTriggerEvent(
  options: FormComponentEventOptions<FieldDependencyTriggerEvent>
): FormComponentEventResult<FieldDependencyTriggerEvent> {
  return createEventResult<FieldDependencyTriggerEvent>(FormComponentEventType.FIELD_DEPENDENCY_TRIGGER, options);
}

/**
 * Helper factory for creating field focus request events (R15.15)
 */
export function createFieldFocusRequestEvent(
  options: FormComponentEventOptions<FieldFocusRequestEvent>
): FormComponentEventResult<FieldFocusRequestEvent> {
  return createEventResult<FieldFocusRequestEvent>(FormComponentEventType.FIELD_FOCUS_REQUEST, options);
}

/**
 * Helper factory for focus requests that require lineage-based reveal/navigation.
 * `lineagePath` is mandatory for these requests.
 */
export function createLineageFieldFocusRequestEvent(
  options: Omit<FormComponentEventOptions<FieldFocusRequestEvent>, 'lineagePath'> & {
    lineagePath: Array<string | number>;
  }
): FormComponentEventResult<FieldFocusRequestEvent> {
  if (!options.lineagePath || options.lineagePath.length === 0) {
    throw new Error('Lineage focus requests require lineagePath.');
  }
  return createFieldFocusRequestEvent(options);
}

/**
 * Helper factory for creating save requested events (R15.15)
 */
export function createFormSaveRequestedEvent(
  options: FormComponentEventOptions<FormSaveRequestedEvent> = {}
): FormComponentEventResult<FormSaveRequestedEvent> {
  return createEventResult<FormSaveRequestedEvent>(FormComponentEventType.FORM_SAVE_REQUESTED, options);
}

/**
 * Helper factory for creating save execute command events (R15.15)
 */
export function createFormSaveExecuteEvent(
  options: FormComponentEventOptions<FormSaveExecuteEvent> = {}
): FormComponentEventResult<FormSaveExecuteEvent> {
  return createEventResult<FormSaveExecuteEvent>(FormComponentEventType.FORM_SAVE_EXECUTE, options);
}

/**
 * Helper factory for creating save success events (R15.15)
 */
export function createFormSaveSuccessEvent(
  options: FormComponentEventOptions<FormSaveSuccessEvent> = {}
): FormComponentEventResult<FormSaveSuccessEvent> {
  return createEventResult<FormSaveSuccessEvent>(FormComponentEventType.FORM_SAVE_SUCCESS, options);
}

/**
 * Helper factory for creating save failure events (R15.15)
 */
export function createFormSaveFailureEvent(
  options: FormComponentEventOptions<FormSaveFailureEvent> = {}
): FormComponentEventResult<FormSaveFailureEvent> {
  return createEventResult<FormSaveFailureEvent>(FormComponentEventType.FORM_SAVE_FAILURE, options);
}

export function createFormRuntimeActionInvokedEvent(
  options: FormComponentEventOptions<FormRuntimeActionInvokedEvent>
): FormComponentEventResult<FormRuntimeActionInvokedEvent> {
  return createEventResult<FormRuntimeActionInvokedEvent>(FormComponentEventType.FORM_RUNTIME_ACTION_INVOKED, options);
}

export function createGenerationLifecycleChangedEvent(
  options: FormComponentEventOptions<GenerationLifecycleChangedEvent>
): FormComponentEventResult<GenerationLifecycleChangedEvent> {
  return createEventResult<GenerationLifecycleChangedEvent>(
    FormComponentEventType.GENERATION_LIFECYCLE_CHANGED,
    options
  );
}

export function createGenerationPatchAppliedEvent(
  options: FormComponentEventOptions<GenerationPatchAppliedEvent>
): FormComponentEventResult<GenerationPatchAppliedEvent> {
  return createEventResult<GenerationPatchAppliedEvent>(FormComponentEventType.GENERATION_PATCH_APPLIED, options);
}

export function createFormDeleteRequestedEvent(
  options: FormComponentEventOptions<FormDeleteRequestedEvent> = {}
): FormComponentEventResult<FormDeleteRequestedEvent> {
  return createEventResult<FormDeleteRequestedEvent>(FormComponentEventType.FORM_DELETE_REQUESTED, options);
}

export function createFormDeleteExecuteEvent(
  options: FormComponentEventOptions<FormDeleteExecuteEvent> = {}
): FormComponentEventResult<FormDeleteExecuteEvent> {
  return createEventResult<FormDeleteExecuteEvent>(FormComponentEventType.FORM_DELETE_EXECUTE, options);
}

export function createFormDeleteSuccessEvent(
  options: FormComponentEventOptions<FormDeleteSuccessEvent> = {}
): FormComponentEventResult<FormDeleteSuccessEvent> {
  return createEventResult<FormDeleteSuccessEvent>(FormComponentEventType.FORM_DELETE_SUCCESS, options);
}

export function createFormDeleteFailureEvent(
  options: FormComponentEventOptions<FormDeleteFailureEvent> = {}
): FormComponentEventResult<FormDeleteFailureEvent> {
  return createEventResult<FormDeleteFailureEvent>(FormComponentEventType.FORM_DELETE_FAILURE, options);
}

/** Helper factory for creating validation broadcast events */
export function createFormValidationBroadcastEvent(
  options: FormComponentEventOptions<FormValidationBroadcastEvent>
): FormComponentEventResult<FormValidationBroadcastEvent> {
  return createEventResult<FormValidationBroadcastEvent>(FormComponentEventType.FORM_VALIDATION_BROADCAST, options);
}
/** Helper factory for creating validation change request events */
export function createFormValidationGroupsChangeRequestEvent(
  options: FormComponentEventOptions<FormValidationGroupsChangeRequestEvent>
): FormComponentEventResult<FormValidationGroupsChangeRequestEvent> {
  return createEventResult<FormValidationGroupsChangeRequestEvent>(
    FormComponentEventType.FORM_VALIDATION_CHANGE_REQUEST,
    options
  );
}

/** Helper factory for creating form dirty status request events */
export function createFormStatusDirtyRequestEvent(
  options: FormComponentEventOptions<FormStatusDirtyRequestEvent> = {}
): FormComponentEventResult<FormStatusDirtyRequestEvent> {
  return createEventResult<FormStatusDirtyRequestEvent>(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST, options);
}

/**
 * Helper factory for creating field item selected events
 */
export function createFieldItemSelectedEvent(
  options: FormComponentEventOptions<FieldItemSelectedEvent>
): FormComponentEventResult<FieldItemSelectedEvent> {
  return createEventResult<FieldItemSelectedEvent>(FormComponentEventType.FIELD_ITEM_SELECTED, options);
}

/**
 * Helper factory for creating form redirection requested events
 */
export function createFormRedirectRequestedEvent(
  options: FormComponentEventOptions<FormRedirectRequestedEvent> = {}
): FormComponentEventResult<FormRedirectRequestedEvent> {
  return createEventResult<FormRedirectRequestedEvent>(FormComponentEventType.FORM_REDIRECT_REQUESTED, options);
}
