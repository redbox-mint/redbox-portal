import { FieldLayoutConfig, FieldLayoutDefinition } from '../field-layout.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  InlineFieldLayoutConfigOutline,
  InlineFieldLayoutDefinitionOutline,
  InlineLayoutName,
} from './inline-layout.outline.js';
import { FieldLayoutConfigKind, FieldLayoutDefinitionKind } from '../shared.outline.js';

export class InlineFieldLayoutConfig extends FieldLayoutConfig implements InlineFieldLayoutConfigOutline {
  constructor() {
    super();
  }
}

export class InlineFieldLayoutDefinition extends FieldLayoutDefinition implements InlineFieldLayoutDefinitionOutline {
  class = InlineLayoutName;
  config?: InlineFieldLayoutConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitInlineFieldLayoutDefinition(this);
  }
}

export const InlineLayoutMap = [
  { kind: FieldLayoutConfigKind, def: InlineFieldLayoutConfig },
  { kind: FieldLayoutDefinitionKind, def: InlineFieldLayoutDefinition, class: InlineLayoutName },
];
export const InlineLayoutDefaults = {};
