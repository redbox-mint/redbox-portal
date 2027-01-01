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
  TabNavButtonComponentName,
  TabNavButtonFieldComponentConfigOutline,
  TabNavButtonFieldComponentDefinitionOutline,
  TabNavButtonFormComponentDefinitionOutline,
} from './tab-nav-button.outline.js';

/* Tab Nav Button Component */

export class TabNavButtonFieldComponentConfig
  extends FieldComponentConfig
  implements TabNavButtonFieldComponentConfigOutline
{
  prevLabel?: string;
  nextLabel?: string;
  targetTabContainerId?: string;
  endDisplayMode?: string;

  constructor() {
    super();
  }
}

export class TabNavButtonFieldComponentDefinition
  extends FieldComponentDefinition
  implements TabNavButtonFieldComponentDefinitionOutline
{
  class = TabNavButtonComponentName;
  config?: TabNavButtonFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitTabNavButtonFieldComponentDefinition(this);
  }
}

/* Tab Nav Button Form Component */

export class TabNavButtonFormComponentDefinition
  extends FormComponentDefinition
  implements TabNavButtonFormComponentDefinitionOutline
{
  component!: TabNavButtonFieldComponentDefinitionOutline;
  model?: never;
  layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitTabNavButtonFormComponentDefinition(this);
  }
}

export const TabNavButtonMap = [
  { kind: FieldComponentConfigKind, def: TabNavButtonFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: TabNavButtonFieldComponentDefinition, class: TabNavButtonComponentName },
  { kind: FormComponentDefinitionKind, def: TabNavButtonFormComponentDefinition, class: TabNavButtonComponentName },
];
export const TabNavButtonDefaults = {
  [FormComponentDefinitionKind]: {
    [TabNavButtonComponentName]: {
      [FieldComponentDefinitionKind]: TabNavButtonComponentName,
    },
  },
};
