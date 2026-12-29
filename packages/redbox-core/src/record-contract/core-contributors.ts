import {
  checkboxDetailFields,
  type CheckboxWithDetailsFieldComponentConfigFrame,
  type FormComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';

import type {
  ContractArrayNode,
  ContractCondition,
  ContractJsonPrimitive,
  ContractNode,
  ContractObjectNode,
  ContractScalarNode,
  RecordContractDiagnostic,
  RecordContractPointer,
} from './types.js';
import type {
  RecordContractComponentContribution,
  RecordContractComponentContributor,
  RecordContractContributorCompileContext,
  RecordContractContributorNullability,
} from './contributor-registry.js';
import { joinRecordContractPointer } from './json-pointer.js';

export type CoreRecordContractComponentClassification =
  'scalar' | 'object' | 'array' | 'specialized' | 'container' | 'non-persisting';

/** Closed inventory used by startup/CI coverage checks. */
export const CORE_RECORD_CONTRACT_COMPONENT_INVENTORY = {
  AccordionComponent: 'container',
  AccordionPanelComponent: 'container',
  CancelButtonComponent: 'non-persisting',
  CheckboxInputComponent: 'scalar',
  CheckboxWithDetailsComponent: 'array',
  CheckboxTreeComponent: 'specialized',
  ContentComponent: 'non-persisting',
  DataLocationComponent: 'specialized',
  DateInputComponent: 'scalar',
  DeleteButtonComponent: 'non-persisting',
  DropdownInputComponent: 'scalar',
  FileUploadComponent: 'specialized',
  GroupComponent: 'object',
  IntegrationStatusComponent: 'non-persisting',
  MapComponent: 'specialized',
  PDFListComponent: 'specialized',
  PublishDataLocationRefreshComponent: 'non-persisting',
  PublishDataLocationSelectorComponent: 'specialized',
  QuestionTreeComponent: 'specialized',
  RadioInputComponent: 'scalar',
  RecordMetadataRetrieverComponent: 'non-persisting',
  RecordSelectorComponent: 'specialized',
  RelatedObjectDataComponent: 'non-persisting',
  RepeatableComponent: 'array',
  ReusableComponent: 'container',
  RichTextEditorComponent: 'scalar',
  SaveButtonComponent: 'non-persisting',
  SaveStatusComponent: 'non-persisting',
  SimpleInputComponent: 'scalar',
  SuggestedValidationSummaryComponent: 'non-persisting',
  TabComponent: 'container',
  TabContentComponent: 'container',
  TabNavButtonComponent: 'non-persisting',
  TextAreaComponent: 'scalar',
  TypeaheadInputComponent: 'specialized',
  ValidationSummaryComponent: 'non-persisting',
  WorkspaceSelectorComponent: 'non-persisting',
} as const satisfies Readonly<Record<string, CoreRecordContractComponentClassification>>;

export type CoreRecordContractComponentType = keyof typeof CORE_RECORD_CONTRACT_COMPONENT_INVENTORY;

type UnknownRecord = Readonly<Record<string, unknown>>;

const ANONYMOUS_REPEATABLE_ITEM_NAME = '__record_schema_item';

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as UnknownRecord) : {};
}

function componentConfig(component: Readonly<FormComponentDefinitionFrame>): UnknownRecord {
  return asRecord(component.component.config);
}

function modelConfig(component: Readonly<FormComponentDefinitionFrame>): UnknownRecord {
  return asRecord(component.model?.config);
}

function childComponents(value: unknown): readonly FormComponentDefinitionFrame[] {
  return Array.isArray(value) ? (value as FormComponentDefinitionFrame[]) : [];
}

function nullableFromDefault(component: Readonly<FormComponentDefinitionFrame>): boolean {
  // Angular form controls use null for an empty value when no default is configured.
  // An explicit non-null default is the signal that the field is intentionally non-null.
  const defaultValue = modelConfig(component).defaultValue;
  return defaultValue === undefined || defaultValue === null;
}

function scalar(
  scalarType: ContractScalarNode['scalarType'],
  nullable: boolean,
  values?: readonly ContractJsonPrimitive[]
): ContractScalarNode {
  const enumValues = values?.filter(
    (value): value is string | number | boolean =>
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
  );
  return {
    kind: 'scalar',
    scalarType,
    nullable,
    ...(enumValues && enumValues.length > 0 ? { enum: [...new Set(enumValues)].sort(compareScalar) } : {}),
  };
}

function compareScalar(left: string | number | boolean, right: string | number | boolean): number {
  return `${typeof left}:${String(left)}`.localeCompare(`${typeof right}:${String(right)}`);
}

function object(
  properties: Readonly<Record<string, ContractNode>>,
  context: RecordContractContributorCompileContext,
  nullable = false,
  unknownProperties = context.publicContext.unknownProperties
): ContractObjectNode {
  return {
    kind: 'object',
    nullable,
    properties,
    unknownProperties,
  };
}

function array(items: ContractNode, nullable = false): ContractArrayNode {
  return { kind: 'array', nullable, items };
}

function permissiveDiagnostic(
  context: RecordContractContributorCompileContext,
  componentType: string
): RecordContractDiagnostic {
  return {
    code: 'record-contract.core-permissive-shape',
    severity: 'warning',
    message: 'This registered core component has a bounded permissive region pending a more precise shape audit.',
    pointer: context.pointer,
    componentType,
  };
}

function componentContributor(
  componentType: CoreRecordContractComponentType,
  nullability: RecordContractContributorNullability,
  compile: RecordContractComponentContributor['compile']
): RecordContractComponentContributor {
  return {
    kind: 'component',
    key: `core.${componentType
      .replace(/Component$/, '')
      .replaceAll(/([a-z])([A-Z])/g, '$1-$2')
      .toLowerCase()}`,
    version: '1',
    componentType,
    ownedPointers: [''],
    nullability,
    compile,
  };
}

function nonPersisting(
  componentType: CoreRecordContractComponentType,
  children?: (component: Readonly<FormComponentDefinitionFrame>) => readonly FormComponentDefinitionFrame[]
): RecordContractComponentContributor {
  return componentContributor(componentType, 'non-null', context => ({
    kind: 'non-persisting',
    ...(children ? { children: children(context.component) } : {}),
  }));
}

function fixedOptions(config: UnknownRecord, property = 'options'): readonly ContractJsonPrimitive[] | undefined {
  const options = config[property];
  if (!Array.isArray(options)) {
    return undefined;
  }
  const values = options
    .map(option => asRecord(option).value)
    .filter(
      (value): value is ContractJsonPrimitive =>
        value === null || ['string', 'number', 'boolean'].includes(typeof value)
    );
  return values.length === options.length ? values : undefined;
}

function validators(component: Readonly<FormComponentDefinitionFrame>): readonly UnknownRecord[] {
  const configured = modelConfig(component).validators;
  return Array.isArray(configured) ? configured.map(asRecord) : [];
}

/** Translate the closed form value vocabulary into a record contract node. */
function configuredValueTypes(value: unknown): ContractNode {
  if (!Array.isArray(value) || !value.length) throw new Error('Stored value types require at least one alternative.');
  const alternatives: ContractNode[] = [];
  let nullable = false;
  for (const type of value) {
    if (type === 'null') {
      nullable = true;
    } else if (type === 'object') {
      alternatives.push({ kind: 'object', nullable: false, properties: {}, unknownProperties: 'allow' });
    } else if (type === 'string' || type === 'number' || type === 'integer' || type === 'boolean') {
      alternatives.push(scalar(type, false));
    } else if (Array.isArray(asRecord(type).items)) {
      const items = asRecord(type).items as unknown[];
      if (items.some(item => typeof item !== 'string'))
        throw new Error('Stored array items must use scalar or object types.');
      alternatives.push(array(configuredValueTypes(items)));
    } else {
      throw new Error('Unsupported stored value type.');
    }
  }
  if (!alternatives.length) throw new Error('Stored value types require a non-null alternative.');
  return alternatives.length === 1 ? { ...alternatives[0], nullable } : { kind: 'union', alternatives, nullable };
}

function simpleInputContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  const { type, hiddenValueTypes } = componentConfig(context.component);
  if (type === 'hidden' && hiddenValueTypes !== undefined) {
    return { kind: 'node', node: configuredValueTypes(hiddenValueTypes) };
  }
  const integer = validators(context.component).some(validator => validator.class === 'integer');
  return {
    kind: 'node',
    node: scalar(
      type === 'number' ? (integer ? 'integer' : 'number') : 'string',
      nullableFromDefault(context.component)
    ),
  };
}

function choiceContribution(
  context: RecordContractContributorCompileContext,
  nullable: boolean
): RecordContractComponentContribution {
  const config = componentConfig(context.component);
  const values = fixedOptions(config);
  const defaultValue = modelConfig(context.component).defaultValue;
  if (Array.isArray(defaultValue)) {
    return { kind: 'node', node: array(scalar('string', false, values), nullable) };
  }
  return { kind: 'node', node: scalar('string', nullable, values) };
}

function checkboxWithDetailsContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  const config = componentConfig(context.component) as CheckboxWithDetailsFieldComponentConfigFrame;
  const fields = [...(config.detailFields ?? []), ...Object.values(config.detailFieldsByValue ?? {}).flat()];
  const fieldTypes = Object.fromEntries(fields.map(field => [field.name, scalar('string', true)]));
  const options = new Set([
    ...(config.options ?? []).map(option => option.value),
    ...Object.keys(config.detailFieldsByValue ?? {}),
  ]);
  const typesFor = (fields: readonly FormComponentDefinitionFrame[]) =>
    Object.fromEntries(fields.map(field => [field.name, ['string', 'null']]));
  return {
    kind: 'node',
    node: {
      ...array({
        ...object(
          {
            value: scalar('string', false),
            // Archived selections can carry details from older form definitions.
            details: object(fieldTypes, context, false, 'allow'),
          },
          context,
          false,
          'declared'
        ),
        required: ['value', 'details'],
      }),
      annotations: {
        extensions: {
          'x-redbox-checkbox-details': {
            shared: typesFor(config.detailFields ?? []),
            byValue: Object.fromEntries(
              [...options].map(value => [value, typesFor(checkboxDetailFields(config, value))])
            ),
          },
        },
      },
    },
  };
}

function checkboxContribution(context: RecordContractContributorCompileContext): RecordContractComponentContribution {
  const config = componentConfig(context.component);
  if (config.booleanMode === true) {
    return { kind: 'node', node: scalar('boolean', nullableFromDefault(context.component)) };
  }
  const values = fixedOptions(config);
  if (config.multipleValues === false) {
    return { kind: 'node', node: scalar('string', true, values) };
  }
  return { kind: 'node', node: array(scalar('string', false, values), true) };
}

function checkboxTreeContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  const selectedItem = object(
    {
      notation: scalar('string', false),
      label: scalar('string', false),
      name: scalar('string', false),
      genealogy: array(scalar('string', false), true),
    },
    context
  );
  return { kind: 'node', node: array(selectedItem, nullableFromDefault(context.component)) };
}

function attachmentArrayContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  const attachment = object(
    {
      type: scalar('string', false, ['attachment']),
      attachmentId: scalar('string', true),
      location: scalar('string', false),
      uploadUrl: scalar('string', false),
      fileId: scalar('string', false),
      name: scalar('string', false),
      mimeType: scalar('string', true),
      notes: scalar('string', true),
      size: scalar('number', true),
      pending: scalar('boolean', true),
    },
    context
  );
  return { kind: 'node', node: array(attachment, nullableFromDefault(context.component)) };
}

function dataLocationItem(
  context: RecordContractContributorCompileContext,
  includeSelected: boolean
): ContractObjectNode {
  return object(
    {
      type: scalar('string', false, ['attachment', 'file', 'physical', 'url']),
      location: scalar('string', false),
      notes: scalar('string', true),
      isc: scalar('string', true),
      attachmentId: scalar('string', true),
      uploadUrl: scalar('string', true),
      fileId: scalar('string', true),
      name: scalar('string', true),
      mimeType: scalar('string', true),
      size: scalar('number', true),
      pending: scalar('boolean', true),
      ...(includeSelected ? { selected: scalar('boolean', true) } : {}),
    },
    context
  );
}

function dataLocationContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  return {
    kind: 'node',
    node: array(dataLocationItem(context, false), nullableFromDefault(context.component)),
  };
}

function publishDataLocationContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  return {
    kind: 'node',
    node: array(dataLocationItem(context, true), nullableFromDefault(context.component)),
  };
}

function mapContribution(context: RecordContractContributorCompileContext): RecordContractComponentContribution {
  const geometry = object({ type: scalar('string', false) }, context, true, 'allow');
  const feature = object(
    {
      type: scalar('string', false, ['Feature']),
      geometry,
      properties: object({}, context, true, 'allow'),
    },
    context,
    false,
    'allow'
  );
  return {
    kind: 'node',
    node: object(
      {
        type: scalar('string', false, ['FeatureCollection']),
        features: array(feature),
      },
      context,
      nullableFromDefault(context.component)
    ),
  };
}

function pdfListContribution(context: RecordContractContributorCompileContext): RecordContractComponentContribution {
  const attachment = object(
    {
      label: scalar('string', false),
      dateUpdated: scalar('string', false),
    },
    context,
    false,
    'allow'
  );
  return { kind: 'node', node: array(attachment, nullableFromDefault(context.component)) };
}

function recordSelectorContribution(
  context: RecordContractContributorCompileContext
): RecordContractComponentContribution {
  return {
    kind: 'node',
    node: object({ oid: scalar('string', false), title: scalar('string', true) }, context, true),
  };
}

function typeaheadContribution(context: RecordContractContributorCompileContext): RecordContractComponentContribution {
  const config = componentConfig(context.component);
  if (config.valueMode !== 'optionObject') {
    const values = config.sourceType === 'static' ? fixedOptions(config, 'staticOptions') : undefined;
    return { kind: 'node', node: scalar('string', true, values) };
  }
  const configuredFields = Object.keys(asRecord(config.optionObjectFields));
  const names = configuredFields.length ? configuredFields : ['label', 'sourceType', 'value'];
  const propertyTypes = asRecord(config.optionObjectPropertyTypes);
  const properties = Object.fromEntries(
    [...new Set([...names, ...Object.keys(propertyTypes)])]
      .sort()
      .map(name => [
        name,
        Object.hasOwn(propertyTypes, name) ? configuredValueTypes(propertyTypes[name]) : scalar('string', true),
      ])
  );
  const selection = object(properties, context, true);
  return {
    kind: 'node',
    node:
      config.freeTextValueMode === 'string'
        ? { kind: 'union', nullable: true, alternatives: [scalar('string', false), { ...selection, nullable: false }] }
        : selection,
  };
}

function questionCondition(rule: UnknownRecord, base: RecordContractPointer): ContractCondition | undefined {
  const operation = rule.op;
  if (operation === 'true') {
    return undefined;
  }
  if ((operation === 'in' || operation === 'notin') && typeof rule.q === 'string' && Array.isArray(rule.a)) {
    const values = rule.a.filter(
      (value): value is ContractJsonPrimitive =>
        value === null || ['string', 'number', 'boolean'].includes(typeof value)
    );
    const condition: ContractCondition = {
      kind: 'in',
      pointer: joinRecordContractPointer(base, rule.q),
      values,
    };
    return operation === 'notin' ? { kind: 'not', condition } : condition;
  }
  if ((operation === 'and' || operation === 'or') && Array.isArray(rule.args)) {
    const conditions = rule.args.map(asRecord).map(item => questionCondition(item, base));
    if (conditions.some(item => item === undefined)) {
      return undefined;
    }
    return {
      kind: operation === 'and' ? 'all' : 'any',
      conditions: conditions.filter((item): item is ContractCondition => item !== undefined),
    };
  }
  return undefined;
}

async function questionTreeContribution(
  context: RecordContractContributorCompileContext
): Promise<RecordContractComponentContribution> {
  const config = componentConfig(context.component);
  const questions = Array.isArray(config.questions) ? config.questions.map(asRecord) : [];
  const diagnostics: RecordContractDiagnostic[] = [];
  const properties: Record<string, ContractNode> = {};
  for (const question of questions) {
    if (typeof question.id !== 'string' || question.id === '') {
      continue;
    }
    const answerValues = Array.isArray(question.answers)
      ? question.answers
          .map(asRecord)
          .map(answer => answer.value)
          .filter(
            (value): value is ContractJsonPrimitive =>
              value === null || ['string', 'number', 'boolean'].includes(typeof value)
          )
      : undefined;
    // Native question-tree DSL uses radio scalars for one answer and checkbox
    // arrays for multiple answers. Visibility rules do not change stored types.
    const answerNode =
      context.fieldMode === 'read' && question.answersMax === 1
        ? scalar('string', true, answerValues)
        : array(scalar('string', false, answerValues), context.fieldMode === 'read');
    const rule = asRecord(question.rules);
    const condition = questionCondition(rule, context.pointer);
    if (rule.op === 'true' || condition) {
      properties[question.id] = condition
        ? { kind: 'conditional', nullable: false, condition, thenNode: answerNode }
        : answerNode;
    } else {
      properties[question.id] = { kind: 'any', nullable: true, reason: 'unrepresentable-condition' };
      diagnostics.push({
        code: 'record-contract.unrepresentable-condition',
        severity: 'warning',
        message: 'A question-tree condition could not be represented safely and remains permissive.',
        pointer: joinRecordContractPointer(context.pointer, question.id),
        componentType: 'QuestionTreeComponent',
      });
    }
  }
  properties['questiontree-outcome-info'] = { kind: 'any', nullable: true };

  const configuredChildren = childComponents(config.componentDefinitions);
  if (configuredChildren.length > 0) {
    const childNode = await context.compileChildren(configuredChildren, context.pointer);
    Object.assign(properties, childNode.properties);
    diagnostics.push({
      code: 'record-contract.unrepresentable-condition',
      severity: 'warning',
      message: 'Question-tree child fields are retained, but their runtime branch expression is annotation-only.',
      pointer: context.pointer,
      componentType: 'QuestionTreeComponent',
    });
  }

  return {
    kind: 'node',
    node: object(properties, context, nullableFromDefault(context.component)),
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

export function createCoreRecordContractContributors(): readonly RecordContractComponentContributor[] {
  return [
    nonPersisting('AccordionComponent', component => childComponents(componentConfig(component).panels)),
    nonPersisting('AccordionPanelComponent', component =>
      childComponents(componentConfig(component).componentDefinitions)
    ),
    nonPersisting('CancelButtonComponent'),
    componentContributor('CheckboxInputComponent', 'configuration', checkboxContribution),
    componentContributor('CheckboxWithDetailsComponent', 'non-null', checkboxWithDetailsContribution),
    componentContributor('CheckboxTreeComponent', 'configuration', checkboxTreeContribution),
    nonPersisting('ContentComponent'),
    componentContributor('DataLocationComponent', 'configuration', dataLocationContribution),
    componentContributor('DateInputComponent', 'nullable', context => ({
      kind: 'node',
      node: {
        ...scalar('string', true),
        annotations: {
          extensions: { 'x-redbox-format': modelConfig(context.component).dateOnly === true ? 'date' : 'date-time' },
        },
      },
    })),
    nonPersisting('DeleteButtonComponent'),
    componentContributor('DropdownInputComponent', 'nullable', context => choiceContribution(context, true)),
    componentContributor('FileUploadComponent', 'configuration', attachmentArrayContribution),
    componentContributor('GroupComponent', 'configuration', async context =>
      !context.component.name && context.component.overrides?.replaceName === ''
        ? {
            kind: 'non-persisting',
            children: childComponents(componentConfig(context.component).componentDefinitions),
          }
        : {
            kind: 'node',
            node: {
              ...(await context.compileChildren(
                childComponents(componentConfig(context.component).componentDefinitions),
                context.pointer
              )),
              nullable: nullableFromDefault(context.component),
            },
          }
    ),
    nonPersisting('IntegrationStatusComponent'),
    componentContributor('MapComponent', 'configuration', mapContribution),
    componentContributor('PDFListComponent', 'configuration', pdfListContribution),
    nonPersisting('PublishDataLocationRefreshComponent'),
    componentContributor('PublishDataLocationSelectorComponent', 'configuration', publishDataLocationContribution),
    componentContributor('QuestionTreeComponent', 'configuration', questionTreeContribution),
    componentContributor('RadioInputComponent', 'nullable', context => choiceContribution(context, true)),
    nonPersisting('RecordMetadataRetrieverComponent'),
    componentContributor('RecordSelectorComponent', 'nullable', recordSelectorContribution),
    nonPersisting('RelatedObjectDataComponent'),
    componentContributor('RepeatableComponent', 'configuration', async context => {
      const template = componentConfig(context.component).elementTemplate;
      if (template === null || typeof template !== 'object' || Array.isArray(template)) {
        return {
          kind: 'node',
          node: array(
            { kind: 'any', nullable: true, reason: 'unsupported-component' },
            nullableFromDefault(context.component)
          ),
          diagnostics: [permissiveDiagnostic(context, 'RepeatableComponent')],
        };
      }
      const element = template as FormComponentDefinitionFrame;
      const itemName = element.name || ANONYMOUS_REPEATABLE_ITEM_NAME;
      const namedElement = element.name ? element : { ...element, name: itemName };
      const wrapper = await context.compileChildren([namedElement], context.pointer);
      const item = Object.keys(wrapper.properties).length === 1 ? (wrapper.properties[itemName] ?? wrapper) : wrapper;
      return { kind: 'node', node: array(item, nullableFromDefault(context.component)) };
    }),
    nonPersisting('ReusableComponent'),
    componentContributor('RichTextEditorComponent', 'configuration', context => ({
      kind: 'node',
      node: scalar('string', nullableFromDefault(context.component)),
    })),
    nonPersisting('SaveButtonComponent'),
    nonPersisting('SaveStatusComponent'),
    componentContributor('SimpleInputComponent', 'configuration', simpleInputContribution),
    nonPersisting('SuggestedValidationSummaryComponent'),
    nonPersisting('TabComponent', component => childComponents(componentConfig(component).tabs)),
    nonPersisting('TabContentComponent', component => childComponents(componentConfig(component).componentDefinitions)),
    nonPersisting('TabNavButtonComponent'),
    componentContributor('TextAreaComponent', 'configuration', context => ({
      kind: 'node',
      node: scalar('string', nullableFromDefault(context.component)),
    })),
    componentContributor('TypeaheadInputComponent', 'nullable', typeaheadContribution),
    nonPersisting('ValidationSummaryComponent'),
    nonPersisting('WorkspaceSelectorComponent'),
  ].sort((left, right) => left.componentType.localeCompare(right.componentType));
}
