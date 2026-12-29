export type ArrangementSlot = 'root' | 'componentDefinitions' | 'tabs' | 'panels';

export interface ComponentCreation {
  group: string;
  order: number;
  name: string;
  description: string;
  keywords: string;
  advanced?: boolean;
  slots: readonly ArrangementSlot[];
  component?: Record<string, unknown>;
  model?: Record<string, unknown>;
  child?: string;
  container?: boolean;
  button?: boolean;
  editOnly?: boolean;
  instructions?: boolean;
}

const ordinary = ['root', 'componentDefinitions'] as const;
export const componentCreation: Readonly<Partial<Record<string, ComponentCreation>>> = {
  SimpleInputComponent: {
    group: 'Text',
    order: 0,
    name: 'Text input',
    description: 'Enter a single line of text.',
    keywords: 'short text short answer single line name',
    slots: ordinary,
    component: { type: 'text' },
  },
  TextAreaComponent: {
    group: 'Text',
    order: 1,
    name: 'Text area',
    description: 'Enter several lines of text.',
    keywords: 'long text paragraph description multiline',
    slots: ordinary,
  },
  RichTextEditorComponent: {
    group: 'Text',
    order: 2,
    name: 'Rich text',
    description: 'Enter text with formatting and links.',
    keywords: 'formatted editor paragraph',
    slots: ordinary,
    advanced: true,
  },
  DropdownInputComponent: {
    group: 'Choices',
    order: 3,
    name: 'Dropdown',
    description: 'Choose one answer from a menu.',
    keywords: 'select list menu choice',
    slots: ordinary,
    component: { options: [] },
  },
  RadioInputComponent: {
    group: 'Choices',
    order: 4,
    name: 'Radio buttons',
    description: 'Choose one of the visible options.',
    keywords: 'single choice options',
    slots: ordinary,
    component: { options: [] },
  },
  CheckboxInputComponent: {
    group: 'Choices',
    order: 5,
    name: 'Checkboxes',
    description: 'Choose one or more options.',
    keywords: 'multiple choice tick options',
    slots: ordinary,
    component: { options: [], multipleValues: true, booleanMode: false },
  },
  CheckboxTreeComponent: {
    group: 'Choices',
    order: 6,
    name: 'Checkbox tree',
    description: 'Choose options from a hierarchy.',
    keywords: 'nested vocabulary taxonomy',
    slots: ordinary,
    advanced: true,
    component: { treeData: [] },
  },
  DateInputComponent: {
    group: 'Dates',
    order: 7,
    name: 'Date',
    description: 'Enter or choose a calendar date.',
    keywords: 'calendar day month year',
    slots: ordinary,
    component: { enableTimePicker: false },
    model: { dateOnly: true },
  },
  GroupComponent: {
    group: 'Layout',
    order: 8,
    name: 'Field group',
    description: 'Keep related answers in a named group.',
    keywords: 'container object fields',
    slots: ordinary,
    container: true,
    component: { componentDefinitions: [] },
  },
  TabComponent: {
    group: 'Layout',
    order: 9,
    name: 'Tabs',
    description: 'Organise fields into separate tab panels.',
    keywords: 'tab set layout sections pages',
    slots: ordinary,
    container: true,
    child: 'TabContentComponent',
    component: { tabs: [] },
  },
  TabContentComponent: {
    group: 'Layout',
    order: 10,
    name: 'Tab',
    description: 'Add another tab to a tab set.',
    keywords: 'panel page section',
    slots: ['tabs'],
    container: true,
    component: { componentDefinitions: [] },
  },
  AccordionComponent: {
    group: 'Layout',
    order: 11,
    name: 'Collapsible sections',
    description: 'Organise fields in sections that open and close.',
    keywords: 'accordion expandable layout panels',
    slots: ordinary,
    container: true,
    child: 'AccordionPanelComponent',
    component: { panels: [] },
  },
  AccordionPanelComponent: {
    group: 'Layout',
    order: 12,
    name: 'Collapsible section',
    description: 'Add a section to a collapsible layout.',
    keywords: 'accordion expandable panel',
    slots: ['panels'],
    container: true,
    component: { componentDefinitions: [] },
  },
  SaveButtonComponent: {
    group: 'Buttons',
    order: 13,
    name: 'Save button',
    description: 'Save answers with the regular form settings.',
    keywords: 'submit action',
    slots: ordinary,
    button: true,
    editOnly: true,
  },
  CancelButtonComponent: {
    group: 'Buttons',
    order: 14,
    name: 'Cancel button',
    description: 'Leave the form using the regular cancel action.',
    keywords: 'exit return action',
    slots: ordinary,
    button: true,
  },
  ContentComponent: {
    group: 'Content',
    order: 15,
    name: 'Instructions',
    description: 'Show plain instruction text on the form.',
    keywords: 'help text information static content',
    slots: ordinary,
    instructions: true,
  },
};

const fieldName = /^[\p{L}\p{N}_$:-]+(?:\.[\p{L}\p{N}_$:-]+)*$/u;
const reserved = new Set(['__proto__', 'constructor', 'prototype']);

export function validFormFieldName(name: unknown): name is string {
  return typeof name === 'string' && fieldName.test(name) && !name.split('.').some((part) => reserved.has(part));
}

/** The record model uses whole names as path segments, including names with periods. */
export function formAnswerSegment(definition: {
  name?: string | null;
  component?: { class?: string };
  model?: unknown;
}): string[] {
  return definition.name && (definition.model != null || definition.component?.class === 'GroupComponent')
    ? [definition.name]
    : [];
}

export interface ArrangementPreflight {
  candidate: unknown;
  affected: Array<{ before?: string; after: string }>;
}

export function formArrangementPath(
  parent: readonly (string | null)[],
  definition: Parameters<typeof formAnswerSegment>[0],
  repeatableItem: boolean,
): (string | null)[] {
  return [...parent, ...(repeatableItem ? [null] : []), ...formAnswerSegment(definition)];
}

interface RecipeCatalogItem {
  componentClass: string;
  palette?: ComponentCreation;
  modelClass?: string;
  layoutClass?: string;
}

interface CreatedDefinition {
  name: string;
  component: { class: string; config: Record<string, unknown> };
  layout: { class: string; config: { label?: string; buttonLabel?: string } };
  model?: { class: string; config?: Record<string, unknown> };
  constraints?: { allowModes: string[] };
}

export function createFormDefinition(
  catalog: readonly RecipeCatalogItem[],
  item: RecipeCatalogItem,
  name: string,
  label: string,
  instructions = '',
): CreatedDefinition {
  const palette = item.palette!;
  const layout = {
    class: palette.container ? (item.layoutClass ?? 'DefaultLayout') : 'DefaultLayout',
    config: palette.button ? {} : { label },
  };
  const config = { ...structuredClone(palette.component ?? {}), label };
  const definition: CreatedDefinition = { name, component: { class: item.componentClass, config }, layout };
  if (item.modelClass)
    definition.model = { class: item.modelClass, ...(palette.model && { config: structuredClone(palette.model) }) };
  if (palette.editOnly) definition.constraints = { allowModes: ['edit'] };
  if (palette.instructions) {
    definition.component.config['content'] = instructions
      .replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
      .replace(/\r\n?|\n/g, '<br>');
  }
  if (palette.slots.includes('tabs') || palette.slots.includes('panels')) definition.layout.config.buttonLabel = label;
  if (palette.child) {
    const child = catalog.find((entry) => entry.componentClass === palette.child && entry.palette);
    if (!child) throw new Error('The starter section is unavailable.');
    const slot = child.palette!.slots[0] as 'tabs' | 'panels';
    definition.component.config[slot] = [createFormDefinition(catalog, child, 'section_1', 'Section 1')];
  }
  return definition;
}
