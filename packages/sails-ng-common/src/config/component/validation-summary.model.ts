import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import {
  ValidationSummaryComponentName,
  ValidationSummaryFieldComponentConfigOutline,
  ValidationSummaryFieldComponentDefinitionOutline,
  ValidationSummaryFormComponentDefinitionOutline,
} from './validation-summary.outline.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';

/*  Validation Summary Component */

export class ValidationSummaryFieldComponentConfig
  extends FieldComponentConfig
  implements ValidationSummaryFieldComponentConfigOutline
{
  showWhenValid = false;
  deferErrorsOnNewRecord = false;

  constructor() {
    super();
  }
}

export class ValidationSummaryFieldComponentDefinition
  extends FieldComponentDefinition
  implements ValidationSummaryFieldComponentDefinitionOutline
{
  class = ValidationSummaryComponentName;
  config?: ValidationSummaryFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitValidationSummaryFieldComponentDefinition(this);
  }
}

/* Validation Summary Form Component */

export class ValidationSummaryFormComponentDefinition
  extends FormComponentDefinition
  implements ValidationSummaryFormComponentDefinitionOutline
{
  component!: ValidationSummaryFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitValidationSummaryFormComponentDefinition(this);
  }
}

export const ValidationSummaryMap = [
  { kind: FieldComponentConfigKind, def: ValidationSummaryFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: ValidationSummaryFieldComponentDefinition,
    class: ValidationSummaryComponentName,
  },
  {
    kind: FormComponentDefinitionKind,
    def: ValidationSummaryFormComponentDefinition,
    class: ValidationSummaryComponentName,
  },
];
export const ValidationSummaryDefaults = {
  [FormComponentDefinitionKind]: {
    [ValidationSummaryComponentName]: {
      [FieldComponentDefinitionKind]: ValidationSummaryComponentName,
    },
  },
};
