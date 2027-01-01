export type FormEditorSettingsPanel = 'text' | 'date' | 'content' | 'layout';
export type FormEditorDefaultAnswer = 'string' | 'multiline' | 'date' | 'choice' | 'tree';

export interface FormEditorSetting {
  key: string;
  label: string;
  control: 'toggle' | 'integer' | 'number' | 'select' | 'translation' | 'path';
  options?: readonly (readonly [value: string, label: string])[];
  default?: string | boolean | number;
  minimum?: number;
  advanced?: boolean;
}

export interface FormEditorSettings {
  panel?: FormEditorSettingsPanel;
  defaultAnswer?: FormEditorDefaultAnswer;
  placeholder?: boolean;
  tooltip?: boolean;
  caption?: 'layout' | 'section' | 'component';
  visible?: boolean;
  readOnly?: boolean;
  layouts?: readonly string[];
  controls?: readonly FormEditorSetting[];
}

export interface FormEditorLayout {
  class: string;
  label: string;
  caption?: boolean;
  hiddenCaption?: boolean;
}

export type FormAnswerKind = 'stored' | 'calculated';

/** Authored JSON changes returned by a checked finding, with preconditions for undoable application. */
export interface FormAnswerRepair {
  owner: string;
  changes: Array<{ pointer: string; before?: unknown; after?: unknown }>;
}
