import type { FormEditorLayout, FormEditorSetting, FormEditorSettings } from '@researchdatabox/sails-ng-common';

const ordinaryLayouts = ['DefaultLayout', 'InlineLayout'];
const readOnly = { readOnly: true } as const;
const input = { ...readOnly, tooltip: true, placeholder: true, layouts: ordinaryLayouts } as const;
const select = (
  key: string,
  label: string,
  options: FormEditorSetting['options'],
  defaultValue?: string,
): FormEditorSetting => ({ key, label, control: 'select', options, default: defaultValue });
const toggle = (key: string, label: string, defaultValue?: boolean, advanced?: boolean): FormEditorSetting => ({
  key,
  label,
  control: 'toggle',
  default: defaultValue,
  advanced,
});
const text = (key: string, label: string): FormEditorSetting => ({ key, label, control: 'translation' });
const integer = (key: string, label: string, defaultValue: number, advanced?: boolean): FormEditorSetting => ({
  key,
  label,
  control: 'integer',
  minimum: 1,
  default: defaultValue,
  advanced,
});

const actionSettings = [
  select('buttonCssClasses', 'Button style', [
    ['btn-primary', 'Primary'],
    ['btn-secondary', 'Secondary'],
    ['btn-warning', 'Warning'],
    ['btn-danger', 'Danger'],
  ]),
  { key: 'redirectLocation', label: 'Destination after closing', control: 'path' },
  { key: 'redirectDelaySeconds', label: 'Wait before leaving (seconds)', control: 'number', minimum: 0 },
] as const satisfies readonly FormEditorSetting[];
const confirmation = [
  text('confirmationMessage', 'Confirmation message'),
  text('confirmationTitle', 'Confirmation title'),
  text('confirmButtonMessage', 'Confirm button label'),
  text('cancelButtonMessage', 'Cancel button label'),
];
const action = { panel: 'layout', caption: 'component' } as const;
const section = { caption: 'section', visible: false } as const;

export const layoutSettings: readonly FormEditorLayout[] = [
  { class: 'DefaultLayout', label: 'Standard', caption: true },
  { class: 'InlineLayout', label: 'Label beside field', caption: true },
  { class: 'TabLayout', label: 'Tabs' },
  { class: 'TabContentLayout', label: 'Tab panel' },
  { class: 'AccordionLayout', label: 'Accordion' },
  { class: 'AccordionPanelLayout', label: 'Accordion panel' },
  { class: 'RepeatableElementLayout', label: 'Repeatable item' },
  { class: 'ActionRowLayout', label: 'Action row' },
];

const settings: Record<string, FormEditorSettings> = {
  SimpleInputComponent: {
    ...input,
    panel: 'text',
    defaultAnswer: 'string',
    controls: [
      select(
        'type',
        'Input type',
        [
          ['text', 'Text'],
          ['email', 'Email address'],
          ['tel', 'Telephone number'],
          ['number', 'Number'],
          ['url', 'Web address'],
          ['password', 'Password'],
          ['hidden', 'Hidden'],
        ],
        'text',
      ),
    ],
  },
  TextAreaComponent: {
    ...input,
    panel: 'text',
    defaultAnswer: 'multiline',
    controls: [integer('rows', 'Rows', 2), integer('cols', 'Columns', 20, true)],
  },
  DateInputComponent: {
    ...input,
    panel: 'date',
    defaultAnswer: 'date',
    controls: [
      select(
        'dateFormat',
        'Display format',
        [
          ['YYYY/MM/DD', 'YYYY/MM/DD (2026/12/31)'],
          ['DD/MM/YYYY', 'DD/MM/YYYY (31/12/2026)'],
          ['MM/DD/YYYY', 'MM/DD/YYYY (12/31/2026)'],
          ['YYYY-MM-DD', 'YYYY-MM-DD (2026-12-31)'],
        ],
        'YYYY/MM/DD',
      ),
      toggle('showWeekNumbers', 'Show week numbers'),
      toggle('enableTimePicker', 'Include time'),
    ],
  },
  RichTextEditorComponent: {
    ...readOnly,
    layouts: ordinaryLayouts,
    panel: 'content',
    defaultAnswer: 'multiline',
    controls: [
      select(
        'outputFormat',
        'Output format',
        [
          ['html', 'HTML'],
          ['markdown', 'Markdown'],
        ],
        'html',
      ),
      toggle('showSourceToggle', 'Allow source editing', false),
      select(
        'minHeight',
        'Minimum height',
        [
          ['120px', '120 px'],
          ['200px', '200 px'],
          ['320px', '320 px'],
        ],
        '200px',
      ),
    ],
  },
  DropdownInputComponent: { ...input, panel: 'text', defaultAnswer: 'choice' },
  RadioInputComponent: { ...readOnly, layouts: ordinaryLayouts, tooltip: true, panel: 'text', defaultAnswer: 'choice' },
  CheckboxInputComponent: {
    ...readOnly,
    layouts: ordinaryLayouts,
    tooltip: true,
    panel: 'text',
    defaultAnswer: 'choice',
  },
  CheckboxTreeComponent: { ...readOnly, layouts: ordinaryLayouts, panel: 'text', defaultAnswer: 'tree' },
  TypeaheadInputComponent: { ...readOnly, layouts: ordinaryLayouts },
  FileUploadComponent: readOnly,
  RecordSelectorComponent: readOnly,
  DataLocationComponent: readOnly,
  MapComponent: readOnly,
  ContentComponent: { panel: 'content' },
  SaveButtonComponent: {
    ...action,
    controls: [
      text('labelSaving', 'Saving label'),
      toggle('closeOnSave', 'Close after save'),
      ...actionSettings,
      toggle('forceSave', 'Force save when clicked', false, true),
    ],
  },
  CancelButtonComponent: { ...action, controls: [...confirmation, ...actionSettings] },
  DeleteButtonComponent: {
    ...action,
    controls: [...confirmation, toggle('closeOnDelete', 'Close after deletion'), ...actionSettings],
  },
  TabNavButtonComponent: { caption: 'component' },
  TabComponent: { panel: 'layout' },
  TabContentComponent: section,
  AccordionComponent: {
    panel: 'layout',
    visible: false,
    controls: [
      select('startingOpenMode', 'Open initially', [
        ['all-open', 'All sections'],
        ['first-open', 'First section'],
        ['last-open', 'Last section'],
      ]),
    ],
  },
  AccordionPanelComponent: section,
  GroupComponent: { layouts: [...ordinaryLayouts, 'ActionRowLayout'] },
  RepeatableComponent: {
    panel: 'layout',
    controls: [
      toggle('addButtonShow', 'Show Add button', true),
      toggle('allowZeroRows', 'Allow an empty list', false),
      toggle('hideWhenZeroRows', 'Hide when empty', false),
      toggle('canSort', 'Allow reordering', false),
    ],
  },
};

export function editorSettings(componentClass: string, editableInput: boolean): FormEditorSettings {
  return {
    caption: 'layout',
    visible: true,
    readOnly: editableInput,
    ...settings[componentClass],
  };
}
