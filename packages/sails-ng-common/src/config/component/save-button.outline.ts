import {
    FieldComponentConfigFrame, FieldComponentConfigOutline,
    FieldComponentDefinitionFrame,
    FieldComponentDefinitionOutline
} from "../field-component.outline";
import {FormComponentDefinitionFrame, FormComponentDefinitionOutline} from "../form-component.outline";
import {AvailableFieldLayoutDefinitionFrames, AvailableFieldLayoutDefinitionOutlines} from "../dictionary.outline";
import {
    FieldComponentConfigFrameKindType, FieldComponentConfigKindType,
    FieldComponentDefinitionFrameKindType, FieldComponentDefinitionKindType,
    FormComponentDefinitionFrameKindType, FormComponentDefinitionKindType
} from "../shared.outline";

/* Save Button Component */

export const SaveButtonComponentName = "SaveButtonComponent" as const;
export type SaveButtonComponentNameType = typeof SaveButtonComponentName;

export interface SaveButtonFieldComponentConfigFrame extends FieldComponentConfigFrame {
  /**
   * Server-owned validation intent to apply to this save.
   * This is independent of targetStep and does not make client validation groups authoritative.
   */
  operation?: string;
  /**
   * Try to transition to this workflow step as part of the save process on the server.
   */
  targetStep?: string;
  /**
   * Save the form, even if it would otherwise not be able to save.
   * For example, save even if nothing has changed or there are validation failures.
   */
  forceSave?: boolean;
  /**
   * The label to set to the button while saving.
   */
  labelSaving?: string;
  /**
   * CSS classes to apply to the underlying button element.
   * Example: 'btn-success' or 'btn btn-success'.
   */
  buttonCssClasses?: string;
  /**
   * Validation groups to enable for this save request.
   * Defaults to the form's current enabled validation groups.
   */
  enabledValidationGroups?: string[];
  /**
   * Disable the button when the current validation groups block saving. Default true.
   * Set false to let the user attempt a save and see the errors for that action.
   */
  disableWhenInvalid?: boolean;
  /**
   * Set true to require unsaved changes, including for workflow transitions.
   * Set false to skip the dirty check. By default only workflow transition buttons skip it.
   */
  disableWhenPristine?: boolean;
  /**
   * Whether to 'close' the form by redirecting on a successful save. Default false.
   */
  closeOnSave?: boolean;
  keepTabOnCreate?: string;
  /**
   * The relative url to redirect to on a successful save if closeOnSave is true.
   * Leave empty to use the browser's location.back.
   */
  redirectLocation?: string;
  /**
   * The delay before redirecting on a successful save if closeOnSave is true.
   * Default is 3 seconds delay.
   */
  redirectDelaySeconds?: number;
  /** Ask for confirmation before publishing a save request. Blank or absent skips the dialog. */
  confirmationMessage?: string;
  /** Optional confirmation title and button labels; translation keys are supported. */
  confirmationTitle?: string;
  cancelButtonMessage?: string;
  confirmButtonMessage?: string;
}

export interface SaveButtonFieldComponentConfigOutline extends SaveButtonFieldComponentConfigFrame, FieldComponentConfigOutline {
}

export interface SaveButtonFieldComponentDefinitionFrame extends FieldComponentDefinitionFrame {
    class: SaveButtonComponentNameType;
    config?: SaveButtonFieldComponentConfigFrame;
}

export interface SaveButtonFieldComponentDefinitionOutline extends SaveButtonFieldComponentDefinitionFrame, FieldComponentDefinitionOutline {
    class: SaveButtonComponentNameType;
    config?: SaveButtonFieldComponentConfigOutline;
}


/* Save Button Form Component */

export interface SaveButtonFormComponentDefinitionFrame extends FormComponentDefinitionFrame {
    component: SaveButtonFieldComponentDefinitionFrame;
    model?: never;
    layout?: AvailableFieldLayoutDefinitionFrames;
}

/**
 * Configures the primary form save action.
 *
 * @extensionPoint Use `SaveButtonComponent` in form action areas and configure its supported label and save behaviour.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface SaveButtonFormComponentDefinitionOutline extends SaveButtonFormComponentDefinitionFrame, FormComponentDefinitionOutline {
    component: SaveButtonFieldComponentDefinitionOutline;
    model?: never;
    layout?: AvailableFieldLayoutDefinitionOutlines;
}

export type SaveButtonTypes =
    | { kind: FieldComponentConfigFrameKindType, class: SaveButtonFieldComponentConfigFrame }
    | { kind: FieldComponentDefinitionFrameKindType, class: SaveButtonFieldComponentDefinitionFrame }
    | { kind: FormComponentDefinitionFrameKindType, class: SaveButtonFormComponentDefinitionFrame }
    | { kind: FieldComponentConfigKindType, class: SaveButtonFieldComponentConfigOutline }
    | { kind: FieldComponentDefinitionKindType, class: SaveButtonFieldComponentDefinitionOutline }
    | { kind: FormComponentDefinitionKindType, class: SaveButtonFormComponentDefinitionOutline }
    ;
