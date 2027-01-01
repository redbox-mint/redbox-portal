import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FieldLayoutConfigKind,
  FieldLayoutDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { FieldLayoutConfig, FieldLayoutDefinition } from '../field-layout.model.js';
import {
  AccordionComponentName,
  AccordionFieldComponentConfigOutline,
  AccordionFieldComponentDefinitionOutline,
  AccordionFieldLayoutConfigOutline,
  AccordionFieldLayoutDefinitionOutline,
  AccordionFormComponentDefinitionOutline,
  AccordionLayoutName,
  AccordionPanelComponentName,
  AccordionPanelFieldComponentConfigOutline,
  AccordionPanelFieldComponentDefinitionOutline,
  AccordionPanelFieldLayoutConfigOutline,
  AccordionPanelFieldLayoutDefinitionOutline,
  AccordionPanelFormComponentDefinitionOutline,
  AccordionStartingOpenModeOptionsType,
  AccordionPanelLayoutName,
} from './accordion.outline.js';

/* Accordion Component */

export class AccordionFieldComponentConfig
  extends FieldComponentConfig
  implements AccordionFieldComponentConfigOutline
{
  panels: AccordionPanelFormComponentDefinitionOutline[];
  startingOpenMode: AccordionStartingOpenModeOptionsType = 'all-open';
  hostCssClasses = 'view-accordion';

  constructor() {
    super();
    this.panels = [];
  }
}

export class AccordionFieldComponentDefinition
  extends FieldComponentDefinition
  implements AccordionFieldComponentDefinitionOutline
{
  class = AccordionComponentName;
  config?: AccordionFieldComponentConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionFieldComponentDefinition(this);
  }
}

/* Accordion Panel Component */

export class AccordionPanelFieldComponentConfig
  extends FieldComponentConfig
  implements AccordionPanelFieldComponentConfigOutline
{
  componentDefinitions: AccordionPanelFieldComponentConfigOutline['componentDefinitions'];

  constructor() {
    super();
    this.componentDefinitions = [];
  }
}

export class AccordionPanelFieldComponentDefinition
  extends FieldComponentDefinition
  implements AccordionPanelFieldComponentDefinitionOutline
{
  class = AccordionPanelComponentName;
  config?: AccordionPanelFieldComponentConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionPanelFieldComponentDefinition(this);
  }
}

/* Accordion Layout */

export class AccordionFieldLayoutConfig extends FieldLayoutConfig implements AccordionFieldLayoutConfigOutline {
  constructor() {
    super();
  }
}

export class AccordionFieldLayoutDefinition
  extends FieldLayoutDefinition
  implements AccordionFieldLayoutDefinitionOutline
{
  class = AccordionLayoutName;
  config?: AccordionFieldLayoutConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionFieldLayoutDefinition(this);
  }
}

/* Accordion Panel Layout */

export class AccordionPanelFieldLayoutConfig
  extends FieldLayoutConfig
  implements AccordionPanelFieldLayoutConfigOutline
{
  buttonLabel?: string;

  constructor() {
    super();
  }
}

export class AccordionPanelFieldLayoutDefinition
  extends FieldLayoutDefinition
  implements AccordionPanelFieldLayoutDefinitionOutline
{
  class = AccordionPanelLayoutName;
  config?: AccordionPanelFieldLayoutConfigOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionPanelFieldLayoutDefinition(this);
  }
}

/* Accordion Form Components */

export class AccordionFormComponentDefinition
  extends FormComponentDefinition
  implements AccordionFormComponentDefinitionOutline
{
  public component!: AccordionFieldComponentDefinitionOutline;
  public model?: never;
  public layout?: AccordionFieldLayoutDefinitionOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionFormComponentDefinition(this);
  }
}

export class AccordionPanelFormComponentDefinition
  extends FormComponentDefinition
  implements AccordionPanelFormComponentDefinitionOutline
{
  public component!: AccordionPanelFieldComponentDefinitionOutline;
  public model?: never;
  public layout?: AccordionPanelFieldLayoutDefinitionOutline;

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitAccordionPanelFormComponentDefinition(this);
  }
}

export const AccordionMap = [
  { kind: FieldComponentConfigKind, def: AccordionFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: AccordionFieldComponentDefinition, class: AccordionComponentName },
  { kind: FieldLayoutConfigKind, def: AccordionFieldLayoutConfig },
  { kind: FieldLayoutDefinitionKind, def: AccordionFieldLayoutDefinition, class: AccordionLayoutName },
  { kind: FormComponentDefinitionKind, def: AccordionFormComponentDefinition, class: AccordionComponentName },
  { kind: FieldComponentConfigKind, def: AccordionPanelFieldComponentConfig },
  {
    kind: FieldComponentDefinitionKind,
    def: AccordionPanelFieldComponentDefinition,
    class: AccordionPanelComponentName,
  },
  { kind: FieldLayoutConfigKind, def: AccordionPanelFieldLayoutConfig },
  { kind: FieldLayoutDefinitionKind, def: AccordionPanelFieldLayoutDefinition, class: AccordionPanelLayoutName },
  {
    kind: FormComponentDefinitionKind,
    def: AccordionPanelFormComponentDefinition,
    class: AccordionPanelComponentName,
  },
];

export const AccordionDefaults = {
  [FormComponentDefinitionKind]: {
    [AccordionComponentName]: {
      [FieldComponentDefinitionKind]: AccordionComponentName,
      [FieldLayoutDefinitionKind]: AccordionLayoutName,
    },
    [AccordionPanelComponentName]: {
      [FieldComponentDefinitionKind]: AccordionPanelComponentName,
      [FieldLayoutDefinitionKind]: AccordionPanelLayoutName,
    },
  },
};
