import {
  FieldComponentConfigFrame,
  FieldComponentConfigOutline,
  FieldComponentDefinitionFrame,
  FieldComponentDefinitionOutline,
} from '../field-component.outline.js';
import { FormComponentDefinitionFrame, FormComponentDefinitionOutline } from '../form-component.outline.js';
import { AvailableFieldLayoutDefinitionFrames, AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import {
  FieldComponentConfigFrameKindType,
  FieldComponentConfigKindType,
  FieldComponentDefinitionFrameKindType,
  FieldComponentDefinitionKindType,
  FormComponentDefinitionFrameKindType,
  FormComponentDefinitionKindType,
} from '../shared.outline.js';

export const SuggestedValidationSummaryComponentName = 'SuggestedValidationSummaryComponent' as const;
export type SuggestedValidationSummaryComponentNameType = typeof SuggestedValidationSummaryComponentName;

export interface SuggestedValidationSummaryFieldComponentConfigFrame extends FieldComponentConfigFrame {
  enabledValidationGroups?: string[];
  includeTabLabel?: boolean;
  showWhenValid?: boolean;
  header?: string;
}

export interface SuggestedValidationSummaryFieldComponentConfigOutline
  extends SuggestedValidationSummaryFieldComponentConfigFrame, FieldComponentConfigOutline {}

export interface SuggestedValidationSummaryFieldComponentDefinitionFrame extends FieldComponentDefinitionFrame {
  class: SuggestedValidationSummaryComponentNameType;
  config?: SuggestedValidationSummaryFieldComponentConfigFrame;
}

export interface SuggestedValidationSummaryFieldComponentDefinitionOutline
  extends SuggestedValidationSummaryFieldComponentDefinitionFrame, FieldComponentDefinitionOutline {
  class: SuggestedValidationSummaryComponentNameType;
  config?: SuggestedValidationSummaryFieldComponentConfigOutline;
}

export interface SuggestedValidationSummaryFormComponentDefinitionFrame extends FormComponentDefinitionFrame {
  component: SuggestedValidationSummaryFieldComponentDefinitionFrame;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionFrames;
}

/**
 * Displays advisory validation suggestions separately from blocking errors.
 *
 * @extensionPoint Use `SuggestedValidationSummaryComponent` to present configured non-blocking validation feedback.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface SuggestedValidationSummaryFormComponentDefinitionOutline
  extends SuggestedValidationSummaryFormComponentDefinitionFrame, FormComponentDefinitionOutline {
  component: SuggestedValidationSummaryFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;
}

export type SuggestedValidationSummaryTypes =
  | { kind: FieldComponentConfigFrameKindType; class: SuggestedValidationSummaryFieldComponentConfigFrame }
  | { kind: FieldComponentDefinitionFrameKindType; class: SuggestedValidationSummaryFieldComponentDefinitionFrame }
  | { kind: FormComponentDefinitionFrameKindType; class: SuggestedValidationSummaryFormComponentDefinitionFrame }
  | { kind: FieldComponentConfigKindType; class: SuggestedValidationSummaryFieldComponentConfigOutline }
  | { kind: FieldComponentDefinitionKindType; class: SuggestedValidationSummaryFieldComponentDefinitionOutline }
  | { kind: FormComponentDefinitionKindType; class: SuggestedValidationSummaryFormComponentDefinitionOutline };
