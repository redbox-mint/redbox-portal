import { CheckboxWithDetailsComponentName } from './component/checkbox-with-details.outline.js';
import { SimpleInputComponentName } from './component/simple-input.outline.js';
import { TextAreaComponentName } from './component/text-area.outline.js';
import { DropdownInputComponentName } from './component/dropdown-input.outline.js';
import { CheckboxInputComponentName } from './component/checkbox-input.outline.js';
import { RadioInputComponentName } from './component/radio-input.outline.js';
import { DateInputComponentName } from './component/date-input.outline.js';
import { TypeaheadInputComponentName } from './component/typeahead-input.outline.js';
import { RichTextEditorComponentName } from './component/rich-text-editor.outline.js';
import { FileUploadComponentName } from './component/file-upload.outline.js';
import { PDFListComponentName } from './component/pdf-list.outline.js';
import { DataLocationComponentName } from './component/data-location.outline.js';
import { PublishDataLocationSelectorComponentName } from './component/publish-data-location-selector.outline.js';
import { RepeatableComponentName } from './component/repeatable.outline.js';
import { GroupFieldComponentName } from './component/group.outline.js';
import { CheckboxTreeComponentName } from './component/checkbox-tree.outline.js';
import { QuestionTreeComponentName } from './component/question-tree.outline.js';
import { AccordionComponentName, AccordionLayoutName } from './component/accordion.outline.js';
import { ContentComponentName } from './component/content.outline.js';
import { TabComponentName } from './component/tab.outline.js';
import type { DefaultTransformsType } from './form-override.outline.js';
import type { FormModesConfig } from './shared.outline.js';

const toContent = { view: { component: ContentComponentName } };

/** Default View transforms shared by the renderer and the editor's read-only inspector. */
export const defaultFormModeTransforms: DefaultTransformsType = {
  [SimpleInputComponentName]: toContent,
  [TextAreaComponentName]: toContent,
  [DropdownInputComponentName]: toContent,
  [CheckboxInputComponentName]: toContent,
  [CheckboxWithDetailsComponentName]: toContent,
  [RadioInputComponentName]: toContent,
  [DateInputComponentName]: toContent,
  [TypeaheadInputComponentName]: toContent,
  [RichTextEditorComponentName]: toContent,
  [FileUploadComponentName]: toContent,
  [PDFListComponentName]: toContent,
  [DataLocationComponentName]: toContent,
  [PublishDataLocationSelectorComponentName]: toContent,
  [RepeatableComponentName]: toContent,
  [GroupFieldComponentName]: toContent,
  [CheckboxTreeComponentName]: toContent,
  [QuestionTreeComponentName]: toContent,
  [TabComponentName]: { view: { component: AccordionComponentName, layout: AccordionLayoutName } },
};

export function formModeTransformDefaults(
  component: string,
  mode: FormModesConfig,
  template: unknown,
  allowModes: readonly string[] | undefined,
  forced = false
) {
  const customTemplate = typeof template === 'string' && !!template.trim();
  if (
    mode === 'view' &&
    component !== CheckboxWithDetailsComponentName &&
    Array.isArray(allowModes) &&
    allowModes.includes(mode) &&
    !forced &&
    !customTemplate
  )
    return;
  return defaultFormModeTransforms[component as keyof DefaultTransformsType]?.[mode];
}
