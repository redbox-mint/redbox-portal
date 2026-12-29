import { SimpleInputComponentName } from './component/simple-input.outline';
import { TextAreaComponentName } from './component/text-area.outline';
import { DropdownInputComponentName } from './component/dropdown-input.outline';
import { CheckboxInputComponentName } from './component/checkbox-input.outline';
import { RadioInputComponentName } from './component/radio-input.outline';
import { DateInputComponentName } from './component/date-input.outline';
import { TypeaheadInputComponentName } from './component/typeahead-input.outline';
import { RichTextEditorComponentName } from './component/rich-text-editor.outline';
import { FileUploadComponentName } from './component/file-upload.outline';
import { PDFListComponentName } from './component/pdf-list.outline';
import { DataLocationComponentName } from './component/data-location.outline';
import { PublishDataLocationSelectorComponentName } from './component/publish-data-location-selector.outline';
import { RepeatableComponentName } from './component/repeatable.outline';
import { GroupFieldComponentName } from './component/group.outline';
import { CheckboxTreeComponentName } from './component/checkbox-tree.outline';
import { QuestionTreeComponentName } from './component/question-tree.outline';
import { AccordionComponentName, AccordionLayoutName } from './component/accordion.outline';
import { ContentComponentName } from './component/content.outline';
import { TabComponentName } from './component/tab.outline';
import type { DefaultTransformsType } from './form-override.outline';
import type { FormModesConfig } from './shared.outline';

const toContent = { view: { component: ContentComponentName } };

/** Default View transforms shared by the renderer and the editor's read-only inspector. */
export const defaultFormModeTransforms: DefaultTransformsType = {
  [SimpleInputComponentName]: toContent,
  [TextAreaComponentName]: toContent,
  [DropdownInputComponentName]: toContent,
  [CheckboxInputComponentName]: toContent,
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
  forced = false,
) {
  const customTemplate = typeof template === 'string' && !!template.trim();
  if (mode === 'view' && Array.isArray(allowModes) && allowModes.includes(mode) && !forced && !customTemplate) return;
  return defaultFormModeTransforms[component as keyof DefaultTransformsType]?.[mode];
}
