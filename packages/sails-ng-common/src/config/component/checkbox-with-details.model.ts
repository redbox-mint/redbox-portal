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
  CheckboxWithDetailsComponentName,
  CheckboxWithDetailsFieldComponentConfigOutline,
  CheckboxWithDetailsFieldComponentDefinitionOutline,
  CheckboxWithDetailsFieldModelConfigOutline,
  CheckboxWithDetailsFieldModelDefinitionOutline,
  CheckboxWithDetailsFormComponentDefinitionOutline,
  CheckboxWithDetailsModelName,
  CheckboxWithDetailsModelValueType,
  CheckboxDetailFieldOutline,
  CheckboxWithDetailsOption,
} from './checkbox-with-details.outline.js';

/* Checkbox With Details Component */

export class CheckboxWithDetailsFieldComponentConfig
  extends FieldComponentConfig
  implements CheckboxWithDetailsFieldComponentConfigOutline
{
  options?: CheckboxWithDetailsOption[];
  detailFields?: CheckboxDetailFieldOutline[];
  detailFieldsByValue?: Record<string, CheckboxDetailFieldOutline[]>;
  vocabRef?: string;
  inlineVocab?: boolean;
  /** When set, options whose value is not listed are disabled. */
  enabledOptionValues?: string[] | null;
  historicalVocabMode?: HistoricalVocabMode;
}

export class CheckboxWithDetailsFieldComponentDefinition
  extends FieldComponentDefinition
  implements CheckboxWithDetailsFieldComponentDefinitionOutline
{
  class = CheckboxWithDetailsComponentName;
  config?: CheckboxWithDetailsFieldComponentConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxWithDetailsFieldComponentDefinition(this);
  }
}

/* Checkbox With Details Model */

export class CheckboxWithDetailsFieldModelConfig
  extends FieldModelConfig<CheckboxWithDetailsModelValueType>
  implements CheckboxWithDetailsFieldModelConfigOutline {}

export class CheckboxWithDetailsFieldModelDefinition
  extends FieldModelDefinition<CheckboxWithDetailsModelValueType>
  implements CheckboxWithDetailsFieldModelDefinitionOutline
{
  class = CheckboxWithDetailsModelName;
  config?: CheckboxWithDetailsFieldModelConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxWithDetailsFieldModelDefinition(this);
  }
}

/* Checkbox With Details Form Component */

export class CheckboxWithDetailsFormComponentDefinition
  extends FormComponentDefinition
  implements CheckboxWithDetailsFormComponentDefinitionOutline
{
  public component!: CheckboxWithDetailsFieldComponentDefinitionOutline;
  public model?: CheckboxWithDetailsFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCheckboxWithDetailsFormComponentDefinition(this);
  }
}

export const CheckboxWithDetailsMap = [
  { kind: FieldComponentConfigKind, def: CheckboxWithDetailsFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: CheckboxWithDetailsFieldComponentDefinition,
    class: CheckboxWithDetailsComponentName,
  },
  { kind: FieldModelConfigKind, def: CheckboxWithDetailsFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: CheckboxWithDetailsFieldModelDefinition, class: CheckboxWithDetailsModelName },
  {
    kind: FormComponentDefinitionKind,
    def: CheckboxWithDetailsFormComponentDefinition,
    class: CheckboxWithDetailsComponentName,
  },
];
export const CheckboxWithDetailsDefaults = {
  [FormComponentDefinitionKind]: {
    [CheckboxWithDetailsComponentName]: {
      [FieldComponentDefinitionKind]: CheckboxWithDetailsComponentName,
      [FieldModelDefinitionKind]: CheckboxWithDetailsModelName,
    },
  },
};
