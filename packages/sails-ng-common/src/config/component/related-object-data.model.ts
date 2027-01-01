import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import { FieldComponentDefinition } from '../field-component.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import { ContentFieldComponentConfig } from './content.model.js';
import {
  RelatedObjectDataComponentName,
  RelatedObjectDataFieldComponentConfigOutline,
  RelatedObjectDataFieldComponentDefinitionOutline,
  RelatedObjectDataFormComponentDefinitionOutline,
  RelatedObjectSummary,
} from './related-object-data.outline.js';

export class RelatedObjectDataFieldComponentConfig
  extends ContentFieldComponentConfig
  implements RelatedObjectDataFieldComponentConfigOutline
{
  /** Opt in to the existing relatedTo relation; incompatible with legacy reference configuration. */
  relationId?: string;
  /** Default false. */
  required?: boolean;
  dataPath?: string;
  oidProperty?: string;
  relatedFields?: string[];
  relatedObjects?: RelatedObjectSummary[];
  accessDeniedOids?: string[];
  failedOids?: string[];
}

export class RelatedObjectDataFieldComponentDefinition
  extends FieldComponentDefinition
  implements RelatedObjectDataFieldComponentDefinitionOutline
{
  class = RelatedObjectDataComponentName;
  config?: RelatedObjectDataFieldComponentConfig;
  async accept(visitor: FormConfigVisitorOutline): Promise<void> {
    await visitor.visitRelatedObjectDataFieldComponentDefinition(this);
  }
}

export class RelatedObjectDataFormComponentDefinition
  extends FormComponentDefinition
  implements RelatedObjectDataFormComponentDefinitionOutline
{
  component!: RelatedObjectDataFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;
  async accept(visitor: FormConfigVisitorOutline): Promise<void> {
    await visitor.visitRelatedObjectDataFormComponentDefinition(this);
  }
}

export const RelatedObjectDataMap = [
  { kind: FieldComponentConfigKind, def: RelatedObjectDataFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: RelatedObjectDataFieldComponentDefinition,
    class: RelatedObjectDataComponentName,
  },
  {
    kind: FormComponentDefinitionKind,
    def: RelatedObjectDataFormComponentDefinition,
    class: RelatedObjectDataComponentName,
  },
];
export const RelatedObjectDataDefaults = {
  [FormComponentDefinitionKind]: {
    [RelatedObjectDataComponentName]: { [FieldComponentDefinitionKind]: RelatedObjectDataComponentName },
  },
};
