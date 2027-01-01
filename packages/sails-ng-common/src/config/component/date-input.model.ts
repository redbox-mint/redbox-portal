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
  DateInputComponentName,
  type DateInputPickerConfig,
  DateInputFieldComponentConfigOutline,
  DateInputFieldComponentDefinitionOutline,
  DateInputFieldModelConfigOutline,
  DateInputFieldModelDefinitionOutline,
  DateInputFormComponentDefinitionOutline,
  DateInputModelName,
  DateInputModelValueType,
} from './date-input.outline.js';

/* Date Input Component */

export class DateInputFieldComponentConfig
  extends FieldComponentConfig
  implements DateInputFieldComponentConfigOutline
{
  placeholder?: string = 'yyyy/mm/dd';
  dateFormat?: string = 'YYYY/MM/DD';
  showWeekNumbers?: boolean = false;
  containerClass?: string = 'theme-dark-blue';
  enableTimePicker?: boolean = false;
  robustParsing?: boolean = true;
  bsFullConfig?: DateInputPickerConfig | null = null;

  constructor() {
    super();
  }
}

export class DateInputFieldComponentDefinition
  extends FieldComponentDefinition
  implements DateInputFieldComponentDefinitionOutline
{
  class = DateInputComponentName;
  config?: DateInputFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDateInputFieldComponentDefinition(this);
  }
}

/* Date Input Model */

export class DateInputFieldModelConfig
  extends FieldModelConfig<DateInputModelValueType>
  implements DateInputFieldModelConfigOutline
{
  dateOnly?: boolean = false;
  constructor() {
    super();
  }
}

export class DateInputFieldModelDefinition
  extends FieldModelDefinition<DateInputModelValueType>
  implements DateInputFieldModelDefinitionOutline
{
  class = DateInputModelName;
  config?: DateInputFieldModelConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDateInputFieldModelDefinition(this);
  }
}

/* Date Input Form Component */

export class DateInputFormComponentDefinition
  extends FormComponentDefinition
  implements DateInputFormComponentDefinitionOutline
{
  public component!: DateInputFieldComponentDefinitionOutline;
  public model?: DateInputFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDateInputFormComponentDefinition(this);
  }
}

export const DateInputMap = [
  { kind: FieldComponentConfigKind, def: DateInputFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: DateInputFieldComponentDefinition, class: DateInputComponentName },
  { kind: FieldModelConfigKind, def: DateInputFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: DateInputFieldModelDefinition, class: DateInputModelName },
  { kind: FormComponentDefinitionKind, def: DateInputFormComponentDefinition, class: DateInputComponentName },
];
export const DateInputDefaults = {
  [FormComponentDefinitionKind]: {
    [DateInputComponentName]: {
      [FieldComponentDefinitionKind]: DateInputComponentName,
      [FieldModelDefinitionKind]: DateInputModelName,
    },
  },
};
