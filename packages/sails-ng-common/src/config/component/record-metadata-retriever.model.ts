import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  RecordMetadataRetrieverComponentName,
  RecordMetadataRetrieverFieldComponentConfigOutline,
  RecordMetadataRetrieverFieldComponentDefinitionOutline,
  RecordMetadataRetrieverFormComponentDefinitionOutline,
} from './record-metadata-retriever.outline.js';

export class RecordMetadataRetrieverFieldComponentConfig
  extends FieldComponentConfig
  implements RecordMetadataRetrieverFieldComponentConfigOutline
{
  constructor() {
    super();
  }
}

export class RecordMetadataRetrieverFieldComponentDefinition
  extends FieldComponentDefinition
  implements RecordMetadataRetrieverFieldComponentDefinitionOutline
{
  class = RecordMetadataRetrieverComponentName;
  config?: RecordMetadataRetrieverFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRecordMetadataRetrieverFieldComponentDefinition(this);
  }
}

export class RecordMetadataRetrieverFormComponentDefinition
  extends FormComponentDefinition
  implements RecordMetadataRetrieverFormComponentDefinitionOutline
{
  component!: RecordMetadataRetrieverFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitRecordMetadataRetrieverFormComponentDefinition(this);
  }
}

export const RecordMetadataRetrieverMap = [
  { kind: FieldComponentConfigKind, def: RecordMetadataRetrieverFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: RecordMetadataRetrieverFieldComponentDefinition,
    class: RecordMetadataRetrieverComponentName,
  },
  {
    kind: FormComponentDefinitionKind,
    def: RecordMetadataRetrieverFormComponentDefinition,
    class: RecordMetadataRetrieverComponentName,
  },
];

export const RecordMetadataRetrieverDefaults = {
  [FormComponentDefinitionKind]: {
    [RecordMetadataRetrieverComponentName]: {
      [FieldComponentDefinitionKind]: RecordMetadataRetrieverComponentName,
    },
  },
};
