import {
  RepeatableElementFieldLayoutDefinitionFrame,
  RepeatableElementFieldLayoutDefinitionOutline,
  RepeatableTypes,
} from './component/repeatable.outline.js';
import { GroupTypes } from './component/group.outline.js';
import { SaveButtonTypes } from './component/save-button.outline.js';
import { SaveStatusTypes } from './component/save-status.outline.js';
import { IntegrationStatusTypes } from './component/integration-status.outline.js';
import { WorkspaceTypes } from './component/workspace.outline.js';
import { TextAreaTypes } from './component/text-area.outline.js';
import { ContentTypes } from './component/content.outline.js';
import { RelatedObjectDataTypes } from './component/related-object-data.outline.js';
import { SimpleInputTypes } from './component/simple-input.outline.js';
import { ValidationSummaryTypes } from './component/validation-summary.outline.js';
import { SuggestedValidationSummaryTypes } from './component/suggested-validation-summary.outline.js';
import {
  TabContentFormComponentDefinitionOutline,
  TabContentFormComponentDefinitionFrame,
  TabContentTypes,
} from './component/tab-content.outline.js';
import { TabTypes } from './component/tab.outline.js';
import { AccordionTypes } from './component/accordion.outline.js';
import { DefaultLayoutTypes } from './component/default-layout.outline.js';
import { InlineLayoutTypes } from './component/inline-layout.outline.js';
import { ActionRowLayoutTypes } from './component/action-row-layout.outline.js';
import {
  FieldComponentDefinitionFrameKindType,
  FieldLayoutDefinitionFrameKindType,
  FieldLayoutDefinitionKindType,
  FormComponentDefinitionFrameKindType,
  FormComponentDefinitionKindType,
} from './shared.outline.js';
import { CheckboxInputTypes } from './component/checkbox-input.outline.js';
import { CheckboxWithDetailsTypes } from './component/checkbox-with-details.outline.js';
import { DropdownInputTypes } from './component/dropdown-input.outline.js';
import { RadioInputTypes } from './component/radio-input.outline.js';
import { DateInputTypes } from './component/date-input.outline.js';
import { ReusableTypes } from './component/reusable.outline.js';
import { QuestionTreeTypes } from './component/question-tree.outline.js';
import { CheckboxTreeTypes } from './component/checkbox-tree.outline.js';
import { RecordSelectorTypes } from './component/record-selector.outline.js';
import { TypeaheadInputTypes } from './component/typeahead-input.outline.js';
import { RichTextEditorTypes } from './component/rich-text-editor.outline.js';
import { MapTypes } from './component/map.outline.js';
import { FileUploadTypes } from './component/file-upload.outline.js';
import { PDFListTypes } from './component/pdf-list.outline.js';
import { RecordMetadataRetrieverTypes } from './component/record-metadata-retriever.outline.js';
import { DataLocationTypes } from './component/data-location.outline.js';
import { PublishDataLocationRefreshTypes } from './component/publish-data-location-refresh.outline.js';
import { PublishDataLocationSelectorTypes } from './component/publish-data-location-selector.outline.js';
import { CancelButtonTypes } from './component/cancel-button.outline.js';
import { TabNavButtonTypes } from './component/tab-nav-button.outline.js';
import { DeleteButtonTypes } from './component/delete-button.outline.js';
import { FieldComponentDefinitionFrame } from './field-component.outline.js';
import { FieldLayoutDefinitionFrame } from './field-layout.outline.js';

/**
 * The static type union of all available interfaces that provides typing for the object literal and schema.
 * Other convenience mappings are built from this.
 */
export type AllTypes =
  | DefaultLayoutTypes
  | InlineLayoutTypes
  | ActionRowLayoutTypes
  | RepeatableTypes
  | GroupTypes
  | SaveButtonTypes
  | SaveStatusTypes
  | IntegrationStatusTypes
  | WorkspaceTypes
  | CancelButtonTypes
  | DeleteButtonTypes
  | TabNavButtonTypes
  | TextAreaTypes
  | ContentTypes
  | RelatedObjectDataTypes
  | SimpleInputTypes
  | ValidationSummaryTypes
  | SuggestedValidationSummaryTypes
  | TabContentTypes
  | TabTypes
  | AccordionTypes
  | CheckboxInputTypes
  | CheckboxWithDetailsTypes
  | DropdownInputTypes
  | RadioInputTypes
  | DateInputTypes
  | ReusableTypes
  | QuestionTreeTypes
  | CheckboxTreeTypes
  | RecordSelectorTypes
  | TypeaheadInputTypes
  | RichTextEditorTypes
  | MapTypes
  | FileUploadTypes
  | PDFListTypes
  | RecordMetadataRetrieverTypes
  | DataLocationTypes
  // Refresh trigger participates in the shared config unions so all visitors can
  // reason about it like any other first-class component.
  | PublishDataLocationRefreshTypes
  | PublishDataLocationSelectorTypes;

/*
 * The variables below here are conveniences that provide access to the various groups
 * of types, interfaces, and classes.
 *
 * These should update as entries are added above, and should not need to be changed.
 *
 * Compile-time-only type unions for the various kinds of classes.
 * These make it easier to reference the set of types of one kind.
 *
 * These include the Reusable component classes because they are used in the migration and construct visitors.
 */

// /**
//  * All form component definition frames.
//  */
// export type AllFormComponentDefinitionFrames = Extract<AllTypes, {
//     kind: FormComponentDefinitionFrameKindType
// }>['class'];

/**
 * The form component definition frames available for use in any list of form components.
 */
export type AvailableFormComponentDefinitionFrames = Exclude<
  Extract<
    AllTypes,
    {
      kind: FormComponentDefinitionFrameKindType;
    }
  >,
  TabContentFormComponentDefinitionFrame
>['class'];

/**
 * All form component definition outlines.
 */
export type AllFormComponentDefinitionOutlines = Extract<
  AllTypes,
  {
    kind: FormComponentDefinitionKindType;
  }
>['class'];

/**
 * All possible field component definition frames.
 */
export type AllFieldComponentDefinitionFrames = Extract<
  AllTypes,
  { kind: FieldComponentDefinitionFrameKindType }
>['class'];

/**
 * All possible field layout definition frames.
 */
export type AllFieldLayoutDefinitionFrames = Extract<AllTypes, { kind: FieldLayoutDefinitionFrameKindType }>['class'];

/**
 * All possible field component and field layout definition frames, including the non-component specific frames.
 */
export type FormFieldComponentOrLayoutDefinition =
  | FieldComponentDefinitionFrame
  | FieldLayoutDefinitionFrame
  | AllFieldComponentDefinitionFrames
  | AllFieldLayoutDefinitionFrames;

/**
 * The form component definition outlines available for use in any list of form components.
 */
export type AvailableFormComponentDefinitionOutlines = Exclude<
  Extract<
    AllTypes,
    {
      kind: FormComponentDefinitionKindType;
    }
  >,
  TabContentFormComponentDefinitionOutline
>['class'];

/**
 * The field layout definition outlines available for use by any form component.
 */
export type AvailableFieldLayoutDefinitionOutlines = Exclude<
  Extract<
    AllTypes,
    {
      kind: FieldLayoutDefinitionKindType;
    }
  >,
  RepeatableElementFieldLayoutDefinitionFrame
>['class'];

/**
 * The field layout definition frames available for use by any form component.
 */
export type AvailableFieldLayoutDefinitionFrames = Exclude<
  Extract<
    AllTypes,
    {
      kind: FieldLayoutDefinitionFrameKindType;
    }
  >,
  RepeatableElementFieldLayoutDefinitionOutline
>['class'];

/**
 * The type for a mapping of reusable form config name to form config definition.
 */
export type ReusableFormDefinitions = { [key: string]: AvailableFormComponentDefinitionFrames[] };
