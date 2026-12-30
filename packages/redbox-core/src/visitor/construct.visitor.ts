import {
  type CheckboxWithDetailsFormComponentDefinitionOutline,
  type CheckboxWithDetailsFieldComponentDefinitionOutline,
  type CheckboxWithDetailsFieldModelDefinitionOutline,
  type CheckboxWithDetailsFieldComponentDefinitionFrame,
  type CheckboxWithDetailsFieldModelDefinitionFrame,
  CheckboxWithDetailsFieldComponentConfig,
  CheckboxWithDetailsFieldModelConfig,
  CheckboxWithDetailsComponentName,
  type CheckboxDetailFieldFrame,
  type CheckboxDetailFieldOutline,
  checkCheckboxWithDetailsConfig,
} from '@researchdatabox/sails-ng-common';
import { normalizeCalendarDate } from '../CalendarDate.js';
import lodash from 'lodash';
import { FormConfig, ValidatorsSupport } from '@researchdatabox/sails-ng-common';

import { FormConfigVisitor } from '@researchdatabox/sails-ng-common';
import type { FormConfigFrame, FormConfigOutline } from '@researchdatabox/sails-ng-common';
import {
  type GroupFieldComponentDefinitionFrame,
  type GroupFieldComponentDefinitionOutline,
  GroupFieldComponentName,
  type GroupFieldModelDefinitionFrame,
  type GroupFieldModelDefinitionOutline,
  GroupFieldModelName,
  type GroupFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import {
  RepeatableComponentName,
  type RepeatableElementFieldLayoutDefinitionFrame,
  type RepeatableElementFieldLayoutDefinitionOutline,
  RepeatableElementLayoutName,
  type RepeatableFieldComponentDefinitionFrame,
  type RepeatableFieldComponentDefinitionOutline,
  type RepeatableFieldModelDefinitionFrame,
  type RepeatableFieldModelDefinitionOutline,
  type RepeatableFormComponentDefinitionOutline,
  RepeatableModelName,
} from '@researchdatabox/sails-ng-common';
import {
  RepeatableElementFieldLayoutConfig,
  RepeatableFieldComponentConfig,
  RepeatableFieldModelConfig,
} from '@researchdatabox/sails-ng-common';
import { GroupFieldComponentConfig, GroupFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  SimpleInputComponentName,
  type SimpleInputFieldComponentDefinitionFrame,
  type SimpleInputFieldComponentDefinitionOutline,
  type SimpleInputFieldModelDefinitionFrame,
  type SimpleInputFieldModelDefinitionOutline,
  type SimpleInputFormComponentDefinitionOutline,
  SimpleInputModelName,
} from '@researchdatabox/sails-ng-common';
import { SimpleInputFieldComponentConfig, SimpleInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  type DefaultFieldLayoutDefinitionFrame,
  type DefaultFieldLayoutDefinitionOutline,
  DefaultLayoutName,
} from '@researchdatabox/sails-ng-common';
import { DefaultFieldLayoutConfig } from '@researchdatabox/sails-ng-common';
import {
  type ActionRowFieldLayoutDefinitionFrame,
  type ActionRowFieldLayoutDefinitionOutline,
  ActionRowLayoutName,
} from '@researchdatabox/sails-ng-common';
import { ActionRowFieldLayoutConfig } from '@researchdatabox/sails-ng-common';
import {
  type InlineFieldLayoutDefinitionFrame,
  type InlineFieldLayoutDefinitionOutline,
  InlineLayoutName,
} from '@researchdatabox/sails-ng-common';
import { InlineFieldLayoutConfig } from '@researchdatabox/sails-ng-common';
import { FormExpressionsConfig, readGeneratedRulePair } from '@researchdatabox/sails-ng-common';
import { formTranslationKey, walkFormConfig } from '../forms/FormConfigLint.js';
import { generatedRulePairStart } from '../forms/FormConfigRules.js';
import type {
  FormComponentDefinitionFrame,
  FormComponentDefinitionOutline,
  PreviewFormDefinition,
} from '@researchdatabox/sails-ng-common';
import {
  ContentComponentName,
  type ContentFieldComponentDefinitionFrame,
  type ContentFieldComponentDefinitionOutline,
  type ContentFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import {
  RelatedObjectDataComponentName,
  RelatedObjectDataFieldComponentConfig,
  type RelatedObjectDataFieldComponentDefinitionFrame,
  type RelatedObjectDataFieldComponentDefinitionOutline,
  type RelatedObjectDataFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import {
  TabComponentName,
  type TabFieldComponentDefinitionFrame,
  type TabFieldComponentDefinitionOutline,
  type TabFieldLayoutDefinitionFrame,
  type TabFieldLayoutDefinitionOutline,
  type TabFormComponentDefinitionOutline,
  TabLayoutName,
} from '@researchdatabox/sails-ng-common';
import { TabFieldComponentConfig, TabFieldLayoutConfig } from '@researchdatabox/sails-ng-common';
import {
  AccordionComponentName,
  type AccordionFieldComponentDefinitionFrame,
  type AccordionFieldComponentDefinitionOutline,
  type AccordionFieldLayoutDefinitionFrame,
  type AccordionFieldLayoutDefinitionOutline,
  type AccordionFormComponentDefinitionOutline,
  AccordionLayoutName,
  AccordionPanelComponentName,
  type AccordionPanelFieldComponentDefinitionFrame,
  type AccordionPanelFieldComponentDefinitionOutline,
  type AccordionPanelFieldLayoutDefinitionFrame,
  type AccordionPanelFieldLayoutDefinitionOutline,
  type AccordionPanelFormComponentDefinitionFrame,
  type AccordionPanelFormComponentDefinitionOutline,
  AccordionPanelLayoutName,
} from '@researchdatabox/sails-ng-common';
import {
  AccordionFieldComponentConfig,
  AccordionFieldLayoutConfig,
  AccordionPanelFieldComponentConfig,
  AccordionPanelFieldLayoutConfig,
  type AccordionPanelFormComponentDefinition,
} from '@researchdatabox/sails-ng-common';
import {
  TabContentComponentName,
  type TabContentFieldComponentDefinitionFrame,
  type TabContentFieldComponentDefinitionOutline,
  type TabContentFieldLayoutDefinitionFrame,
  type TabContentFieldLayoutDefinitionOutline,
  type TabContentFormComponentDefinitionFrame,
  type TabContentFormComponentDefinitionOutline,
  TabContentLayoutName,
} from '@researchdatabox/sails-ng-common';
import {
  TabContentFieldComponentConfig,
  TabContentFieldLayoutConfig,
  type TabContentFormComponentDefinition,
} from '@researchdatabox/sails-ng-common';
import {
  TextAreaComponentName,
  type TextAreaFieldComponentDefinitionFrame,
  type TextAreaFieldComponentDefinitionOutline,
  type TextAreaFieldModelDefinitionFrame,
  type TextAreaFieldModelDefinitionOutline,
  type TextAreaFormComponentDefinitionOutline,
  TextAreaModelName,
} from '@researchdatabox/sails-ng-common';
import { TextAreaFieldComponentConfig, TextAreaFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  RichTextEditorComponentName,
  type RichTextEditorFieldComponentDefinitionFrame,
  type RichTextEditorFieldComponentDefinitionOutline,
  type RichTextEditorFieldModelDefinitionFrame,
  type RichTextEditorFieldModelDefinitionOutline,
  type RichTextEditorFormComponentDefinitionOutline,
  RichTextEditorModelName,
} from '@researchdatabox/sails-ng-common';
import { RichTextEditorFieldComponentConfig, RichTextEditorFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  MapComponentName,
  type MapDrawingMode,
  type MapFieldComponentDefinitionFrame,
  type MapFieldComponentDefinitionOutline,
  type MapFieldModelDefinitionFrame,
  type MapFieldModelDefinitionOutline,
  type MapFormComponentDefinitionOutline,
  MapModelName,
} from '@researchdatabox/sails-ng-common';
import { MapFieldComponentConfig, MapFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  FileUploadComponentName,
  type FileUploadFieldComponentDefinitionFrame,
  type FileUploadFieldComponentDefinitionOutline,
  type FileUploadFieldModelDefinitionFrame,
  type FileUploadFieldModelDefinitionOutline,
  type FileUploadFormComponentDefinitionOutline,
  FileUploadModelName,
} from '@researchdatabox/sails-ng-common';
import { FileUploadFieldComponentConfig, FileUploadFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  PDFListComponentName,
  type PDFListFieldComponentDefinitionFrame,
  type PDFListFieldComponentDefinitionOutline,
  type PDFListFieldModelDefinitionFrame,
  type PDFListFieldModelDefinitionOutline,
  type PDFListFormComponentDefinitionOutline,
  PDFListModelName,
} from '@researchdatabox/sails-ng-common';
import { PDFListFieldComponentConfig, PDFListFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  RecordMetadataRetrieverComponentName,
  type RecordMetadataRetrieverFieldComponentDefinitionFrame,
  type RecordMetadataRetrieverFieldComponentDefinitionOutline,
  type RecordMetadataRetrieverFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { RecordMetadataRetrieverFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  DataLocationComponentName,
  type DataLocationFieldComponentDefinitionFrame,
  type DataLocationFieldComponentDefinitionOutline,
  type DataLocationFieldModelDefinitionFrame,
  type DataLocationFieldModelDefinitionOutline,
  type DataLocationFormComponentDefinitionOutline,
  DataLocationModelName,
} from '@researchdatabox/sails-ng-common';
import { DataLocationFieldComponentConfig, DataLocationFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  PublishDataLocationRefreshComponentName,
  type PublishDataLocationRefreshFieldComponentDefinitionFrame,
  type PublishDataLocationRefreshFieldComponentDefinitionOutline,
  type PublishDataLocationRefreshFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { PublishDataLocationRefreshFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  PublishDataLocationSelectorComponentName,
  type PublishDataLocationSelectorFieldComponentDefinitionFrame,
  type PublishDataLocationSelectorFieldComponentDefinitionOutline,
  type PublishDataLocationSelectorFieldModelDefinitionFrame,
  type PublishDataLocationSelectorFieldModelDefinitionOutline,
  type PublishDataLocationSelectorFormComponentDefinitionOutline,
  PublishDataLocationSelectorModelName,
} from '@researchdatabox/sails-ng-common';
import {
  PublishDataLocationSelectorFieldComponentConfig,
  PublishDataLocationSelectorFieldModelConfig,
} from '@researchdatabox/sails-ng-common';
import { ContentFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  DropdownInputComponentName,
  type DropdownInputFieldComponentDefinitionFrame,
  type DropdownInputFieldComponentDefinitionOutline,
  type DropdownInputFieldModelDefinitionFrame,
  type DropdownInputFieldModelDefinitionOutline,
  type DropdownInputFormComponentDefinitionOutline,
  DropdownInputModelName,
} from '@researchdatabox/sails-ng-common';
import { DropdownInputFieldComponentConfig, DropdownInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  TypeaheadInputComponentName,
  type TypeaheadInputFieldComponentDefinitionFrame,
  type TypeaheadInputFieldComponentDefinitionOutline,
  type TypeaheadInputFieldModelDefinitionFrame,
  type TypeaheadInputFieldModelDefinitionOutline,
  type TypeaheadInputFormComponentDefinitionOutline,
  type TypeaheadInputPermissiveFieldComponentConfigOutline,
  TypeaheadInputModelName,
} from '@researchdatabox/sails-ng-common';
import { TypeaheadInputFieldComponentConfig, TypeaheadInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  CheckboxInputComponentName,
  type CheckboxInputFieldComponentDefinitionFrame,
  type CheckboxInputFieldComponentDefinitionOutline,
  type CheckboxInputFieldModelDefinitionFrame,
  type CheckboxInputFieldModelDefinitionOutline,
  type CheckboxInputFormComponentDefinitionOutline,
  CheckboxInputModelName,
} from '@researchdatabox/sails-ng-common';
import { CheckboxInputFieldComponentConfig, CheckboxInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  CheckboxTreeComponentName,
  type CheckboxTreeFieldComponentDefinitionFrame,
  type CheckboxTreeFieldComponentDefinitionOutline,
  type CheckboxTreeFieldModelDefinitionFrame,
  type CheckboxTreeFieldModelDefinitionOutline,
  type CheckboxTreeFormComponentDefinitionOutline,
  CheckboxTreeModelName,
} from '@researchdatabox/sails-ng-common';
import { CheckboxTreeFieldComponentConfig, CheckboxTreeFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  RecordSelectorComponentName,
  type RecordSelectorFieldComponentDefinitionFrame,
  type RecordSelectorFieldComponentDefinitionOutline,
  type RecordSelectorFieldModelDefinitionFrame,
  type RecordSelectorFieldModelDefinitionOutline,
  type RecordSelectorFormComponentDefinitionOutline,
  RecordSelectorModelName,
} from '@researchdatabox/sails-ng-common';
import { RecordSelectorFieldComponentConfig, RecordSelectorFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  RadioInputComponentName,
  type RadioInputFieldComponentDefinitionFrame,
  type RadioInputFieldComponentDefinitionOutline,
  type RadioInputFieldModelDefinitionFrame,
  type RadioInputFieldModelDefinitionOutline,
  type RadioInputFormComponentDefinitionOutline,
  RadioInputModelName,
} from '@researchdatabox/sails-ng-common';
import { RadioInputFieldComponentConfig, RadioInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  DateInputComponentName,
  type DateInputFieldComponentDefinitionFrame,
  type DateInputFieldComponentDefinitionOutline,
  type DateInputFieldModelDefinitionFrame,
  type DateInputFieldModelDefinitionOutline,
  type DateInputFormComponentDefinitionOutline,
  DateInputModelName,
} from '@researchdatabox/sails-ng-common';
import { DateInputFieldComponentConfig, DateInputFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  QuestionTreeComponentName,
  type QuestionTreeFieldComponentDefinitionFrame,
  type QuestionTreeFieldComponentDefinitionOutline,
  type QuestionTreeFieldModelDefinitionFrame,
  type QuestionTreeFieldModelDefinitionOutline,
  type QuestionTreeFormComponentDefinitionOutline,
  QuestionTreeModelName,
} from '@researchdatabox/sails-ng-common';
import { QuestionTreeFieldComponentConfig, QuestionTreeFieldModelConfig } from '@researchdatabox/sails-ng-common';
import {
  SaveButtonComponentName,
  type SaveButtonFieldComponentDefinitionFrame,
  type SaveButtonFieldComponentDefinitionOutline,
  type SaveButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { SaveButtonFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  CancelButtonComponentName,
  type CancelButtonFieldComponentDefinitionFrame,
  type CancelButtonFieldComponentDefinitionOutline,
  type CancelButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { CancelButtonFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  DeleteButtonComponentName,
  type DeleteButtonFieldComponentDefinitionFrame,
  type DeleteButtonFieldComponentDefinitionOutline,
  type DeleteButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { DeleteButtonFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  TabNavButtonComponentName,
  type TabNavButtonFieldComponentDefinitionFrame,
  type TabNavButtonFieldComponentDefinitionOutline,
  type TabNavButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { TabNavButtonFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  ValidationSummaryComponentName,
  type ValidationSummaryFieldComponentDefinitionFrame,
  type ValidationSummaryFieldComponentDefinitionOutline,
  type ValidationSummaryFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { ValidationSummaryFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  SuggestedValidationSummaryComponentName,
  type SuggestedValidationSummaryFieldComponentDefinitionFrame,
  type SuggestedValidationSummaryFieldComponentDefinitionOutline,
  type SuggestedValidationSummaryFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { SuggestedValidationSummaryFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  SaveStatusComponentName,
  type SaveStatusFieldComponentDefinitionFrame,
  type SaveStatusFieldComponentDefinitionOutline,
  type SaveStatusFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { SaveStatusFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  IntegrationStatusComponentName,
  type IntegrationStatusFieldComponentDefinitionFrame,
  type IntegrationStatusFieldComponentDefinitionOutline,
  type IntegrationStatusFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { IntegrationStatusFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  WorkspaceSelectorComponentName,
  WorkspaceFieldComponentConfig,
  type WorkspaceFieldComponentDefinitionFrame,
  type WorkspaceFieldComponentDefinitionOutline,
  type WorkspaceFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import {
  isTypeFieldDefinitionName,
  isTypeFormComponentDefinition,
  isTypeFormComponentDefinitionName,
  isTypeFormConfig,
} from '@researchdatabox/sails-ng-common';
import type {
  AllFormComponentDefinitionOutlines,
  AvailableFormComponentDefinitionFrames,
  ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { FormModesConfig } from '@researchdatabox/sails-ng-common';
import type { FieldModelConfigFrame, FieldModelDefinitionOutline } from '@researchdatabox/sails-ng-common';
import { FormOverride } from '@researchdatabox/sails-ng-common';
import { FormPathHelper, PropertiesHelper, FormConstructionError } from '@researchdatabox/sails-ng-common';
import type { LineagePath } from '@researchdatabox/sails-ng-common';

/**
 * Visit each form config frame and create an instance of the associated class.
 *
 * This visitor performs the tasks needed to create form component class instances:
 * - populate the instance properties from the form config data
 * - assign the created classes to the expected property to build the component hierarchy
 * - populate the model.config.value and/or the properties specific to a component from either a record or the form defaults
 * - when using form defaults, provide default values from ancestors to descendants, so the descendants can either use their default or an ancestors default
 * - expand reusable form config to the actual form config
 * - transform component definitions to be a different component(s)
 */
export class ConstructFormConfigVisitor extends FormConfigVisitor {
  protected override logName = 'ConstructFormConfigVisitor';

  private formMode: FormModesConfig;
  private recordValues: Record<string, unknown> | null;
  private removeOverrides: boolean;
  private preserveDefaultValues: boolean;
  private extractedDefaultValues: Record<string, unknown>;
  private translate?: (key: string) => string;
  private preview = false;

  private constructingCheckboxDetail = false;
  private mostRecentRepeatableElementTemplatePath: LineagePath | null;

  private data: FormConfigFrame;

  private reusableFormDefs: ReusableFormDefinitions;

  private formConfig: FormConfigOutline;

  private formOverride: FormOverride;
  private formPathHelper: FormPathHelper;
  private sharedProps: PropertiesHelper;
  private validatorsSupport: ValidatorsSupport;

  constructor(
    logger: ILogger,
    private readonly calendarTimeZone?: string
  ) {
    super(logger);

    this.formMode = 'view';
    this.recordValues = null;
    this.removeOverrides = false;
    this.preserveDefaultValues = false;
    this.extractedDefaultValues = {};

    this.mostRecentRepeatableElementTemplatePath = null;

    this.data = { name: '', componentDefinitions: [] };

    this.reusableFormDefs = {};

    this.formConfig = new FormConfig();

    this.formOverride = new FormOverride(logger);
    this.formPathHelper = new FormPathHelper(logger, this, path => this.sourcePointer(path));
    this.sharedProps = new PropertiesHelper();
    this.validatorsSupport = new ValidatorsSupport();
  }

  /**
   * Start the visitor.
   * @param options Configure the visitor.
   * @param options.data The form config to construct into class instances.
   * @param options.reusableFormDefs The reusable form definitions. Default empty.
   * @param options.formMode The currently active form mode. Defaults to 'view'.
   * @param options.record The record metadata values. Set to undefined or null to use the form default values.
   * @param options.removeOverrides True to remove all overrides, false to retain the overrides that the client visitor might use.
   * @param options.preserveDefaultValues Preserve model default values for downstream contract compilation.
   * @param options.translate Resolve translation keys used as authored defaults.
   */
  async start(options: {
    data: FormConfigFrame;
    reusableFormDefs?: ReusableFormDefinitions;
    relatedViewPrepared?: boolean;
    formMode?: FormModesConfig;
    record?: Record<string, unknown> | null;
    removeOverrides?: boolean;
    preserveDefaultValues?: boolean;
    translate?: (key: string) => string;
    preview?: boolean;
  }): Promise<FormConfigOutline> {
    // Authored markers must not change disabled-control registration in legacy forms.
    const stripMarker = (value: unknown) =>
      value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'relatedViewPreserved')
        ? lodash.cloneDeepWith(
            Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'relatedViewPreserved')),
            stripMarker
          )
        : undefined;
    this.data = options.relatedViewPrepared
      ? lodash.cloneDeep(options.data)
      : lodash.cloneDeepWith(options.data, stripMarker);
    this.reusableFormDefs = lodash.cloneDeepWith(options.reusableFormDefs ?? {}, stripMarker);
    this.formMode = options.formMode ?? 'view';
    this.translate = options.translate;
    this.preview = options.preview === true;
    if (this.preview) {
      walkFormConfig(this.data as unknown as Record<string, unknown>, (definition, pointer) => {
        if (pointer) definition.previewDefinition = { pointer };
      });
    }

    // When options.record is null or undefined, use the form defaults. Otherwise, use recordValues only.
    // This allows for specifying an empty record '{}' and using that instead of the defaults.
    this.recordValues = options.record === null || options.record === undefined ? null : options.record;

    this.removeOverrides = options.removeOverrides ?? false;
    this.preserveDefaultValues = options.preserveDefaultValues ?? false;

    // Collect the form config defaults.
    // The defaults always need to be extract so they are available to any repeatable components.
    this.extractedDefaultValues = {};

    this.mostRecentRepeatableElementTemplatePath = null;

    this.formPathHelper.reset();

    this.formConfig = new FormConfig();
    await this.formConfig.accept(this);
    return this.formConfig;
  }

  private sourcePointer(path: LineagePath): string {
    for (let length = path.length; length > 0; length--) {
      const definition = lodash.get(this.data, path.slice(0, length));
      const pointer = definition?.previewDefinition?.pointer;
      if (typeof pointer === 'string') {
        return pointer + (length === path.length ? '' : '/' + path.slice(length).join('/'));
      }
    }
    return path.length ? '/' + path.join('/') : '';
  }

  /* Form Config */

  override async visitFormConfig(item: FormConfigOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFormConfig(currentData)) {
      throw new Error(
        `Invalid FormConfigFrame at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Set the simple properties, using the class instance property values as the defaults.
    this.sharedProps.setPropOverride('name', item, currentData);
    this.sharedProps.setPropOverride('type', item, currentData);
    this.sharedProps.setPropOverride('domElementType', item, currentData);
    this.sharedProps.setPropOverride('domId', item, currentData);
    this.sharedProps.setPropOverride('viewCssClasses', item, currentData);
    this.sharedProps.setPropOverride('editCssClasses', item, currentData);
    this.sharedProps.setPropOverride('defaultComponentConfig', item, currentData);
    this.sharedProps.setPropOverride('enabledValidationGroups', item, currentData);
    this.sharedProps.setPropOverride('validators', item, currentData);
    this.sharedProps.setPropOverride('validationGroups', item, currentData);
    this.sharedProps.setPropOverride('validationOperations', item, currentData);
    this.sharedProps.setPropOverride('defaultLayoutComponent', item, currentData);
    this.sharedProps.setPropOverride('readMetadata', item, currentData);
    this.sharedProps.setPropOverride('debugValue', item, currentData);
    this.sharedProps.setPropOverride('expressions', item, currentData);
    // Behaviours are a form-level concern. Unlike component expressions they do
    // not belong to a specific field subtree, so they are copied here at the top
    // of the construct phase and later handled by the template/client visitors.
    // v1 keeps the data as plain config instead of constructing dedicated model
    // classes because the runtime consumes the config directly.
    this.sharedProps.setPropOverride('behaviours', item, currentData);
    this.sharedProps.setPropOverride('attachmentFields', item, currentData);
    this.sharedProps.setPropOverride('serverSyncOnSave', item, currentData);
    // Ensure the default validation groups are present.
    if (!item.validationGroups) {
      item.validationGroups = {};
    }
    if (!Object.hasOwn(item.validationGroups, 'all')) {
      item.validationGroups['all'] = {
        description: 'Validate all fields with validators.',
        initialMembership: 'all',
      };
    }
    if (!Object.hasOwn(item.validationGroups, 'none')) {
      item.validationGroups['none'] = {
        description: 'Validate none of the fields.',
        initialMembership: 'none',
      };
    }

    this.validatorsSupport.checkValidationGroups(item.validationGroups, item.enabledValidationGroups ?? []);

    currentData.componentDefinitions = this.formOverride.applyOverridesReusable(
      currentData?.componentDefinitions ?? [],
      this.reusableFormDefs
    );

    // Visit the components
    for (const [index, componentDefinition] of currentData.componentDefinitions.entries()) {
      const formComponent = this.constructFormComponent(componentDefinition);

      // Visit children
      const testing = this.formPathHelper.lineagePathsForFormConfigComponentDefinition(formComponent, index);
      await this.formPathHelper.acceptFormPath(formComponent, testing);

      // After the construction is done, apply any transforms
      const itemTransformed = this.applyConstructPhaseTransform(formComponent);

      // Store the instance on the item
      item.componentDefinitions.push(itemTransformed);
    }
  }

  /* SimpleInput */

  override async visitSimpleInputFieldComponentDefinition(
    item: SimpleInputFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<SimpleInputFieldComponentDefinitionFrame>(currentData, SimpleInputComponentName)) {
      throw new Error(
        `Invalid ${SimpleInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new SimpleInputFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('type', item.config, config);
    this.sharedProps.setPropOverride('hiddenValueTypes', item.config, config);
    this.sharedProps.setPropOverride('placeholder', item.config, config);
  }

  override async visitSimpleInputFieldModelDefinition(item: SimpleInputFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<SimpleInputFieldModelDefinitionFrame>(currentData, SimpleInputModelName)) {
      throw new Error(
        `Invalid ${SimpleInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new SimpleInputFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitSimpleInputFormComponentDefinition(
    item: SimpleInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Content */

  override async visitContentFieldComponentDefinition(item: ContentFieldComponentDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<ContentFieldComponentDefinitionFrame>(currentData, ContentComponentName)) {
      throw new Error(
        `Invalid ${ContentComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new ContentFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('template', item.config, config);
    this.sharedProps.setPropOverride('content', item.config, config);
    this.sharedProps.setPropOverride('contentIsTranslationCode', item.config, config);
    this.sharedProps.setPropOverride('translationContentFormat', item.config, config);
  }

  override async visitContentFormComponentDefinition(item: ContentFormComponentDefinitionOutline): Promise<void> {
    // TODO: does the content component require the data model?
    await this.populateFormComponent(item);
  }

  override async visitRelatedObjectDataFieldComponentDefinition(
    item: RelatedObjectDataFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<RelatedObjectDataFieldComponentDefinitionFrame>(
        currentData,
        RelatedObjectDataComponentName
      )
    ) {
      throw new Error(
        `Invalid ${RelatedObjectDataComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData.config;
    item.config = new RelatedObjectDataFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    for (const prop of [
      'template',
      'content',
      'contentIsTranslationCode',
      'translationContentFormat',
      'outputFormat',
      'dataPath',
      'oidProperty',
      'relatedFields',
      'relationId',
      'required',
    ] as const) {
      this.sharedProps.setPropOverride(prop, item.config, config);
    }
    if (!item.config.relationId) {
      item.config.oidProperty ??= 'id';
      item.config.relatedFields ??= [];
    }
    item.config.template ??= '{{#each relatedObjects}}<div>{{#if title}}{{title}}{{else}}{{oid}}{{/if}}</div>{{/each}}';
  }

  override async visitRelatedObjectDataFormComponentDefinition(
    item: RelatedObjectDataFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Repeatable  */

  override async visitRepeatableFieldComponentDefinition(
    item: RepeatableFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RepeatableFieldComponentDefinitionFrame>(currentData, RepeatableComponentName)) {
      throw new Error(
        `Invalid ${RepeatableComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const frame = currentData?.config;

    // Create the class instance for the config
    item.config = new RepeatableFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, frame);
    this.sharedProps.setPropOverride('addButtonShow', item.config, frame);
    this.sharedProps.setPropOverride('allowZeroRows', item.config, frame);
    this.sharedProps.setPropOverride('hideWhenZeroRows', item.config, frame);
    this.sharedProps.setPropOverride('canSort', item.config, frame);

    const currentFormConfigPath = this.formPathHelper.formPath.formConfig;

    if (!isTypeFormComponentDefinition(frame?.elementTemplate)) {
      throw new Error(`Invalid elementTemplate for repeatable at '${currentFormConfigPath}'.`);
    }

    const compDefs = this.formOverride.applyOverridesReusable([frame?.elementTemplate], this.reusableFormDefs);
    const compDefLength = compDefs?.length ?? 0;
    if (compDefLength !== 1) {
      throw new Error(
        `Repeatable element template overrides must result in exactly one item, got ${compDefLength} at '${currentFormConfigPath}'.`
      );
    }
    frame.elementTemplate = compDefs[0];

    // The element template name must be falsy.
    // It is also allowed for a ReusableComponent to have a replaceName that is falsy.
    const elementTemplateName = frame.elementTemplate?.name;
    const elementTemplateClass = frame.elementTemplate?.component?.class;
    const elementTemplateReplaceName = frame.elementTemplate?.overrides?.replaceName;
    const nameIsFalsy = !elementTemplateName;
    const nameWillBeTransformedToFalsy = elementTemplateReplaceName === null || elementTemplateReplaceName === '';
    if (!nameIsFalsy && !nameWillBeTransformedToFalsy) {
      this.logger.error(
        `Repeatable element template must have a 'falsy' name: elementTemplateName '${JSON.stringify(elementTemplateName)}' ` +
          `elementTemplateClass ${JSON.stringify(elementTemplateClass)} elementTemplateReplaceName ${JSON.stringify(elementTemplateReplaceName)}`
      );
      throw new Error(
        `Repeatable element template must have a 'falsy' name, got ${JSON.stringify(frame.elementTemplate?.name)} at ${JSON.stringify(currentFormConfigPath)}.`
      );
    }

    // Track the most recent element template.
    // - Ensure newEntryValue is used only in elementTemplate definitions.
    // - Ensure defaultValue is not defined in elementTemplate or any nested components.
    const previousMostRecentRepeatableElementTemplatePath =
      this.mostRecentRepeatableElementTemplatePath === null ? null : [...this.mostRecentRepeatableElementTemplatePath];
    this.mostRecentRepeatableElementTemplatePath = [...currentFormConfigPath, 'config', 'elementTemplate'];

    const formComponent = this.constructFormComponent(frame.elementTemplate);

    await this.formPathHelper.acceptFormPath(
      formComponent,
      this.formPathHelper.lineagePathsForRepeatableFieldComponentDefinition(formComponent)
    );

    // Repeatable elements must use RepeatableElementLayout so item rows render remove controls.
    if (formComponent.layout) {
      formComponent.layout.class = RepeatableElementLayoutName;
    }

    // After the construction is done, apply any transforms
    const itemTransformed = this.applyConstructPhaseTransform(formComponent);

    // Store the instance on the item
    item.config.elementTemplate = itemTransformed;

    this.mostRecentRepeatableElementTemplatePath = previousMostRecentRepeatableElementTemplatePath;
  }

  override async visitRepeatableFieldModelDefinition(item: RepeatableFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RepeatableFieldModelDefinitionFrame>(currentData, RepeatableModelName)) {
      throw new Error(
        `Invalid ${RepeatableModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new RepeatableFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitRepeatableElementFieldLayoutDefinition(
    item: RepeatableElementFieldLayoutDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<RepeatableElementFieldLayoutDefinitionFrame>(currentData, RepeatableElementLayoutName)
    ) {
      throw new Error(
        `Invalid ${RepeatableElementLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new RepeatableElementFieldLayoutConfig();

    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, currentData?.config);
  }

  override async visitRepeatableFormComponentDefinition(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Validation Summary */

  override async visitValidationSummaryFieldComponentDefinition(
    item: ValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<ValidationSummaryFieldComponentDefinitionFrame>(
        currentData,
        ValidationSummaryComponentName
      )
    ) {
      throw new Error(
        `Invalid ${ValidationSummaryComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new ValidationSummaryFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    this.sharedProps.setPropOverride('includeTabLabel', item.config, config);
    this.sharedProps.setPropOverride('showWhenValid', item.config, config);
    this.sharedProps.setPropOverride('deferErrorsOnNewRecord', item.config, config);
  }

  override async visitValidationSummaryFormComponentDefinition(
    item: ValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  override async visitSuggestedValidationSummaryFieldComponentDefinition(
    item: SuggestedValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<SuggestedValidationSummaryFieldComponentDefinitionFrame>(
        currentData,
        SuggestedValidationSummaryComponentName
      )
    ) {
      throw new Error(
        `Invalid ${SuggestedValidationSummaryComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new SuggestedValidationSummaryFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    this.sharedProps.setPropOverride('enabledValidationGroups', item.config, config);
    this.sharedProps.setPropOverride('includeTabLabel', item.config, config);
    this.sharedProps.setPropOverride('showWhenValid', item.config, config);
    this.sharedProps.setPropOverride('header', item.config, config);
  }

  override async visitSuggestedValidationSummaryFormComponentDefinition(
    item: SuggestedValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Save Status */

  override async visitSaveStatusFieldComponentDefinition(
    item: SaveStatusFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<SaveStatusFieldComponentDefinitionFrame>(currentData, SaveStatusComponentName)) {
      throw new Error(
        `Invalid ${SaveStatusComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new SaveStatusFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    this.sharedProps.setPropOverride('successDisplayDurationMs', item.config, config);
    this.sharedProps.setPropOverride('showClientValidationFailure', item.config, config);
    this.sharedProps.setPropOverride('warningMessageCreate', item.config, config);
    this.sharedProps.setPropOverride('warningMessageUpdate', item.config, config);
    this.sharedProps.setPropOverride('unknownMessageCreate', item.config, config);
    this.sharedProps.setPropOverride('unknownMessageUpdate', item.config, config);
  }

  override async visitSaveStatusFormComponentDefinition(item: SaveStatusFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Integration Status */

  override async visitIntegrationStatusFieldComponentDefinition(
    item: IntegrationStatusFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<IntegrationStatusFieldComponentDefinitionFrame>(
        currentData,
        IntegrationStatusComponentName
      )
    ) {
      throw new Error(
        `Invalid ${IntegrationStatusComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new IntegrationStatusFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('integrationNames', item.config, config);
    this.sharedProps.setPropOverride('versionedPdf', item.config, config);
    this.sharedProps.setPropOverride('pollIntervalMs', item.config, config);
    this.sharedProps.setPropOverride('maxPollAttempts', item.config, config);
    this.sharedProps.setPropOverride('heading', item.config, config);
    this.sharedProps.setPropOverride('technicalDetailRoles', item.config, config);
    this.sharedProps.setPropOverride('hideWhenInactive', item.config, config);
  }

  override async visitIntegrationStatusFormComponentDefinition(
    item: IntegrationStatusFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  override async visitWorkspaceFieldComponentDefinition(item: WorkspaceFieldComponentDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<WorkspaceFieldComponentDefinitionFrame>(currentData, WorkspaceSelectorComponentName)
    ) {
      throw new Error(
        `Invalid ${WorkspaceSelectorComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;
    item.config = new WorkspaceFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    this.sharedProps.setPropOverride('open', item.config, config);
    this.sharedProps.setPropOverride('saveFirst', item.config, config);
    this.sharedProps.setPropOverride('displayType', item.config, config);
    this.sharedProps.setPropOverride('shouldSaveForm', item.config, config);
    this.sharedProps.setPropOverride('allowAddTemplate', item.config, config);
    this.sharedProps.setPropOverride('defaultSelection', item.config, config);
  }

  override async visitWorkspaceFormComponentDefinition(item: WorkspaceFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Group */

  override async visitGroupFieldComponentDefinition(item: GroupFieldComponentDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<GroupFieldComponentDefinitionFrame>(currentData, GroupFieldComponentName)) {
      throw new Error(
        `Invalid ${GroupFieldComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const frame = currentData?.config ?? { componentDefinitions: [] };

    // Create the class instance for the config
    item.config = new GroupFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, frame);

    frame.componentDefinitions = this.formOverride.applyOverridesReusable(
      frame?.componentDefinitions ?? [],
      this.reusableFormDefs
    );

    // Visit the components
    for (const [index, componentDefinition] of frame.componentDefinitions.entries()) {
      const formComponent = this.constructFormComponent(componentDefinition);

      // Continue the construction
      await this.formPathHelper.acceptFormPath(
        formComponent,
        this.formPathHelper.lineagePathsForGroupFieldComponentDefinition(formComponent, index)
      );

      // After the construction is done, apply any transforms
      const itemTransformed = this.applyConstructPhaseTransform(formComponent);

      // Store the instance on the item
      item.config?.componentDefinitions.push(itemTransformed);
    }
  }

  override async visitGroupFieldModelDefinition(item: GroupFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<GroupFieldModelDefinitionFrame>(currentData, GroupFieldModelName)) {
      throw new Error(
        `Invalid ${GroupFieldModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new GroupFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitGroupFormComponentDefinition(item: GroupFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Tab  */

  override async visitTabFieldComponentDefinition(item: TabFieldComponentDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TabFieldComponentDefinitionFrame>(currentData, TabComponentName)) {
      throw new Error(
        `Invalid ${TabComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const frame = currentData?.config ?? { tabs: [] };

    // Create the class instance for the config
    item.config = new TabFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, frame);

    const compDefs = this.formOverride.applyOverridesReusable(frame?.tabs ?? [], this.reusableFormDefs);
    const tabs: TabContentFormComponentDefinitionFrame[] = [];
    for (const compDef of compDefs) {
      if (isTypeFormComponentDefinitionName<TabContentFormComponentDefinitionFrame>(compDef, TabContentComponentName)) {
        tabs.push(compDef);
      } else {
        this.logger.warn(
          `Invalid ${TabContentComponentName} entry skipped at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(compDef)}`
        );
      }
    }
    frame.tabs = tabs;

    // Visit the components
    for (const [index, componentDefinition] of (frame?.tabs ?? []).entries()) {
      if (
        isTypeFormComponentDefinitionName<TabContentFormComponentDefinitionFrame>(
          componentDefinition,
          TabContentComponentName
        )
      ) {
        const formComponent = this.constructFormComponent(componentDefinition);

        // Continue the construction
        await this.formPathHelper.acceptFormPath(
          formComponent,
          this.formPathHelper.lineagePathsForTabFieldComponentDefinition(formComponent, index)
        );

        // After the construction is done, apply any transforms
        // TODO: Use type assert for now.
        //  The Map<string,T> type in dictionary.model.ts should map specific string -> specific type.
        //  It currently maps string -> type union, which is too loose, as it doesn't imply that a particular string key maps to one type.
        const itemTransformed = this.applyConstructPhaseTransform(formComponent) as TabContentFormComponentDefinition;

        // Store the instance on the item
        item.config?.tabs.push(itemTransformed);
      }
    }
  }

  override async visitTabFieldLayoutDefinition(item: TabFieldLayoutDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TabFieldLayoutDefinitionFrame>(currentData, TabLayoutName)) {
      throw new Error(
        `Invalid ${TabLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new TabFieldLayoutConfig();

    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, config);

    this.sharedProps.setPropOverride('buttonSectionCssClass', item.config, config);
    this.sharedProps.setPropOverride('tabShellCssClass', item.config, config);
    this.sharedProps.setPropOverride('tabNavWrapperCssClass', item.config, config);
    this.sharedProps.setPropOverride('tabPanelWrapperCssClass', item.config, config);
    this.sharedProps.setPropOverride('tabPaneCssClass', item.config, config);
    this.sharedProps.setPropOverride('tabPaneActiveCssClass', item.config, config);
    this.sharedProps.setPropOverride('buttonSectionAriaOrientation', item.config, config);
  }

  override async visitTabFormComponentDefinition(item: TabFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Accordion */

  override async visitAccordionFieldComponentDefinition(item: AccordionFieldComponentDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<AccordionFieldComponentDefinitionFrame>(currentData, AccordionComponentName)) {
      throw new Error(
        `Invalid ${AccordionComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const frame = currentData?.config ?? { panels: [] };

    item.config = new AccordionFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, frame);
    this.sharedProps.setPropOverride('startingOpenMode', item.config, frame);

    const compDefs = this.formOverride.applyOverridesReusable(frame?.panels ?? [], this.reusableFormDefs);
    const panels: AccordionPanelFormComponentDefinitionFrame[] = [];
    for (const compDef of compDefs) {
      if (
        isTypeFormComponentDefinitionName<AccordionPanelFormComponentDefinitionFrame>(
          compDef,
          AccordionPanelComponentName
        )
      ) {
        panels.push(compDef);
      } else {
        this.logger.warn(
          `Invalid ${AccordionPanelComponentName} entry skipped at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(compDef)}`
        );
      }
    }
    frame.panels = panels;

    for (const [index, componentDefinition] of frame.panels.entries()) {
      if (
        isTypeFormComponentDefinitionName<AccordionPanelFormComponentDefinitionFrame>(
          componentDefinition,
          AccordionPanelComponentName
        )
      ) {
        const formComponent = this.constructFormComponent(componentDefinition);
        await this.formPathHelper.acceptFormPath(
          formComponent,
          this.formPathHelper.lineagePathsForAccordionFieldComponentDefinition(formComponent, index)
        );

        const itemTransformed = this.applyConstructPhaseTransform(
          formComponent
        ) as AccordionPanelFormComponentDefinition;

        item.config?.panels.push(itemTransformed);
      }
    }
  }

  override async visitAccordionFieldLayoutDefinition(item: AccordionFieldLayoutDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<AccordionFieldLayoutDefinitionFrame>(currentData, AccordionLayoutName)) {
      throw new Error(
        `Invalid ${AccordionLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new AccordionFieldLayoutConfig();
    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, config);
  }

  override async visitAccordionFormComponentDefinition(item: AccordionFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  override async visitAccordionPanelFieldComponentDefinition(
    item: AccordionPanelFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<AccordionPanelFieldComponentDefinitionFrame>(currentData, AccordionPanelComponentName)
    ) {
      throw new Error(
        `Invalid ${AccordionPanelComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config ?? { componentDefinitions: [] };

    item.config = new AccordionPanelFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    config.componentDefinitions = this.formOverride.applyOverridesReusable(
      config?.componentDefinitions ?? [],
      this.reusableFormDefs
    );

    for (const [index, componentDefinition] of config.componentDefinitions.entries()) {
      const formComponent = this.constructFormComponent(componentDefinition);
      await this.formPathHelper.acceptFormPath(
        formComponent,
        this.formPathHelper.lineagePathsForAccordionPanelFieldComponentDefinition(formComponent, index)
      );

      const itemTransformed = this.applyConstructPhaseTransform(formComponent);
      item.config?.componentDefinitions.push(itemTransformed);
    }
  }

  override async visitAccordionPanelFieldLayoutDefinition(
    item: AccordionPanelFieldLayoutDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<AccordionPanelFieldLayoutDefinitionFrame>(currentData, AccordionPanelLayoutName)) {
      throw new Error(
        `Invalid ${AccordionPanelLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new AccordionPanelFieldLayoutConfig();
    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, config);
    this.sharedProps.setPropOverride('buttonLabel', item.config, config);
  }

  override async visitAccordionPanelFormComponentDefinition(
    item: AccordionPanelFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Tab Content */

  override async visitTabContentFieldComponentDefinition(
    item: TabContentFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TabContentFieldComponentDefinitionFrame>(currentData, TabContentComponentName)) {
      throw new Error(
        `Invalid ${TabContentComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config ?? { componentDefinitions: [] };

    // Create the class instance for the config
    item.config = new TabContentFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('selected', item.config, config);

    config.componentDefinitions = this.formOverride.applyOverridesReusable(
      config?.componentDefinitions ?? [],
      this.reusableFormDefs
    );

    // Visit the components
    for (const [index, componentDefinition] of (config?.componentDefinitions ?? []).entries()) {
      let formComponent: AllFormComponentDefinitionOutlines;
      try {
        formComponent = this.constructFormComponent(componentDefinition);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : `${error}`;
        throw new Error(
          `Invalid tab-content component definition at '${this.formPathHelper.formPath.formConfig}' index ${index}: ${errorMessage}`
        );
      }

      // Continue the construction
      await this.formPathHelper.acceptFormPath(
        formComponent,
        this.formPathHelper.lineagePathsForTabContentFieldComponentDefinition(formComponent, index)
      );

      // After the construction is done, apply any transforms
      const itemTransformed = this.applyConstructPhaseTransform(formComponent);

      // Store the instance on the item
      item.config?.componentDefinitions.push(itemTransformed);
    }
  }

  override async visitTabContentFieldLayoutDefinition(item: TabContentFieldLayoutDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TabContentFieldLayoutDefinitionFrame>(currentData, TabContentLayoutName)) {
      throw new Error(
        `Invalid ${TabContentLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new TabContentFieldLayoutConfig();

    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, config);

    this.sharedProps.setPropOverride('buttonLabel', item.config, config);
  }

  override async visitTabContentFormComponentDefinition(item: TabContentFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Save Button  */

  override async visitSaveButtonFieldComponentDefinition(
    item: SaveButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<SaveButtonFieldComponentDefinitionFrame>(currentData, SaveButtonComponentName)) {
      throw new Error(
        `Invalid ${SaveButtonComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new SaveButtonFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('operation', item.config, config);
    this.sharedProps.setPropOverride('targetStep', item.config, config);
    this.sharedProps.setPropOverride('forceSave', item.config, config);
    this.sharedProps.setPropOverride('confirmationMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmationTitle', item.config, config);
    this.sharedProps.setPropOverride('cancelButtonMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmButtonMessage', item.config, config);
    this.sharedProps.setPropOverride('labelSaving', item.config, config);
    this.sharedProps.setPropOverride('buttonCssClasses', item.config, config);
    this.sharedProps.setPropOverride('enabledValidationGroups', item.config, config);
    this.sharedProps.setPropOverride('disableWhenInvalid', item.config, config);
    this.sharedProps.setPropOverride('disableWhenPristine', item.config, config);
    this.sharedProps.setPropOverride('closeOnSave', item.config, config);
    this.sharedProps.setPropOverride('keepTabOnCreate', item.config, config);
    this.sharedProps.setPropOverride('redirectLocation', item.config, config);
    this.sharedProps.setPropOverride('redirectDelaySeconds', item.config, config);
  }

  override async visitSaveButtonFormComponentDefinition(item: SaveButtonFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Cancel Button  */

  override async visitCancelButtonFieldComponentDefinition(
    item: CancelButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<CancelButtonFieldComponentDefinitionFrame>(currentData, CancelButtonComponentName)) {
      throw new Error(
        `Invalid ${CancelButtonComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new CancelButtonFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('confirmationMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmationTitle', item.config, config);
    this.sharedProps.setPropOverride('cancelButtonMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmButtonMessage', item.config, config);
    this.sharedProps.setPropOverride('buttonCssClasses', item.config, config);
    this.sharedProps.setPropOverride('redirectLocation', item.config, config);
    this.sharedProps.setPropOverride('redirectDelaySeconds', item.config, config);
  }

  override async visitCancelButtonFormComponentDefinition(
    item: CancelButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Delete Button  */

  override async visitDeleteButtonFieldComponentDefinition(
    item: DeleteButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DeleteButtonFieldComponentDefinitionFrame>(currentData, DeleteButtonComponentName)) {
      throw new Error(
        `Invalid ${DeleteButtonComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new DeleteButtonFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('buttonCssClasses', item.config, config);
    this.sharedProps.setPropOverride('closeOnDelete', item.config, config);
    this.sharedProps.setPropOverride('redirectLocation', item.config, config);
    this.sharedProps.setPropOverride('redirectDelaySeconds', item.config, config);
    this.sharedProps.setPropOverride('confirmationMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmationTitle', item.config, config);
    this.sharedProps.setPropOverride('cancelButtonMessage', item.config, config);
    this.sharedProps.setPropOverride('confirmButtonMessage', item.config, config);
  }

  override async visitDeleteButtonFormComponentDefinition(
    item: DeleteButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Tab Nav Button  */

  override async visitTabNavButtonFieldComponentDefinition(
    item: TabNavButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TabNavButtonFieldComponentDefinitionFrame>(currentData, TabNavButtonComponentName)) {
      throw new Error(
        `Invalid ${TabNavButtonComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new TabNavButtonFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('prevLabel', item.config, config);
    this.sharedProps.setPropOverride('nextLabel', item.config, config);
    this.sharedProps.setPropOverride('targetTabContainerId', item.config, config);
    this.sharedProps.setPropOverride('endDisplayMode', item.config, config);
  }

  override async visitTabNavButtonFormComponentDefinition(
    item: TabNavButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Text Area */

  override async visitTextAreaFieldComponentDefinition(item: TextAreaFieldComponentDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TextAreaFieldComponentDefinitionFrame>(currentData, TextAreaComponentName)) {
      throw new Error(
        `Invalid ${TextAreaComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new TextAreaFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('rows', item.config, config);
    this.sharedProps.setPropOverride('cols', item.config, config);
    this.sharedProps.setPropOverride('placeholder', item.config, config);
  }

  override async visitTextAreaFieldModelDefinition(item: TextAreaFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TextAreaFieldModelDefinitionFrame>(currentData, TextAreaModelName)) {
      throw new Error(
        `Invalid ${TextAreaModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new TextAreaFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitTextAreaFormComponentDefinition(item: TextAreaFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Rich Text Editor */

  override async visitRichTextEditorFieldComponentDefinition(
    item: RichTextEditorFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<RichTextEditorFieldComponentDefinitionFrame>(currentData, RichTextEditorComponentName)
    ) {
      throw new Error(
        `Invalid ${RichTextEditorComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new RichTextEditorFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('outputFormat', item.config, config);
    this.sharedProps.setPropOverride('showSourceToggle', item.config, config);
    this.sharedProps.setPropOverride('toolbar', item.config, config);
    this.sharedProps.setPropOverride('minHeight', item.config, config);
    this.sharedProps.setPropOverride('placeholder', item.config, config);
  }

  override async visitRichTextEditorFieldModelDefinition(
    item: RichTextEditorFieldModelDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RichTextEditorFieldModelDefinitionFrame>(currentData, RichTextEditorModelName)) {
      throw new Error(
        `Invalid ${RichTextEditorModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new RichTextEditorFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitRichTextEditorFormComponentDefinition(
    item: RichTextEditorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
    await this.ensureRichTextViewOverride(item);
  }

  /* Map */

  override async visitMapFieldComponentDefinition(item: MapFieldComponentDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<MapFieldComponentDefinitionFrame>(currentData, MapComponentName)) {
      throw new Error(
        `Invalid ${MapComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new MapFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('center', item.config, config);
    this.sharedProps.setPropOverride('zoom', item.config, config);
    this.sharedProps.setPropOverride('mapHeight', item.config, config);
    this.sharedProps.setPropOverride('tileLayers', item.config, config);
    this.sharedProps.setPropOverride('enabledModes', item.config, config);
    this.sharedProps.setPropOverride('enableImport', item.config, config);
    this.sharedProps.setPropOverride('coordinatesHelp', item.config, config);
    this.sharedProps.setPropOverride('coordinatePrecision', item.config, config);

    item.config.enabledModes = this.sanitizeMapEnabledModes(item.config.enabledModes, 'construct');
  }

  override async visitMapFieldModelDefinition(item: MapFieldModelDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<MapFieldModelDefinitionFrame>(currentData, MapModelName)) {
      throw new Error(
        `Invalid ${MapModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new MapFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitMapFormComponentDefinition(item: MapFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* File Upload */

  override async visitFileUploadFieldComponentDefinition(
    item: FileUploadFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<FileUploadFieldComponentDefinitionFrame>(currentData, FileUploadComponentName)) {
      throw new Error(
        `Invalid ${FileUploadComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new FileUploadFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('restrictions', item.config, config);
    this.sharedProps.setPropOverride('enabledSources', item.config, config);
    this.sharedProps.setPropOverride('companionUrl', item.config, config);
    this.sharedProps.setPropOverride('allowUploadWithoutSave', item.config, config);
    this.sharedProps.setPropOverride('uppyDashboardNote', item.config, config);
    this.sharedProps.setPropOverride('tusHeaders', item.config, config);
  }

  override async visitFileUploadFieldModelDefinition(item: FileUploadFieldModelDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<FileUploadFieldModelDefinitionFrame>(currentData, FileUploadModelName)) {
      throw new Error(
        `Invalid ${FileUploadModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new FileUploadFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitFileUploadFormComponentDefinition(item: FileUploadFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* PDF List */

  override async visitPDFListFieldComponentDefinition(item: PDFListFieldComponentDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<PDFListFieldComponentDefinitionFrame>(currentData, PDFListComponentName)) {
      throw new Error(
        `Invalid ${PDFListComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new PDFListFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('startsWith', item.config, config);
    this.sharedProps.setPropOverride('recentPdfLimit', item.config, config);
    this.sharedProps.setPropOverride('showVersionCounter', item.config, config);
    this.sharedProps.setPropOverride('showVersionColumn', item.config, config);
    this.sharedProps.setPropOverride('versionColumnValueField', item.config, config);
    this.sharedProps.setPropOverride('versionColumnLabelKey', item.config, config);
    this.sharedProps.setPropOverride('useVersionLabelForFileName', item.config, config);
    this.sharedProps.setPropOverride('downloadBtnLabel', item.config, config);
    this.sharedProps.setPropOverride('downloadPreviousBtnLabel', item.config, config);
    this.sharedProps.setPropOverride('downloadPrefix', item.config, config);
    this.sharedProps.setPropOverride('fileNameTemplate', item.config, config);
  }

  override async visitPDFListFieldModelDefinition(item: PDFListFieldModelDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<PDFListFieldModelDefinitionFrame>(currentData, PDFListModelName)) {
      throw new Error(
        `Invalid ${PDFListModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new PDFListFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitPDFListFormComponentDefinition(item: PDFListFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Record Metadata Retriever */

  override async visitRecordMetadataRetrieverFieldComponentDefinition(
    item: RecordMetadataRetrieverFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<RecordMetadataRetrieverFieldComponentDefinitionFrame>(
        currentData,
        RecordMetadataRetrieverComponentName
      )
    ) {
      throw new Error(
        `Invalid ${RecordMetadataRetrieverComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new RecordMetadataRetrieverFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, currentData?.config);
  }

  override async visitRecordMetadataRetrieverFormComponentDefinition(
    item: RecordMetadataRetrieverFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Data Location */

  override async visitDataLocationFieldComponentDefinition(
    item: DataLocationFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DataLocationFieldComponentDefinitionFrame>(currentData, DataLocationComponentName)) {
      throw new Error(
        `Invalid ${DataLocationComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new DataLocationFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('restrictions', item.config, config);
    this.sharedProps.setPropOverride('enabledSources', item.config, config);
    this.sharedProps.setPropOverride('companionUrl', item.config, config);
    this.sharedProps.setPropOverride('allowUploadWithoutSave', item.config, config);
    this.sharedProps.setPropOverride('uppyDashboardNote', item.config, config);
    this.sharedProps.setPropOverride('tusHeaders', item.config, config);
    this.sharedProps.setPropOverride('notesEnabled', item.config, config);
    this.sharedProps.setPropOverride('iscEnabled', item.config, config);
    this.sharedProps.setPropOverride('iscHeader', item.config, config);
    this.sharedProps.setPropOverride('defaultSelect', item.config, config);
    this.sharedProps.setPropOverride('securityClassificationOptions', item.config, config);
    this.sharedProps.setPropOverride('locationAddText', item.config, config);
    this.sharedProps.setPropOverride('typeHeader', item.config, config);
    this.sharedProps.setPropOverride('locationHeader', item.config, config);
    this.sharedProps.setPropOverride('notesHeader', item.config, config);
    this.sharedProps.setPropOverride('columns', item.config, config);
    this.sharedProps.setPropOverride('editNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('editNotesTitle', item.config, config);
    this.sharedProps.setPropOverride('cancelEditNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('applyEditNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('editNotesCssClasses', item.config, config);
    this.sharedProps.setPropOverride('dataTypes', item.config, config);
    this.sharedProps.setPropOverride('dataTypePlaceholder', item.config, config);
    this.sharedProps.setPropOverride('dataTypeLookup', item.config, config);
    this.sharedProps.setPropOverride('hideNotesForLocationTypes', item.config, config);
  }

  override async visitDataLocationFieldModelDefinition(item: DataLocationFieldModelDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DataLocationFieldModelDefinitionFrame>(currentData, DataLocationModelName)) {
      throw new Error(
        `Invalid ${DataLocationModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new DataLocationFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitDataLocationFormComponentDefinition(
    item: DataLocationFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  // Construct the refresh trigger as a pure component definition. The click
  // token is synthetic, so no model instance should be created here.
  override async visitPublishDataLocationRefreshFieldComponentDefinition(
    item: PublishDataLocationRefreshFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<PublishDataLocationRefreshFieldComponentDefinitionFrame>(
        currentData,
        PublishDataLocationRefreshComponentName
      )
    ) {
      throw new Error(
        `Invalid ${PublishDataLocationRefreshComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new PublishDataLocationRefreshFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, currentData?.config);
  }

  override async visitPublishDataLocationRefreshFormComponentDefinition(
    item: PublishDataLocationRefreshFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  override async visitPublishDataLocationSelectorFieldComponentDefinition(
    item: PublishDataLocationSelectorFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<PublishDataLocationSelectorFieldComponentDefinitionFrame>(
        currentData,
        PublishDataLocationSelectorComponentName
      )
    ) {
      throw new Error(
        `Invalid ${PublishDataLocationSelectorComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new PublishDataLocationSelectorFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);
    this.sharedProps.setPropOverride('columns', item.config, config);
    this.sharedProps.setPropOverride('editNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('editNotesTitle', item.config, config);
    this.sharedProps.setPropOverride('cancelEditNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('applyEditNotesButtonText', item.config, config);
    this.sharedProps.setPropOverride('editNotesCssClasses', item.config, config);
    this.sharedProps.setPropOverride('typeHeader', item.config, config);
    this.sharedProps.setPropOverride('locationHeader', item.config, config);
    this.sharedProps.setPropOverride('notesHeader', item.config, config);
    this.sharedProps.setPropOverride('iscHeader', item.config, config);
    this.sharedProps.setPropOverride('iscEnabled', item.config, config);
    this.sharedProps.setPropOverride('notesEnabled', item.config, config);
    this.sharedProps.setPropOverride('metadataOnlyTitle', item.config, config);
    this.sharedProps.setPropOverride('metadataOnlyBody', item.config, config);
    this.sharedProps.setPropOverride('noLocationsAvailableTitle', item.config, config);
    this.sharedProps.setPropOverride('noLocationsAvailableBody', item.config, config);
    this.sharedProps.setPropOverride('selectionSummaryTemplate', item.config, config);
    this.sharedProps.setPropOverride('publicCheck', item.config, config);
    this.sharedProps.setPropOverride('selectionCriteria', item.config, config);
    this.sharedProps.setPropOverride('dataTypes', item.config, config);
    this.sharedProps.setPropOverride('dataTypeLookup', item.config, config);

    const headerActionsRaw = this.formOverride.applyOverridesReusable(
      (config as { headerActions?: AvailableFormComponentDefinitionFrames[] } | undefined)?.headerActions ?? [],
      this.reusableFormDefs
    );
    item.config.headerActions = [];
    for (const [index, componentDefinition] of headerActionsRaw.entries()) {
      const formComponent = this.constructFormComponent(componentDefinition);
      await this.formPathHelper.acceptFormPath(formComponent, {
        formConfig: ['config', 'headerActions', index.toString()],
      });
      item.config.headerActions.push(this.applyConstructPhaseTransform(formComponent));
    }
  }

  override async visitPublishDataLocationSelectorFieldModelDefinition(
    item: PublishDataLocationSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<PublishDataLocationSelectorFieldModelDefinitionFrame>(
        currentData,
        PublishDataLocationSelectorModelName
      )
    ) {
      throw new Error(
        `Invalid ${PublishDataLocationSelectorModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new PublishDataLocationSelectorFieldModelConfig();
    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);
    this.setModelValue(item, currentData?.config);
  }

  override async visitPublishDataLocationSelectorFormComponentDefinition(
    item: PublishDataLocationSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Default Layout  */

  override async visitDefaultFieldLayoutDefinition(item: DefaultFieldLayoutDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DefaultFieldLayoutDefinitionFrame>(currentData, DefaultLayoutName)) {
      throw new Error(
        `Invalid ${DefaultLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new DefaultFieldLayoutConfig();

    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, currentData?.config);
  }

  override async visitInlineFieldLayoutDefinition(item: InlineFieldLayoutDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<InlineFieldLayoutDefinitionFrame>(currentData, InlineLayoutName)) {
      throw new Error(
        `Invalid ${InlineLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new InlineFieldLayoutConfig();
    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, currentData?.config);
  }

  override async visitActionRowFieldLayoutDefinition(item: ActionRowFieldLayoutDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<ActionRowFieldLayoutDefinitionFrame>(currentData, ActionRowLayoutName)) {
      throw new Error(
        `Invalid ${ActionRowLayoutName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;
    item.config = new ActionRowFieldLayoutConfig();
    this.sharedProps.sharedPopulateFieldLayoutConfig(item.config, config);
    this.sharedProps.setPropOverride('containerCssClass', item.config, config);
    this.sharedProps.setPropOverride('alignment', item.config, config);
    this.sharedProps.setPropOverride('wrap', item.config, config);
    this.sharedProps.setPropOverride('slotCssClass', item.config, config);
    this.sharedProps.setPropOverride('compact', item.config, config);
  }

  /* Checkbox Input */

  override async visitCheckboxInputFieldComponentDefinition(
    item: CheckboxInputFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<CheckboxInputFieldComponentDefinitionFrame>(currentData, CheckboxInputComponentName)
    ) {
      throw new Error(
        `Invalid ${CheckboxInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new CheckboxInputFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('placeholder', item.config, config);
    this.sharedProps.setPropOverride('options', item.config, config);
    this.sharedProps.setPropOverride('multipleValues', item.config, config);
    this.sharedProps.setPropOverride('booleanMode', item.config, config);
    this.sharedProps.setPropOverride('vocabRef', item.config, config);
    this.sharedProps.setPropOverride('inlineVocab', item.config, config);
    this.sharedProps.setPropOverride('enabledOptionValues', item.config, config);
    this.sharedProps.setPropOverride('historicalVocabMode', item.config, config);
  }

  override async visitCheckboxInputFieldModelDefinition(item: CheckboxInputFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<CheckboxInputFieldModelDefinitionFrame>(currentData, CheckboxInputModelName)) {
      throw new Error(
        `Invalid ${CheckboxInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new CheckboxInputFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitCheckboxInputFormComponentDefinition(
    item: CheckboxInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  override async visitCheckboxWithDetailsFieldComponentDefinition(
    item: CheckboxWithDetailsFieldComponentDefinitionOutline
  ): Promise<void> {
    const frame = this.getData() as CheckboxWithDetailsFieldComponentDefinitionFrame;
    const config = frame.config ?? {};
    const constructed = (item.config = new CheckboxWithDetailsFieldComponentConfig());
    this.sharedProps.sharedPopulateFieldComponentConfig(constructed, config);
    for (const key of ['options', 'vocabRef', 'inlineVocab', 'historicalVocabMode', 'enabledOptionValues'] as const) {
      this.sharedProps.setPropOverride(key, constructed, config);
    }
    if (config.options !== undefined && config.vocabRef) {
      throw new Error('CheckboxWithDetails requires either options or a vocabulary.');
    }
    if (config.vocabRef !== undefined && (typeof config.vocabRef !== 'string' || !config.vocabRef.trim())) {
      throw new Error('CheckboxWithDetails requires a valid vocabulary reference.');
    }
    const unmatched = checkCheckboxWithDetailsConfig(config);
    if (!config.vocabRef && unmatched.length) {
      this.logger.warn(
        `CheckboxWithDetails '${this.formPathHelper.formPath.dataModel.join('.')}': no static options for detail mappings ${JSON.stringify(unmatched)}.`
      );
    }

    const constructFields = async (fields: CheckboxDetailFieldFrame[], path: LineagePath) => {
      const result: CheckboxDetailFieldOutline[] = [];
      for (const [index, frame] of fields.entries()) {
        frame.layout ??= { class: DefaultLayoutName };
        const child = this.constructFormComponent(frame) as CheckboxDetailFieldOutline;
        await this.formPathHelper.acceptFormPath(child, { formConfig: ['config', ...path, index] });
        result.push(child);
      }
      return result;
    };

    this.constructingCheckboxDetail = true;
    try {
      constructed.detailFields = await constructFields(config.detailFields ?? [], ['detailFields']);
      const mappings: Array<[string, CheckboxDetailFieldOutline[]]> = [];
      for (const [value, fields] of Object.entries(config.detailFieldsByValue ?? {})) {
        mappings.push([value, await constructFields(fields, ['detailFieldsByValue', value])]);
      }
      constructed.detailFieldsByValue = Object.fromEntries(mappings);
    } finally {
      this.constructingCheckboxDetail = false;
    }
  }

  override async visitCheckboxWithDetailsFieldModelDefinition(
    item: CheckboxWithDetailsFieldModelDefinitionOutline
  ): Promise<void> {
    const frame = this.getData() as CheckboxWithDetailsFieldModelDefinitionFrame;
    item.config = new CheckboxWithDetailsFieldModelConfig();
    this.sharedProps.sharedPopulateFieldModelConfig(item.config, frame.config);
    this.setModelValue(item, frame.config);
  }

  override async visitCheckboxWithDetailsFormComponentDefinition(
    item: CheckboxWithDetailsFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Checkbox Tree */

  override async visitCheckboxTreeFieldComponentDefinition(
    item: CheckboxTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<CheckboxTreeFieldComponentDefinitionFrame>(currentData, CheckboxTreeComponentName)) {
      throw new Error(
        `Invalid ${CheckboxTreeComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new CheckboxTreeFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('vocabRef', item.config, config);
    this.sharedProps.setPropOverride('inlineVocab', item.config, config);
    this.sharedProps.setPropOverride('historicalVocabMode', item.config, config);
    this.sharedProps.setPropOverride('treeData', item.config, config);
    this.sharedProps.setPropOverride('leafOnly', item.config, config);
    this.sharedProps.setPropOverride('maxDepth', item.config, config);
    this.sharedProps.setPropOverride('labelTemplate', item.config, config);
  }

  override async visitCheckboxTreeFieldModelDefinition(item: CheckboxTreeFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<CheckboxTreeFieldModelDefinitionFrame>(currentData, CheckboxTreeModelName)) {
      throw new Error(
        `Invalid ${CheckboxTreeModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new CheckboxTreeFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitCheckboxTreeFormComponentDefinition(
    item: CheckboxTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Record Selector */

  override async visitRecordSelectorFieldComponentDefinition(
    item: RecordSelectorFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<RecordSelectorFieldComponentDefinitionFrame>(currentData, RecordSelectorComponentName)
    ) {
      throw new Error(
        `Invalid ${RecordSelectorComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    item.config = new RecordSelectorFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('columnTitle', item.config, config);
    this.sharedProps.setPropOverride('relationshipId', item.config, config);
    this.sharedProps.setPropOverride('recordType', item.config, config);
    this.sharedProps.setPropOverride('workflowState', item.config, config);
    this.sharedProps.setPropOverride('filterMode', item.config, config);
    this.sharedProps.setPropOverride('filterFields', item.config, config);
  }

  override async visitRecordSelectorFieldModelDefinition(
    item: RecordSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RecordSelectorFieldModelDefinitionFrame>(currentData, RecordSelectorModelName)) {
      throw new Error(
        `Invalid ${RecordSelectorModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new RecordSelectorFieldModelConfig();
    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);
    this.setModelValue(item, currentData?.config);
  }

  override async visitRecordSelectorFormComponentDefinition(
    item: RecordSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Dropdown Input */

  override async visitDropdownInputFieldComponentDefinition(
    item: DropdownInputFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<DropdownInputFieldComponentDefinitionFrame>(currentData, DropdownInputComponentName)
    ) {
      throw new Error(
        `Invalid ${DropdownInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new DropdownInputFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('placeholder', item.config, config);
    this.sharedProps.setPropOverride('options', item.config, config);
    this.sharedProps.setPropOverride('vocabRef', item.config, config);
    this.sharedProps.setPropOverride('inlineVocab', item.config, config);
    this.sharedProps.setPropOverride('enabledOptionValues', item.config, config);
    this.sharedProps.setPropOverride('historicalVocabMode', item.config, config);
  }

  override async visitDropdownInputFieldModelDefinition(item: DropdownInputFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DropdownInputFieldModelDefinitionFrame>(currentData, DropdownInputModelName)) {
      throw new Error(
        `Invalid ${DropdownInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new DropdownInputFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitDropdownInputFormComponentDefinition(
    item: DropdownInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
    const model = item.model?.config;
    if (
      this.recordValues === null &&
      model &&
      item.component?.config?.options?.some(option => option.value === model.value && option.disabled === true)
    ) {
      // A configured default is a new answer. A stored answer is retained for review.
      model.value = '';
    }
  }

  /* Typeahead Input */

  override async visitTypeaheadInputFieldComponentDefinition(
    item: TypeaheadInputFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (
      !isTypeFieldDefinitionName<TypeaheadInputFieldComponentDefinitionFrame>(currentData, TypeaheadInputComponentName)
    ) {
      throw new Error(
        `Invalid ${TypeaheadInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    const itemConfig: TypeaheadInputPermissiveFieldComponentConfigOutline = new TypeaheadInputFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(itemConfig, config);

    this.sharedProps.setPropOverride('sourceType', itemConfig, config);
    this.sharedProps.setPropOverride('staticOptions', itemConfig, config);
    this.sharedProps.setPropOverride('vocabRef', itemConfig, config);
    this.sharedProps.setPropOverride('queryId', itemConfig, config);
    this.sharedProps.setPropOverride('serviceId', itemConfig, config);
    this.sharedProps.setPropOverride('provider', itemConfig, config);
    this.sharedProps.setPropOverride('resultArrayProperty', itemConfig, config);
    this.sharedProps.setPropOverride('labelField', itemConfig, config);
    this.sharedProps.setPropOverride('labelTemplate', itemConfig, config);
    this.sharedProps.setPropOverride('valueField', itemConfig, config);
    this.sharedProps.setPropOverride('minChars', itemConfig, config);
    this.sharedProps.setPropOverride('debounceMs', itemConfig, config);
    this.sharedProps.setPropOverride('maxResults', itemConfig, config);
    this.sharedProps.setPropOverride('requireSelection', itemConfig, config);
    this.sharedProps.setPropOverride('valueMode', itemConfig, config);
    // Required for configured optionObject storage such as dc_title/grant_number.
    this.sharedProps.setPropOverride('optionObjectFields', itemConfig, config);
    this.sharedProps.setPropOverride('freeTextValueMode', itemConfig, config);
    this.sharedProps.setPropOverride('optionObjectPropertyTypes', itemConfig, config);
    this.sharedProps.setPropOverride('cacheResults', itemConfig, config);
    this.sharedProps.setPropOverride('multiSelect', itemConfig, config);
    this.sharedProps.setPropOverride('placeholder', itemConfig, config);
    this.sharedProps.setPropOverride('noResultsMessageKey', itemConfig, config);
    this.sharedProps.setPropOverride('readOnlyAfterSelect', itemConfig, config);
    this.sharedProps.setPropOverride('historicalVocabMode', itemConfig, config);

    const sourceType = String(itemConfig.sourceType ?? 'static');
    if (sourceType === 'namedQuery' || sourceType === 'service') {
      if (!itemConfig.labelField) {
        itemConfig.labelField = 'label';
      }
      if (!itemConfig.valueField) {
        itemConfig.valueField = 'value';
      }
      if (config?.cacheResults === undefined) {
        itemConfig.cacheResults = false;
      }
    } else if (config?.cacheResults === undefined) {
      itemConfig.cacheResults = true;
    }

    const minChars = Number(itemConfig.minChars);
    const debounceMs = Number(itemConfig.debounceMs);
    const maxResults = Number(itemConfig.maxResults);
    if (!Number.isInteger(minChars) || minChars < 0) {
      itemConfig.minChars = 2;
    }
    if (!Number.isInteger(debounceMs) || debounceMs < 0) {
      itemConfig.debounceMs = 250;
    }
    if (!Number.isInteger(maxResults) || maxResults <= 0) {
      itemConfig.maxResults = 25;
    }

    itemConfig.requireSelection = Boolean(itemConfig.requireSelection);
    itemConfig.multiSelect = Boolean(itemConfig.multiSelect);
    item.config = itemConfig;
  }

  override async visitTypeaheadInputFieldModelDefinition(
    item: TypeaheadInputFieldModelDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<TypeaheadInputFieldModelDefinitionFrame>(currentData, TypeaheadInputModelName)) {
      throw new Error(
        `Invalid ${TypeaheadInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new TypeaheadInputFieldModelConfig();
    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitTypeaheadInputFormComponentDefinition(
    item: TypeaheadInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Radio Input */

  override async visitRadioInputFieldComponentDefinition(
    item: RadioInputFieldComponentDefinitionOutline
  ): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RadioInputFieldComponentDefinitionFrame>(currentData, RadioInputComponentName)) {
      throw new Error(
        `Invalid ${RadioInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new RadioInputFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('options', item.config, config);
    this.sharedProps.setPropOverride('vocabRef', item.config, config);
    this.sharedProps.setPropOverride('inlineVocab', item.config, config);
    this.sharedProps.setPropOverride('enabledOptionValues', item.config, config);
    this.sharedProps.setPropOverride('historicalVocabMode', item.config, config);
  }

  override async visitRadioInputFieldModelDefinition(item: RadioInputFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<RadioInputFieldModelDefinitionFrame>(currentData, RadioInputModelName)) {
      throw new Error(
        `Invalid ${RadioInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new RadioInputFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
  }

  override async visitRadioInputFormComponentDefinition(item: RadioInputFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Date Input */

  override async visitDateInputFieldComponentDefinition(item: DateInputFieldComponentDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DateInputFieldComponentDefinitionFrame>(currentData, DateInputComponentName)) {
      throw new Error(
        `Invalid ${DateInputComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    const config = currentData?.config;

    // Create the class instance for the config
    item.config = new DateInputFieldComponentConfig();

    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, config);

    this.sharedProps.setPropOverride('placeholder', item.config, config);
    this.sharedProps.setPropOverride('dateFormat', item.config, config);
    this.sharedProps.setPropOverride('showWeekNumbers', item.config, config);
    this.sharedProps.setPropOverride('containerClass', item.config, config);
    this.sharedProps.setPropOverride('enableTimePicker', item.config, config);
    this.sharedProps.setPropOverride('bsFullConfig', item.config, config);
  }

  override async visitDateInputFieldModelDefinition(item: DateInputFieldModelDefinitionOutline): Promise<void> {
    // Get the current raw data for constructing the class instance.
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<DateInputFieldModelDefinitionFrame>(currentData, DateInputModelName)) {
      throw new Error(
        `Invalid ${DateInputModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    // Create the class instance for the config
    item.config = new DateInputFieldModelConfig();

    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);
    this.sharedProps.setPropOverride('dateOnly', item.config, currentData?.config);

    this.setModelValue(item, currentData?.config);
    if (item.config.dateOnly) {
      item.config.value = normalizeCalendarDate(item.config.value, this.calendarTimeZone) ?? item.config.value;
    }
  }

  override async visitDateInputFormComponentDefinition(item: DateInputFormComponentDefinitionOutline): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Question Tree */

  override async visitQuestionTreeFieldComponentDefinition(
    item: QuestionTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<QuestionTreeFieldComponentDefinitionFrame>(currentData, QuestionTreeComponentName)) {
      throw new Error(
        `Invalid ${QuestionTreeComponentName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }
    // Keep generated children reachable through form paths on the visitor-owned clone.
    const configFrame = (currentData.config ??= { availableOutcomes: [], questions: [], componentDefinitions: [] });

    item.config = new QuestionTreeFieldComponentConfig();
    this.sharedProps.sharedPopulateFieldComponentConfig(item.config, configFrame);
    this.sharedProps.setPropOverride('availableOutcomes', item.config, configFrame);
    this.sharedProps.setPropOverride('availableMeta', item.config, configFrame);
    this.sharedProps.setPropOverride('questions', item.config, configFrame);

    // Transform the question tree questions DSL into reusable components.
    configFrame.componentDefinitions = this.formOverride.applyQuestionTreeDsl(
      this.formPathHelper.modelName,
      this.formPathHelper.formPath,
      item,
      // Provide the model value so the component visible state can be set correctly.
      this.currentModelValue()
    );

    // Apply the reusable component overrides.
    configFrame.componentDefinitions = this.formOverride.applyQuestionTreeFrames(
      this.formOverride.applyOverridesReusable(configFrame?.componentDefinitions ?? [], this.reusableFormDefs)
    );

    for (const [index, componentDefinition] of configFrame.componentDefinitions.entries()) {
      const formComponent = this.constructFormComponent(componentDefinition);
      await this.formPathHelper.acceptFormPath(
        formComponent,
        this.formPathHelper.lineagePathsForQuestionTreeFieldComponentDefinition(formComponent, index)
      );

      // Preserve the generated question controls until the parent QuestionTree view transform runs.
      const itemTransformed =
        this.formMode === 'view'
          ? formComponent
          : this.formOverride.applyOverrideTransform(formComponent, this.formMode);

      // Store the instance on the item
      item.config?.componentDefinitions.push(itemTransformed);
    }
  }

  override async visitQuestionTreeFieldModelDefinition(item: QuestionTreeFieldModelDefinitionOutline): Promise<void> {
    const currentData = this.getData();
    if (!isTypeFieldDefinitionName<QuestionTreeFieldModelDefinitionFrame>(currentData, QuestionTreeModelName)) {
      throw new Error(
        `Invalid ${QuestionTreeModelName} at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    item.config = new QuestionTreeFieldModelConfig();
    this.sharedProps.sharedPopulateFieldModelConfig(item.config, currentData?.config);
    this.setModelValue(item, currentData?.config);
  }

  override async visitQuestionTreeFormComponentDefinition(
    item: QuestionTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.populateFormComponent(item);
  }

  /* Shared */

  protected constructFormComponent(item: FormComponentDefinitionFrame): AllFormComponentDefinitionOutlines {
    try {
      return this.sharedProps.sharedConstructFormComponent(item);
    } catch (error) {
      const pointer = (item as FormComponentDefinitionFrame & { previewDefinition?: PreviewFormDefinition })
        ?.previewDefinition?.pointer;
      if (pointer) throw new FormConstructionError(pointer, error);
      throw error;
    }
  }

  protected async populateFormComponent(item: FormComponentDefinitionOutline) {
    const currentData = this.getData();
    if (!isTypeFormComponentDefinition(currentData)) {
      throw new Error(
        `Invalid FormComponentDefinition at '${this.formPathHelper.formPath.formConfig}': ${JSON.stringify(currentData)}`
      );
    }

    if (this.preview) {
      // Expanded reusable definitions and generated questions point to their
      // nearest authored definition unless the draft configures them directly.
      const path = this.formPathHelper.formPath.formConfig;
      let source = currentData as { previewDefinition?: PreviewFormDefinition };
      for (let depth = path.length - 1; !source?.previewDefinition && depth > 0; depth--) {
        source = lodash.get(this.data, path.slice(0, depth));
      }
      if (source?.previewDefinition?.pointer) {
        const componentClass = item.component.class;
        const sourceTemplate = (currentData.component.config as { template?: unknown } | undefined)?.template;
        const mode = this.formMode;
        const overrideTemplate = mode && currentData.overrides?.formModeClasses?.[mode]?.template;
        const templatePath =
          typeof overrideTemplate === 'string' && overrideTemplate.trim()
            ? '/overrides/formModeClasses/' + mode + '/template'
            : typeof sourceTemplate === 'string' && sourceTemplate.trim()
              ? '/component/config/template'
              : undefined;
        item.previewDefinition = {
          ...(templatePath && {
            authoredTemplate: true,
            ...(source === currentData && { templatePointer: source.previewDefinition.pointer + templatePath }),
          }),
          pointer: source.previewDefinition.pointer,
          componentClass,
          sampleLookup:
            componentClass === 'TypeaheadInputComponent' &&
            ((currentData.component.config as { sourceType?: string } | undefined)?.sourceType ?? 'static') !==
              'static',
        };
      }
    }

    // NOTE: Leaving expressions form-level processing placeholder, currently unused and unimplemented.
    // Set the expressions
    item.expressions = [];
    const expressionNames = new Set<string>();
    const expressions = currentData.expressions ?? [];
    for (const [index, exprData] of expressions.entries()) {
      if (expressionNames.has(exprData.name)) {
        throw new Error(`Duplicate name in expression: ${exprData.name}`);
      }
      expressionNames.add(exprData.name);

      const exprItem = new FormExpressionsConfig();
      exprItem.name = exprData.name;
      exprItem.description = exprData.description;
      exprItem.config = exprData.config;
      if (!exprItem.config) {
        throw new Error(`Missing config for expression: ${exprData.name}`);
      }
      if (readGeneratedRulePair(expressions, index)) Object.assign(exprItem, { [generatedRulePairStart]: true });
      item.expressions.push(exprItem);
    }

    const itemName = item?.name ?? '';
    const itemDefaultValue = currentData?.model?.config?.defaultValue;

    // Merge the default value if form default values are being used and item has a default value.
    // Repeatable elementTemplate and descendants cannot declare a defaultValue.
    const isElementTemplate = this.isMostRecentRepeatableElementTemplate();
    const isElementTemplateDescendant = this.isRepeatableElementTemplateDescendant();
    if (!this.constructingCheckboxDetail && !isElementTemplate && !isElementTemplateDescendant) {
      await this.mergeDefaultValues(itemName, itemDefaultValue);
    }

    // Continue visiting
    await this.formPathHelper.acceptFormComponentDefinition(item);
  }

  protected applyConstructPhaseTransform(
    formComponent: AllFormComponentDefinitionOutlines
  ): AllFormComponentDefinitionOutlines {
    if (this.formMode === 'view') {
      const className = formComponent?.component?.class;
      const componentConfig = formComponent?.component?.config as { inlineVocab?: boolean } | undefined;
      const shouldDeferToClientViewTransform =
        className === QuestionTreeComponentName ||
        className === CheckboxWithDetailsComponentName ||
        className === RepeatableComponentName ||
        (className === GroupFieldComponentName && formComponent?.layout?.class !== ActionRowLayoutName) ||
        this.mostRecentRepeatableElementTemplatePath !== null ||
        (componentConfig?.inlineVocab === true &&
          (className === DropdownInputComponentName ||
            className === CheckboxInputComponentName ||
            className === RadioInputComponentName));
      if (shouldDeferToClientViewTransform) {
        if (formComponent.overrides?.replaceName !== undefined) {
          (formComponent as { name: string | null }).name = formComponent.overrides.replaceName;
          delete formComponent.overrides.replaceName;
        }
        return formComponent;
      }
    }

    return this.formOverride.applyOverrideTransform(formComponent, this.formMode, {
      phase: 'construct',
      reusableFormDefs: this.reusableFormDefs,
      removeOverrides: this.removeOverrides,
    }) as AllFormComponentDefinitionOutlines;
  }

  protected async ensureRichTextViewOverride(item: RichTextEditorFormComponentDefinitionOutline): Promise<void> {
    const allowModes = item?.constraints?.allowModes;
    const hasExplicitViewMode = Array.isArray(allowModes) && allowModes.includes('view');
    const existingViewComponent = item?.overrides?.formModeClasses?.view?.component;

    if (!hasExplicitViewMode || existingViewComponent !== undefined) {
      return;
    }

    item.overrides = {
      ...(item.overrides ?? {}),
      formModeClasses: {
        ...(item.overrides?.formModeClasses ?? {}),
        view: {
          ...(item.overrides?.formModeClasses?.view ?? {}),
          component: ContentComponentName,
        },
      },
    };
  }

  /**
   * Set the model value from the record values.
   * @param item The field model component instance.
   * @param config The field model form config.
   * @protected
   */
  protected setModelValue(item: FieldModelDefinitionOutline<unknown>, config?: FieldModelConfigFrame<unknown>) {
    // Use defaultValue in form config, not value.
    if (item?.config?.value !== undefined || config?.value !== undefined) {
      throw new Error(
        `${this.logName}: Use 'model.config.defaultValue' in form config ` +
          `instead of 'model.config.value' - item: ${JSON.stringify(item)} config: ${JSON.stringify(config)}`
      );
    }

    if (item.config === null || item.config === undefined) {
      throw new Error(`${this.logName}: Missing config for item: ${JSON.stringify(item)}`);
    }

    const isElementTemplate = this.isMostRecentRepeatableElementTemplate();
    const isElementTemplateDescendant = this.isRepeatableElementTemplateDescendant();

    // Only elementTemplates can use newEntryValue.
    if (
      (!isElementTemplate || this.constructingCheckboxDetail) &&
      (item.config.newEntryValue !== undefined || config?.newEntryValue !== undefined)
    ) {
      throw new Error(
        `${this.logName}: Only repeatable elementTemplates can define 'model.config.newEntryValue', ` +
          `use 'model.config.defaultValue' in other places ` +
          `- item: ${JSON.stringify(item)} config: ${JSON.stringify(config)}`
      );
    }

    // Checkbox detail definitions are templates for new selections. Their
    // metadata belongs to a selected row, which the editor hydrates separately.
    if (this.constructingCheckboxDetail) {
      item.config.value =
        typeof config?.defaultValue === 'string' ? this.translateConfigDefault(config.defaultValue) : null;
      if (!this.preserveDefaultValues) delete item.config.defaultValue;
      return;
    }

    // The elementTemplate definitions cannot have a defaultValue.
    if (isElementTemplate && (item.config.defaultValue !== undefined || config?.defaultValue !== undefined)) {
      throw new Error(
        `${this.logName}: Set the repeatable elementTemplate new item default ` +
          `using 'elementTemplate.model.config.newEntryValue', not 'elementTemplate.model.config.defaultValue', ` +
          `set the repeatable default in 'repeatable.model.config.defaultValue' ` +
          `- item: ${JSON.stringify(item)} config: ${JSON.stringify(config)}`
      );
    }

    // Components in an elementTemplate cannot set default values.
    if (isElementTemplateDescendant && (item.config.defaultValue !== undefined || config?.defaultValue !== undefined)) {
      throw new Error(
        `${this.logName}: Set the repeatable elementTemplate descendant component new item default ` +
          `using 'elementTemplate.model.config.newEntryValue', ` +
          `set the repeatable default in 'repeatable.model.config.defaultValue', ` +
          `not the descendant components ` +
          `- item: ${JSON.stringify(item)} config: ${JSON.stringify(config)}`
      );
    }

    // Set the model.config.value or new item value
    if (isElementTemplate) {
      item.config.newEntryValue = this.translateConfigDefault(config?.newEntryValue);
    } else if (!isElementTemplateDescendant) {
      // NOTE: It is useless to set the model.config.value on an elementTemplate or a descendant component.
      // The top-most repeatable must have either:
      // - no value, in which case the elementTemplate.model.config.newEntryValue will be used if one item is added by default; or
      // - a value, which will be used to populate the entire repeatable and so any value on nested components will be ignored.
      item.config.value = this.currentModelValue();

      // Remove the defaultValue property from client forms. Contract compilation
      // needs the authored default to distinguish nullable fields from fields
      // with an explicit non-null default.
      if (!this.preserveDefaultValues && item?.config && 'defaultValue' in item.config) {
        delete item.config.defaultValue;
      }
    }
  }

  /**
   * Get the value for the current data model path.
   * @param itemDefaultValue The default value if there is no existing value.
   * @protected
   */
  protected currentModelValue(itemDefaultValue?: unknown): unknown {
    return this.recordValues === null ? this.currentDefaultValue(itemDefaultValue) : this.currentRecordValue();
  }

  /**
   * Get the default value for the current data model path.
   * @param itemDefaultValue The default value if no default value was provided in the form config.
   * @protected
   */
  protected currentDefaultValue(itemDefaultValue?: unknown) {
    const dataModelPath = this.formPathHelper.formPath.dataModel;
    const value = lodash.cloneDeep(lodash.get(this.extractedDefaultValues, dataModelPath, itemDefaultValue));
    return this.translateConfigDefault(value);
  }

  /** Resolve marked keys inside authored defaults while preserving their structure. */
  protected translateConfigDefault(value: unknown): unknown {
    if (!this.translate) return value;
    if (typeof value === 'string') {
      return formTranslationKey.test(value) ? this.translate(value) : value;
    }
    if (Array.isArray(value)) {
      return value.map(entry => this.translateConfigDefault(entry));
    }
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.translateConfigDefault(entry)]));
    }
    return value;
  }

  /**
   * Get the record / existing value for the current data model path.
   * @protected
   */
  protected currentRecordValue() {
    const dataModelPath = this.formPathHelper.formPath.dataModel;
    return lodash.cloneDeep(lodash.get(this.recordValues, dataModelPath, undefined));
  }

  /**
   * Check whether the current form config path matches the
   * most recent repeatable element template path.
   * @protected
   */
  protected isMostRecentRepeatableElementTemplate(): boolean {
    const mostRecent = this.mostRecentRepeatableElementTemplatePath ?? [];
    const formConfig = this.formPathHelper.formPath.formConfig;
    if (!mostRecent || mostRecent.length === 0 || !formConfig || formConfig.length === 0) {
      return false;
    }
    // Either array can have 'component', 'model', 'layout' at the end and
    // still match if the other array is one item shorter.
    const allowedExtras: LineagePath = ['component', 'model', 'layout'];
    if (mostRecent.length === formConfig.length) {
      return mostRecent.every((value, index) => value === formConfig[index]);
    } else if (mostRecent.length === formConfig.length - 1) {
      return (
        allowedExtras.includes(formConfig[formConfig.length - 1]) &&
        mostRecent.every((value, index) => value === formConfig[index])
      );
    } else if (mostRecent.length - 1 === formConfig.length) {
      return (
        allowedExtras.includes(mostRecent[mostRecent.length - 1]) &&
        formConfig.every((value, index) => value === mostRecent[index])
      );
    }
    return false;
  }

  /**
   * Check whether the current form config path is a descendant (and not a match)
   * of the most recent repeatable element template path.
   * @protected
   */
  protected isRepeatableElementTemplateDescendant(): boolean {
    const mostRecentPath = this.mostRecentRepeatableElementTemplatePath ?? [];
    const formConfigPath = this.formPathHelper.formPath.formConfig;
    if (!mostRecentPath || mostRecentPath.length === 0 || !formConfigPath || formConfigPath.length === 0) {
      return false;
    }
    // The formConfig path might have ["[component|model|layout]", "config"] at the end (2 additional items),
    // but only the path up to ["config", "elementTemplate"] is relevant for this check.
    if (formConfigPath.length + 2 <= mostRecentPath.length) {
      return false;
    }
    return mostRecentPath.every((value, index) => value === formConfigPath[index]);
  }

  /**
   * Merge the items' default value into the intermediate values.
   * @param itemName The item name.
   * @param itemDefaultValue The item's default value.
   * @protected
   */
  protected async mergeDefaultValues(itemName: string, itemDefaultValue: unknown): Promise<void> {
    const isElementTemplate = this.isMostRecentRepeatableElementTemplate();
    const isElementTemplateDescendant = this.isRepeatableElementTemplateDescendant();
    if (isElementTemplate || isElementTemplateDescendant) {
      throw new Error(
        `${this.logName}: Cannot merge default values for a repeatable elementTemplate or descendants ` +
          `- itemName: ${JSON.stringify(itemName)} itemDefaultValue: ${JSON.stringify(itemDefaultValue)}`
      );
    }

    if (itemName && itemDefaultValue !== undefined) {
      // Set the default value at the current data model path.
      // This makes it easier to merge defaults.
      const dataModelPath = this.formPathHelper.formPath.dataModel;
      const dataModelWithDefaultValue = lodash.set({}, dataModelPath, itemDefaultValue);
      // Merging is only needed if there is a default value.
      if (dataModelWithDefaultValue !== undefined) {
        // Use lodash mergeWith because it will recurse into nested objects and arrays.
        // Object.assign and the spread operator do not recurse.
        // The lodash mergeWith also allows specifying how to handle arrays, which we need to handle in a special way.
        lodash.mergeWith(this.extractedDefaultValues, dataModelWithDefaultValue, (objValue, srcValue) => {
          // merge approach for arrays is to choose the source array,
          // or the one that is an array if the other isn't
          if (Array.isArray(objValue) && Array.isArray(srcValue)) {
            return srcValue;
          } else if (Array.isArray(objValue) && !Array.isArray(srcValue)) {
            return objValue;
          } else if (!Array.isArray(objValue) && Array.isArray(srcValue)) {
            return srcValue;
          }
          // undefined = use the default merge approach
          return undefined;
        });
      }
    }
  }

  private sanitizeMapEnabledModes(rawModes: unknown, source: 'construct' | 'migrate'): MapDrawingMode[] {
    const fallback: MapDrawingMode[] = ['point', 'polygon', 'linestring', 'rectangle', 'circle', 'select'];
    if (!Array.isArray(rawModes)) {
      return fallback;
    }
    const validModes: MapDrawingMode[] = [];
    const invalidModes: unknown[] = [];
    for (const mode of rawModes) {
      if (
        mode === 'point' ||
        mode === 'polygon' ||
        mode === 'linestring' ||
        mode === 'rectangle' ||
        mode === 'circle' ||
        mode === 'select'
      ) {
        validModes.push(mode);
      } else {
        invalidModes.push(mode);
      }
    }
    if (invalidModes.length > 0) {
      this.logger.warn(
        `${this.logName}: Map ${source} dropped unsupported enabledModes values at ${JSON.stringify(this.formPathHelper.formPath.formConfig)}: ${JSON.stringify(invalidModes)}.`
      );
    }
    return validModes;
  }

  protected getData() {
    const formConfigData = this.data;
    const formConfigPath = this.formPathHelper.formPath.formConfig;

    if (!formConfigPath || formConfigPath.length < 1) {
      return formConfigData;
    }

    return lodash.get(
      formConfigData,
      formConfigPath.map(i => i.toString())
    );
  }
}
