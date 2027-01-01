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
  DeleteButtonComponentName,
  DeleteButtonFieldComponentConfigOutline,
  DeleteButtonFieldComponentDefinitionOutline,
  DeleteButtonFormComponentDefinitionOutline,
} from './delete-button.outline.js';

export class DeleteButtonFieldComponentConfig
  extends FieldComponentConfig
  implements DeleteButtonFieldComponentConfigOutline
{
  confirmationMessage?: string;
  confirmationTitle?: string;
  cancelButtonMessage?: string;
  confirmButtonMessage?: string;
  buttonCssClasses?: string;
  closeOnDelete?: boolean;
  redirectLocation?: string;
  redirectDelaySeconds?: number;
}

export class DeleteButtonFieldComponentDefinition
  extends FieldComponentDefinition
  implements DeleteButtonFieldComponentDefinitionOutline
{
  class = DeleteButtonComponentName;
  config?: DeleteButtonFieldComponentConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDeleteButtonFieldComponentDefinition(this);
  }
}

export class DeleteButtonFormComponentDefinition
  extends FormComponentDefinition
  implements DeleteButtonFormComponentDefinitionOutline
{
  component!: DeleteButtonFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDeleteButtonFormComponentDefinition(this);
  }
}

export const DeleteButtonMap = [
  { kind: FieldComponentConfigKind, def: DeleteButtonFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: DeleteButtonFieldComponentDefinition, class: DeleteButtonComponentName },
  { kind: FormComponentDefinitionKind, def: DeleteButtonFormComponentDefinition, class: DeleteButtonComponentName },
];

export const DeleteButtonDefaults = {
  [FormComponentDefinitionKind]: {
    [DeleteButtonComponentName]: {
      [FieldComponentDefinitionKind]: DeleteButtonComponentName,
    },
  },
};
