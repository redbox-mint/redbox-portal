import {
  BaseFieldComponentConfigFrame,
  BaseFieldComponentDefinitionFrame,
  BaseFieldComponentDefinitionOutline,
} from './base-field-component.outline.js';

export interface FieldComponentConfigFrame extends BaseFieldComponentConfigFrame {
  /** Server-derived view carrier: retain this declared related control in disabled groups. */
  relatedViewPreserved?: boolean;
  onItemSelect?: {
    /** Dot-path into selectedItem.raw (or selectedItem) to extract this field's value */
    rawPath: string;
    /**
     * Value to set when selection is cleared. Defaults to null.
     * Should be type-compatible with the target control (e.g. string for text inputs, null for optional fields).
     */
    clearValue?: unknown;
  };
}

export interface FieldComponentConfigOutline extends FieldComponentConfigFrame {}

export interface FieldComponentDefinitionFrame extends BaseFieldComponentDefinitionFrame {
  config?: FieldComponentConfigFrame;
}

export interface FieldComponentDefinitionOutline
  extends BaseFieldComponentDefinitionOutline, FieldComponentDefinitionFrame {
  config?: FieldComponentConfigOutline;
}
