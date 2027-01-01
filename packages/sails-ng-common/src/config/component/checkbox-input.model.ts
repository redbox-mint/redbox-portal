import { FieldModelConfig, FieldModelDefinition } from '../field-model.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FieldModelConfigKind,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import type { HistoricalVocabMode } from './dropdown-input.outline.js';
import {
  CheckboxInputComponentName,
  CheckboxInputFieldComponentConfigOutline,
  CheckboxInputFieldComponentDefinitionOutline,
  CheckboxInputFieldModelConfigOutline,
  CheckboxInputFieldModelDefinitionOutline,
  CheckboxInputFormComponentDefinitionOutline,
  CheckboxInputModelName,
  CheckboxInputModelValueType,
  CheckboxOption,
} from './checkbox-input.outline.js';

/* Checkbox Input Component */

export class CheckboxInputFieldComponentConfig
  extends FieldComponentConfig
  implements CheckboxInputFieldComponentConfigOutline
{
  placeholder?: string;
  options: CheckboxOption[] = [];
  multipleValues?: boolean;
  booleanMode?: boolean;
  vocabRef?: string;
  inlineVocab?: boolean;
  /** When set, options whose value is not listed are disabled. */
  enabledOptionValues?: string[] | null;
  historicalVocabMode?: HistoricalVocabMode;

  constructor() {
    super();
  }
}

export class CheckboxInputFieldComponentDefinition
  extends FieldComponentDefinition
  implements CheckboxInputFieldComponentDefinitionOutline
{
  class = CheckboxInputComponentName;
  config?: CheckboxInputFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxInputFieldComponentDefinition(this);
  }
}

/* Checkbox Input Model */

export class CheckboxInputFieldModelConfig
  extends FieldModelConfig<CheckboxInputModelValueType>
  implements CheckboxInputFieldModelConfigOutline
{
  constructor() {
    super();
  }
}

export class CheckboxInputFieldModelDefinition
  extends FieldModelDefinition<CheckboxInputModelValueType>
  implements CheckboxInputFieldModelDefinitionOutline
{
  class = CheckboxInputModelName;
  config?: CheckboxInputFieldModelConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxInputFieldModelDefinition(this);
  }
}

/* Checkbox Input Form Component */

export class CheckboxInputFormComponentDefinition
  extends FormComponentDefinition
  implements CheckboxInputFormComponentDefinitionOutline
{
  public component!: CheckboxInputFieldComponentDefinitionOutline;
  public model?: CheckboxInputFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxInputFormComponentDefinition(this);
  }
}

export const CheckboxInputMap = [
  { kind: FieldComponentConfigKind, def: CheckboxInputFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: CheckboxInputFieldComponentDefinition, class: CheckboxInputComponentName },
  { kind: FieldModelConfigKind, def: CheckboxInputFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: CheckboxInputFieldModelDefinition, class: CheckboxInputModelName },
  { kind: FormComponentDefinitionKind, def: CheckboxInputFormComponentDefinition, class: CheckboxInputComponentName },
];
export const CheckboxInputDefaults = {
  [FormComponentDefinitionKind]: {
    [CheckboxInputComponentName]: {
      [FieldComponentDefinitionKind]: CheckboxInputComponentName,
      [FieldModelDefinitionKind]: CheckboxInputModelName,
    },
  },
};
