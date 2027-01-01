import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import {
  CancelButtonComponentName,
  CancelButtonFieldComponentConfigOutline,
  CancelButtonFieldComponentDefinitionOutline,
  CancelButtonFormComponentDefinitionOutline,
} from './cancel-button.outline.js';

/* Cancel Button Component */

export class CancelButtonFieldComponentConfig
  extends FieldComponentConfig
  implements CancelButtonFieldComponentConfigOutline
{
  confirmationMessage?: string;
  confirmationTitle?: string;
  cancelButtonMessage?: string;
  confirmButtonMessage?: string;
  buttonCssClasses?: string;
  redirectLocation?: string;
  redirectDelaySeconds?: number;

  constructor() {
    super();
  }
}

export class CancelButtonFieldComponentDefinition
  extends FieldComponentDefinition
  implements CancelButtonFieldComponentDefinitionOutline
{
  class = CancelButtonComponentName;
  config?: CancelButtonFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCancelButtonFieldComponentDefinition(this);
  }
}

/* Cancel Button Form Component */

export class CancelButtonFormComponentDefinition
  extends FormComponentDefinition
  implements CancelButtonFormComponentDefinitionOutline
{
  component!: CancelButtonFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitCancelButtonFormComponentDefinition(this);
  }
}

export const CancelButtonMap = [
  { kind: FieldComponentConfigKind, def: CancelButtonFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: CancelButtonFieldComponentDefinition, class: CancelButtonComponentName },
  { kind: FormComponentDefinitionKind, def: CancelButtonFormComponentDefinition, class: CancelButtonComponentName },
];
export const CancelButtonDefaults = {
  [FormComponentDefinitionKind]: {
    [CancelButtonComponentName]: {
      [FieldComponentDefinitionKind]: CancelButtonComponentName,
    },
  },
};
