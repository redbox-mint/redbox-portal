import {
  type CheckboxWithDetailsFormComponentDefinitionOutline,
  type CheckboxWithDetailsFieldModelDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { FormConfigVisitor, isStaticallyDisabledFormField } from '@researchdatabox/sails-ng-common';
import type { FormConfigOutline } from '@researchdatabox/sails-ng-common';
import lodash from 'lodash';
import type {
  SimpleInputFieldComponentDefinitionOutline,
  SimpleInputFieldModelDefinitionOutline,
  SimpleInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  ContentFieldComponentDefinitionOutline,
  ContentFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  RelatedObjectDataFieldComponentDefinitionOutline,
  RelatedObjectDataFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import {
  type RepeatableElementFieldLayoutDefinitionOutline,
  type RepeatableFieldComponentDefinitionOutline,
  type RepeatableFieldModelDefinitionOutline,
  type RepeatableFormComponentDefinitionOutline,
  RepeatableModelName,
} from '@researchdatabox/sails-ng-common';
import type {
  ValidationSummaryFieldComponentDefinitionOutline,
  ValidationSummaryFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  SuggestedValidationSummaryFieldComponentDefinitionOutline,
  SuggestedValidationSummaryFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  SaveStatusFieldComponentDefinitionOutline,
  SaveStatusFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  IntegrationStatusFieldComponentDefinitionOutline,
  IntegrationStatusFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  WorkspaceFieldComponentDefinitionOutline,
  WorkspaceFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  GroupFieldComponentDefinitionOutline,
  GroupFieldModelDefinitionOutline,
  GroupFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  TabFieldComponentDefinitionOutline,
  TabFieldLayoutDefinitionOutline,
  TabFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  AccordionFieldComponentDefinitionOutline,
  AccordionFieldLayoutDefinitionOutline,
  AccordionFormComponentDefinitionOutline,
  AccordionPanelFieldComponentDefinitionOutline,
  AccordionPanelFieldLayoutDefinitionOutline,
  AccordionPanelFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  TabContentFieldComponentDefinitionOutline,
  TabContentFieldLayoutDefinitionOutline,
  TabContentFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  SaveButtonFieldComponentDefinitionOutline,
  SaveButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  CancelButtonFieldComponentDefinitionOutline,
  CancelButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  DeleteButtonFieldComponentDefinitionOutline,
  DeleteButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  TabNavButtonFieldComponentDefinitionOutline,
  TabNavButtonFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  TextAreaFieldComponentDefinitionOutline,
  TextAreaFieldModelDefinitionOutline,
  TextAreaFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type { DefaultFieldLayoutDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type {
  CheckboxInputFieldComponentDefinitionOutline,
  CheckboxInputFieldModelDefinitionOutline,
  CheckboxInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  CheckboxTreeFieldComponentDefinitionOutline,
  CheckboxTreeFieldModelDefinitionOutline,
  CheckboxTreeFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  RecordSelectorFieldComponentDefinitionOutline,
  RecordSelectorFieldModelDefinitionOutline,
  RecordSelectorFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  DropdownInputFieldComponentDefinitionOutline,
  DropdownInputFieldModelDefinitionOutline,
  DropdownInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  TypeaheadInputFieldComponentDefinitionOutline,
  TypeaheadInputFieldModelDefinitionOutline,
  TypeaheadInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  RichTextEditorFieldComponentDefinitionOutline,
  RichTextEditorFieldModelDefinitionOutline,
  RichTextEditorFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  MapFieldComponentDefinitionOutline,
  MapFieldModelDefinitionOutline,
  MapFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  FileUploadFieldComponentDefinitionOutline,
  FileUploadFieldModelDefinitionOutline,
  FileUploadFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  PDFListFieldComponentDefinitionOutline,
  PDFListFieldModelDefinitionOutline,
  PDFListFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  RecordMetadataRetrieverFieldComponentDefinitionOutline,
  RecordMetadataRetrieverFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  DataLocationFieldComponentDefinitionOutline,
  DataLocationFieldModelDefinitionOutline,
  DataLocationFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  PublishDataLocationRefreshFieldComponentDefinitionOutline,
  PublishDataLocationRefreshFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  PublishDataLocationSelectorFieldComponentDefinitionOutline,
  PublishDataLocationSelectorFieldModelDefinitionOutline,
  PublishDataLocationSelectorFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  RadioInputFieldComponentDefinitionOutline,
  RadioInputFieldModelDefinitionOutline,
  RadioInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  DateInputFieldComponentDefinitionOutline,
  DateInputFieldModelDefinitionOutline,
  DateInputFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type {
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFieldModelDefinitionOutline,
  QuestionTreeFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { guessType } from '@researchdatabox/sails-ng-common';
import type { FieldModelDefinitionFrame } from '@researchdatabox/sails-ng-common';
import type { FormComponentDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { CanVisit } from '@researchdatabox/sails-ng-common';
import { FormPathHelper } from '@researchdatabox/sails-ng-common';
import type { LineagePath, LineagePathsPartial } from '@researchdatabox/sails-ng-common';

/**
 * Visit each form config class type to build the JSON TypeDef schema that represents the form config.
 *
 * One use for this is to enable merging two records.
 */
export class JsonTypeDefSchemaFormConfigVisitor extends FormConfigVisitor {
  protected override logName = 'JsonTypeDefSchemaFormConfigVisitor';

  private jsonTypeDefPath: LineagePath;
  private jsonTypeDef: Record<string, unknown>;
  // The paired model visitor uses this config to emit the selection schema.
  private readonly typeaheadOptionObjectsByJsonPath = new Map<
    string,
    NonNullable<TypeaheadInputFieldComponentDefinitionOutline['config']>
  >();
  private formPathHelper: FormPathHelper;
  private forFormSave = false;
  private forEditProjection = false;

  constructor(logger: ILogger) {
    super(logger);
    this.jsonTypeDefPath = [];
    this.jsonTypeDef = {};
    this.formPathHelper = new FormPathHelper(logger, this);
  }

  /**
   * Start the visitor.
   * @param options Configure the visitor.
   * @param options.form The constructed form.
   */
  async start(options: {
    form: FormConfigOutline;
    forFormSave?: boolean;
    forEditProjection?: boolean;
  }): Promise<Record<string, unknown>> {
    this.forFormSave = options.forFormSave ?? false;
    this.forEditProjection = options.forEditProjection ?? false;
    this.typeaheadOptionObjectsByJsonPath.clear();
    this.jsonTypeDefPath = [];
    this.jsonTypeDef = {};
    this.formPathHelper.reset();

    await options.form.accept(this);
    return this.jsonTypeDef;
  }

  /* Form Config */

  override async visitFormConfig(item: FormConfigOutline): Promise<void> {
    for (const [index, componentDefinition] of (item?.componentDefinitions ?? []).entries()) {
      // Visit children
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForFormConfigComponentDefinition(componentDefinition, index),
        ['properties']
      );
    }
  }

  /* SimpleInput */

  override async visitSimpleInputFieldComponentDefinition(
    _item: SimpleInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitSimpleInputFieldModelDefinition(item: SimpleInputFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitSimpleInputFormComponentDefinition(
    item: SimpleInputFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component?.config;
    const schema =
      config?.type === 'hidden' && config.hiddenValueTypes !== undefined
        ? { metadata: { valueTypes: config.hiddenValueTypes } }
        : undefined;
    await this.acceptFormComponentDefinition(item, schema);
  }

  /* Content */

  override async visitContentFieldComponentDefinition(_item: ContentFieldComponentDefinitionOutline): Promise<void> {}

  override async visitContentFormComponentDefinition(item: ContentFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Related object data */

  override async visitRelatedObjectDataFieldComponentDefinition(
    _item: RelatedObjectDataFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRelatedObjectDataFormComponentDefinition(
    item: RelatedObjectDataFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Repeatable  */

  override async visitRepeatableFieldComponentDefinition(
    item: RepeatableFieldComponentDefinitionOutline
  ): Promise<void> {
    const componentDefinition = item.config?.elementTemplate;
    if (this.forFormSave && componentDefinition && isStaticallyDisabledFormField(componentDefinition)) {
      lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, { elements: {}, retainExistingRowsOnly: true });
      return;
    }
    if (componentDefinition) {
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForRepeatableFieldComponentDefinition(componentDefinition),
        ['elements']
      );
      const elementsPath = [...this.jsonTypeDefPath, 'elements'];
      if (this.forFormSave && item.config?.allowZeroRows !== true && lodash.get(this.jsonTypeDef, elementsPath)) {
        lodash.set(this.jsonTypeDef, [...this.jsonTypeDefPath, 'defaultBlankRow'], true);
      }
    }
  }

  override async visitRepeatableFieldModelDefinition(_item: RepeatableFieldModelDefinitionOutline): Promise<void> {
    // Build the json type def from the component instead of model for repeatable.
    // Need to visit nested components to build the correct structure.
    // this.setFromModelDefinition(item);
  }

  override async visitRepeatableElementFieldLayoutDefinition(
    _item: RepeatableElementFieldLayoutDefinitionOutline
  ): Promise<void> {}

  override async visitRepeatableFormComponentDefinition(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Validation Summary */

  override async visitValidationSummaryFieldComponentDefinition(
    _item: ValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitValidationSummaryFormComponentDefinition(
    item: ValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitSuggestedValidationSummaryFieldComponentDefinition(
    _item: SuggestedValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitSuggestedValidationSummaryFormComponentDefinition(
    item: SuggestedValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitSaveStatusFieldComponentDefinition(
    _item: SaveStatusFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitSaveStatusFormComponentDefinition(item: SaveStatusFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Integration Status */

  override async visitIntegrationStatusFieldComponentDefinition(
    _item: IntegrationStatusFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitIntegrationStatusFormComponentDefinition(
    item: IntegrationStatusFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitWorkspaceFieldComponentDefinition(
    _item: WorkspaceFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitWorkspaceFormComponentDefinition(item: WorkspaceFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Group */

  override async visitGroupFieldComponentDefinition(item: GroupFieldComponentDefinitionOutline): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      // Visit children
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForGroupFieldComponentDefinition(componentDefinition, index),
        ['properties']
      );
    }
  }

  override async visitGroupFieldModelDefinition(_item: GroupFieldModelDefinitionOutline): Promise<void> {
    // Build the json type def from the component instead of model for group.
    // Need to visit nested components to build the correct structure.
    // this.setFromModelDefinition(item);
  }

  override async visitGroupFormComponentDefinition(item: GroupFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Tab  */

  override async visitTabFieldComponentDefinition(item: TabFieldComponentDefinitionOutline): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.tabs ?? []).entries()) {
      // Visit children
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForTabFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitTabFieldLayoutDefinition(_item: TabFieldLayoutDefinitionOutline): Promise<void> {}

  override async visitTabFormComponentDefinition(item: TabFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Accordion */

  override async visitAccordionFieldComponentDefinition(item: AccordionFieldComponentDefinitionOutline): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.panels ?? []).entries()) {
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForAccordionFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitAccordionFieldLayoutDefinition(_item: AccordionFieldLayoutDefinitionOutline): Promise<void> {}

  override async visitAccordionFormComponentDefinition(item: AccordionFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitAccordionPanelFieldComponentDefinition(
    item: AccordionPanelFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForAccordionPanelFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitAccordionPanelFieldLayoutDefinition(
    _item: AccordionPanelFieldLayoutDefinitionOutline
  ): Promise<void> {}

  override async visitAccordionPanelFormComponentDefinition(
    item: AccordionPanelFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /*  Tab Content */

  override async visitTabContentFieldComponentDefinition(
    item: TabContentFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      // Visit children
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForTabContentFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitTabContentFieldLayoutDefinition(_item: TabContentFieldLayoutDefinitionOutline): Promise<void> {}

  override async visitTabContentFormComponentDefinition(item: TabContentFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Save Button  */

  override async visitSaveButtonFieldComponentDefinition(
    _item: SaveButtonFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitSaveButtonFormComponentDefinition(item: SaveButtonFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Cancel Button  */

  override async visitCancelButtonFieldComponentDefinition(
    _item: CancelButtonFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitCancelButtonFormComponentDefinition(
    item: CancelButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitDeleteButtonFieldComponentDefinition(
    _item: DeleteButtonFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDeleteButtonFormComponentDefinition(
    item: DeleteButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Tab Nav Button  */

  override async visitTabNavButtonFieldComponentDefinition(
    _item: TabNavButtonFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitTabNavButtonFormComponentDefinition(
    item: TabNavButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Text Area */

  override async visitTextAreaFieldComponentDefinition(_item: TextAreaFieldComponentDefinitionOutline): Promise<void> {}

  override async visitTextAreaFieldModelDefinition(item: TextAreaFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitTextAreaFormComponentDefinition(item: TextAreaFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Default Layout  */

  override async visitDefaultFieldLayoutDefinition(_item: DefaultFieldLayoutDefinitionOutline): Promise<void> {}

  /* Checkbox Input */

  override async visitCheckboxInputFieldComponentDefinition(
    _item: CheckboxInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitCheckboxInputFieldModelDefinition(item: CheckboxInputFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitCheckboxInputFormComponentDefinition(
    item: CheckboxInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitCheckboxWithDetailsFieldModelDefinition(
    _item: CheckboxWithDetailsFieldModelDefinitionOutline
  ): Promise<void> {
    // Details are keyed by option. Preserve them during legacy repeatable projection.
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      elements: { properties: { value: { type: 'string' }, details: {} } },
    });
  }

  override async visitCheckboxWithDetailsFormComponentDefinition(
    item: CheckboxWithDetailsFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Checkbox Tree */

  override async visitCheckboxTreeFieldComponentDefinition(
    _item: CheckboxTreeFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitCheckboxTreeFieldModelDefinition(item: CheckboxTreeFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitCheckboxTreeFormComponentDefinition(
    item: CheckboxTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Record Selector */

  override async visitRecordSelectorFieldComponentDefinition(
    _item: RecordSelectorFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRecordSelectorFieldModelDefinition(
    _item: RecordSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      ...(this.forFormSave ? { selection: 'record' } : {}),
      properties: {
        oid: { type: 'string' },
      },
      optionalProperties: {
        title: { type: 'string' },
      },
    });
  }

  override async visitRecordSelectorFormComponentDefinition(
    item: RecordSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Dropdown Input */

  override async visitDropdownInputFieldComponentDefinition(
    _item: DropdownInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDropdownInputFieldModelDefinition(item: DropdownInputFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitDropdownInputFormComponentDefinition(
    item: DropdownInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Typeahead Input */

  override async visitTypeaheadInputFieldComponentDefinition(
    item: TypeaheadInputFieldComponentDefinitionOutline
  ): Promise<void> {
    const jsonPathKey = this.jsonTypeDefPath.join('/');
    if (item.config?.valueMode === 'optionObject') {
      this.typeaheadOptionObjectsByJsonPath.set(jsonPathKey, item.config);
    } else {
      this.typeaheadOptionObjectsByJsonPath.delete(jsonPathKey);
    }
  }

  override async visitTypeaheadInputFieldModelDefinition(
    item: TypeaheadInputFieldModelDefinitionOutline
  ): Promise<void> {
    const jsonPathKey = this.jsonTypeDefPath.join('/');
    const config = this.typeaheadOptionObjectsByJsonPath.get(jsonPathKey);
    if (config) {
      const mappedFields = Object.keys(config.optionObjectFields ?? {});
      const properties = new Map<string, Record<string, unknown>>(
        mappedFields.length > 0
          ? mappedFields.map(name => [name, {}])
          : [
              ['label', { type: 'string' }],
              ['value', { type: 'string' }],
            ]
      );
      const optionalProperties = new Map<string, Record<string, unknown>>([
        ['sourceType', { type: 'string' }],
        // Vocabulary sources persist a historical marker alongside the stored fields.
        ['historical', { type: 'boolean' }],
      ]);

      // JTD has no general union form. Form projection preserves stored values
      // verbatim, and form saves use the declared types to validate changes.
      for (const [name, valueTypes] of Object.entries(config.optionObjectPropertyTypes ?? {})) {
        const schema = { metadata: { valueTypes } };
        if (properties.has(name)) {
          properties.set(name, schema);
          optionalProperties.delete(name);
        } else {
          optionalProperties.set(name, schema);
        }
      }

      lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
        ...(this.forFormSave || this.forEditProjection ? { selection: 'typeahead' } : {}),
        ...(config.freeTextValueMode === 'string' ? { metadata: { freeTextValueMode: 'string' } } : {}),
        properties: Object.fromEntries(properties),
        optionalProperties: Object.fromEntries(optionalProperties),
      });
      return;
    }
    this.setFromModelDefinition(item);
  }

  override async visitTypeaheadInputFormComponentDefinition(
    item: TypeaheadInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Rich Text Editor */

  override async visitRichTextEditorFieldComponentDefinition(
    _item: RichTextEditorFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRichTextEditorFieldModelDefinition(
    item: RichTextEditorFieldModelDefinitionOutline
  ): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitRichTextEditorFormComponentDefinition(
    item: RichTextEditorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Map */

  override async visitMapFieldComponentDefinition(_item: MapFieldComponentDefinitionOutline): Promise<void> {}

  override async visitMapFieldModelDefinition(_item: MapFieldModelDefinitionOutline): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      type: 'object',
    });
  }

  override async visitMapFormComponentDefinition(item: MapFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* File Upload */

  override async visitFileUploadFieldComponentDefinition(
    _item: FileUploadFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitFileUploadFieldModelDefinition(_item: FileUploadFieldModelDefinitionOutline): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      elements: {
        type: 'object',
      },
    });
  }

  override async visitFileUploadFormComponentDefinition(item: FileUploadFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitPDFListFieldComponentDefinition(_item: PDFListFieldComponentDefinitionOutline): Promise<void> {}

  override async visitPDFListFieldModelDefinition(_item: PDFListFieldModelDefinitionOutline): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      elements: {
        type: 'object',
      },
    });
  }

  override async visitPDFListFormComponentDefinition(item: PDFListFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitRecordMetadataRetrieverFieldComponentDefinition(
    _item: RecordMetadataRetrieverFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRecordMetadataRetrieverFormComponentDefinition(
    item: RecordMetadataRetrieverFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Data Location */

  override async visitDataLocationFieldComponentDefinition(
    _item: DataLocationFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDataLocationFieldModelDefinition(_item: DataLocationFieldModelDefinitionOutline): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      elements: {
        type: 'object',
      },
    });
  }

  override async visitDataLocationFormComponentDefinition(
    item: DataLocationFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  // The refresh trigger contributes no persisted JSON schema because it does not
  // write a value into form data.
  override async visitPublishDataLocationRefreshFieldComponentDefinition(
    _item: PublishDataLocationRefreshFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitPublishDataLocationRefreshFormComponentDefinition(
    item: PublishDataLocationRefreshFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitPublishDataLocationSelectorFieldComponentDefinition(
    _item: PublishDataLocationSelectorFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitPublishDataLocationSelectorFieldModelDefinition(
    _item: PublishDataLocationSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, {
      elements: {
        type: 'object',
      },
    });
  }

  override async visitPublishDataLocationSelectorFormComponentDefinition(
    item: PublishDataLocationSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Radio Input */

  override async visitRadioInputFieldComponentDefinition(
    _item: RadioInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRadioInputFieldModelDefinition(item: RadioInputFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitRadioInputFormComponentDefinition(item: RadioInputFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Date Input */

  override async visitDateInputFieldComponentDefinition(
    _item: DateInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDateInputFieldModelDefinition(item: DateInputFieldModelDefinitionOutline): Promise<void> {
    this.setFromModelDefinition(item);
  }

  override async visitDateInputFormComponentDefinition(item: DateInputFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Question Tree */

  override async visitQuestionTreeFieldComponentDefinition(
    item: QuestionTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      await this.acceptJsonTypeDefPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForQuestionTreeFieldComponentDefinition(componentDefinition, index),
        ['properties']
      );
    }
  }

  override async visitQuestionTreeFieldModelDefinition(_item: QuestionTreeFieldModelDefinitionOutline): Promise<void> {
    // Visit nested components to build the correct structure.
  }

  override async visitQuestionTreeFormComponentDefinition(
    item: QuestionTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Shared */

  protected setFromModelDefinition(item: FieldModelDefinitionFrame<unknown>) {
    const value = item?.config?.value;

    // default to a type of string
    let guessedType = 'string';

    if (value !== undefined) {
      if (item?.class === RepeatableModelName) {
        if (Array.isArray(value) && value.length > 0) {
          guessedType = guessType(value[0]);
        } else {
          guessedType = 'string';
        }
      } else {
        guessedType = guessType(value);
      }
    }
    // type: https://jsontypedef.com/docs/jtd-in-5-minutes/#type-schemas
    lodash.set(this.jsonTypeDef, this.jsonTypeDefPath, { type: guessedType });
  }

  /**
   * Call accept on the properties of the form component definition outline that can be visited.
   * @param item The form component definition outline.
   * @protected
   */
  protected async acceptFormComponentDefinition(
    item: FormComponentDefinitionOutline,
    modelSchema?: Record<string, unknown>
  ) {
    if (this.forFormSave && isStaticallyDisabledFormField(item)) {
      return;
    }
    const jsonTypeDefPathKeys = item.model && item.name ? [item.name] : [];

    await this.acceptJsonTypeDefPath(item.component, { formConfig: ['component'] }, jsonTypeDefPathKeys);
    if (item.model && modelSchema) {
      lodash.set(this.jsonTypeDef, [...this.jsonTypeDefPath, ...jsonTypeDefPathKeys], modelSchema);
    } else if (item.model) {
      await this.acceptJsonTypeDefPath(item.model, { formConfig: ['model'] }, jsonTypeDefPathKeys);
    }
    if (item.layout) {
      await this.acceptJsonTypeDefPath(item.layout, { formConfig: ['layout'] }, jsonTypeDefPathKeys);
    }
  }

  protected async acceptJsonTypeDefPath(
    item: CanVisit,
    more: LineagePathsPartial,
    jsonTypeDefPathKeys?: LineagePath
  ): Promise<void> {
    const originalPath = [...this.jsonTypeDefPath];
    try {
      this.jsonTypeDefPath = [...originalPath, ...(jsonTypeDefPathKeys ?? [])];
      await this.formPathHelper.acceptFormPath(item, more);
    } finally {
      this.jsonTypeDefPath = originalPath;
    }
  }
}
