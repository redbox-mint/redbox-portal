import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { FieldModelConfig, FieldModelDefinition } from '../field-model.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { FieldLayoutDefinition } from '../field-layout.model.js';
import { ActionRowFieldLayoutConfig } from './action-row-layout.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FieldLayoutConfigKind,
  FieldLayoutDefinitionKind,
  FieldModelConfigKind,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import {
  RepeatableComponentName,
  RepeatableElementFieldLayoutConfigOutline,
  RepeatableElementFieldLayoutDefinitionOutline,
  RepeatableElementLayoutName,
  RepeatableFieldComponentConfigOutline,
  RepeatableFieldComponentDefinitionOutline,
  RepeatableFieldModelConfigOutline,
  RepeatableFieldModelDefinitionOutline,
  RepeatableFormComponentDefinitionOutline,
  RepeatableModelName,
  RepeatableModelValueType,
} from './repeatable.outline.js';
import {
  AvailableFieldLayoutDefinitionOutlines,
  AvailableFormComponentDefinitionOutlines,
} from '../dictionary.outline.js';

/* Repeatable Component */
export class RepeatableFieldComponentConfig
  extends FieldComponentConfig
  implements RepeatableFieldComponentConfigOutline
{
  elementTemplate!: AvailableFormComponentDefinitionOutlines;
  addButtonShow = true;
  allowZeroRows = false;
  hideWhenZeroRows = false;
  canSort?: boolean;

  constructor() {
    super();
  }

  /**
   * Create a unique ID using the current timestamp and a random number.
   * This unique id must not be stored in the database.
   * It will be different for each form load.
   * It is for distinguishing the repeatable element entries.
   */
  public static getLocalUID(): string {
    const randomNumber = Math.floor(Math.random() * 10000)
      .toString()
      .padStart(5, '0');
    return `${Date.now()}-${randomNumber}`;
  }
}

export class RepeatableFieldComponentDefinition
  extends FieldComponentDefinition
  implements RepeatableFieldComponentDefinitionOutline
{
  class = RepeatableComponentName;
  config?: RepeatableFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRepeatableFieldComponentDefinition(this);
  }
}

/* Repeatable Model */
export class RepeatableFieldModelConfig
  extends FieldModelConfig<RepeatableModelValueType>
  implements RepeatableFieldModelConfigOutline
{
  constructor() {
    super();
  }
}

export class RepeatableFieldModelDefinition
  extends FieldModelDefinition<RepeatableModelValueType>
  implements RepeatableFieldModelDefinitionOutline
{
  class = RepeatableModelName;
  config?: RepeatableFieldModelConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRepeatableFieldModelDefinition(this);
  }
}

/* Repeatable Element Layout */
export class RepeatableElementFieldLayoutConfig
  extends ActionRowFieldLayoutConfig
  implements RepeatableElementFieldLayoutConfigOutline
{
  constructor() {
    super();
  }
}

export class RepeatableElementFieldLayoutDefinition
  extends FieldLayoutDefinition
  implements RepeatableElementFieldLayoutDefinitionOutline
{
  public class = RepeatableElementLayoutName;
  public config?: RepeatableElementFieldLayoutConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRepeatableElementFieldLayoutDefinition(this);
  }
}

/* Repeatable Form Component */
export class RepeatableFormComponentDefinition
  extends FormComponentDefinition
  implements RepeatableFormComponentDefinitionOutline
{
  public component!: RepeatableFieldComponentDefinitionOutline;
  public model?: RepeatableFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRepeatableFormComponentDefinition(this);
  }
}

export const RepeatableMap = [
  { kind: FieldComponentConfigKind, def: RepeatableFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: RepeatableFieldComponentDefinition, class: RepeatableComponentName },
  { kind: FieldModelConfigKind, def: RepeatableFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: RepeatableFieldModelDefinition, class: RepeatableModelName },
  { kind: FieldLayoutConfigKind, def: RepeatableElementFieldLayoutConfig },
  { kind: FieldLayoutDefinitionKind, def: RepeatableElementFieldLayoutDefinition, class: RepeatableElementLayoutName },
  { kind: FormComponentDefinitionKind, def: RepeatableFormComponentDefinition, class: RepeatableComponentName },
];
export const RepeatableDefaults = {
  [FormComponentDefinitionKind]: {
    [RepeatableComponentName]: {
      [FieldComponentDefinitionKind]: RepeatableComponentName,
      [FieldModelDefinitionKind]: RepeatableModelName,
    },
  },
};
