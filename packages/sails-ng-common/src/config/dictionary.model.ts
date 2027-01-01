import {
  FieldComponentDefinitionKind,
  FieldLayoutDefinitionKind,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
} from './shared.outline.js';

import { DefaultLayoutMap } from './component/default-layout.model.js';
import { ActionRowLayoutMap } from './component/action-row-layout.model.js';
import { InlineLayoutMap } from './component/inline-layout.model.js';
import { RepeatableDefaults, RepeatableMap } from './component/repeatable.model.js';
import { GroupDefaults, GroupMap } from './component/group.model.js';
import { SaveButtonDefaults, SaveButtonMap } from './component/save-button.model.js';
import { SaveStatusDefaults, SaveStatusMap } from './component/save-status.model.js';
import { IntegrationStatusDefaults, IntegrationStatusMap } from './component/integration-status.model.js';
import { WorkspaceDefaults, WorkspaceMap } from './component/workspace.model.js';
import { TextAreaDefaults, TextAreaMap } from './component/text-area.model.js';
import { ContentDefaults, ContentMap } from './component/content.model.js';
import { RelatedObjectDataDefaults, RelatedObjectDataMap } from './component/related-object-data.model.js';
import { SimpleInputDefaults, SimpleInputMap } from './component/simple-input.model.js';
import { ValidationSummaryDefaults, ValidationSummaryMap } from './component/validation-summary.model.js';
import {
  SuggestedValidationSummaryDefaults,
  SuggestedValidationSummaryMap,
} from './component/suggested-validation-summary.model.js';
import { TabContentDefaults, TabContentMap } from './component/tab-content.model.js';
import { TabDefaults, TabMap } from './component/tab.model.js';
import { AccordionDefaults, AccordionMap } from './component/accordion.model.js';
import { CheckboxInputDefaults, CheckboxInputMap } from './component/checkbox-input.model.js';
import { CheckboxWithDetailsDefaults, CheckboxWithDetailsMap } from './component/checkbox-with-details.model.js';
import { DropdownInputDefaults, DropdownInputMap } from './component/dropdown-input.model.js';
import { RadioInputDefaults, RadioInputMap } from './component/radio-input.model.js';
import { DateInputDefaults, DateInputMap } from './component/date-input.model.js';
import { ReusableDefaults, ReusableMap } from './component/reusable.model.js';
import { ReusableComponentName } from './component/reusable.outline.js';
import { QuestionTreeDefaults, QuestionTreeMap } from './component/question-tree.model.js';
import { CheckboxTreeDefaults, CheckboxTreeMap } from './component/checkbox-tree.model.js';
import { RecordSelectorDefaults, RecordSelectorMap } from './component/record-selector.model.js';
import { TypeaheadInputDefaults, TypeaheadInputMap } from './component/typeahead-input.model.js';
import { RichTextEditorDefaults, RichTextEditorMap } from './component/rich-text-editor.model.js';
import { MapDefaults, MapMap } from './component/map.model.js';
import { FileUploadDefaults, FileUploadMap } from './component/file-upload.model.js';
import { PDFListDefaults, PDFListMap } from './component/pdf-list.model.js';
import {
  RecordMetadataRetrieverDefaults,
  RecordMetadataRetrieverMap,
} from './component/record-metadata-retriever.model.js';
import { DataLocationDefaults, DataLocationMap } from './component/data-location.model.js';
import {
  PublishDataLocationRefreshDefaults,
  PublishDataLocationRefreshMap,
} from './component/publish-data-location-refresh.model.js';
import {
  PublishDataLocationSelectorDefaults,
  PublishDataLocationSelectorMap,
} from './component/publish-data-location-selector.model.js';
import { CancelButtonDefaults, CancelButtonMap } from './component/cancel-button.model.js';
import { TabNavButtonDefaults, TabNavButtonMap } from './component/tab-nav-button.model.js';
import { DeleteButtonDefaults, DeleteButtonMap } from './component/delete-button.model.js';

/**
 * The static array of all available classes and the kind of class.
 * Other convenience mappings are built from this.
 */
export const AllDefs = [
  ...DefaultLayoutMap,
  ...ActionRowLayoutMap,
  ...InlineLayoutMap,
  ...RepeatableMap,
  ...GroupMap,
  ...SaveButtonMap,
  ...SaveStatusMap,
  ...IntegrationStatusMap,
  ...WorkspaceMap,
  ...CancelButtonMap,
  ...DeleteButtonMap,
  ...TabNavButtonMap,
  ...TextAreaMap,
  ...ContentMap,
  ...RelatedObjectDataMap,
  ...SimpleInputMap,
  ...ValidationSummaryMap,
  ...SuggestedValidationSummaryMap,
  ...TabContentMap,
  ...TabMap,
  ...AccordionMap,
  ...CheckboxInputMap,
  ...CheckboxWithDetailsMap,
  ...DropdownInputMap,
  ...RadioInputMap,
  ...DateInputMap,
  ...ReusableMap,
  ...QuestionTreeMap,
  ...CheckboxTreeMap,
  ...RecordSelectorMap,
  ...TypeaheadInputMap,
  ...RichTextEditorMap,
  ...MapMap,
  ...FileUploadMap,
  ...PDFListMap,
  ...RecordMetadataRetrieverMap,
  ...DataLocationMap,
  // Register the stateless refresh trigger alongside the publication selector so
  // construct/migrate/client visitors all see one coherent component family.
  ...PublishDataLocationRefreshMap,
  ...PublishDataLocationSelectorMap,
] as const;

/**
 * The static array of all default mappings from kind to class names.
 * Mapping: source kind -> source name -> target kind -> target name.
 */
const RawDefaults = [
  // DefaultLayoutDefaults,
  RepeatableDefaults,
  GroupDefaults,
  SaveButtonDefaults,
  SaveStatusDefaults,
  IntegrationStatusDefaults,
  WorkspaceDefaults,
  CancelButtonDefaults,
  DeleteButtonDefaults,
  TabNavButtonDefaults,
  TextAreaDefaults,
  ContentDefaults,
  RelatedObjectDataDefaults,
  SimpleInputDefaults,
  ValidationSummaryDefaults,
  SuggestedValidationSummaryDefaults,
  TabContentDefaults,
  TabDefaults,
  AccordionDefaults,
  CheckboxInputDefaults,
  CheckboxWithDetailsDefaults,
  DropdownInputDefaults,
  RadioInputDefaults,
  DateInputDefaults,
  ReusableDefaults,
  QuestionTreeDefaults,
  CheckboxTreeDefaults,
  RecordSelectorDefaults,
  TypeaheadInputDefaults,
  RichTextEditorDefaults,
  MapDefaults,
  FileUploadDefaults,
  PDFListDefaults,
  RecordMetadataRetrieverDefaults,
  DataLocationDefaults,
  PublishDataLocationRefreshDefaults,
  PublishDataLocationSelectorDefaults,
];

/**
 * Mapping of source kind to source name, to target kind to target name.
 */
export type KindNameDefaultsMapType = Map<string, Map<string, Map<string, string>>>;
export const KindNameDefaultsMap: KindNameDefaultsMapType = new Map<string, Map<string, Map<string, string>>>();
for (const rawDefault of RawDefaults) {
  for (const [sourceKind, sourceNameObj] of Object.entries(rawDefault)) {
    if (!KindNameDefaultsMap.has(sourceKind)) {
      KindNameDefaultsMap.set(sourceKind, new Map<string, Map<string, string>>());
    }
    const sourceNameMap = KindNameDefaultsMap.get(sourceKind);
    if (sourceNameMap) {
      for (const [sourceName, targetObj] of Object.entries(sourceNameObj)) {
        if (!sourceNameMap.has(sourceName)) {
          sourceNameMap.set(sourceName, new Map<string, string>());
        }
        const targetMap = sourceNameMap.get(sourceName);
        if (targetMap) {
          for (const [targetKind, targetName] of Object.entries(targetObj ?? {})) {
            if (targetMap.has(targetKind)) {
              throw new Error(
                `Name defaults map already has an entry for source kind '${sourceKind}' name '${sourceName}', cannot add another one.`
              );
            } else {
              targetMap.set(targetKind, targetName?.toString() ?? '');
            }
          }
        }
      }
    }
  }
}

/*
 * Define types for the class names of the components, models, layouts.
 *
 * This allows typing the static class maps to ensure all defined items are also
 * present in the angular mapping.
 *
 * Excludes the Reusable component class names, as these are only valid in the migration visitor.
 */
export type StaticClassMapType<K extends string, T> = Record<K, T>;

const ComponentDefs = AllDefs.filter(i => i.kind === FieldComponentDefinitionKind);
const ComponentClassNames = ComponentDefs.filter(i => i.class !== ReusableComponentName).map(i => i.class);
export type ComponentClassNamesType = (typeof ComponentClassNames)[number];
export type StaticComponentClassMapGenType<T> = StaticClassMapType<ComponentClassNamesType, T>;

const ModelDefs = AllDefs.filter(i => i.kind === FieldModelDefinitionKind);
const ModelClassNames = ModelDefs.map(i => i.class);
export type ModelClassNamesType = (typeof ModelClassNames)[number];
export type StaticModelClassMapGenType<T> = StaticClassMapType<ModelClassNamesType, T>;

const LayoutDefs = AllDefs.filter(i => i.kind === FieldLayoutDefinitionKind);
const LayoutClassNames = LayoutDefs.map(i => i.class);
export type LayoutClassNamesType = (typeof LayoutClassNames)[number];
export type StaticLayoutClassMapGenType<T> = StaticClassMapType<LayoutClassNamesType, T>;

/*
 * Runtime variables containing one of the different kinds of classes.
 * These make it easier to reference the set of classes of one kind.
 *
 * Includes the Reusable component names, as these are needed in the migration visitor.
 */

function toClassDefMap<T>(items: { kind: string; def: T; class: string }[]): Map<string, T> {
  return new Map(items.map(i => [i.class, i.def]));
}

const VisitorComponentDefs = AllDefs.filter(i => i.kind === FieldComponentDefinitionKind);
const VisitorComponentClassNames = VisitorComponentDefs.map(i => i.class);
const VisitorComponentDefItems = VisitorComponentDefs.map(i => i.def);
type VisitorComponentDefItemsType = (typeof VisitorComponentDefItems)[number];
export type VisitorComponentClassNamesType = (typeof VisitorComponentClassNames)[number];
export type VisitorComponentClassDefMapType = Map<string, VisitorComponentDefItemsType>;

const VisitorModelDefs = AllDefs.filter(i => i.kind === FieldModelDefinitionKind);
const VisitorModelDefItems = VisitorModelDefs.map(i => i.def);
type VisitorModelDefItemsType = (typeof VisitorModelDefItems)[number];
export type VisitorModelClassDefMapType = Map<string, VisitorModelDefItemsType>;

const VisitorLayoutDefs = AllDefs.filter(i => i.kind === FieldLayoutDefinitionKind);
const VisitorLayoutDefItems = VisitorLayoutDefs.map(i => i.def);
type VisitorLayoutDefItemsType = (typeof VisitorLayoutDefItems)[number];
export type VisitorLayoutClassDefMapType = Map<string, VisitorLayoutDefItemsType>;

const VisitorFormComponentDefs = AllDefs.filter(i => i.kind === FormComponentDefinitionKind);
const VisitorFormComponentDefItems = VisitorFormComponentDefs.map(i => i.def);
type VisitorFormComponentDefItemsType = (typeof VisitorFormComponentDefItems)[number];
export type VisitorFormComponentClassDefMapType = Map<string, VisitorFormComponentDefItemsType>;

export const FieldComponentDefinitionMap: VisitorComponentClassDefMapType =
  toClassDefMap<VisitorComponentDefItemsType>(VisitorComponentDefs);
export const FieldModelDefinitionMap: VisitorModelClassDefMapType = toClassDefMap<VisitorModelDefItemsType>(ModelDefs);
export const FieldLayoutDefinitionMap: VisitorLayoutClassDefMapType =
  toClassDefMap<VisitorLayoutDefItemsType>(LayoutDefs);
export const FormComponentDefinitionMap: VisitorFormComponentClassDefMapType =
  toClassDefMap<VisitorFormComponentDefItemsType>(VisitorFormComponentDefs);
