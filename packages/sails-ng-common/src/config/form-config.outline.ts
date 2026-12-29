import { FormValidationGroups, FormValidatorTargetFieldConfig } from '../validation/form.model.js';
import {
  AvailableFormComponentDefinitionFrames,
  AvailableFormComponentDefinitionOutlines,
} from './dictionary.outline.js';
import { CanVisit } from './visitor/base.outline.js';
import { KeyValueStringNested, KeyValueStringProperty } from './shared.outline.js';
import { MetadataReadConfiguration, FormExpressionsConfigOutline } from './form-component.outline.js';
import { FormBehaviourConfigFrame } from './form-behaviour.outline.js';
import { ValidationOperationDefinition } from '../validation/record-validation.model.js';
import type { RelatedFormDescriptors } from '../related-records.model.js';

/** Closed vocabulary for stored values that may have multiple historical representations. */
export type MetadataValueType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'null';
export type MetadataValueTypes = readonly (MetadataValueType | { readonly items: readonly MetadataValueType[] })[];

/** Server-side policy for a top-level stored metadata key. */
export interface MetadataFieldWritePolicy {
  /** Always discard this UI-only value before persistence. */
  transient?: boolean;
  /** Keep the stored value on updates. Creation can initialise it. */
  readOnly?: boolean;
  /** On update, permit changes only for these roles in the record's brand. */
  editRoles?: readonly string[];
}

/**
 * The top-level form config interface that provides typing for the object literal and schema.
 *
 * @extensionPoint Hook form registrations provide objects conforming to this contract; component definitions must use registered component, model, and layout class names.
 * @remarks The generated JSON Schema validates the serializable frame. Runtime construction also applies defaults and visitor transformations.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface FormConfigFrame {
  /** Explicit, server-enforced policies for this form’s top-level stored metadata keys. */
  metadataWritePolicy?: Readonly<Record<string, MetadataFieldWritePolicy>>;
  /** Explicit read metadata by exact record type, including generated view-only forms. */
  readMetadata?: Record<string, MetadataReadConfiguration>;
  /** Derived server data; never trusted as authoritative write configuration. */
  relatedRecords?: RelatedFormDescriptors;
  /**
   * optional form name, will be used to identify the form in the config
   */
  name: string;
  /**
   * the record type
   */
  type?: string;

  // -- DOM related config --

  /**
   * the dom element type to inject, e.g. div, span, etc. leave empty to use 'ng-container'
   */
  domElementType?: string;
  /**
   * optional form dom id property. When set, value will be injected into the overall dom node
   */
  domId?: string;
  /**
   * the optional css clases to be applied to the form dom node in view / read-only mode
   */
  viewCssClasses?: KeyValueStringProperty;
  /**
   * the optional css clases to be applied to the form dom node in edit mode
   */
  editCssClasses?: KeyValueStringProperty;
  /**
   * optional configuration to set in each component
   */
  defaultComponentConfig?: KeyValueStringNested;

  // -- validation-related config --

  /**
   * The validation groups to enable for the form.
   * The validation groups will be set as part of loading the form.
   * Default ["all"] if none specified.
   *
   * In the angular form:
   * - The available validation groups cannot change.
   * - The groups a validator belongs to cannot change.
   * - The currently enabled validation groups can change.
   *
   * It is possible to change the enabled validation groups after the form has loaded.
   * This is done by changing this property in the Form Component config.
   * Use component expressions with target 'form.enabledValidationGroups' to trigger the event.
   *
   * Use Cases for whether a validator is enabled or disabled in the angular form.
   *
   * Must change as the user is interacting with the form:
   *  - Enabled only when a component is visible (or hidden), and disabled otherwise.
   *  - Enabled based on the value in another component.
   *  - Enabled when a particular system integration / external state is activated or changed, and disabled otherwise.
   *
   *  Change based on state provided from the server that does not change in the angular form:
   *  - Disabled for a new form, but enabled for a saved form.
   *  - Enabled for some workflow stages, but disabled in other stages.
   */
  enabledValidationGroups?: string[];
  /**
   * The validators that are configured at the form level, usually because they involve two or more fields.
   */
  validators?: FormValidatorTargetFieldConfig[];
  /**
   * The validation groups available in this form.
   * These are the only validation group names that can be used in the validator config.
   */
  validationGroups?: FormValidationGroups;
  /**
   * Server-owned validation intents supported by this form, keyed by the
   * case-sensitive operation name sent by save actions.
   */
  validationOperations?: Record<string, ValidationOperationDefinition>;
  /**
   * Controls how server-side metadata returned after save is applied to the form.
   */
  serverSyncOnSave?: 'always' | 'preserveLocalEdits' | 'never';

  // -- Component-related config --

  /**
   * TODO: the default layout component
   */
  defaultLayoutComponent?: string;
  /**
   * the components of this form
   */
  componentDefinitions: AvailableFormComponentDefinitionFrames[];
  /**
   * debug: show the form JSON
   * Default false.
   */
  debugValue?: boolean;
  /**
   * A record with string keys and expression template values for defining expressions.
   */
  expressions?: FormExpressionsConfigOutline[];
  /**
   * Form-level automation rules introduced by the form behaviours v1 feature.
   *
   * Behaviours complement, rather than replace, component expressions:
   * expressions remain component-scoped and mostly synchronous, while behaviours
   * operate at form scope and may run async processor/action pipelines.
   */
  behaviours?: FormBehaviourConfigFrame[];
  /**
   * The list of fields that are attachments.
   * This is automatically populated by the form config visitor.
   */
  attachmentFields?: string[];
}

export interface FormConfigOutline extends FormConfigFrame, CanVisit {
  componentDefinitions: AvailableFormComponentDefinitionOutlines[];
}
