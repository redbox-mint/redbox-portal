import { FieldComponentConfig, FieldComponentDefinition } from '../field-component.model.js';
import { FieldModelConfig, FieldModelDefinition } from '../field-model.model.js';
import { FormComponentDefinition } from '../form-component.model.js';
import { FormConfigVisitorOutline } from '../visitor/base.outline.js';
import {
  FieldComponentConfigKind,
  FieldComponentDefinitionKind,
  FieldModelConfigKind,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
} from '../shared.outline.js';
import {
  QuestionTreeComponentName,
  QuestionTreeFieldComponentConfigOutline,
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFieldModelConfigOutline,
  QuestionTreeFieldModelDefinitionOutline,
  QuestionTreeFormComponentDefinitionOutline,
  QuestionTreeModelName,
  QuestionTreeModelValueType,
  QuestionTreeOutcome,
  QuestionTreeMeta,
  QuestionTreeQuestion,
} from './question-tree.outline.js';
import {
  AvailableFieldLayoutDefinitionOutlines,
  AvailableFormComponentDefinitionOutlines,
} from '../dictionary.outline.js';

/* QuestionTree Component */

export class QuestionTreeFieldComponentConfig
  extends FieldComponentConfig
  implements QuestionTreeFieldComponentConfigOutline
{
  availableOutcomes: QuestionTreeOutcome[];
  availableMeta?: QuestionTreeMeta;
  questions: QuestionTreeQuestion[];
  componentDefinitions: AvailableFormComponentDefinitionOutlines[];

  constructor() {
    super();
    this.availableOutcomes = [];
    this.questions = [];
    this.componentDefinitions = [];
  }
}

export class QuestionTreeFieldComponentDefinition
  extends FieldComponentDefinition
  implements QuestionTreeFieldComponentDefinitionOutline
{
  class = QuestionTreeComponentName;
  config?: QuestionTreeFieldComponentConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitQuestionTreeFieldComponentDefinition(this);
  }
}

/* QuestionTree Model */
export class QuestionTreeFieldModelConfig
  extends FieldModelConfig<QuestionTreeModelValueType>
  implements QuestionTreeFieldModelConfigOutline
{
  constructor() {
    super();
  }
}

export class QuestionTreeFieldModelDefinition
  extends FieldModelDefinition<QuestionTreeModelValueType>
  implements QuestionTreeFieldModelDefinitionOutline
{
  class = QuestionTreeModelName;
  config?: QuestionTreeFieldModelConfigOutline;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitQuestionTreeFieldModelDefinition(this);
  }
}

/* QuestionTree Form Component */
export class QuestionTreeFormComponentDefinition
  extends FormComponentDefinition
  implements QuestionTreeFormComponentDefinitionOutline
{
  public component!: QuestionTreeFieldComponentDefinitionOutline;
  public model?: QuestionTreeFieldModelDefinitionOutline;
  public layout?: AvailableFieldLayoutDefinitionOutlines;

  constructor() {
    super();
  }

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitQuestionTreeFormComponentDefinition(this);
  }
}

export const QuestionTreeMap = [
  { kind: FieldComponentConfigKind, def: QuestionTreeFieldComponentConfig },
  { kind: FieldComponentDefinitionKind, def: QuestionTreeFieldComponentDefinition, class: QuestionTreeComponentName },
  { kind: FieldModelConfigKind, def: QuestionTreeFieldModelConfig },
  { kind: FieldModelDefinitionKind, def: QuestionTreeFieldModelDefinition, class: QuestionTreeModelName },
  { kind: FormComponentDefinitionKind, def: QuestionTreeFormComponentDefinition, class: QuestionTreeComponentName },
];
export const QuestionTreeDefaults = {
  [FormComponentDefinitionKind]: {
    [QuestionTreeComponentName]: {
      [FieldComponentDefinitionKind]: QuestionTreeComponentName,
      [FieldModelDefinitionKind]: QuestionTreeModelName,
    },
  },
};
