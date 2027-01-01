import {
  FieldComponentConfigFrameKindType,
  FieldComponentConfigKindType,
  FieldComponentDefinitionFrameKindType,
  FieldComponentDefinitionKindType,
  FieldModelConfigFrameKindType,
  FieldModelConfigKindType,
  FieldModelDefinitionFrameKindType,
  FieldModelDefinitionKindType,
  FormComponentDefinitionFrameKindType,
  FormComponentDefinitionKindType,
} from '../shared.outline.js';
import {
  FieldComponentConfigFrame,
  FieldComponentConfigOutline,
  FieldComponentDefinitionFrame,
  FieldComponentDefinitionOutline,
} from '../field-component.outline.js';

import {
  FieldModelConfigFrame,
  FieldModelConfigOutline,
  FieldModelDefinitionFrame,
  FieldModelDefinitionOutline,
} from '../field-model.outline.js';
import { FormComponentDefinitionFrame, FormComponentDefinitionOutline } from '../form-component.outline.js';
import { AvailableFieldLayoutDefinitionFrames, AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';

/* Date Input Component */
export const DateInputComponentName = 'DateInputComponent' as const;
export type DateInputComponentNameType = typeof DateInputComponentName;

/** Serializable picker options used by the Date input, with room for other picker settings. */
export interface DateInputPickerConfig extends Record<string, unknown> {
  dateInputFormat?: string;
  showWeekNumbers?: boolean;
  containerClass?: string;
  customTodayClass?: string;
  useUtc?: boolean;
  withTimepicker?: boolean;
  initCurrentTime?: boolean;
}

export interface DateInputFieldComponentConfigFrame extends FieldComponentConfigFrame {
  placeholder?: string;
  dateFormat?: string;
  showWeekNumbers?: boolean;
  containerClass?: string;
  enableTimePicker?: boolean;
  robustParsing?: boolean;
  bsFullConfig?: DateInputPickerConfig | null;
}

export interface DateInputFieldComponentConfigOutline
  extends DateInputFieldComponentConfigFrame, FieldComponentConfigOutline {}

export interface DateInputFieldComponentDefinitionFrame extends FieldComponentDefinitionFrame {
  class: DateInputComponentNameType;
  config?: DateInputFieldComponentConfigFrame;
}

export interface DateInputFieldComponentDefinitionOutline
  extends DateInputFieldComponentDefinitionFrame, FieldComponentDefinitionOutline {
  class: DateInputComponentNameType;
  config?: DateInputFieldComponentConfigOutline;
}

/* Date Input Model */
export const DateInputModelName = 'DateInputModel' as const;
export type DateInputModelNameType = typeof DateInputModelName;
export type DateInputModelValueType = Date | string | null;

export interface DateInputFieldModelConfigFrame extends FieldModelConfigFrame<DateInputModelValueType> {
  /** Store a calendar date as YYYY-MM-DD (or null), without a time or timezone. Defaults to false. */
  dateOnly?: boolean;
}

export interface DateInputFieldModelConfigOutline
  extends DateInputFieldModelConfigFrame, FieldModelConfigOutline<DateInputModelValueType> {}

export interface DateInputFieldModelDefinitionFrame extends FieldModelDefinitionFrame<DateInputModelValueType> {
  class: DateInputModelNameType;
  config?: DateInputFieldModelConfigFrame;
}

export interface DateInputFieldModelDefinitionOutline
  extends DateInputFieldModelDefinitionFrame, FieldModelDefinitionOutline<DateInputModelValueType> {
  class: DateInputModelNameType;
  config?: DateInputFieldModelConfigOutline;
}

/* Date Input Form Component */
export interface DateInputFormComponentDefinitionFrame extends FormComponentDefinitionFrame {
  component: DateInputFieldComponentDefinitionFrame;
  model?: DateInputFieldModelDefinitionFrame;
  layout?: AvailableFieldLayoutDefinitionFrames;
}

/**
 * Configures date entry and its serialised model value.
 *
 * @extensionPoint Use `DateInputComponent` with `DateInputModel` and the documented date configuration properties.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface DateInputFormComponentDefinitionOutline
  extends DateInputFormComponentDefinitionFrame, FormComponentDefinitionOutline {
  component: DateInputFieldComponentDefinitionOutline;
  model?: DateInputFieldModelDefinitionOutline;
  layout?: AvailableFieldLayoutDefinitionOutlines;
}

export type DateInputTypes =
  | { kind: FieldComponentConfigFrameKindType; class: DateInputFieldComponentConfigFrame }
  | { kind: FieldComponentDefinitionFrameKindType; class: DateInputFieldComponentDefinitionFrame }
  | { kind: FieldModelConfigFrameKindType; class: DateInputFieldModelConfigFrame }
  | { kind: FieldModelDefinitionFrameKindType; class: DateInputFieldModelDefinitionFrame }
  | { kind: FormComponentDefinitionFrameKindType; class: DateInputFormComponentDefinitionFrame }
  | { kind: FieldComponentConfigKindType; class: DateInputFieldComponentConfigOutline }
  | { kind: FieldComponentDefinitionKindType; class: DateInputFieldComponentDefinitionOutline }
  | { kind: FieldModelConfigKindType; class: DateInputFieldModelConfigOutline }
  | { kind: FieldModelDefinitionKindType; class: DateInputFieldModelDefinitionOutline }
  | { kind: FormComponentDefinitionKindType; class: DateInputFormComponentDefinitionOutline };
