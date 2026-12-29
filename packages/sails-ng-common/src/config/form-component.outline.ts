import { CanVisit } from './visitor/base.outline.js';
import { FieldModelDefinitionFrame, FieldModelDefinitionOutline } from './field-model.outline.js';
import { FieldComponentDefinitionFrame, FieldComponentDefinitionOutline } from './field-component.outline.js';
import { FormModesConfig } from './shared.outline.js';
import { FieldLayoutDefinitionFrame, FieldLayoutDefinitionOutline } from './field-layout.outline.js';
import { ComponentClassNamesType, LayoutClassNamesType, ModelClassNamesType } from './dictionary.model.js';
import {
  RepeatableComponentName,
  type RepeatableFieldComponentDefinitionFrame,
} from './component/repeatable.outline.js';

/**
 * The kinds of conditions available for expressions.
 *
 * JSONPointer - Uses JSON Pointer syntax to point to a value in the form data. For wiring events between fields, this is often sufficient. This is simple and fast to evaluate.
 *
 * JSONata - Uses the JSONata query and transformation language to evaluate more complex conditions based on data supplied at evaluation time. Template must resolve to a truthy value. This is more powerful but may be slower to evaluate.
 *
 * JSONataQuery - Similar to JSONata, but uses the FormComponent.componentDefQuerySource in addition to those supplied at evaluation time. This is useful for conditions that depend on multiple fields or the structure of the form itself.
 *
 * @see FormExpressionsConfigFrame.conditionKind
 */
export const ExpressionsConditionKind = {
  JSONPointer: 'jsonpointer',
  JSONata: 'jsonata',
  JSONataQuery: 'jsonata_query',
} as const;

export type ExpressionsConditionKindType = (typeof ExpressionsConditionKind)[keyof typeof ExpressionsConditionKind];

/**
 * The shared properties for an expression config.
 *
 * Notes:
 * - 'target': Optional property name that will receive the result of the expression.
 *   If unspecified, the result is not stored. Note that the template or operation might set values directly.
 * - 'operation' and 'template': Must specify one of these.
 */
interface FormExpressionsBaseConfigFrame {
  /**
   * The JSONata template or customised JSONPointer string that resolves to a boolean indicating whether to execute the expression. If unspecified, the expression always executes.
   */
  condition?: string;
  /**
   * The kind of condition to use.
   */
  conditionKind?: ExpressionsConditionKindType;
  /**
   * Indicates whether the expression has a template defined. Set when template is stripped prior to sending to client.
   */
  hasTemplate?: boolean;
  /**
   * Optional flag to indicate whether the expression will run when the form is ready. Defaults to true.
   */
  runOnFormReady?: boolean;
  /** Keep this visibility expression when the field is transformed for view mode. */
  runInViewMode?: boolean;
  /** When false, the expression is omitted from the View projection. */
  runInView?: boolean;
}

/**
 * An expression that requires the operation.
 */
interface FormExpressionsOperationConfigFrame {
  /**
   * The name of the entry in the `operations` dictionary to execute.
   * Must be provided.
   */
  operation: string;
  /**
   * The JSONata template for the expression. This only is populated in the server-side, the client side will retrieve the template from the pre-compiled dictionary.
   * Optional when operation is provided.
   */
  template?: string;
}

/**
 * An expression that requires the template.
 */
interface FormExpressionsTemplateConfigFrame {
  /**
   * The JSONata template for the expression. This only is populated in the server-side, the client side will retrieve the template from the pre-compiled dictionary.
   * Must be provided.
   */
  template: string;
  /**
   * The name of the entry in the `operations` dictionary to execute.
   * Optional when template is provided.
   */
  operation?: string;
}

export const FormExpressionsTargetModelValue = 'model.value' as const;
type FormExpressionsTargetModelValueType = typeof FormExpressionsTargetModelValue;
interface FormExpressionsTargetModelValueConfigFrame {
  /**
   * The component's model value will receive the result of the expression.
   */
  target: FormExpressionsTargetModelValueType;
}

export const FormExpressionsTargetModelDisabled = 'model.disabled' as const;
type FormExpressionsTargetModelDisabledType = typeof FormExpressionsTargetModelDisabled;
interface FormExpressionsTargetModelDisabledConfigFrame {
  /**
   * The component's model disabled property will receive the result of the expression.
   */
  target: FormExpressionsTargetModelDisabledType;
}

export const FormExpressionsTargetLayoutPrefix = 'layout.' as const;
type FormExpressionsTargetLayoutPrefixType = typeof FormExpressionsTargetLayoutPrefix;
type FormExpressionsTargetLayoutPropertyType = `${FormExpressionsTargetLayoutPrefixType}${string}`;
interface FormExpressionsTargetLayoutConfigFrame {
  /**
   * Layout property name that will receive the result of the expression.
   */
  target: FormExpressionsTargetLayoutPropertyType;
}

export const FormExpressionsTargetComponentPrefix = 'component.' as const;
type FormExpressionsTargetComponentPrefixType = typeof FormExpressionsTargetComponentPrefix;
type FormExpressionsTargetComponentPropertyType = `${FormExpressionsTargetComponentPrefixType}${string}`;
interface FormExpressionsTargetComponentConfigFrame {
  /**
   * Component property name that will receive the result of the expression.
   */
  target: FormExpressionsTargetComponentPropertyType;
}

export const FormExpressionsTargetFieldVisible = 'field.visible' as const;
type FormExpressionsTargetFieldVisibleType = typeof FormExpressionsTargetFieldVisible;
interface FormExpressionsTargetFieldVisibleConfigFrame {
  /**
   * A convenience target that sets both `component.visible` and `layout.visible`.
   */
  target: FormExpressionsTargetFieldVisibleType;
}
export const FormExpressionsTargetFieldDisabled = 'field.disabled' as const;
type FormExpressionsTargetFieldDisabledType = typeof FormExpressionsTargetFieldDisabled;
interface FormExpressionsTargetFieldDisabledConfigFrame {
  /**
   * A convenience target that sets all of `component.disabled`, `layout.disabled`, and `model.disabled`.
   */
  target: FormExpressionsTargetFieldDisabledType;
}

export const FormExpressionsTargetFieldReadonly = 'field.readonly' as const;
interface FormExpressionsTargetFieldReadonlyConfigFrame {
  target: typeof FormExpressionsTargetFieldReadonly;
  /** Lock the field until this expression or another converted writer produces its first result. */
  initialReadonly?: boolean;
}

export const FormExpressionsTargetValidationGroups = 'form.enabledValidationGroups' as const;
type FormExpressionsTargetValidationGroupsType = typeof FormExpressionsTargetValidationGroups;
interface FormExpressionsTargetValidationGroupsConfigFrame {
  /**
   * Create an event to change the enabled validation groups to be as the result of the expression specifies.
   */
  target: FormExpressionsTargetValidationGroupsType;
}

/**
 * Union of all expression target identifiers.
 *
 * Shared by the component-scoped expressions feature and the form-level
 * behaviour actions (`setUIProperty` / `setUIProperties` / `runTemplate`
 * instruction lists) so both use the same target vocabulary.
 */
export type FormExpressionsTargetType =
  | FormExpressionsTargetModelValueType
  | FormExpressionsTargetModelDisabledType
  | FormExpressionsTargetLayoutPropertyType
  | FormExpressionsTargetComponentPropertyType
  | FormExpressionsTargetFieldVisibleType
  | FormExpressionsTargetFieldDisabledType
  | typeof FormExpressionsTargetFieldReadonly
  | FormExpressionsTargetValidationGroupsType;

/*
 * Expression with either operation or template and no target.
 */

export interface FormExpressionsOperationNoTargetConfigFrame
  extends FormExpressionsBaseConfigFrame, FormExpressionsOperationConfigFrame {}

export interface FormExpressionsTemplateNoTargetConfigFrame
  extends FormExpressionsBaseConfigFrame, FormExpressionsTemplateConfigFrame {}

/*
 * Expression with either operation or template and model.value target.
 */

export interface FormExpressionsOperationModelValueConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetModelValueConfigFrame {}

export interface FormExpressionsTemplateModelValueConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetModelValueConfigFrame {}

/*
 * Expression with either operation or template and model.disabled target.
 */

export interface FormExpressionsOperationModelDisabledConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetModelDisabledConfigFrame {}

export interface FormExpressionsTemplateModelDisabledConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetModelDisabledConfigFrame {}

/*
 * Expression with either operation or template and layout.* target.
 */

export interface FormExpressionsOperationLayoutConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetLayoutConfigFrame {}

export interface FormExpressionsTemplateLayoutConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetLayoutConfigFrame {}

/*
 * Expression with either operation or template and component.* target.
 */

export interface FormExpressionsOperationComponentConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetComponentConfigFrame {}

export interface FormExpressionsTemplateComponentConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetComponentConfigFrame {}

/*
 * Expression with either operation or template and field.visible target.
 */

export interface FormExpressionsOperationFieldVisibleConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetFieldVisibleConfigFrame {}

export interface FormExpressionsTemplateFieldVisibleConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetFieldVisibleConfigFrame {}

/*
 * Expression with either operation or template and field.disabled target.
 */

export interface FormExpressionsOperationFieldDisabledConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetFieldDisabledConfigFrame {}

export interface FormExpressionsTemplateFieldDisabledConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetFieldDisabledConfigFrame {}

/*
 * Expression with either operation or template and form.enabledValidationGroups target.
 */

export interface FormExpressionsOperationValidationGroupsConfigFrame
  extends FormExpressionsOperationNoTargetConfigFrame, FormExpressionsTargetValidationGroupsConfigFrame {}

export interface FormExpressionsTemplateValidationGroupsConfigFrame
  extends FormExpressionsTemplateNoTargetConfigFrame, FormExpressionsTargetValidationGroupsConfigFrame {}

/**
 * The available form expression configuration structures.
 */
export type FormExpressionsOptionsConfigFrame =
  | FormExpressionsOperationNoTargetConfigFrame
  | FormExpressionsTemplateNoTargetConfigFrame
  | FormExpressionsOperationModelValueConfigFrame
  | FormExpressionsTemplateModelValueConfigFrame
  | FormExpressionsOperationModelDisabledConfigFrame
  | FormExpressionsTemplateModelDisabledConfigFrame
  | FormExpressionsOperationLayoutConfigFrame
  | FormExpressionsTemplateLayoutConfigFrame
  | FormExpressionsOperationComponentConfigFrame
  | FormExpressionsTemplateComponentConfigFrame
  | FormExpressionsOperationFieldVisibleConfigFrame
  | FormExpressionsTemplateFieldVisibleConfigFrame
  | FormExpressionsOperationFieldDisabledConfigFrame
  | FormExpressionsTemplateFieldDisabledConfigFrame
  | (FormExpressionsOperationNoTargetConfigFrame & FormExpressionsTargetFieldReadonlyConfigFrame)
  | (FormExpressionsTemplateNoTargetConfigFrame & FormExpressionsTargetFieldReadonlyConfigFrame)
  | FormExpressionsOperationValidationGroupsConfigFrame
  | FormExpressionsTemplateValidationGroupsConfigFrame;

/**
 * The expressions for a component.
 */
export interface FormExpressionsConfigFrame {
  /**
   * The unique short name of the expression.
   */
  name: string;
  /**
   * A description of the expression.
   */
  description?: string;
  /**
   * The configuration for the expression.
   */
  config: FormExpressionsOptionsConfigFrame;
}

export interface FormExpressionsConfigOutline extends FormExpressionsConfigFrame {}

export interface FormConstraintConfigFrame {
  /**
   * The current user must fulfill these authorization constraints.
   * This is only available on the server side.
   * These are checked first.
   */
  authorization?: FormConstraintAuthorizationConfigFrame;
  /**
   * This form field is included when the displayed form is in one of these modes.
   * If this is not specified, the form field will be included in all modes.
   */
  allowModes?: FormModesConfig[];
  /**
   * Exclude these modes even when allowModes includes them. This lets two
   * mode-specific definitions share a display restriction without changing
   * which definition belongs to each mode.
   */
  denyModes?: FormModesConfig[];
}

export interface FormConstraintConfigOutline extends FormConstraintConfigFrame {
  authorization?: FormConstraintAuthorizationConfigOutline;
}

export interface FormConstraintAuthorizationConfigFrame {
  /**
   * The current user must have at least one of these roles for the form field to be included.
   *
   * e.g. allowRoles: ['Admin', 'Librarians'],
   */
  allowRoles?: string[];
  /**
   * The form field will be excluded if the current user has any of these roles.
   *
   * e.g. denyRoles: ['Admin', 'Librarians'],
   */
  denyRoles?: string[];
}

export interface FormConstraintAuthorizationConfigOutline extends FormConstraintAuthorizationConfigFrame {}

/**
 * The classes to transform to for each item that requires a class.
 */
export type FormOverrideModeClassesConfig = {
  component?: ComponentClassNamesType;
  model?: ModelClassNamesType;
  layout?: LayoutClassNamesType;
  /**
   * When the mode's transform produces a ContentComponent, this Handlebars template replaces the generated one.
   * It renders with the client content-component context (`content` = the field's pruned value, plus `formData`,
   * `branding`, `portal`, `oid`, `workflow`). The transformed component is made visible so edit-mode visibility
   * defaults do not suppress the custom view. A layout hidden for edit mode is shown when transformed content is
   * non-empty and remains hidden when it is empty. It is ignored when no transform to ContentComponent occurs.
   */
  template?: string;
};

/**
 * The form mode to class name mapping.
 */
export type FormOverrideModesClassConfig = Partial<{
  /**
   * Optional entries where the key is a form mode,
   * and the value is the class to use for each item that requires a class.
   */
  [key in FormModesConfig]: FormOverrideModeClassesConfig;
}>;

/**
 * The available options for overriding the form config.
 */
export interface FormOverrideConfigFrame {
  /**
   * Replace the form component name property value with the value of this property.
   */
  replaceName?: string;

  /**
   * When the form mode is the object key (one of the form modes), set the class as per the value object.
   */
  formModeClasses?: FormOverrideModesClassConfig;

  /**
   * The name of the reusable form config to insert in place of this element.
   */
  reusableFormName?: string;
}

export interface FormOverrideConfigOutline extends FormOverrideConfigFrame {}

/**
 * The form component interface that provides typing for the object literal and schema.
 */
/** Explicit persisted read shape. Objects expose only named properties; no raw JSON escape hatch. */
export type MetadataReadShape = {
  label?: string;
} & (
  | { type: 'string' | 'number' | 'integer' | 'boolean' }
  | { type: 'object'; properties: Record<string, MetadataReadShape> }
  | { type: 'array'; items: MetadataReadShape }
);

export interface MetadataReadConfiguration {
  properties: Record<string, MetadataReadShape>;
  /** Top-level metadata property used as the record's display identity. */
  identity?: string;
  /** Ordered top-level metadata properties offered as default columns. */
  defaultColumns?: string[];
}

export interface FormComponentDefinitionFrame {
  /** Explicit persisted read shape; write validation remains unchanged. */
  readShape?: MetadataReadShape;
  /** Transient display output while this relation has a selected reference. */
  relatedDisplay?: { relationId: string };
  /**
   * Stored field name. Anonymous components, including repeatable group templates, can use null.
   */
  name: string | null;
  /**
   * The definition of the model that backs the form field.
   */
  model?: FieldModelDefinitionFrame<unknown>;
  /**
   * The definition of the client-side component for the form field.
   */
  component: FieldComponentDefinitionFrame;
  /**
   * The definition of the client-side layout for this form field.
   */
  layout?: FieldLayoutDefinitionFrame;
  /**
   * A record with string keys and expression template values for defining expressions.
   */
  expressions?: FormExpressionsConfigFrame[];
  /**
   * For a custom form component definition, module defines where to find the definition.
   */
  module?: string;
  /**
   * Constraints / prerequisites for this component to be included in the form definition.
   */
  constraints?: FormConstraintConfigFrame;
  /**
   * Optional ways to extend or replace parts of the form config.
   */
  overrides?: FormOverrideConfigFrame;
}

/** A disabled layer stays excluded unless the form defines an expression that can enable it. */
export function isStaticallyDisabledFormField(item: FormComponentDefinitionFrame): boolean {
  const targets = (item.expressions ?? []).map(({ config }) => ('target' in config ? config.target : undefined));
  // Angular's component setter updates the component and its model.
  const componentCanEnable = targets.includes('component.disabled');
  if (
    !targets.includes('field.disabled') &&
    ((item.model?.config?.disabled === true && !componentCanEnable && !targets.includes('model.disabled')) ||
      (item.component?.config?.disabled === true && !componentCanEnable) ||
      (item.layout?.config?.disabled === true && !targets.includes('layout.disabled')))
  ) {
    return true;
  }
  if (item.component?.class !== RepeatableComponentName) return false;
  const template = (item.component as RepeatableFieldComponentDefinitionFrame).config?.elementTemplate;
  // An enabled row layout still allows removal and reordering of read-only values.
  return !!template && template.layout?.config?.disabled === true && isStaticallyDisabledFormField(template);
}

/** Runtime metadata for an unsaved draft preview. */
export interface PreviewFormDefinition {
  pointer: string;
  componentClass: string;
  authoredTemplate?: boolean;
  templatePointer?: string;
  sampleLookup?: boolean;
  unavailable?: string;
}

export interface FormComponentDefinitionOutline extends FormComponentDefinitionFrame, CanVisit {
  model?: FieldModelDefinitionOutline<unknown>;
  component: FieldComponentDefinitionOutline;
  layout?: FieldLayoutDefinitionOutline;
  expressions?: FormExpressionsConfigOutline[];
  constraints?: FormConstraintConfigOutline;
  overrides?: FormOverrideConfigOutline;
  previewDefinition?: PreviewFormDefinition;
}
