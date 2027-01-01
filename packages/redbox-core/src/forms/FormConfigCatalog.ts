import {
  AccordionPanelComponentName,
  AllDefs,
  componentCreation,
  CheckboxInputComponentName,
  CheckboxTreeComponentName,
  DropdownInputComponentName,
  RadioInputComponentName,
  FieldComponentConfigKind,
  FieldComponentDefinitionMap,
  FieldLayoutDefinitionKind,
  FieldModelConfigKind,
  FieldModelDefinitionMap,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
  KindNameDefaultsMap,
  TabContentComponentName,
  ValidationSummaryComponentName,
  WorkspaceSelectorComponentName,
  formValidatorsSharedDefinitions,
  formLengthMessages,
  differentValuesSelectionHelp,
  type FieldComponentConfigFrame,
  type ValidationSummaryFieldComponentConfigFrame,
} from '@researchdatabox/sails-ng-common';

import { editorSettings } from './FormConfigSettings.js';

const metadata: Record<string, [category: string, displayName: string, description: string]> = {
  AccordionComponent: ['Layout', 'Accordion', 'Display collapsible sections.'],
  AccordionPanelComponent: ['Layout', 'Accordion panel', 'Hold fields in a collapsible section.'],
  GroupComponent: ['Layout', 'Field group', 'Group related fields together.'],
  RepeatableComponent: ['Layout', 'Repeatable fields', 'Let users add multiple copies of a field or group.'],
  TabComponent: ['Layout', 'Tabs', 'Organise fields into tabs.'],
  TabContentComponent: ['Layout', 'Tab panel', 'Hold the fields for one tab.'],
  ReusableComponent: ['Layout', 'Reusable fields', 'Include a registered reusable definition.'],
  SimpleInputComponent: ['Text and dates', 'Text input', 'Enter a single line of text or a number.'],
  TextAreaComponent: ['Text and dates', 'Text area', 'Enter multiple lines of text.'],
  RichTextEditorComponent: ['Text and dates', 'Rich text editor', 'Enter formatted text.'],
  DateInputComponent: ['Text and dates', 'Date input', 'Enter a date or date and time.'],
  CheckboxInputComponent: ['Choices', 'Checkboxes', 'Select multiple options or toggle a single value.'],
  CheckboxWithDetailsComponent: [
    'Choices',
    'Checkboxes with details',
    'Collect additional answers for selected options.',
  ],
  CheckboxTreeComponent: ['Choices', 'Checkbox tree', 'Select from a hierarchy of options.'],
  DropdownInputComponent: ['Choices', 'Dropdown', 'Select from a menu of options.'],
  RadioInputComponent: ['Choices', 'Radio buttons', 'Select one visible option.'],
  TypeaheadInputComponent: ['Choices', 'Autocomplete', 'Search for a matching option.'],
  QuestionTreeComponent: ['Choices', 'Question tree', 'Show follow-up questions based on answers.'],
  RecordSelectorComponent: ['Integrations', 'Record selector', 'Choose a related ReDBox record.'],
  DataLocationComponent: ['Integrations', 'Data location', 'Choose where research data is stored.'],
  PublishDataLocationSelectorComponent: [
    'Integrations',
    'Publication location selector',
    'Choose where to publish data.',
  ],
  PublishDataLocationRefreshComponent: [
    'Integrations',
    'Refresh publication location',
    'Refresh the available publication locations.',
  ],
  RelatedObjectDataComponent: ['Integrations', 'Related object data', 'Display data from a related object.'],
  RecordMetadataRetrieverComponent: [
    'Integrations',
    'Record metadata lookup',
    'Retrieve metadata from a related record.',
  ],
  FileUploadComponent: ['Integrations', 'File upload', 'Upload and manage attached files.'],
  PDFListComponent: ['Integrations', 'PDF list', 'List PDF files associated with the record.'],
  MapComponent: ['Integrations', 'Map', 'Display or select a geographic location.'],
  ContentComponent: ['Display', 'Content', 'Display instructions or other static content.'],
  SaveStatusComponent: ['Display', 'Save status', 'Display save progress and results.'],
  IntegrationStatusComponent: ['Display', 'Integration status', 'Display the state of an integration.'],
  ValidationSummaryComponent: ['Display', 'Validation summary', 'Summarise validation errors.'],
  SuggestedValidationSummaryComponent: [
    'Display',
    'Advisory validation summary',
    'Summarise suggestions without blocking a save.',
  ],
  [WorkspaceSelectorComponentName]: ['Display', 'Workspace', 'Display the record workspace.'],
  SaveButtonComponent: ['Actions', 'Save button', 'Save the record or run a workflow transition.'],
  CancelButtonComponent: ['Actions', 'Cancel button', 'Leave the form.'],
  DeleteButtonComponent: ['Actions', 'Delete button', 'Delete the record.'],
  TabNavButtonComponent: ['Actions', 'Tab navigation button', 'Move between form tabs.'],
};

const defaultConfigs: Record<string, Record<string, unknown>> = {
  GroupComponent: { componentDefinitions: [] },
  TabComponent: { tabs: [] },
  TabContentComponent: { componentDefinitions: [] },
  AccordionComponent: { panels: [] },
  AccordionPanelComponent: { componentDefinitions: [] },
  RepeatableComponent: {
    elementTemplate: { name: '', component: { class: 'SimpleInputComponent' } },
  },
  QuestionTreeComponent: { questions: [], componentDefinitions: [] },
};

const additionalModels: Readonly<Record<string, readonly string[]>> = {};
const sharedOutlineKey = 'onItemSelect' satisfies keyof FieldComponentConfigFrame;
const additionalComponentKeys: Record<string, readonly string[]> = {
  [ValidationSummaryComponentName]: ['includeTabLabel'] satisfies (keyof ValidationSummaryFieldComponentConfigFrame)[],
};

const configConstructors = new Map(
  AllDefs.filter(item => item.kind === FieldComponentConfigKind || item.kind === FieldModelConfigKind).map(item => [
    item.def.name,
    item.def,
  ])
);

function configKeys(definition: { name: string }): string[] {
  const Config = configConstructors.get(definition.name.replace(/Definition$/, 'Config'));
  if (!Config) throw new Error(`No configuration class registered for ${definition.name}.`);
  return Object.keys(new Config());
}

export const modelConfigKeys = Object.fromEntries(
  [...FieldModelDefinitionMap].map(([name, definition]) => [name, configKeys(definition)])
);

const displayOnlyComponents = new Set([
  'PDFListComponent',
  'RelatedObjectDataComponent',
  'PublishDataLocationRefreshComponent',
]);

export const componentCatalog = [...FieldComponentDefinitionMap]
  .map(([componentClass, definition]) => {
    const defaults = KindNameDefaultsMap.get(FormComponentDefinitionKind)?.get(componentClass);
    const modelClass = defaults?.get(FieldModelDefinitionKind) || undefined;
    const layoutClass = defaults?.get(FieldLayoutDefinitionKind) || undefined;
    const [category, displayName, description] = metadata[componentClass] ?? ['Other', componentClass, ''];
    const allowedInSlots =
      componentClass === TabContentComponentName
        ? ['tabs']
        : componentClass === AccordionPanelComponentName
          ? ['panels']
          : ['root', 'componentDefinitions', 'elementTemplate'];
    const editableInput =
      !!modelClass &&
      !['Layout', 'Display', 'Actions'].includes(category) &&
      !displayOnlyComponents.has(componentClass);
    return {
      componentClass,
      displayName,
      category,
      description,
      modelClass,
      layoutClass,
      allowedInSlots,
      palette: Object.hasOwn(componentCreation, componentClass) ? componentCreation[componentClass] : undefined,
      editableInput,
      settings: editorSettings(componentClass, editableInput),
      allowedModels: [...(modelClass ? [modelClass] : []), ...(additionalModels[componentClass] ?? [])],
      defaultConfig: defaultConfigs[componentClass] ?? {},
      configKeys: [...configKeys(definition), sharedOutlineKey, ...(additionalComponentKeys[componentClass] ?? [])],
    };
  })
  .sort((a, b) => a.category.localeCompare(b.category) || a.displayName.localeCompare(b.displayName));

export const formConfigComponents = new Map(componentCatalog.map(component => [component.componentClass, component]));

export const vocabularyChoiceComponents = new Set<string>([
  CheckboxInputComponentName,
  CheckboxTreeComponentName,
  DropdownInputComponentName,
  RadioInputComponentName,
]);

type ParameterType = 'number' | 'integer' | 'string' | 'boolean' | 'string[]' | 'validator[]' | 'date' | 'pattern';
export type ValidatorParameter = {
  type: ParameterType;
  required?: boolean;
  default?: string | boolean | number | string[];
  minimum?: number;
  label: string;
  help?: string;
  advanced?: boolean;
};
const validatorMetadata: Record<
  string,
  [label: string, params: Record<string, ValidatorParameter>, applicability?: string]
> = {
  min: ['Minimum value', { min: { type: 'number', required: true, label: 'Minimum value' } }],
  max: ['Maximum value', { max: { type: 'number', required: true, label: 'Maximum value' } }],
  minLength: [
    'Minimum length',
    { minLength: { type: 'integer', required: true, minimum: 0, label: 'Minimum length' } },
  ],
  maxLength: [
    'Maximum length',
    { maxLength: { type: 'integer', required: true, minimum: 0, label: 'Maximum length' } },
  ],
  aggregateMaxLength: [
    'Maximum combined length',
    {
      maxLength: { type: 'integer', required: true, minimum: 0, label: 'Maximum combined length' },
      valuePath: { type: 'string', default: '', label: 'Value within each item', advanced: true },
      separator: { type: 'string', default: ', ', label: 'Text between items', advanced: true },
      trim: { type: 'boolean', default: true, label: 'Trim surrounding spaces', advanced: true },
      ignoreEmpty: { type: 'boolean', default: true, label: 'Skip blank items', advanced: true },
      distinct: { type: 'boolean', default: false, label: 'Count each distinct value once', advanced: true },
    },
    'Counts characters across the values of a list field.',
  ],
  required: [
    'Required value',
    {
      required: { type: 'boolean', default: true, label: 'Enable this rule' },
      anyOfFields: { type: 'string[]', default: [], label: 'At least one of these child fields', advanced: true },
    },
  ],
  requiredTrue: [
    'Must be checked',
    {
      requiredTrue: { type: 'boolean', default: true, label: 'Enable this rule' },
    },
    'Use with a single yes/no checkbox.',
  ],
  email: [
    'Email address',
    {
      description: { type: 'string', label: 'Description', advanced: true },
      pattern: { type: 'pattern', label: 'Custom pattern', advanced: true },
    },
  ],
  pattern: [
    'Text pattern',
    {
      description: { type: 'string', label: 'Description', advanced: true },
      pattern: { type: 'pattern', label: 'Pattern', required: true },
    },
  ],
  'different-values': [
    'Different values',
    {
      controlNames: {
        type: 'string[]',
        label: 'Child fields to compare',
        required: true,
        help: differentValuesSelectionHelp,
      },
    },
    'Compares child fields within a group.',
  ],
  'jsonata-expression': [
    'JSONata expression',
    {
      description: { type: 'string', default: '', label: 'Description' },
      expression: {
        type: 'string',
        required: true,
        label: 'JSONata expression',
        help: 'Write an expression that returns true when the value passes. For example, $length($) > 3 checks for more than three characters.',
      },
    },
    'Advanced rule for custom checks on the field value.',
  ],
  orcid: ['ORCID identifier', {}],
  url: [
    'Web address',
    {
      description: { type: 'string', default: '', label: 'Description', advanced: true },
      allowAbsolute: { type: 'boolean', default: true, label: 'Allow full addresses' },
      allowRelative: { type: 'boolean', default: false, label: 'Allow relative addresses' },
      requireTld: { type: 'boolean', default: false, label: 'Require a domain suffix' },
      schemes: { type: 'string[]', default: ['http', 'https'], label: 'Allowed address prefixes', advanced: true },
    },
  ],
  doi: ['DOI identifier', { description: { type: 'string', default: '', label: 'Description', advanced: true } }],
  'any-of': [
    'Any of these validators',
    {
      description: { type: 'string', default: '', label: 'Description', advanced: true },
      validators: { type: 'validator[]', required: true, label: 'Nested validators' },
    },
    'Passes when at least one nested rule passes.',
  ],
};

export function validatorParameters(name: string): Record<string, ValidatorParameter> {
  return Object.hasOwn(validatorMetadata, name) ? validatorMetadata[name][1] : {};
}

export function validatorCatalog(definitions: typeof formValidatorsSharedDefinitions) {
  return definitions.map(definition => {
    const label = Object.hasOwn(validatorMetadata, definition.class)
      ? validatorMetadata[definition.class][0]
      : definition.class;
    const params = validatorParameters(definition.class);
    const itemsDefaultMessageKey =
      definition.class === 'minLength' || definition.class === 'maxLength'
        ? formLengthMessages[definition.class].items
        : undefined;
    return {
      class: definition.class,
      label,
      params,
      defaultMessageKey: definition.message,
      ...(itemsDefaultMessageKey ? { itemsDefaultMessageKey } : {}),
      synchronous: 'create' in definition,
      description: validatorMetadata[definition.class]?.[2],
    };
  });
}
