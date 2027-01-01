import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import {
  SaveStatusComponentName,
  SaveStatusFieldComponentConfigOutline,
  SaveStatusFieldComponentDefinitionOutline,
  SaveStatusFormComponentDefinitionOutline,
} from './save-status.outline.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';

/* Save Status Component */

export class SaveStatusFieldComponentConfig
  extends FieldComponentConfig
  implements SaveStatusFieldComponentConfigOutline
{
  successDisplayDurationMs = 3000;
  showClientValidationFailure?: boolean;
  warningMessageCreate?: string;
  warningMessageUpdate?: string;
  unknownMessageCreate?: string;
  unknownMessageUpdate?: string;

  constructor() {
    super();
  }
}

export class SaveStatusFieldComponentDefinition
  extends FieldComponentDefinition
  implements SaveStatusFieldComponentDefinitionOutline
{
  class = SaveStatusComponentName;
  config?: SaveStatusFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitSaveStatusFieldComponentDefinition(this);
  }
}

/* Save Status Form Component */

export class SaveStatusFormComponentDefinition
  extends FormComponentDefinition
  implements SaveStatusFormComponentDefinitionOutline
{
  component!: SaveStatusFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitSaveStatusFormComponentDefinition(this);
  }
}

export const SaveStatusMap = [
  { kind: FieldComponentConfigKind, def: SaveStatusFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: SaveStatusFieldComponentDefinition,
    class: SaveStatusComponentName,
  },
  {
    kind: FormComponentDefinitionKind,
    def: SaveStatusFormComponentDefinition,
    class: SaveStatusComponentName,
  },
];
export const SaveStatusDefaults = {
  [FormComponentDefinitionKind]: {
    [SaveStatusComponentName]: {
      [FieldComponentDefinitionKind]: SaveStatusComponentName,
    },
  },
};
