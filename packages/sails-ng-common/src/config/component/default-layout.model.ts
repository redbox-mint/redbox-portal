import { FieldLayoutConfig, FieldLayoutDefinition } from '../field-layout.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  DefaultFieldLayoutConfigOutline,
  DefaultFieldLayoutDefinitionOutline,
  DefaultLayoutName,
} from './default-layout.outline.js';
import { FieldLayoutConfigKind, FieldLayoutDefinitionKind } from '../shared.outline.js';

/* Default Layout */

export class DefaultFieldLayoutConfig extends FieldLayoutConfig implements DefaultFieldLayoutConfigOutline {
  constructor() {
    super();
  }
}

export class DefaultFieldLayoutDefinition extends FieldLayoutDefinition implements DefaultFieldLayoutDefinitionOutline {
  class = DefaultLayoutName;
  config?: DefaultFieldLayoutConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitDefaultFieldLayoutDefinition(this);
  }
}

export const DefaultLayoutMap = [
  { kind: FieldLayoutConfigKind, def: DefaultFieldLayoutConfig },
  { kind: FieldLayoutDefinitionKind, def: DefaultFieldLayoutDefinition, class: DefaultLayoutName },
];
export const DefaultLayoutDefaults = {};
