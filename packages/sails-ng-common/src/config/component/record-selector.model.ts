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
import {
  RecordSelectorComponentName,
  RecordSelectorFieldComponentConfigOutline,
  RecordSelectorFieldComponentDefinitionOutline,
  RecordSelectorFieldModelConfigOutline,
  RecordSelectorFieldModelDefinitionOutline,
  RecordSelectorFormComponentDefinitionOutline,
  RecordSelectorModelName,
  RecordSelectorModelValueType,
} from './record-selector.outline.js';

export class RecordSelectorFieldComponentConfig
  extends FieldComponentConfig
  implements RecordSelectorFieldComponentConfigOutline
{
  columnTitle = 'Record title';
  relationshipId?: string;
  recordType?: string;
  workflowState = '';
  filterMode = 'default';
  filterFields: string[] = [];
}

export class RecordSelectorFieldComponentDefinition
  extends FieldComponentDefinition
  implements RecordSelectorFieldComponentDefinitionOutline
{
  class = RecordSelectorComponentName;
  config?: RecordSelectorFieldComponentConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRecordSelectorFieldComponentDefinition(this);
  }
}

export class RecordSelectorFieldModelConfig
  extends FieldModelConfig<RecordSelectorModelValueType>
  implements RecordSelectorFieldModelConfigOutline {}

export class RecordSelectorFieldModelDefinition
  extends FieldModelDefinition<RecordSelectorModelValueType>
  implements RecordSelectorFieldModelDefinitionOutline
{
  class = RecordSelectorModelName;
  config?: RecordSelectorFieldModelConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRecordSelectorFieldModelDefinition(this);
  }
}

export class RecordSelectorFormComponentDefinition
  extends FormComponentDefinition
  implements RecordSelectorFormComponentDefinitionOutline
{
  public component!: RecordSelectorFieldComponentDefinitionOutline;
  public model?: RecordSelectorFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRecordSelectorFormComponentDefinition(this);
  }
}

export const RecordSelectorMap = [
  { kind: FieldComponentConfigKind, def: RecordSelectorFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: RecordSelectorFieldComponentDefinition,
    class: RecordSelectorComponentName,
  },
  { kind: FieldModelConfigKind, def: RecordSelectorFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: RecordSelectorFieldModelDefinition, class: RecordSelectorModelName },
  { kind: FormComponentDefinitionKind, def: RecordSelectorFormComponentDefinition, class: RecordSelectorComponentName },
];

export const RecordSelectorDefaults = {
  [FormComponentDefinitionKind]: {
    [RecordSelectorComponentName]: {
      [FieldComponentDefinitionKind]: RecordSelectorComponentName,
      [FieldModelDefinitionKind]: RecordSelectorModelName,
    },
  },
};
