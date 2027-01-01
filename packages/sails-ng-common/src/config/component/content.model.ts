import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';
import {
  ContentComponentName,
  ContentFieldComponentConfigOutline,
  ContentFieldComponentDefinitionOutline,
  ContentFormComponentDefinitionOutline,
} from './content.outline.js';

/* Content Component */

export class ContentFieldComponentConfig extends FieldComponentConfig implements ContentFieldComponentConfigOutline {
  template?: string;
  content?: unknown;
  contentIsTranslationCode?: boolean;
  translationContentFormat?: 'plain' | 'html';
  outputFormat?: string;

  constructor() {
    super();
  }
}

export class ContentFieldComponentDefinition
  extends FieldComponentDefinition
  implements ContentFieldComponentDefinitionOutline
{
  class = ContentComponentName;
  config?: ContentFieldComponentConfig;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitContentFieldComponentDefinition(this);
  }
}

/* Content Form Component */

export class ContentFormComponentDefinition
  extends FormComponentDefinition
  implements ContentFormComponentDefinitionOutline
{
  component!: ContentFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitContentFormComponentDefinition(this);
  }
}

export const ContentMap = [
  { kind: FieldComponentConfigKind, def: ContentFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: ContentFieldComponentDefinition, class: ContentComponentName },
  { kind: FormComponentDefinitionKind, def: ContentFormComponentDefinition, class: ContentComponentName },
];
export const ContentDefaults = {
  [FormComponentDefinitionKind]: {
    [ContentComponentName]: {
      [FieldComponentDefinitionKind]: ContentComponentName,
    },
  },
};
