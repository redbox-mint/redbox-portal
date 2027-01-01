import {
  evaluateRequiredWhen,
  isActiveRequiredRule,
  type RequiredConditionResult,
} from '@researchdatabox/sails-ng-common';
import { requiredConditionSources } from './RequiredConditionSources.js';
import {
  CheckboxWithDetailsComponentName,
  type CheckboxDetailFieldOutline,
  type CheckboxWithDetailsFieldComponentConfigOutline,
  type CheckboxWithDetailsFormComponentDefinitionOutline,
  type CheckboxWithDetailsOption,
  checkboxDetailFields,
  checkboxDetailsOptionPath,
} from '@researchdatabox/sails-ng-common';
import {
  FormConfigVisitor,
  type FormValidatorConfig,
  type FormValidatorControl,
  type FormValidatorDefinition,
  type FormValidatorSummaryErrors,
  SimpleServerFormValidatorControl,
  choiceSelectionCodes,
  disabledChoiceCodes,
  checkboxTreeSelectionKeys,
  type FormConfigOutline,
  type ILogger,
  type SimpleInputFieldComponentDefinitionOutline,
  type SimpleInputFieldModelDefinitionOutline,
  type SimpleInputFormComponentDefinitionOutline,
  type FormComponentDefinitionOutline,
  ValidatorsSupport,
  type ContentFieldComponentDefinitionOutline,
  type ContentFormComponentDefinitionOutline,
  type RelatedObjectDataFieldComponentDefinitionOutline,
  type RelatedObjectDataFormComponentDefinitionOutline,
  type RepeatableFieldComponentDefinitionOutline,
  type RepeatableFieldModelDefinitionOutline,
  type RepeatableElementFieldLayoutDefinitionOutline,
  type RepeatableFormComponentDefinitionOutline,
  type ValidationSummaryFieldComponentDefinitionOutline,
  type ValidationSummaryFormComponentDefinitionOutline,
  type SuggestedValidationSummaryFieldComponentDefinitionOutline,
  type SuggestedValidationSummaryFormComponentDefinitionOutline,
  type SaveStatusFieldComponentDefinitionOutline,
  type SaveStatusFormComponentDefinitionOutline,
  type IntegrationStatusFieldComponentDefinitionOutline,
  type IntegrationStatusFormComponentDefinitionOutline,
  type WorkspaceFieldComponentDefinitionOutline,
  type WorkspaceFormComponentDefinitionOutline,
  type GroupFieldComponentDefinitionOutline,
  type GroupFieldModelDefinitionOutline,
  type GroupFormComponentDefinitionOutline,
  type TabFieldComponentDefinitionOutline,
  type TabFieldLayoutDefinitionOutline,
  type TabFormComponentDefinitionOutline,
  type TabContentFieldComponentDefinitionOutline,
  type TabContentFieldLayoutDefinitionOutline,
  type TabContentFormComponentDefinitionOutline,
  type AccordionFieldComponentDefinitionOutline,
  type AccordionFieldLayoutDefinitionOutline,
  type AccordionFormComponentDefinitionOutline,
  type AccordionPanelFieldComponentDefinitionOutline,
  type AccordionPanelFieldLayoutDefinitionOutline,
  type AccordionPanelFormComponentDefinitionOutline,
  type SaveButtonFieldComponentDefinitionOutline,
  type SaveButtonFormComponentDefinitionOutline,
  type CancelButtonFieldComponentDefinitionOutline,
  type CancelButtonFormComponentDefinitionOutline,
  type DeleteButtonFieldComponentDefinitionOutline,
  type DeleteButtonFormComponentDefinitionOutline,
  type TabNavButtonFieldComponentDefinitionOutline,
  type TabNavButtonFormComponentDefinitionOutline,
  type TextAreaFieldComponentDefinitionOutline,
  type TextAreaFieldModelDefinitionOutline,
  type TextAreaFormComponentDefinitionOutline,
  type DefaultFieldLayoutDefinitionOutline,
  type CheckboxInputFieldComponentDefinitionOutline,
  type CheckboxInputFieldModelDefinitionOutline,
  type CheckboxInputFormComponentDefinitionOutline,
  type CheckboxTreeFieldComponentDefinitionOutline,
  type CheckboxTreeFieldModelDefinitionOutline,
  type CheckboxTreeFormComponentDefinitionOutline,
  type RecordSelectorFieldComponentDefinitionOutline,
  type RecordSelectorFieldModelDefinitionOutline,
  type RecordSelectorFormComponentDefinitionOutline,
  type DropdownInputFieldComponentDefinitionOutline,
  type DropdownInputFieldModelDefinitionOutline,
  type DropdownInputFormComponentDefinitionOutline,
  type TypeaheadInputFieldComponentDefinitionOutline,
  type TypeaheadInputFieldModelDefinitionOutline,
  type TypeaheadInputFormComponentDefinitionOutline,
  type TypeaheadInputPermissiveFieldComponentConfigOutline,
  type RichTextEditorFieldComponentDefinitionOutline,
  type RichTextEditorFieldModelDefinitionOutline,
  type RichTextEditorFormComponentDefinitionOutline,
  type MapDrawingMode,
  type MapFieldComponentDefinitionOutline,
  type MapFieldModelDefinitionOutline,
  type MapFormComponentDefinitionOutline,
  type FileUploadFieldComponentDefinitionOutline,
  type FileUploadFieldModelDefinitionOutline,
  type FileUploadFormComponentDefinitionOutline,
  type PDFListFieldComponentDefinitionOutline,
  type PDFListFieldModelDefinitionOutline,
  type PDFListFormComponentDefinitionOutline,
  type RecordMetadataRetrieverFieldComponentDefinitionOutline,
  type RecordMetadataRetrieverFormComponentDefinitionOutline,
  type DataLocationFieldComponentDefinitionOutline,
  type DataLocationFieldModelDefinitionOutline,
  type DataLocationFormComponentDefinitionOutline,
  type PublishDataLocationRefreshFieldComponentDefinitionOutline,
  type PublishDataLocationRefreshFormComponentDefinitionOutline,
  type PublishDataLocationSelectorFieldComponentDefinitionOutline,
  type PublishDataLocationSelectorFieldModelDefinitionOutline,
  type PublishDataLocationSelectorFormComponentDefinitionOutline,
  FormPathHelper,
  type RadioInputFieldComponentDefinitionOutline,
  type RadioInputFieldModelDefinitionOutline,
  type RadioInputFormComponentDefinitionOutline,
  type DateInputFieldComponentDefinitionOutline,
  type DateInputFieldModelDefinitionOutline,
  type DateInputFormComponentDefinitionOutline,
  type QuestionTreeFieldComponentDefinitionOutline,
  type QuestionTreeFieldModelDefinitionOutline,
  type QuestionTreeFormComponentDefinitionOutline,
  FormConfig,
  buildLineagePaths,
  jsonataEvaluateFunc,
  currentFormValidatorExpression,
  type JSONataEvaluate,
  isAdvisoryOnlyValidator,
} from '@researchdatabox/sails-ng-common';
import { DataValueFormConfigVisitor } from '../visitor/data-value.visitor.js';
import lodash from 'lodash';
import { serializeRedboxCanonicalJsonV1 } from '../record-contract/canonical-json.js';

export interface RichHtmlSanitizedTransformation {
  readonly kind: 'rich-html-sanitized';
  readonly dataModelPath: readonly (string | number)[];
  /** Exact string observed at the schema-owned path before sanitation. */
  readonly sourceValue: string;
  readonly value: string;
  /** Advisory emitted only through the typed transformation channel. */
  readonly advisorySummary: FormValidatorSummaryErrors;
}

export type FormValueTransformation = RichHtmlSanitizedTransformation;

export interface ValidatorFormConfigResult {
  readonly summaries: readonly FormValidatorSummaryErrors[];
  readonly transformations: readonly FormValueTransformation[];
  readonly requiredConditions?: readonly Omit<RequiredConditionResult, 'pass'>[];
}

type ValidatorFormConfigOptions = {
  form: FormConfigOutline;
  enabledValidationGroups?: string[];
  /** Validators belonging only to these groups are omitted from this pass. */
  excludedOnlyValidationGroups?: string[];
  validatorDefinitions?: FormValidatorDefinition[];
  validatorDefinitionsMap?: ReadonlyMap<string, FormValidatorDefinition>;
  jsonataEvaluatorFactory?: (expression: string) => JSONataEvaluate;
  /** Shared wall-clock deadline check supplied by the save boundary. */
  checkDeadline?: () => void;
  /** Traverse schema-owned values for transformations without executing validators. */
  transformationOnly?: boolean;
  requiredConditionContext?: { roles: ReadonlySet<string>; metadata: Readonly<Record<string, unknown>> };
  isDisabledVocabularyChoice?: (reference: string, value: string) => Promise<boolean>;
  previousMetadata?: Readonly<Record<string, unknown>>;
};

export interface HtmlValidationInput {
  sanitizeWithProfile(value: string, profile: 'html'): string;
  htmlSanitizationMode(): 'sanitize' | 'reject';
}
type CheckboxVocabularyInspectionOptions = Pick<
  ValidatorFormConfigOptions,
  'form' | 'enabledValidationGroups' | 'excludedOnlyValidationGroups' | 'previousMetadata' | 'checkDeadline'
>;

type CheckboxArchiveField = {
  readonly path: string[];
} & ({ readonly selectable: ReadonlySet<string> } | { readonly nested: readonly CheckboxArchiveField[] });

function isSelectableCheckboxOption(option: CheckboxWithDetailsOption, enabled?: string[] | null): boolean {
  return !option.disabled && !option.historical && (!Array.isArray(enabled) || enabled.includes(option.value));
}

function editableCheckboxDetail(field: CheckboxDetailFieldOutline): boolean {
  const model = field.model?.config;
  return (
    !!field.name && !!model && !model.disabled && !field.component.config?.disabled && !field.layout?.config?.disabled
  );
}

function rowFingerprint(value: unknown): string | undefined {
  try {
    return serializeRedboxCanonicalJsonV1(value);
  } catch {
    return undefined;
  }
}

function archiveFingerprint(
  value: unknown,
  fields: readonly CheckboxArchiveField[],
  checkDeadline: () => void
): string | undefined {
  const archived = fields.flatMap(field => {
    checkDeadline();
    const { path } = field;
    const rows: unknown = path.length ? lodash.get(value, path) : value;
    if (!Array.isArray(rows)) return [];
    if ('nested' in field) {
      // Keep each nested row's evidence together, independently of its index.
      // The inner validator still claims and validates those rows individually.
      const nested = rows
        .map(row => archiveFingerprint(row, field.nested, checkDeadline))
        .filter(fingerprint => fingerprint !== undefined)
        .sort();
      return nested.length > 0 ? [{ path, evidence: nested }] : [];
    }
    const selections = rows
      .filter(row => typeof row?.value === 'string' && !field.selectable.has(row.value))
      .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    return selections.length > 0 ? [{ path, evidence: selections }] : [];
  });
  return archived.length > 0 ? rowFingerprint(archived) : undefined;
}

/** Claim exact rows first, then unique archival evidence, before matching edits by index. */
function priorRepeatableRows(
  values: unknown[],
  previous: unknown,
  getArchiveFields: () => CheckboxArchiveField[],
  checkDeadline: () => void
): Map<number, unknown> {
  const matched = new Map<number, unknown>();
  if (!Array.isArray(previous)) return matched;
  const claimed = new Set<number>();
  const claim = (current: number, prior: number) => {
    matched.set(current, previous[prior]);
    claimed.add(prior);
  };
  const indexUnclaimed = (
    rows: unknown[],
    isClaimed: (index: number) => boolean,
    fingerprint: (row: unknown) => string | undefined
  ): Map<string, number[]> => {
    const indexed = new Map<string, number[]>();
    for (const [index, value] of rows.entries()) {
      checkDeadline();
      if (isClaimed(index)) continue;
      const key = fingerprint(value);
      if (key === undefined) continue;
      const indices = indexed.get(key);
      if (indices) indices.push(index);
      else indexed.set(key, [index]);
    }
    return indexed;
  };

  for (const [index, value] of values.entries()) {
    checkDeadline();
    if (index < previous.length && lodash.isEqual(value, previous[index])) claim(index, index);
  }
  if (matched.size === values.length) return matched;

  const unclaimedByValue = indexUnclaimed(previous, index => claimed.has(index), rowFingerprint);
  for (const [index, value] of values.entries()) {
    checkDeadline();
    if (matched.has(index)) continue;
    const key = rowFingerprint(value);
    const prior = key === undefined ? undefined : unclaimedByValue.get(key)?.pop();
    if (prior !== undefined) claim(index, prior);
  }
  if (matched.size === values.length) return matched;

  const ambiguous = new Set<number>();
  const fields = getArchiveFields();
  if (fields.length > 0) {
    const fingerprint = (row: unknown) => archiveFingerprint(row, fields, checkDeadline);
    const previousArchives = indexUnclaimed(previous, index => claimed.has(index), fingerprint);
    const submittedArchives = indexUnclaimed(values, index => matched.has(index), fingerprint);
    for (const [key, indices] of submittedArchives) {
      checkDeadline();
      const priors = previousArchives.get(key);
      if (priors?.length === 1 && indices.length === 1) {
        claim(indices[0], priors[0]);
      } else if (priors?.length) {
        // Equal archived answers can stay in their original slots when other fields change.
        // A different slot still needs a unique match to move an archived answer.
        const priorSlots = new Set(priors);
        for (const index of indices) {
          if (!priorSlots.has(index)) ambiguous.add(index);
        }
      }
    }
  }
  for (let index = 0; index < Math.min(values.length, previous.length); index++) {
    checkDeadline();
    if (!matched.has(index) && !claimed.has(index) && !ambiguous.has(index)) claim(index, index);
  }
  return matched;
}

interface PriorRepeatableScope {
  path: (string | number)[];
  values: unknown[];
  template: FormComponentDefinitionOutline;
  parent?: PriorRepeatableRow;
  matched?: Map<number, unknown>;
}

interface PriorRepeatableRow {
  scope: PriorRepeatableScope;
  index: number;
}

/**
 * Visit each form config component and run its validators.
 *
 * This visitor is for the server-side.
 * On the client, use the standard angular component validator methods.
 *
 * By default, all validators are run: ['all'].
 * Specify which validators are run by providing enabledValidationGroups.
 */
export class ValidatorFormConfigVisitor extends FormConfigVisitor {
  private isDisabledVocabularyChoice?: ValidatorFormConfigOptions['isDisabledVocabularyChoice'];
  private validatorSupport: ValidatorsSupport;

  private form: FormConfigOutline;
  private enabledValidationGroups: string[];
  private excludedOnlyValidationGroups: string[];
  private validatorDefinitionsMap: Map<string, FormValidatorDefinition>;
  private jsonataEvaluatorFactory: (expression: string) => JSONataEvaluate;
  private checkDeadline: () => void;
  private transformationOnly: boolean;
  private requiredCheckboxVocabs?: Set<string>;
  private previousMetadata?: Readonly<Record<string, unknown>>;
  private priorRow?: PriorRepeatableRow;

  private validationErrors: FormValidatorSummaryErrors[];
  private transformations: FormValueTransformation[];

  private formPathHelper: FormPathHelper;
  private requiredConditions: Omit<RequiredConditionResult, 'pass'>[] = [];
  private conditionSources?: ReturnType<typeof requiredConditionSources>;
  private conditionContext?: ValidatorFormConfigOptions['requiredConditionContext'];

  constructor(
    logger: ILogger,
    private readonly html: HtmlValidationInput
  ) {
    super(logger);

    this.validatorSupport = new ValidatorsSupport();

    this.form = new FormConfig();
    this.enabledValidationGroups = [];
    this.excludedOnlyValidationGroups = [];
    this.validatorDefinitionsMap = new Map<string, FormValidatorDefinition>();
    this.jsonataEvaluatorFactory = jsonataEvaluateFunc;
    this.checkDeadline = () => undefined;
    this.transformationOnly = false;

    this.validationErrors = [];
    this.transformations = [];

    this.formPathHelper = new FormPathHelper(logger, this);
  }

  /**
   * Start the visitor.
   * @param options Configure the visitor.
   * @param options.form The constructed form.
   * @param options.enabledValidationGroups The validation groups to enable.
   * @param options.validatorDefinitions The validation definitions to make available.
   */
  async start(options: ValidatorFormConfigOptions): Promise<FormValidatorSummaryErrors[]> {
    const result = await this.startWithResult(options);
    return [
      ...result.summaries,
      ...result.transformations.map(transformation => lodash.cloneDeep(transformation.advisorySummary)),
    ];
  }

  /** Identify the lookups the blocking pass needs using the same groups and row scopes. */
  async requiredCheckboxVocabularies(options: CheckboxVocabularyInspectionOptions): Promise<ReadonlySet<string>> {
    const required = new Set<string>();
    this.requiredCheckboxVocabs = required;
    try {
      await this.startWithResult({ ...options, transformationOnly: true });
      return required;
    } finally {
      this.requiredCheckboxVocabs = undefined;
    }
  }

  /**
   * Run validation and return schema-owned value transformations separately
   * from validator summaries so save boundaries can apply them immutably.
   */
  async startWithResult(options: ValidatorFormConfigOptions): Promise<ValidatorFormConfigResult> {
    this.formPathHelper.reset();

    this.form = options.form;
    this.requiredConditions = [];
    this.conditionSources = undefined;
    this.conditionContext = options.requiredConditionContext;

    // use the first non-null, non-undefined value - empty array is a valid value
    this.enabledValidationGroups = options.enabledValidationGroups ?? this.form.enabledValidationGroups ?? ['all'];
    this.excludedOnlyValidationGroups = options.excludedOnlyValidationGroups ?? [];
    this.validatorDefinitionsMap = options.validatorDefinitionsMap
      ? new Map(options.validatorDefinitionsMap)
      : this.validatorSupport.createValidatorDefinitionMapping(options.validatorDefinitions || []);
    this.jsonataEvaluatorFactory = options.jsonataEvaluatorFactory ?? jsonataEvaluateFunc;
    this.checkDeadline = options.checkDeadline ?? (() => undefined);
    this.transformationOnly = options.transformationOnly === true;
    this.isDisabledVocabularyChoice = options.isDisabledVocabularyChoice;
    this.previousMetadata = options.previousMetadata;
    this.priorRow = undefined;

    this.validationErrors = [];
    this.transformations = [];

    await this.form.accept(this);

    return {
      summaries: [...this.validationErrors],
      ...(this.requiredConditions.length ? { requiredConditions: this.requiredConditions } : {}),
      transformations: this.transformations.map(transformation => ({
        ...transformation,
        dataModelPath: [...transformation.dataModelPath],
        advisorySummary: lodash.cloneDeep(transformation.advisorySummary),
      })),
    };
  }

  /* Form Config */

  override async visitFormConfig(item: FormConfigOutline): Promise<void> {
    for (const [index, componentDefinition] of (item?.componentDefinitions ?? []).entries()) {
      // Visit children
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForFormConfigComponentDefinition(componentDefinition, index)
      );
    }

    if (this.transformationOnly) return;

    // Run form-level validators using the full form data model.
    // There are various reasons a validator is at form level, e.g. they involve more than one field.
    const dataValueVisitor = new DataValueFormConfigVisitor(this.logger);
    const value = await dataValueVisitor.start({ form: item });
    const itemName = item?.name ?? '';
    this.validationErrors.push(...(await this.validateFormComponent(itemName, value, item?.validators)));
  }

  /* SimpleInput */

  override async visitSimpleInputFieldComponentDefinition(
    _item: SimpleInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitSimpleInputFieldModelDefinition(_item: SimpleInputFieldModelDefinitionOutline): Promise<void> {}

  override async visitSimpleInputFormComponentDefinition(
    item: SimpleInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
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
    _item: RepeatableFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRepeatableFieldModelDefinition(_item: RepeatableFieldModelDefinitionOutline): Promise<void> {}

  override async visitRepeatableElementFieldLayoutDefinition(
    _item: RepeatableElementFieldLayoutDefinitionOutline
  ): Promise<void> {}

  override async visitRepeatableFormComponentDefinition(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);

    const values = item.model?.config?.value;
    const elementTemplate = item.component?.config?.elementTemplate;
    if (!Array.isArray(values) || !elementTemplate) return;
    const priorScope: PriorRepeatableScope = {
      path: this.formPathHelper.formPath.dataModel,
      values,
      template: elementTemplate,
      parent: this.priorRow,
    };
    for (const [index, rowValue] of values.entries()) {
      this.checkDeadline();
      const rowTemplate = lodash.cloneDeep(elementTemplate);
      this.hydrateRepeatableRow(rowTemplate, rowValue);
      const templateLineage = this.formPathHelper.lineagePathsForRepeatableFieldComponentDefinition(rowTemplate);
      this.priorRow = { scope: priorScope, index };
      try {
        await this.formPathHelper.acceptFormPath(rowTemplate, {
          ...templateLineage,
          formConfig: ['component', ...(templateLineage.formConfig ?? [])],
          dataModel: [...(templateLineage.dataModel ?? []), index],
          angularComponents: [...(templateLineage.angularComponents ?? []), index],
          layout: [...(templateLineage.layout ?? []), index],
        });
      } finally {
        this.priorRow = priorScope.parent;
      }
      this.checkDeadline();
    }
  }

  private previousValue(dataPath: (string | number)[], prior = this.priorRow): unknown {
    if (!prior) return lodash.get(this.previousMetadata, dataPath);
    const { scope, index } = prior;
    // Only checkbox details need a prior row. Other repeatable fields keep
    // their normal validation path without paying for a row comparison.
    scope.matched ??= priorRepeatableRows(
      scope.values,
      scope.parent ? this.previousValue(scope.path, scope.parent) : lodash.get(this.previousMetadata, scope.path),
      () => this.repeatableCheckboxArchiveFields(scope.template),
      this.checkDeadline
    );
    const value = scope.matched.get(index);
    const relativePath = dataPath.slice(scope.path.length + 1);
    return relativePath.length ? lodash.get(value, relativePath) : value;
  }

  private repeatableCheckboxArchiveFields(
    definition: FormComponentDefinitionOutline,
    parent: string[] = []
  ): CheckboxArchiveField[] {
    const path = [...parent, ...FormPathHelper.metadataTokensForComponent(definition)];
    const component = definition.component;
    if (component.class === CheckboxWithDetailsComponentName) {
      const config = component.config as CheckboxWithDetailsFieldComponentConfigOutline | undefined;
      // A failed lookup cannot supply evidence that a particular code is archival.
      if (
        definition.model?.config?.disabled ||
        definition.layout?.config?.disabled ||
        config?.disabled ||
        (config?.vocabRef && config.options === undefined)
      )
        return [];
      const selectable = new Set(
        (config?.options ?? [])
          .filter(option => isSelectableCheckboxOption(option, config?.enabledOptionValues))
          .map(option => option.value)
      );
      return [{ path, selectable }];
    }
    // Recurse only through schema-owned fields. Other metadata is opaque.
    const config = component.config as
      | {
          componentDefinitions?: FormComponentDefinitionOutline[];
          tabs?: FormComponentDefinitionOutline[];
          panels?: FormComponentDefinitionOutline[];
          elementTemplate?: FormComponentDefinitionOutline;
        }
      | undefined;
    switch (component.class) {
      case 'RepeatableComponent': {
        const nested = config?.elementTemplate ? this.repeatableCheckboxArchiveFields(config.elementTemplate) : [];
        return nested.length ? [{ path, nested }] : [];
      }
      case 'GroupComponent':
      case 'QuestionTreeComponent':
      case 'TabContentComponent':
      case 'AccordionPanelComponent':
        return (config?.componentDefinitions ?? []).flatMap(child => this.repeatableCheckboxArchiveFields(child, path));
      case 'TabComponent':
        return (config?.tabs ?? []).flatMap(child => this.repeatableCheckboxArchiveFields(child, path));
      case 'AccordionComponent':
        return (config?.panels ?? []).flatMap(child => this.repeatableCheckboxArchiveFields(child, path));
      default:
        return [];
    }
  }

  /** Populate only schema-owned row controls; submitted objects never become form definitions. */
  private hydrateRepeatableRow(definition: FormComponentDefinitionOutline, parentValue: unknown): void {
    const definitionRecord = definition as unknown as Record<string, unknown>;
    const component = definitionRecord.component as Record<string, unknown> | undefined;
    const model = definitionRecord.model as Record<string, unknown> | undefined;
    const name = typeof definitionRecord.name === 'string' ? definitionRecord.name : '';
    const consumesNamedValue = Boolean(name) && (model !== undefined || component?.class === 'GroupComponent');
    const value =
      consumesNamedValue && parentValue !== null && typeof parentValue === 'object' && !Array.isArray(parentValue)
        ? (parentValue as Record<string, unknown>)[name]
        : parentValue;
    if (model) {
      const config =
        model.config && typeof model.config === 'object' && !Array.isArray(model.config)
          ? (model.config as Record<string, unknown>)
          : {};
      model.config = config;
      config.value = value;
    }
    const componentConfig = component?.config;
    if (!componentConfig || typeof componentConfig !== 'object' || Array.isArray(componentConfig)) return;
    const config = componentConfig as Record<string, unknown>;
    // A nested repeatable owns its elementTemplate expansion when its visitor
    // sees the nested array value.
    if (component.class === 'RepeatableComponent') return;
    for (const key of ['componentDefinitions', 'tabs', 'panels'] as const) {
      const children = config[key];
      if (!Array.isArray(children)) continue;
      for (const child of children) {
        this.hydrateRepeatableRow(child as FormComponentDefinitionOutline, value);
      }
    }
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
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForGroupFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitGroupFieldModelDefinition(_item: GroupFieldModelDefinitionOutline): Promise<void> {}

  override async visitGroupFormComponentDefinition(item: GroupFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Tab  */

  override async visitTabFieldComponentDefinition(item: TabFieldComponentDefinitionOutline): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.tabs ?? []).entries()) {
      // Visit children
      await this.formPathHelper.acceptFormPath(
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
      await this.formPathHelper.acceptFormPath(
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
      await this.formPathHelper.acceptFormPath(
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
      await this.formPathHelper.acceptFormPath(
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

  override async visitTextAreaFieldModelDefinition(_item: TextAreaFieldModelDefinitionOutline): Promise<void> {}

  override async visitTextAreaFormComponentDefinition(item: TextAreaFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Default Layout  */

  override async visitDefaultFieldLayoutDefinition(_item: DefaultFieldLayoutDefinitionOutline): Promise<void> {}

  /* Checkbox Input */

  override async visitCheckboxInputFieldComponentDefinition(
    _item: CheckboxInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitCheckboxInputFieldModelDefinition(
    _item: CheckboxInputFieldModelDefinitionOutline
  ): Promise<void> {}

  override async visitCheckboxInputFormComponentDefinition(
    item: CheckboxInputFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component?.config;
    await this.acceptFormComponentDefinition(
      item,
      config?.booleanMode !== true && (await this.onlyRetiredChoices(item, config, config?.options))
    );
  }

  override async visitCheckboxWithDetailsFormComponentDefinition(
    item: CheckboxWithDetailsFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component.config;
    const model = item.model?.config;
    const layout = item.layout?.config;
    if (model?.disabled || config?.disabled || layout?.disabled) return;
    if (this.transformationOnly && (!this.requiredCheckboxVocabs || !config?.vocabRef)) return;

    const value = model?.value === undefined ? [] : model.value;
    const path = this.formPathHelper.formPath;
    const stored = new Map<string, Record<string, unknown>>();
    const previousRows = this.previousValue(path.dataModel);
    if (Array.isArray(previousRows)) {
      for (const row of previousRows) {
        if (
          typeof row?.value === 'string' &&
          row.details &&
          typeof row.details === 'object' &&
          !Array.isArray(row.details) &&
          !stored.has(row.value)
        ) {
          stored.set(row.value, row.details);
        }
      }
    }
    if (this.requiredCheckboxVocabs) {
      if (
        config?.vocabRef &&
        Array.isArray(value) &&
        (this.checkboxLookupHasValidators(item, value) ||
          value.some(row => typeof row?.value === 'string' && !lodash.isEqual(row.details, stored.get(row.value))))
      ) {
        this.requiredCheckboxVocabs.add(config.vocabRef);
      }
      return;
    }
    const groupLabel = layout?.label ?? item.name;
    const issue = (message: string, rowIndex?: number, option?: string, field?: string) => {
      const suffix = option === undefined ? [] : [checkboxDetailsOptionPath(option), ...(field ? [field] : [])];
      this.validationErrors.push({
        id: field ?? item.name,
        message: groupLabel,
        lineagePaths: buildLineagePaths(path, {
          angularComponents: field ? suffix : [],
          dataModel: rowIndex === undefined ? [] : [rowIndex, ...(field ? ['details', field] : ['value'])],
        }),
        errors: [{ class: 'checkboxWithDetails', message, params: { option, field } }],
      });
    };

    this.validationErrors.push(
      ...(await this.validateFormComponent(item.name ?? '', value, model?.validators, layout?.label, false, item))
    );
    if (!Array.isArray(value)) {
      issue('@validator-error-checkbox-details-shape');
      return;
    }

    const vocabularyUnresolved = !!config?.vocabRef && config.options === undefined;
    if (vocabularyUnresolved) {
      if (this.checkboxLookupHasValidators(item, value)) {
        issue('@validator-error-checkbox-details-lookup-unavailable');
        return;
      }
      // Validation below treats each submitted code as unavailable, so only
      // removals or exact preservation of previously persisted details pass.
    }

    const options = new Map((config?.options ?? []).map(option => [option.value, option]));
    const selected = new Set<string>();
    for (const [index, row] of value.entries()) {
      this.checkDeadline();
      if (
        !row ||
        typeof row.value !== 'string' ||
        !row.value.trim() ||
        !row.details ||
        typeof row.details !== 'object' ||
        Array.isArray(row.details) ||
        Object.keys(row).some(key => key !== 'value' && key !== 'details')
      ) {
        issue('@validator-error-checkbox-details-shape', index);
        continue;
      }
      const option = options.get(row.value);
      const previous = stored.get(row.value);
      const selectable = option && isSelectableCheckboxOption(option, config?.enabledOptionValues);
      if (selected.has(row.value) || (!selectable && !previous)) {
        issue('@validator-error-checkbox-details-option', index, row.value);
        continue;
      }
      selected.add(row.value);

      const fields = checkboxDetailFields(config, row.value);
      const configured = new Set(fields.map(field => field.name));
      const editable = new Set(fields.filter(editableCheckboxDetail).map(field => field.name));
      for (const [name, answer] of Object.entries(row.details)) {
        if (
          (answer !== null && typeof answer !== 'string') ||
          ((!option || !configured.has(name) || (previous && !editable.has(name))) &&
            !(previous && Object.hasOwn(previous, name) && previous[name] === answer) &&
            // The editor may hydrate a configured disabled field with an empty placeholder.
            !(option && configured.has(name) && previous && !Object.hasOwn(previous, name) && answer === null))
        ) {
          issue('@validator-error-checkbox-details-field', index, row.value, name);
        }
      }
      // A retained selection must carry forward every answer the current form can no longer edit.
      if (previous) {
        for (const name of Object.keys(previous)) {
          if ((!option || !editable.has(name)) && !Object.hasOwn(row.details, name)) {
            issue('@validator-error-checkbox-details-field', index, row.value, name);
          }
        }
      }
      if (!option) continue;
      for (const field of fields) {
        if (!editableCheckboxDetail(field) || !field.name) continue;
        const name = field.name;
        const optionPath = checkboxDetailsOptionPath(row.value);
        const lineage = buildLineagePaths(path, {
          dataModel: [index, 'details', name],
          angularComponents: [optionPath, name],
          layout: [optionPath, `${name}-layout`],
        });
        const label = field.layout?.config?.label || field.component.config?.label || name;
        const answer = Object.hasOwn(row.details, name) ? row.details[name] : null;
        this.validationErrors.push(
          ...(await this.validateFormComponent(
            name,
            answer,
            field.model?.config?.validators,
            `${label} — ${option.label}`,
            false,
            field,
            lineage
          ))
        );
      }
    }
  }

  private checkboxLookupHasValidators(
    item: CheckboxWithDetailsFormComponentDefinitionOutline,
    rows: readonly { value?: unknown }[]
  ): boolean {
    return (
      this.validatorSupport.isValidatorEnabled(this.form.validationGroups ?? {}, this.enabledValidationGroups, {
        class: 'checkboxWithDetails',
      }) ||
      this.enabledValidators(item.model?.config?.validators).length > 0 ||
      rows.some(
        row =>
          typeof row?.value === 'string' &&
          checkboxDetailFields(item.component.config, row.value).some(
            field => editableCheckboxDetail(field) && this.enabledValidators(field.model?.config?.validators).length > 0
          )
      )
    );
  }

  /* Question Tree */

  override async visitQuestionTreeFieldComponentDefinition(
    item: QuestionTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForQuestionTreeFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitQuestionTreeFieldModelDefinition(_item: QuestionTreeFieldModelDefinitionOutline): Promise<void> {}

  override async visitQuestionTreeFormComponentDefinition(
    item: QuestionTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Checkbox Tree */

  override async visitCheckboxTreeFieldComponentDefinition(
    _item: CheckboxTreeFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitCheckboxTreeFieldModelDefinition(_item: CheckboxTreeFieldModelDefinitionOutline): Promise<void> {}

  override async visitCheckboxTreeFormComponentDefinition(
    item: CheckboxTreeFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component?.config;
    await this.acceptFormComponentDefinition(item, await this.onlyRetiredChoices(item, config, config?.treeData, true));
  }

  override async visitRecordSelectorFieldComponentDefinition(
    _item: RecordSelectorFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRecordSelectorFieldModelDefinition(
    _item: RecordSelectorFieldModelDefinitionOutline
  ): Promise<void> {}

  override async visitRecordSelectorFormComponentDefinition(
    item: RecordSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Dropdown Input */

  override async visitDropdownInputFieldComponentDefinition(
    _item: DropdownInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDropdownInputFieldModelDefinition(
    _item: DropdownInputFieldModelDefinitionOutline
  ): Promise<void> {}

  override async visitDropdownInputFormComponentDefinition(
    item: DropdownInputFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component?.config;
    await this.acceptFormComponentDefinition(item, await this.onlyRetiredChoices(item, config, config?.options));
  }

  /* Typeahead Input */

  override async visitTypeaheadInputFieldComponentDefinition(
    item: TypeaheadInputFieldComponentDefinitionOutline
  ): Promise<void> {
    if (this.requiredCheckboxVocabs) return;
    const configErrors: FormValidatorSummaryErrors['errors'] = [];
    const config = item.config as TypeaheadInputPermissiveFieldComponentConfigOutline | undefined;
    const sourceType = String(config?.sourceType ?? '');

    if (!sourceType || !['static', 'vocabulary', 'namedQuery', 'external', 'service'].includes(sourceType)) {
      configErrors.push({
        class: 'typeaheadSourceType',
        message: '@validator-error-typeahead-source-type',
        params: { sourceType },
      });
    }

    if (sourceType === 'static' && (!Array.isArray(config?.staticOptions) || config.staticOptions.length === 0)) {
      configErrors.push({
        class: 'typeaheadStaticOptions',
        message: '@validator-error-typeahead-static-options',
        params: { sourceType },
      });
    }
    if (sourceType === 'vocabulary' && !String(config?.vocabRef ?? '').trim()) {
      configErrors.push({
        class: 'typeaheadVocabRef',
        message: '@validator-error-typeahead-vocab-ref',
        params: { sourceType },
      });
    }
    if (sourceType === 'namedQuery' && !String(config?.queryId ?? '').trim()) {
      configErrors.push({
        class: 'typeaheadQueryId',
        message: '@validator-error-typeahead-query-id',
        params: { sourceType },
      });
    }
    const serviceId = String((config as Record<string, unknown> | undefined)?.['serviceId'] ?? '').trim();
    if (sourceType === 'service' && !serviceId) {
      configErrors.push({
        class: 'typeaheadServiceId',
        message: '@validator-error-typeahead-service-id',
        params: { sourceType },
      });
    }
    if (sourceType === 'external' && !String(config?.provider ?? '').trim()) {
      configErrors.push({
        class: 'typeaheadProvider',
        message: '@validator-error-typeahead-provider',
        params: { sourceType },
      });
    }
    if (config?.multiSelect === true) {
      configErrors.push({
        class: 'typeaheadMultiSelect',
        message: '@validator-error-typeahead-multi-select-unsupported',
        params: { multiSelect: true },
      });
    }

    if (configErrors.length > 0) {
      this.validationErrors.push({
        id: String(
          this.formPathHelper.formPath.angularComponents?.[this.formPathHelper.formPath.angularComponents.length - 1] ??
            ''
        ),
        message: item?.config?.label ?? 'TypeaheadInput configuration',
        errors: configErrors,
        lineagePaths: buildLineagePaths(this.formPathHelper.formPath),
      });
    }
  }

  override async visitTypeaheadInputFieldModelDefinition(
    _item: TypeaheadInputFieldModelDefinitionOutline
  ): Promise<void> {}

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
    _item: RichTextEditorFieldModelDefinitionOutline
  ): Promise<void> {}

  private sanitizeRichTextValue(item: RichTextEditorFormComponentDefinitionOutline): void {
    if (this.requiredCheckboxVocabs) return;
    const value = item.model?.config?.value;
    if (typeof value !== 'string' || !value) {
      return;
    }

    const sanitized = this.html.sanitizeWithProfile(value, 'html');
    // TODO: Validating this way that the html/markdown content has been sanitized is likely to be brittle
    // Initial implementation is to silently sanitize and warn, but may want to change to rejecting the content in future if sanitization issues are common.
    // This will likely need to hook more into domPurify to be more robust to detect when it is sanitizing content.
    // When we do this, we should also consider how to best report the issue to the user so they can fix their content - e.g. include details of what is not allowed in the error message.
    if (this.normalizeHtmlForComparison(sanitized) === this.normalizeHtmlForComparison(value)) {
      return;
    }

    const mode = this.html.htmlSanitizationMode();

    const componentName = String(
      this.formPathHelper.formPath.angularComponents?.[this.formPathHelper.formPath.angularComponents.length - 1] ??
        'Rich text content'
    );

    if (mode === 'reject') {
      // Report validation error, do NOT mutate
      if (!this.transformationOnly) {
        this.validationErrors.push({
          id: componentName,
          message: componentName,
          errors: [
            {
              class: 'htmlUnsafe',
              message: '@validator-error-html-unsafe',
              params: { actual: value },
            },
          ],
          lineagePaths: buildLineagePaths(this.formPathHelper.formPath),
        });
      }
    } else {
      // Default: sanitize before validators and report through the typed
      // transformation channel, never through an ordinary validator class.
      if (item.model?.config) {
        item.model.config.value = sanitized;
      }
      const dataModelPath = this.formPathHelper.formPath.dataModel;
      this.transformations.push({
        kind: 'rich-html-sanitized',
        dataModelPath,
        sourceValue: value,
        value: sanitized,
        advisorySummary: {
          id: componentName,
          message: componentName,
          errors: [
            {
              class: 'htmlSanitized',
              message: '@validator-warning-html-sanitized',
              params: {},
            },
          ],
          lineagePaths: buildLineagePaths(this.formPathHelper.formPath),
        },
      });
    }
  }

  override async visitRichTextEditorFormComponentDefinition(
    item: RichTextEditorFormComponentDefinitionOutline
  ): Promise<void> {
    this.sanitizeRichTextValue(item);
    await this.acceptFormComponentDefinition(item);
  }

  /* Map */

  override async visitMapFieldComponentDefinition(item: MapFieldComponentDefinitionOutline): Promise<void> {
    const configErrors: FormValidatorSummaryErrors['errors'] = [];
    const enabledModes = Array.isArray(item.config?.enabledModes) ? item.config?.enabledModes : [];
    const validModes: MapDrawingMode[] = ['point', 'polygon', 'linestring', 'rectangle', 'circle', 'select'];
    const invalidModes = enabledModes.filter(mode => !validModes.includes(mode));
    if (invalidModes.length > 0) {
      configErrors.push({
        class: 'mapEnabledModes',
        message: '@validator-error-map-enabled-modes',
        params: { invalidModes },
      });
    }
    if (configErrors.length > 0) {
      this.validationErrors.push({
        id: String(
          this.formPathHelper.formPath.angularComponents?.[this.formPathHelper.formPath.angularComponents.length - 1] ??
            ''
        ),
        message: item?.config?.label ?? 'MapComponent configuration',
        errors: configErrors,
        lineagePaths: buildLineagePaths(this.formPathHelper.formPath),
      });
    }
  }

  override async visitMapFieldModelDefinition(_item: MapFieldModelDefinitionOutline): Promise<void> {}

  override async visitMapFormComponentDefinition(item: MapFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* File Upload */

  override async visitFileUploadFieldComponentDefinition(
    _item: FileUploadFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitFileUploadFieldModelDefinition(_item: FileUploadFieldModelDefinitionOutline): Promise<void> {}

  override async visitFileUploadFormComponentDefinition(item: FileUploadFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  override async visitPDFListFieldComponentDefinition(_item: PDFListFieldComponentDefinitionOutline): Promise<void> {}

  override async visitPDFListFieldModelDefinition(_item: PDFListFieldModelDefinitionOutline): Promise<void> {}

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

  override async visitDataLocationFieldModelDefinition(_item: DataLocationFieldModelDefinitionOutline): Promise<void> {}

  override async visitDataLocationFormComponentDefinition(
    item: DataLocationFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  // Validation is intentionally empty because there is no persisted refresh
  // value to validate.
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
  ): Promise<void> {}

  override async visitPublishDataLocationSelectorFormComponentDefinition(
    item: PublishDataLocationSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Radio Input */

  override async visitRadioInputFieldComponentDefinition(
    _item: RadioInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitRadioInputFieldModelDefinition(_item: RadioInputFieldModelDefinitionOutline): Promise<void> {}

  override async visitRadioInputFormComponentDefinition(item: RadioInputFormComponentDefinitionOutline): Promise<void> {
    const config = item.component?.config;
    await this.acceptFormComponentDefinition(item, await this.onlyRetiredChoices(item, config, config?.options));
  }

  private async onlyRetiredChoices(
    item: FormComponentDefinitionOutline,
    config: { inlineVocab?: boolean; vocabRef?: string; historicalVocabMode?: string } | undefined,
    options: unknown,
    tree = false
  ): Promise<boolean> {
    if (this.transformationOnly || !item.model?.config?.validators?.length) return false;
    const selected = choiceSelectionCodes(item.model.config.value, tree);
    if (!selected.length) return false;
    const retired = disabledChoiceCodes(options, tree);
    const vocab =
      config?.historicalVocabMode === 'disable' && (config.inlineVocab || tree) ? config.vocabRef : undefined;
    for (const code of new Set(selected)) {
      const keys = tree ? checkboxTreeSelectionKeys(code) : [code];
      if (keys.some(key => retired.includes(key))) continue;
      if (!vocab || !this.isDisabledVocabularyChoice) return false;
      let historical = false;
      for (const key of keys) {
        if (typeof key === 'string' && (await this.isDisabledVocabularyChoice(vocab, key))) {
          historical = true;
          break;
        }
      }
      if (!historical) return false;
    }
    return true;
  }

  /* Date Input */

  override async visitDateInputFieldComponentDefinition(
    _item: DateInputFieldComponentDefinitionOutline
  ): Promise<void> {}

  override async visitDateInputFieldModelDefinition(_item: DateInputFieldModelDefinitionOutline): Promise<void> {}

  override async visitDateInputFormComponentDefinition(item: DateInputFormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormComponentDefinition(item);
  }

  /* Shared */

  protected createFormControlFromRecordValue(recordValue: unknown): FormValidatorControl {
    // Validators see the same raw object or array shape as Angular's AbstractControl.value.
    return new SimpleServerFormValidatorControl(recordValue);
  }

  protected async acceptFormComponentDefinition(item: FormComponentDefinitionOutline, isChoiceDisabled = false) {
    if (!this.transformationOnly) {
      const validationErrors = await this.validateFormComponent(
        item?.name ?? '',
        item?.model?.config?.value,
        item?.model?.config?.validators,
        item?.layout?.config?.label,
        isChoiceDisabled,
        item
      );
      this.validationErrors.push(...validationErrors);
    }
    await this.formPathHelper.acceptFormComponentDefinition(item);
  }

  protected async validateFormComponent(
    itemName: string,
    value: unknown,
    validators?: FormValidatorConfig[],
    message?: string,
    isChoiceDisabled = false,
    item?: FormComponentDefinitionOutline,
    lineage = this.formPathHelper.formPath
  ): Promise<FormValidatorSummaryErrors[]> {
    const createFormValidatorFns = this.validatorSupport.createFormValidatorInstancesFromMapping;

    const result: FormValidatorSummaryErrors[] = [];
    if (Array.isArray(validators) && validators.length > 0) {
      // Select the validators for this pass before preparing executable
      // configuration. In particular, an advisory-only JSONata expression
      // must not compile or execute during the blocking pass.
      let filteredValidators = this.enabledValidators(validators);

      if (item && validators.some(rule => Object.hasOwn(rule, 'requiredWhen') && rule.class === 'required')) {
        const active = new Set(filteredValidators);
        const skipped = new Set<FormValidatorConfig>();
        const lineagePaths = buildLineagePaths(this.formPathHelper.formPath);
        const target = JSON.stringify(lineagePaths.dataModel);
        const supportedTarget =
          lineagePaths.dataModel.length > 0 && !lineagePaths.formConfig.includes('elementTemplate');
        validators.forEach((rule, index) => {
          if (rule.class !== 'required' || !isActiveRequiredRule(rule) || !Object.hasOwn(rule, 'requiredWhen')) return;
          const status = !active.has(rule)
            ? 'group-excluded'
            : evaluateRequiredWhen(rule.requiredWhen, path => {
                if (!supportedTarget) return undefined;
                this.conditionSources ??= requiredConditionSources(
                  this.form,
                  this.conditionContext?.roles ?? new Set(),
                  this.conditionContext?.metadata
                );
                const key = JSON.stringify(path);
                return key === target ? undefined : this.conditionSources.get(key);
              });
          this.requiredConditions.push({ lineagePaths, index, status });
          if (status === 'skipped') skipped.add(rule);
        });
        filteredValidators = filteredValidators.filter(rule => !skipped.has(rule));
      }

      // ensure jsonata-expression validators can be evaluated
      this.validatorSupport.assignJsonataEvaluators(filteredValidators, (validator: FormValidatorConfig): unknown => {
        const expr = validator?.config?.['expression']?.toString() ?? '';
        return this.jsonataEvaluatorFactory(currentFormValidatorExpression(expr));
      });

      const formValidatorFns = createFormValidatorFns(this.validatorDefinitionsMap, filteredValidators);
      const recordFormControl = isChoiceDisabled
        ? new SimpleServerFormValidatorControl(value, true)
        : this.createFormControlFromRecordValue(value);
      const summaryErrors: FormValidatorSummaryErrors = {
        id: typeof itemName === 'string' && itemName.length > 0 ? itemName : null,
        message: typeof message === 'string' && message.length > 0 ? message : null,
        errors: [],
        lineagePaths: buildLineagePaths(lineage),
      };

      // async
      for (const formValidatorFn of formValidatorFns.asyncDefs) {
        this.checkDeadline();
        const funcResult = await formValidatorFn(recordFormControl);
        this.checkDeadline();
        const compErrors = this.validatorSupport.getFormValidatorComponentErrors(funcResult);
        summaryErrors.errors.push(...compErrors);
      }

      // sync
      for (const formValidatorFn of formValidatorFns.syncDefs) {
        this.checkDeadline();
        const funcResult = formValidatorFn(recordFormControl);
        this.checkDeadline();
        const compErrors = this.validatorSupport.getFormValidatorComponentErrors(funcResult);
        summaryErrors.errors.push(...compErrors);
      }

      // add the summary only if there are errors
      if (summaryErrors.errors.length > 0) {
        result.push(summaryErrors);
      }
    }

    return result;
  }

  private enabledValidators(validators: FormValidatorConfig[] = []): FormValidatorConfig[] {
    const groups = this.form.validationGroups ?? {};
    return this.validatorSupport
      .enabledValidators(groups, this.enabledValidationGroups, validators)
      .filter(validator => !this.isValidatorExclusiveToGroups(groups, validator));
  }

  private isValidatorExclusiveToGroups(
    availableGroups: NonNullable<FormConfigOutline['validationGroups']>,
    validator: FormValidatorConfig
  ): boolean {
    if (this.excludedOnlyValidationGroups.length === 0) return false;
    this.validatorSupport.checkValidationGroups(availableGroups, validator.groups?.include ?? []);
    this.validatorSupport.checkValidationGroups(availableGroups, validator.groups?.exclude ?? []);
    return isAdvisoryOnlyValidator(availableGroups, validator, this.excludedOnlyValidationGroups);
  }

  private normalizeHtmlForComparison(value: string): string {
    return value.replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
  }
}
