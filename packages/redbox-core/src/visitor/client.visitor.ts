import {
  CheckboxWithDetailsComponentName,
  type CheckboxWithDetailsFormComponentDefinitionOutline,
  type CheckboxWithDetailsFieldComponentDefinitionOutline,
  type CheckboxWithDetailsFieldModelDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { hydratedName, selectionPropertyNames } from '../utilities/FormEditProjection.js';
import { projectViewMetadata } from '../ViewFormMetadata.js';
import {
  allowsFormMode,
  allowsFormRoles,
  formArrangementPath,
  formRoleAccess,
  readGeneratedRulePair,
  ruleValueKind,
  transformedRuleSource,
  type ProjectedViewRuleData,
  type RuleValueKind,
  type TransformedRuleSource,
} from '@researchdatabox/sails-ng-common';
import { walkFormConfig } from '../forms/FormConfigLint.js';
import { generatedRulePairStart, isRuleDataCondition, ruleDataReferences } from '../forms/FormConfigRules.js';
import lodash from 'lodash';
import type { FormConfigOutline } from '@researchdatabox/sails-ng-common';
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
import type {
  RepeatableElementFieldLayoutDefinitionOutline,
  RepeatableFieldComponentDefinitionOutline,
  RepeatableFieldModelDefinitionOutline,
  RepeatableFormComponentDefinitionOutline,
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
import { ActionRowLayoutName } from '@researchdatabox/sails-ng-common';
import {
  CheckboxInputComponentName,
  type CheckboxInputFieldComponentDefinitionOutline,
  type CheckboxInputFieldModelDefinitionOutline,
  type CheckboxInputFormComponentDefinitionOutline,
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
import {
  DropdownInputComponentName,
  type DropdownInputFieldComponentDefinitionOutline,
  type DropdownInputFieldModelDefinitionOutline,
  type DropdownInputFormComponentDefinitionOutline,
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
import {
  RadioInputComponentName,
  type RadioInputFieldComponentDefinitionOutline,
  type RadioInputFieldModelDefinitionOutline,
  type RadioInputFormComponentDefinitionOutline,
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
import type { FormConstraintConfig } from '@researchdatabox/sails-ng-common';
import type { AvailableFormComponentDefinitionOutlines } from '@researchdatabox/sails-ng-common';
import type { FormComponentDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type { FieldComponentDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type { FieldModelDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type { FieldLayoutDefinitionOutline } from '@researchdatabox/sails-ng-common';
import type {
  RecordMetadataRetrieverFieldComponentDefinitionOutline,
  RecordMetadataRetrieverFormComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import type { ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { FormConfig } from '@researchdatabox/sails-ng-common';
import { FormConfigVisitor } from '@researchdatabox/sails-ng-common';
import type { FormModesConfig } from '@researchdatabox/sails-ng-common';
import { FormPathHelper } from '@researchdatabox/sails-ng-common';
import { isTypeWithComponentDefinitions } from '@researchdatabox/sails-ng-common';
import { JsonTypeDefSchemaFormConfigVisitor } from './json-type-def.visitor.js';
import { guessType } from '@researchdatabox/sails-ng-common';
import { FormOverride } from '@researchdatabox/sails-ng-common';
import { GroupFieldComponentName } from '@researchdatabox/sails-ng-common';
import { RepeatableComponentName } from '@researchdatabox/sails-ng-common';
import { QuestionTreeComponentName } from '@researchdatabox/sails-ng-common';

/**
 * Visit each form config class type and build the form config for the client-side.
 *
 * This visitor performs the tasks to make the form config suitable for the client:
 * - remove fields with constraints that are not met by the provided formMode or userRoles
 * - process expressions, as these must be retrieved by the client separately
 * - remove fields that have value 'undefined'
 * - remove repeatable.model.config.value items that have no matching component
 * - remove repeatable.elementTemplate.model.config.newEntryValue items that have no matching component
 *
 * TODO: future improvements to the client form config visitor:
 *  - use the field component config property 'defaultComponentCssClasses' to set the component css classes, then remove the property
 *  - use the form config property 'defaultLayoutComponent' to set the default layout, then remove the property
 *  - use the form config property 'defaultComponentConfig' to set the default component config, then remove the property
 *  - use the various 'viewCssClasses' and 'editCssClasses' to set the css classes depending on the form mode, then remove these properties
 *  - use the various 'wrapperCssClasses' and 'hostCssClasses' to set the css classes in the relevant config, then remove these properties??
 */
export class ClientFormConfigVisitor extends FormConfigVisitor {
  protected override logName = 'ClientFormConfigVisitor';

  private clientFormConfig: FormConfigOutline;
  private formMode: FormModesConfig;
  private formModeProvided: boolean;
  private userRoles: string[];
  private reusableFormDefs: ReusableFormDefinitions;
  private relatedViewPhase?: 'defer' | 'complete';

  private constraintPath: FormConstraintConfig[];

  private formPathHelper: FormPathHelper;
  private formOverride: FormOverride;

  constructor(logger: ILogger) {
    super(logger);

    this.clientFormConfig = new FormConfig();
    this.formMode = 'view';
    this.formModeProvided = false;
    this.userRoles = [];
    this.reusableFormDefs = {};

    this.constraintPath = [];

    this.formPathHelper = new FormPathHelper(logger, this, path => {
      for (let length = path.length; length > 0; length--) {
        const definition = lodash.get(this.clientFormConfig, path.slice(0, length));
        const pointer = definition?.previewDefinition?.pointer;
        if (typeof pointer === 'string') return pointer;
      }
      return path.length ? '/' + path.join('/') : '';
    });
    this.formOverride = new FormOverride(logger);
  }

  /**
   * Start the visitor.
   *
   * Note that `options.form` will be modified, and is the same as the return value.
   * It is implemented this way because the class instance methods are needed and functions are not cloned.
   *
   * @param options Configure the visitor.
   * @param options.form The constructed form.
   * @param options.formMode The currently active form mode.
   * @param options.userRoles The current user's roles.
   */
  async start(options: {
    form: FormConfigOutline;
    formMode?: FormModesConfig;
    userRoles?: string[];
    reusableFormDefs?: ReusableFormDefinitions;
    deferRelatedViewTransforms?: boolean;
    beforeViewTransforms?: (form: FormConfigOutline) => void;
    captureRuleBindings?: (bindings: Map<string, RuleValueKind[]>) => void;
  }) {
    this.clientFormConfig = options.form;
    this.formMode = options.formMode ?? 'view';
    this.formModeProvided = options.formMode !== undefined;
    this.userRoles = options.userRoles ?? [];
    this.reusableFormDefs = options.reusableFormDefs ?? {};
    this.relatedViewPhase = options.deferRelatedViewTransforms ? 'defer' : undefined;

    this.constraintPath = [];
    this.formPathHelper.reset();

    await this.clientFormConfig.accept(this);
    options.beforeViewTransforms?.(this.clientFormConfig);
    this.applyPostPruningViewModeTransforms();
    this.projectRules(options.captureRuleBindings);
    return this.clientFormConfig;
  }

  private projectRules(captureBindings?: (bindings: Map<string, RuleValueKind[]>) => void): void {
    const view = this.formModeProvided && this.formMode === 'view';
    const paths = new Map<string, (string | null)[]>();
    const bindings = new Map<
      string,
      Array<{ kind: RuleValueKind; display?: TransformedRuleSource[typeof transformedRuleSource] }>
    >();
    const owners: AvailableFormComponentDefinitionOutlines[] = [];
    walkFormConfig(this.clientFormConfig as unknown as Record<string, unknown>, (item, at, slot) => {
      if (!slot) return;
      const node = item as unknown as AvailableFormComponentDefinitionOutlines & TransformedRuleSource;
      const display = node[transformedRuleSource];
      if (view || captureBindings) {
        const parent = at.replace(
          /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/,
          ''
        );
        const path = formArrangementPath(
          paths.get(parent) ?? [],
          {
            name: node.name,
            component: node.component,
            model: display || node.model,
          },
          slot === 'elementTemplate'
        );
        paths.set(at, path);
        const kind = display?.kind ?? (node.model && ruleValueKind(node));
        if (kind && path.length && !path.includes(null)) {
          const key = JSON.stringify(path);
          const matches = bindings.get(key) ?? [];
          matches.push({ kind, display });
          bindings.set(key, matches);
        }
      }
      delete node[transformedRuleSource];
      delete item.generatedRulePairs;
      if (node.expressions?.length) owners.push(node);
    });
    captureBindings?.(new Map([...bindings].map(([key, matches]) => [key, matches.map(match => match.kind)])));

    const viewData: Record<string, unknown> = Object.create(null);
    const retainAnswer = (path: string[]) => {
      const matches = bindings.get(JSON.stringify(path));
      const display = matches?.length === 1 && matches[0].display;
      if (!display || display.value === undefined) return;
      let branch = viewData;
      for (const segment of path.slice(0, -1)) {
        branch[segment] ??= Object.create(null);
        branch = branch[segment] as Record<string, unknown>;
      }
      branch[path[path.length - 1]] = display.value;
    };
    for (const node of owners) {
      const rules = node.expressions!;
      const pairs: number[] = [];
      const retained: typeof rules = [];
      for (let index = 0; index < rules.length; index++) {
        const rule = rules[index] as (typeof rules)[number] & { [generatedRulePairStart]?: true };
        const pair = rule[generatedRulePairStart] && readGeneratedRulePair(rules, index, undefined, true);
        if (pair) {
          const partner = rules[++index];
          if (view && (pair.editOnly || pair.effect === 'read-only-when')) continue;
          if (view) pair.conditions.forEach(condition => retainAnswer(condition.path));
          pairs.push(retained.length);
          retained.push(rule, partner);
        } else if (!view || rule.config.runInView !== false) {
          if (
            view &&
            'target' in rule.config &&
            ['field.visible', 'layout.visible'].includes(rule.config.target ?? '')
          ) {
            for (const expression of [
              isRuleDataCondition(rule.config.conditionKind) ? rule.config.condition : undefined,
              rule.config.template,
            ]) {
              if (!expression) continue;
              try {
                ruleDataReferences(expression).paths.forEach(retainAnswer);
              } catch {
                /* Template compilation reports the invalid expression. */
              }
            }
          }
          retained.push(rule);
        }
      }
      if (retained.length) node.expressions = retained;
      else delete node.expressions;
      if (pairs.length) Object.assign(node, { generatedRulePairs: pairs });
    }
    if (Object.keys(viewData).length) (this.clientFormConfig as ProjectedViewRuleData).viewRuleData = viewData;
  }

  /** Finish deferred fields without visiting already-rendered custom view widgets again. */
  completeRelatedViewTransforms(): void {
    this.relatedViewPhase = 'complete';
    this.applyPostPruningViewModeTransforms();
    this.relatedViewPhase = undefined;
  }

  protected applyPostPruningViewModeTransforms(): void {
    if (this.formMode !== 'view' || !this.formModeProvided) {
      return;
    }
    if (!Array.isArray(this.clientFormConfig.componentDefinitions)) {
      return;
    }
    this.clientFormConfig.componentDefinitions = this.applyPostPruningTransforms(
      this.clientFormConfig.componentDefinitions
    );
    this.clientFormConfig.componentDefinitions.forEach(item => this.pruneRetainedViewGroupValues(item));
  }

  private pruneRetainedViewGroupValues(item: AvailableFormComponentDefinitionOutlines): void {
    const config = item.component?.config as
      | {
          componentDefinitions?: AvailableFormComponentDefinitionOutlines[];
          tabs?: AvailableFormComponentDefinitionOutlines[];
          panels?: AvailableFormComponentDefinitionOutlines[];
          elementTemplate?: AvailableFormComponentDefinitionOutlines;
        }
      | undefined;
    if (item.component?.class === GroupFieldComponentName) {
      const group = item as GroupFormComponentDefinitionOutline;
      const value = group.model?.config?.value;
      if (group.model?.config) {
        if (
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          ![Object.prototype, null].includes(Object.getPrototypeOf(value))
        ) {
          delete group.model.config.value;
        } else {
          // Retained groups also deliver a model. Filter it through the final view
          // definitions, including children that have become ContentComponents.
          group.model.config.value = projectViewMetadata(value, {
            componentDefinitions: config?.componentDefinitions ?? [],
          });
        }
      }
    }
    [...(config?.componentDefinitions ?? []), ...(config?.tabs ?? []), ...(config?.panels ?? [])].forEach(child =>
      this.pruneRetainedViewGroupValues(child)
    );
    if (config?.elementTemplate) this.pruneRetainedViewGroupValues(config.elementTemplate);
  }

  protected applyPostPruningTransforms(
    items: AvailableFormComponentDefinitionOutlines[]
  ): AvailableFormComponentDefinitionOutlines[] {
    return items
      .filter(item => !this.isExplicitlyDisallowedByFormMode(item))
      .map(item => {
        const result = this.applyPostPruningTransformToComponent(item);
        if (!(this.relatedViewPhase === 'defer' && this.isDeferredRelatedView(result))) {
          this.removeServerOnlyProperties(result);
        }
        return result;
      });
  }

  protected isExplicitlyDisallowedByFormMode(item: AvailableFormComponentDefinitionOutlines): boolean {
    const allowModes = item?.constraints?.allowModes;
    return (
      item?.constraints?.denyModes?.includes(this.formMode) === true ||
      (Array.isArray(allowModes) && allowModes.length > 0 && !allowModes.includes(this.formMode))
    );
  }

  protected applyPostPruningTransformToComponent(
    item: AvailableFormComponentDefinitionOutlines
  ): AvailableFormComponentDefinitionOutlines {
    const deferred = this.isDeferredRelatedView(item);
    if ((this.relatedViewPhase === 'defer' && deferred) || (this.relatedViewPhase === 'complete' && !deferred)) {
      this.applyPostPruningTransformsToNestedChildren(item);
      return item;
    }
    if (this.relatedViewPhase === 'complete' && deferred) {
      const overrides = item.overrides as Record<string, any> | undefined;
      const original = overrides?.__relatedViewOriginal;
      if (overrides) {
        delete overrides.__relatedViewOriginal;
        const hidden =
          (item.component.config as { visible?: boolean; type?: string })?.visible === false &&
          (item.component.config as { type?: string })?.type === 'hidden';
        const visibleInputIdentity =
          original?.component === item.component.class &&
          !hidden &&
          !['GroupComponent', 'RepeatableComponent'].includes(item.component.class);
        if (original && !visibleInputIdentity) overrides.formModeClasses.view = original;
        else delete overrides.formModeClasses?.view;
        // View-only declarations must not keep visible edit controls for linked
        // display fields. Explicit hidden carriers and custom widgets remain valid.
        overrides.__forceViewTransform = true;
      }
      delete (item.component.config as Record<string, unknown>).relatedViewPreserved;
    }
    const className = item?.component?.class;
    const shouldSkipActionRowGroupTransform =
      className === GroupFieldComponentName && item?.layout?.class === ActionRowLayoutName;
    const hasExplicitViewTransform = item?.overrides?.formModeClasses?.view !== undefined;
    const hasDefaultViewTransform = this.formOverride.hasDefaultViewTransform(className);
    const shouldTransformInlineVocabOption = this.isInlineVocabOptionComponent(item);
    const shouldTransform =
      !shouldSkipActionRowGroupTransform &&
      (hasDefaultViewTransform || hasExplicitViewTransform || shouldTransformInlineVocabOption);
    const shouldSkipViewTransform =
      className !== CheckboxWithDetailsComponentName && this.hasExplicitAllowedMode(item, 'view');

    if (shouldTransform) {
      if (shouldSkipViewTransform && !hasExplicitViewTransform) {
        this.removeServerOnlyProperties(item);
        this.applyPostPruningTransformsToNestedChildrenWithoutElementTemplate(item);
        return item;
      }

      const transformed = this.formOverride.applyOverrideTransform(item, this.formMode, {
        phase: 'client',
        reusableFormDefs: this.reusableFormDefs,
      }) as AvailableFormComponentDefinitionOutlines;
      this.processFormComponentDefinition(transformed);
      this.applyPostPruningTransformsToNestedChildren(transformed);
      this.removeServerOnlyProperties(transformed);
      return transformed;
    }

    this.applyPostPruningTransformsToNestedChildren(item);
    this.removeServerOnlyProperties(item);
    return item;
  }

  private isDeferredRelatedView(item: AvailableFormComponentDefinitionOutlines): boolean {
    return (item.component?.config as Record<string, unknown> | undefined)?.relatedViewPreserved === true;
  }

  protected isInlineVocabOptionComponent(item: AvailableFormComponentDefinitionOutlines): boolean {
    const className = item?.component?.class;
    const componentConfig = item?.component?.config as { inlineVocab?: boolean } | undefined;
    return (
      componentConfig?.inlineVocab === true &&
      (className === DropdownInputComponentName ||
        className === CheckboxInputComponentName ||
        className === RadioInputComponentName)
    );
  }

  protected hasExplicitAllowedMode(item: AvailableFormComponentDefinitionOutlines, mode: FormModesConfig): boolean {
    const overrides = item?.overrides as Record<string, unknown> | undefined;
    if (overrides?.__forceViewTransform === true) {
      return false;
    }
    const allowModes = item?.constraints?.allowModes;
    return Array.isArray(allowModes) && allowModes.includes(mode);
  }

  protected applyPostPruningTransformsToNestedChildren(item: AvailableFormComponentDefinitionOutlines): void {
    const config = item?.component?.config as Record<string, unknown> | undefined;
    if (!config) {
      return;
    }

    if (Array.isArray(config.componentDefinitions)) {
      config.componentDefinitions = this.applyPostPruningTransforms(
        config.componentDefinitions as AvailableFormComponentDefinitionOutlines[]
      );
    }
    if (Array.isArray(config.tabs)) {
      config.tabs = this.applyPostPruningTransforms(config.tabs as AvailableFormComponentDefinitionOutlines[]);
    }
    if (Array.isArray(config.panels)) {
      config.panels = this.applyPostPruningTransforms(config.panels as AvailableFormComponentDefinitionOutlines[]);
    }
    if (config.elementTemplate) {
      config.elementTemplate = this.applyPostPruningTransformToComponent(
        config.elementTemplate as AvailableFormComponentDefinitionOutlines
      );
    }
  }

  protected applyPostPruningTransformsToNestedChildrenWithoutElementTemplate(
    item: AvailableFormComponentDefinitionOutlines
  ): void {
    const config = item?.component?.config as Record<string, unknown> | undefined;
    if (!config) {
      return;
    }
    if (Array.isArray(config.componentDefinitions)) {
      config.componentDefinitions = this.applyPostPruningTransforms(
        config.componentDefinitions as AvailableFormComponentDefinitionOutlines[]
      );
    }
    if (Array.isArray(config.tabs)) {
      config.tabs = this.applyPostPruningTransforms(config.tabs as AvailableFormComponentDefinitionOutlines[]);
    }
    if (Array.isArray(config.panels)) {
      config.panels = this.applyPostPruningTransforms(config.panels as AvailableFormComponentDefinitionOutlines[]);
    }
    if (config.elementTemplate) {
      const et = config.elementTemplate as AvailableFormComponentDefinitionOutlines;
      const etViewOverride = (
        et as { overrides?: { formModeClasses?: Record<string, { component?: string; template?: string }> } }
      )?.overrides?.formModeClasses?.view;
      const etClassName = et?.component?.class;
      const etIsIdentity = etViewOverride?.component === etClassName;
      const etHasExplicitTransform =
        !etIsIdentity &&
        ((typeof etViewOverride?.template === 'string' && etViewOverride.template.trim().length > 0) ||
          etViewOverride?.component !== undefined);
      const etShouldTransform = etHasExplicitTransform;
      if (etShouldTransform) {
        const transformed = this.formOverride.applyOverrideTransform(et, this.formMode, {
          phase: 'client',
          reusableFormDefs: this.reusableFormDefs,
        });
        config.elementTemplate = transformed;
        this.removeServerOnlyProperties(transformed);
      } else {
        this.removeServerOnlyProperties(et);
        this.applyPostPruningTransformsToNestedChildren(et);
      }
    }
  }

  override async visitFormConfig(item: FormConfigOutline): Promise<void> {
    // Operation policy contains server-only role and validation-group internals.
    // Authorized discovery is exposed through a separate safe contract.
    delete item.validationOperations;

    // Behaviours follow the same client-delivery pattern as expressions:
    // compile JSONata on the server, strip raw source from the delivered config,
    // and leave marker flags so the Angular runtime knows which compiled keys to
    // evaluate. JSONPointer conditions remain inline because they are cheap and
    // already executable in the browser without compiled assets.
    //
    // This intentionally only strips the built-in behaviour templates defined
    // in the implementation plan. Future extensibility would likely move this
    // to a more generic registry-driven mechanism.
    //
    // The same stripping rules apply to an action's own config and to its
    // nested `values` (setValues) / `properties` (setUIProperties) entries.
    // Literal `value` and `target` keys pass through untouched.
    const stripActionEntryTemplates = (entryConfig: unknown): void => {
      const config = (entryConfig ?? {}) as {
        valueTemplate?: string;
        hasValueTemplate?: boolean;
        fieldPath?: string;
        fieldPathKind?: string;
        hasFieldPathTemplate?: boolean;
      };

      if (config.valueTemplate) {
        config.hasValueTemplate = true;
        delete config.valueTemplate;
      }
      if (config.fieldPathKind === 'jsonata' && config.fieldPath) {
        config.hasFieldPathTemplate = true;
        delete config.fieldPath;
      }
    };

    const behaviours = (item as FormConfigOutline & { behaviours?: Array<Record<string, unknown>> }).behaviours;
    (behaviours ?? []).forEach((behaviour: Record<string, unknown>) => {
      const typedBehaviour = behaviour as Record<string, unknown> & {
        condition?: string;
        conditionKind?: string;
        hasCondition?: boolean;
        processors?: Array<{ config?: { template?: string; hasTemplate?: boolean } }>;
        actions: Array<{ config: Record<string, unknown> }>;
        onError?: Array<{ config: Record<string, unknown> }>;
      };
      const conditionKind = typedBehaviour.conditionKind ?? 'jsonpointer';
      if (conditionKind !== 'jsonpointer') {
        typedBehaviour.hasCondition = typedBehaviour.condition !== undefined;
        delete typedBehaviour.condition;
      }

      (typedBehaviour.processors ?? []).forEach(processor => {
        const config = processor.config as { template?: string; hasTemplate?: boolean } | undefined;
        if (config?.template) {
          config.hasTemplate = true;
          delete config.template;
        }
      });

      [typedBehaviour.actions, typedBehaviour.onError].forEach(actions => {
        (actions ?? []).forEach(action => {
          const config = action.config as {
            template?: string;
            hasTemplate?: boolean;
            values?: unknown[];
            properties?: unknown[];
          };

          stripActionEntryTemplates(config);

          // The `runTemplate` action carries its JSONata under `template`,
          // mirroring the `jsonataTransform` processor stripping above.
          if (config.template) {
            config.hasTemplate = true;
            delete config.template;
          }

          (['values', 'properties'] as const).forEach(entryListName => {
            const entries = config[entryListName];
            if (Array.isArray(entries)) {
              entries.forEach(entry => stripActionEntryTemplates(entry));
            }
          });
        });
      });
    });

    this.removePropsUndefined(item);
    const items: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item?.componentDefinitions ?? []).entries()) {
      items.push(componentDefinition);
      // Visit children
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForFormConfigComponentDefinition(componentDefinition, index)
      );
    }
    item.componentDefinitions = items.filter(i => this.hasObjectProps(i));

    // if there are no components, this is an invalid form
    // indicate this by deleting all properties on item
    if ((item.componentDefinitions ?? []).length === 0) {
      this.removePropsAll(item);
    }
  }

  /* SimpleInput */

  override async visitSimpleInputFieldComponentDefinition(
    item: SimpleInputFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitSimpleInputFieldModelDefinition(item: SimpleInputFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitSimpleInputFormComponentDefinition(
    item: SimpleInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Content */

  override async visitContentFieldComponentDefinition(item: ContentFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitContentFormComponentDefinition(item: ContentFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitRelatedObjectDataFieldComponentDefinition(
    item: RelatedObjectDataFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitRelatedObjectDataFormComponentDefinition(
    item: RelatedObjectDataFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Repeatable  */

  override async visitRepeatableFieldComponentDefinition(
    item: RepeatableFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);

    const componentDefinition = item?.config?.elementTemplate;
    if (componentDefinition) {
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForRepeatableFieldComponentDefinition(componentDefinition)
      );
    }
  }

  override async visitRepeatableFieldModelDefinition(item: RepeatableFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitRepeatableElementFieldLayoutDefinition(
    item: RepeatableElementFieldLayoutDefinitionOutline
  ): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  override async visitRepeatableFormComponentDefinition(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    // if the element template is empty, this is an invalid component
    // indicate this by deleting all properties on item
    if (!this.hasObjectProps(item.component?.config?.elementTemplate)) {
      this.removePropsAll(item);
    }

    // Constraints may remove some components.
    // The data model items in 'repeatable.model.config.value' and
    // 'repeatable.elementTemplate.model.config.newEntryValue'
    // need to be updated to reflect any changes in components.
    await this.updateRepeatableDataModels(item);
  }

  /* Validation Summary */

  override async visitValidationSummaryFieldComponentDefinition(
    item: ValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitValidationSummaryFormComponentDefinition(
    item: ValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitSuggestedValidationSummaryFieldComponentDefinition(
    item: SuggestedValidationSummaryFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitSuggestedValidationSummaryFormComponentDefinition(
    item: SuggestedValidationSummaryFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitSaveStatusFieldComponentDefinition(
    item: SaveStatusFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitSaveStatusFormComponentDefinition(item: SaveStatusFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Integration Status */

  override async visitIntegrationStatusFieldComponentDefinition(
    item: IntegrationStatusFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitIntegrationStatusFormComponentDefinition(
    item: IntegrationStatusFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitWorkspaceFieldComponentDefinition(item: WorkspaceFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitWorkspaceFormComponentDefinition(item: WorkspaceFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Group */

  override async visitGroupFieldComponentDefinition(item: GroupFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);

    const items: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item?.config?.componentDefinitions ?? []).entries()) {
      items.push(componentDefinition);
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForGroupFieldComponentDefinition(componentDefinition, index)
      );
    }
    if (item.config) {
      item.config.componentDefinitions = items.filter(i => this.hasObjectProps(i));
    }
  }

  override async visitGroupFieldModelDefinition(item: GroupFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitGroupFormComponentDefinition(item: GroupFormComponentDefinitionOutline): Promise<void> {
    const hadChildren = !!item.component?.config?.componentDefinitions?.length;
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    // A deliberately empty section remains available as a draft destination.
    if (!item.component?.config?.componentDefinitions?.length && (hadChildren || !item.component?.config?.label)) {
      this.removePropsAll(item);
    }
  }

  /* Tab  */

  override async visitTabFieldComponentDefinition(item: TabFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);

    for (const [index, componentDefinition] of (item.config?.tabs ?? []).entries()) {
      // Visit children
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForTabFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitTabFieldLayoutDefinition(item: TabFieldLayoutDefinitionOutline): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  override async visitTabFormComponentDefinition(item: TabFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    // if there are no tabs, this is an invalid component
    // indicate this by deleting all properties on item
    if ((item.component?.config?.tabs ?? [])?.length === 0) {
      this.removePropsAll(item);
    }
  }

  /* Accordion */

  override async visitAccordionFieldComponentDefinition(item: AccordionFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);

    for (const [index, componentDefinition] of (item.config?.panels ?? []).entries()) {
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForAccordionFieldComponentDefinition(componentDefinition, index)
      );
    }
  }

  override async visitAccordionFieldLayoutDefinition(item: AccordionFieldLayoutDefinitionOutline): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  override async visitAccordionFormComponentDefinition(item: AccordionFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    if ((item.component?.config?.panels ?? [])?.length === 0) {
      this.removePropsAll(item);
    }
  }

  override async visitAccordionPanelFieldComponentDefinition(
    item: AccordionPanelFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);

    const items: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      items.push(componentDefinition);
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForAccordionPanelFieldComponentDefinition(componentDefinition, index)
      );
    }
    if (item.config) {
      item.config.componentDefinitions = items.filter(i => this.hasObjectProps(i));
    }
  }

  override async visitAccordionPanelFieldLayoutDefinition(
    item: AccordionPanelFieldLayoutDefinitionOutline
  ): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  override async visitAccordionPanelFormComponentDefinition(
    item: AccordionPanelFormComponentDefinitionOutline
  ): Promise<void> {
    const hadChildren = !!item.component?.config?.componentDefinitions?.length;
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    const labelled = item.layout?.config?.buttonLabel || item.component?.config?.label;
    if (!item.component?.config?.componentDefinitions?.length && (hadChildren || !labelled)) {
      this.removePropsAll(item);
    }
  }

  /*  Tab Content */

  override async visitTabContentFieldComponentDefinition(
    item: TabContentFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);

    const items: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item.config?.componentDefinitions ?? []).entries()) {
      items.push(componentDefinition);
      // Visit children
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForTabContentFieldComponentDefinition(componentDefinition, index)
      );
    }
    if (item.config) {
      item.config.componentDefinitions = items.filter(i => this.hasObjectProps(i));
    }
  }

  override async visitTabContentFieldLayoutDefinition(item: TabContentFieldLayoutDefinitionOutline): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  override async visitTabContentFormComponentDefinition(item: TabContentFormComponentDefinitionOutline): Promise<void> {
    const hadChildren = !!item.component?.config?.componentDefinitions?.length;
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    // A deliberately empty section remains available as a draft destination.
    const labelled = item.layout?.config?.buttonLabel || item.component?.config?.label;
    if (!item.component?.config?.componentDefinitions?.length && (hadChildren || !labelled)) {
      this.removePropsAll(item);
    }
  }

  /* Save Button  */

  override async visitSaveButtonFieldComponentDefinition(
    item: SaveButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitSaveButtonFormComponentDefinition(item: SaveButtonFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Cancel Button  */

  override async visitCancelButtonFieldComponentDefinition(
    item: CancelButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitCancelButtonFormComponentDefinition(
    item: CancelButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitDeleteButtonFieldComponentDefinition(
    item: DeleteButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitDeleteButtonFormComponentDefinition(
    item: DeleteButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Tab Nav Button  */

  override async visitTabNavButtonFieldComponentDefinition(
    item: TabNavButtonFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitTabNavButtonFormComponentDefinition(
    item: TabNavButtonFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Text Area */

  override async visitTextAreaFieldComponentDefinition(item: TextAreaFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitTextAreaFieldModelDefinition(item: TextAreaFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitTextAreaFormComponentDefinition(item: TextAreaFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Default Layout  */

  override async visitDefaultFieldLayoutDefinition(item: DefaultFieldLayoutDefinitionOutline): Promise<void> {
    this.processFieldLayoutDefinition(item);
  }

  /* Checkbox Input */

  override async visitCheckboxInputFieldComponentDefinition(
    item: CheckboxInputFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitCheckboxInputFieldModelDefinition(item: CheckboxInputFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitCheckboxInputFormComponentDefinition(
    item: CheckboxInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitCheckboxWithDetailsFieldComponentDefinition(
    item: CheckboxWithDetailsFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
    for (const [index, child] of (item.config?.detailFields ?? []).entries()) {
      await this.formPathHelper.acceptFormPath(child, { formConfig: ['config', 'detailFields', index] });
    }
    for (const [value, fields] of Object.entries(item.config?.detailFieldsByValue ?? {})) {
      for (const [index, child] of fields.entries()) {
        await this.formPathHelper.acceptFormPath(child, {
          formConfig: ['config', 'detailFieldsByValue', value, index],
        });
      }
    }
  }

  override async visitCheckboxWithDetailsFieldModelDefinition(
    item: CheckboxWithDetailsFieldModelDefinitionOutline
  ): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitCheckboxWithDetailsFormComponentDefinition(
    item: CheckboxWithDetailsFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Checkbox Tree */

  override async visitCheckboxTreeFieldComponentDefinition(
    item: CheckboxTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitCheckboxTreeFieldModelDefinition(item: CheckboxTreeFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitCheckboxTreeFormComponentDefinition(
    item: CheckboxTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Record Selector */

  override async visitRecordSelectorFieldComponentDefinition(
    item: RecordSelectorFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitRecordSelectorFieldModelDefinition(
    item: RecordSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitRecordSelectorFormComponentDefinition(
    item: RecordSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Dropdown Input */

  override async visitDropdownInputFieldComponentDefinition(
    item: DropdownInputFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitDropdownInputFieldModelDefinition(item: DropdownInputFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitDropdownInputFormComponentDefinition(
    item: DropdownInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Typeahead Input */

  override async visitTypeaheadInputFieldComponentDefinition(
    item: TypeaheadInputFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitTypeaheadInputFieldModelDefinition(
    item: TypeaheadInputFieldModelDefinitionOutline
  ): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitTypeaheadInputFormComponentDefinition(
    item: TypeaheadInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Rich Text Editor */

  override async visitRichTextEditorFieldComponentDefinition(
    item: RichTextEditorFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitRichTextEditorFieldModelDefinition(
    item: RichTextEditorFieldModelDefinitionOutline
  ): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitRichTextEditorFormComponentDefinition(
    item: RichTextEditorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Map */

  override async visitMapFieldComponentDefinition(item: MapFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitMapFieldModelDefinition(item: MapFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitMapFormComponentDefinition(item: MapFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* File Upload */

  override async visitFileUploadFieldComponentDefinition(
    item: FileUploadFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitFileUploadFieldModelDefinition(item: FileUploadFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitFileUploadFormComponentDefinition(item: FileUploadFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* PDF List */

  override async visitPDFListFieldComponentDefinition(item: PDFListFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitPDFListFieldModelDefinition(item: PDFListFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitPDFListFormComponentDefinition(item: PDFListFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Record Metadata Retriever */

  override async visitRecordMetadataRetrieverFieldComponentDefinition(
    item: RecordMetadataRetrieverFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitRecordMetadataRetrieverFormComponentDefinition(
    item: RecordMetadataRetrieverFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Data Location */

  override async visitDataLocationFieldComponentDefinition(
    item: DataLocationFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitDataLocationFieldModelDefinition(item: DataLocationFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitDataLocationFormComponentDefinition(
    item: DataLocationFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  // Client visitor treats the refresh trigger like any other field component,
  // but there is intentionally no model companion to process.
  override async visitPublishDataLocationRefreshFieldComponentDefinition(
    item: PublishDataLocationRefreshFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitPublishDataLocationRefreshFormComponentDefinition(
    item: PublishDataLocationRefreshFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  override async visitPublishDataLocationSelectorFieldComponentDefinition(
    item: PublishDataLocationSelectorFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);

    const headerActions: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item.config?.headerActions ?? []).entries()) {
      headerActions.push(componentDefinition);
      await this.formPathHelper.acceptFormPath(componentDefinition, {
        formConfig: ['config', 'headerActions', index.toString()],
      });
    }
    if (item.config) {
      item.config.headerActions = headerActions.filter(entry => this.hasObjectProps(entry));
    }
  }

  override async visitPublishDataLocationSelectorFieldModelDefinition(
    item: PublishDataLocationSelectorFieldModelDefinitionOutline
  ): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitPublishDataLocationSelectorFormComponentDefinition(
    item: PublishDataLocationSelectorFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Radio Input */

  override async visitRadioInputFieldComponentDefinition(
    item: RadioInputFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitRadioInputFieldModelDefinition(item: RadioInputFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitRadioInputFormComponentDefinition(item: RadioInputFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Date Input */

  override async visitDateInputFieldComponentDefinition(item: DateInputFieldComponentDefinitionOutline): Promise<void> {
    this.processFieldComponentDefinition(item);
  }

  override async visitDateInputFieldModelDefinition(item: DateInputFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitDateInputFormComponentDefinition(item: DateInputFormComponentDefinitionOutline): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);
  }

  /* Question Tree */

  override async visitQuestionTreeFieldComponentDefinition(
    item: QuestionTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    this.processFieldComponentDefinition(item);

    const items: AvailableFormComponentDefinitionOutlines[] = [];
    for (const [index, componentDefinition] of (item?.config?.componentDefinitions ?? []).entries()) {
      items.push(componentDefinition);
      await this.formPathHelper.acceptFormPath(
        componentDefinition,
        this.formPathHelper.lineagePathsForQuestionTreeFieldComponentDefinition(componentDefinition, index)
      );
    }
    if (item.config) {
      item.config.componentDefinitions = items.filter(i => this.hasObjectProps(i));
    }
  }

  override async visitQuestionTreeFieldModelDefinition(item: QuestionTreeFieldModelDefinitionOutline): Promise<void> {
    this.processFieldModelDefinition(item);
  }

  override async visitQuestionTreeFormComponentDefinition(
    item: QuestionTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.acceptCheckConstraintsCurrentPath(item);
    this.processFormComponentDefinition(item);

    if ((item.component?.config?.componentDefinitions ?? [])?.length === 0) {
      this.removePropsAll(item);
    }
  }

  /* Shared */

  protected processFormComponentDefinition(item: FormComponentDefinitionOutline) {
    const isPostPruningCandidate =
      this.formMode === 'view' &&
      this.formModeProvided &&
      (item?.component?.class === RepeatableComponentName ||
        item?.component?.class === GroupFieldComponentName ||
        item?.component?.class === QuestionTreeComponentName ||
        item?.overrides?.formModeClasses?.view !== undefined ||
        this.formOverride.hasDefaultViewTransform(item?.component?.class) ||
        this.isInlineVocabOptionComponent(item as AvailableFormComponentDefinitionOutlines));

    // Constraints define the criteria for including a component.
    // Remove the constraints if the client does not need them.
    if ('constraints' in item && !isPostPruningCandidate) {
      delete item['constraints'];
    }
    // Expressions must be compiled on the server, then retrieved by the client.
    // The raw expressions must not be available to the client.
    if ('expressions' in item) {
      this.processFormComponentExpressions(item);
      if (item.expressions?.length === 0) {
        delete item['expressions'];
      }
    }
    this.removePropsUndefined(item);
  }

  protected processFormComponentExpressions(item: Pick<FormComponentDefinitionOutline, 'expressions'>) {
    item.expressions?.forEach(expr => {
      expr.config.hasTemplate = expr.config?.template !== undefined && expr.config?.template !== null;
      this.removePropsUndefined(expr);
      this.removePropsUndefined(expr.config);
    });
  }

  protected processFieldComponentDefinition(item: FieldComponentDefinitionOutline) {
    this.removeShowValidIndicatorIfDefault(item);
    this.removePropsUndefined(item);
    this.removePropsUndefined(item?.config ?? {});
  }

  protected removeShowValidIndicatorIfDefault(
    item: FieldComponentDefinitionOutline | FieldLayoutDefinitionOutline | null | undefined
  ) {
    const config = (item?.config ?? {}) as globalThis.Record<string, unknown>;
    if (config.showValidIndicator === false) {
      delete config.showValidIndicator;
    }
  }

  protected processFieldModelDefinition(item: FieldModelDefinitionOutline<unknown>) {
    this.removePropsUndefined(item);
    this.removePropsUndefined(item?.config ?? {});
  }

  protected processFieldLayoutDefinition(item: FieldLayoutDefinitionOutline) {
    this.removeShowValidIndicatorIfDefault(item);
    if (this.formModeProvided && this.formMode === 'view' && item?.config) {
      delete item.config.helpText;
      delete item.config.helpTextVisibleOnInit;
      delete item.config.helpTextVisible;
    }
    this.removePropsUndefined(item);
    this.removePropsUndefined(item?.config ?? {});
  }

  protected removePropsAll(item: object | null | undefined) {
    const mutable = (item ?? {}) as globalThis.Record<string, unknown>;
    for (const key of Object.keys(mutable)) {
      delete mutable[key];
    }
  }

  protected removePropsUndefined(item: object | null | undefined) {
    const mutable = (item ?? {}) as globalThis.Record<string, unknown>;
    for (const [key, value] of Object.entries(mutable)) {
      if (value === undefined) {
        delete mutable[key];
      }
    }
  }

  protected isAllowedByUserRoles(): boolean {
    const access = this.constraintPath.reduce(
      (parent, constraints) => formRoleAccess(constraints, parent),
      formRoleAccess(undefined)
    );
    return allowsFormRoles(access, this.userRoles.filter(Boolean));
  }

  protected isAllowedByFormMode(): boolean {
    return this.constraintPath.every(constraints => allowsFormMode(constraints, this.formMode));
  }

  protected async acceptCheckConstraintsCurrentPath(item: AvailableFormComponentDefinitionOutlines) {
    const currentConstraintPath = [...this.constraintPath];
    try {
      // add constraints to constraintPath before and after processing components
      // if the component has constraints
      if (item.constraints !== undefined && this.hasObjectProps(item.constraints)) {
        this.constraintPath = [...currentConstraintPath, item.constraints];
      }

      const allowedByUserRoles = this.isAllowedByUserRoles();
      const allowedByFormMode = this.isAllowedByFormMode();
      if (allowedByUserRoles && allowedByFormMode) {
        await this.formPathHelper.acceptFormComponentDefinition(item);
      } else {
        this.removePropsAll(item);
      }
    } finally {
      this.constraintPath = currentConstraintPath;
    }
  }

  protected hasObjectProps(item: unknown): boolean {
    if (!item || typeof item !== 'object') {
      return false;
    }
    return Object.keys(item).length > 0;
  }

  /**
   * The data model items in 'repeatable.model.value' and 'repeatable.elementTemplate.model.config.newEntryValue'
   * need to reflect any components removed via constraints.
   * The item's data models will be updated to match the components.
   * @param item The repeatable form component.
   * @protected
   */
  protected async updateRepeatableDataModels(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    this.updateLayoutVisibilityForZeroRows(item);

    const elementTemplate = item.component?.config?.elementTemplate;
    const elementTemplateCompConfig = elementTemplate?.component?.config;

    if (!isTypeWithComponentDefinitions(elementTemplateCompConfig)) {
      // The elementTemplate does not have nested components. Nothing to update.
      return;
    }

    // Build the data model schema from the components.
    // NOTE: This depends on the repeatable model being set already.
    const schemaVisitor = new JsonTypeDefSchemaFormConfigVisitor(this.logger);
    const elementTemplateFormConfig = new FormConfig();
    elementTemplateFormConfig.componentDefinitions = lodash.cloneDeep(elementTemplateCompConfig.componentDefinitions);
    const elementTemplateSchema = await schemaVisitor.start({
      form: elementTemplateFormConfig,
      forEditProjection: this.formMode === 'edit',
    });
    this.applyRepeatableComponentSchemaOverrides(elementTemplateSchema, elementTemplateCompConfig.componentDefinitions);

    // Remove any data model items that are not present in the schema.
    const itemValue = item.model?.config?.value;
    if (Array.isArray(itemValue) && item.model?.config) {
      item.model.config.value = itemValue.map(
        value => this.buildDataMatchingSchema(elementTemplateSchema, [], value, []) ?? {}
      );
    }

    const newEntryValue = elementTemplate?.model?.config?.newEntryValue;
    if (elementTemplate?.model?.config) {
      elementTemplate.model.config.newEntryValue =
        (this.buildDataMatchingSchema(elementTemplateSchema, [], newEntryValue, []) as any) ?? {};
    }
  }

  protected applyRepeatableComponentSchemaOverrides(
    schema: Record<string, unknown>,
    componentDefinitions: AvailableFormComponentDefinitionOutlines[]
  ): void {
    const schemaProperties = schema?.properties as Record<string, Record<string, unknown>> | undefined;
    if (!schemaProperties) {
      return;
    }

    componentDefinitions.forEach(componentDefinition => {
      const componentName = componentDefinition.name;
      if (!componentName) {
        return;
      }

      const componentSchema = schemaProperties[componentName];
      if (!componentSchema) {
        return;
      }

      const componentConfig = componentDefinition.component?.config as Record<string, unknown> | undefined;
      if (componentDefinition.component?.class === CheckboxInputComponentName) {
        if (componentConfig?.booleanMode === true) {
          schemaProperties[componentName] = { type: 'boolean' };
          return;
        }
        if (componentConfig?.multipleValues === true) {
          schemaProperties[componentName] = { elements: { type: 'string' } };
          return;
        }
      }

      if (isTypeWithComponentDefinitions(componentConfig)) {
        this.applyRepeatableComponentSchemaOverrides(
          componentSchema,
          componentConfig.componentDefinitions as AvailableFormComponentDefinitionOutlines[]
        );
      }

      const elementTemplate = componentConfig?.elementTemplate as AvailableFormComponentDefinitionOutlines | undefined;
      const elementTemplateConfig = elementTemplate?.component?.config as Record<string, unknown> | undefined;
      const elementSchema = componentSchema.elements as Record<string, unknown> | undefined;
      if (elementSchema && isTypeWithComponentDefinitions(elementTemplateConfig)) {
        this.applyRepeatableComponentSchemaOverrides(
          elementSchema,
          elementTemplateConfig.componentDefinitions as AvailableFormComponentDefinitionOutlines[]
        );
      }
    });
  }

  protected updateLayoutVisibilityForZeroRows(item: RepeatableFormComponentDefinitionOutline): void {
    const hideWhenZeroRows = item.component?.config?.hideWhenZeroRows;
    const valueLength = item.model?.config?.value?.length ?? 0;
    if (hideWhenZeroRows && valueLength === 0) {
      if (item.layout?.config) {
        item.layout.config.visible = false;
      }
      if (item.component?.config) {
        item.component.config.visible = false;
      }
    }
  }

  /**
   * Match the schema at the given path to the value at the given path.
   * @param currentSchema The current schema.
   * @param schemaPath The current path within the schema.
   * @param currentValue The current data.
   * @param valuePath The current path within the value.
   * @return The updated value.
   */
  public buildDataMatchingSchema(
    currentSchema: Record<string, unknown>,
    schemaPath: string[],
    currentValue: unknown,
    valuePath: string[]
  ): unknown {
    currentSchema = currentSchema ?? {};
    schemaPath = schemaPath ?? [];
    valuePath = valuePath ?? [];

    const typeaheadSelection = currentSchema['selection'] === 'typeahead';
    const metadata = currentSchema['metadata'] as { freeTextValueMode?: 'string' } | undefined;
    if (typeaheadSelection && currentValue === null) return currentValue;
    if (typeof currentValue === 'string' && (typeaheadSelection || metadata?.freeTextValueMode === 'string')) {
      return currentValue;
    }
    let result: unknown = structuredClone(currentValue);
    const schemaKeys = Object.keys(currentSchema).filter(
      key => key !== 'metadata' && (!typeaheadSelection || key !== 'selection')
    );
    const propKeys = ['properties', 'optionalProperties'];

    // For debugging:
    // this.logger.warn(`buildDataMatchingSchema ${JSON.stringify({currentSchema, schemaPath, result, valuePath})}`);

    if (!currentSchema || schemaKeys.length === 0) {
      // TODO: If there are no components that have a data model,
      //   there will be no schema, so there is nothing to check and update.
      //   If there is no schema, then even if there is data, the data cannot be checked without a schema.
      return result;
    } else if (schemaKeys.includes('elements') && schemaKeys.length === 1) {
      const elementsSchema = (currentSchema['elements'] ?? {}) as Record<string, unknown>;
      result = this.buildDataMatchingSchemaElements(elementsSchema, [...schemaPath, 'elements'], result, valuePath);
    } else if (schemaKeys.includes('type') && schemaKeys.length === 1) {
      const typeSchema = (currentSchema['type'] ?? {}) as string | Record<string, unknown>;
      result = this.buildDataMatchingSchemaType(typeSchema, [...schemaPath, 'type'], result, valuePath);
    } else if (schemaKeys.length > 0 && schemaKeys.filter(k => !propKeys.includes(k)).length === 0) {
      // Process required and optional properties.
      const propertiesSchema = (currentSchema['properties'] ?? {}) as Record<string, unknown>;
      result = this.buildDataMatchingSchemaProperties(
        propertiesSchema,
        [...schemaPath, 'properties'],
        result,
        valuePath
      );
      const optionalPropertiesSchema = (currentSchema['optionalProperties'] ?? {}) as Record<string, unknown>;
      result = this.buildDataMatchingSchemaProperties(
        optionalPropertiesSchema,
        [...schemaPath, 'optionalProperties'],
        result,
        valuePath
      );

      // Remove properties not in the schema.
      const resultObj = (result ?? {}) as Record<string, unknown>;
      const resultKeys = Object.keys(resultObj);
      const properties = [...Object.keys(propertiesSchema), ...Object.keys(optionalPropertiesSchema)];
      const propSchemaKeys = typeaheadSelection ? selectionPropertyNames(resultObj, properties) : properties;
      for (const key of resultKeys) {
        // Remove names missing in the schema.
        if (!propSchemaKeys.includes(key) && Object.hasOwn(resultObj, key)) {
          delete (result as Record<string, unknown>)[key];
        }
      }
    } else {
      throw new Error(`Unknown schema structure '${JSON.stringify(currentSchema)}'.`);
    }

    return result;
  }

  /**
   * Match an object to the schema. Removes any keys that do not existing the schema.
   * @param currentSchema The current schema.
   * @param schemaPath The current path within the schema.
   * @param currentValue The current data.
   * @param valuePath The current path within the value.
   * @return The updated value.
   * @protected
   */
  protected buildDataMatchingSchemaProperties(
    currentSchema: Record<string, unknown>,
    schemaPath: string[],
    currentValue: unknown,
    valuePath: string[]
  ): unknown {
    let currentValueType = guessType(currentValue);

    const result: Record<string, unknown> = {};

    if (currentValueType === 'object' && typeof currentValue === 'object') {
      Object.assign(result, structuredClone(currentValue));
    }

    // Allow missing or null object values - set an empty object.
    if (currentValue === undefined || currentValue === null) {
      currentValue = {};
      currentValueType = 'object';
    }

    // Legacy schema allowed a single value where an object is now expected.
    // Convert the single value to the object key 'name' if able.
    const schemaNames = Object.keys(currentSchema);
    const nameSchema = currentSchema['name'] as { metadata?: { valueTypes?: unknown } } | undefined;
    const hasSchemaPropName = schemaNames.includes('name') && nameSchema?.metadata?.valueTypes === undefined;
    const isCurrentValueNameType = ['string', 'timestamp', 'number', 'boolean'].includes(currentValueType);
    if (currentValueType !== 'object' && hasSchemaPropName && isCurrentValueNameType) {
      currentValueType = 'object';
      result.name = String(currentValue);
    }

    if (currentValueType !== 'object') {
      throw this.matchDataSchemaError('object', currentSchema, schemaPath, result, valuePath);
    }

    // Legacy schema has value instead of name.
    // Add the value as the name if name is missing.
    if (hasSchemaPropName) {
      const name = hydratedName(result);
      if (name !== undefined) result.name = name;
    }

    // Build each of the current value's properties matching the schema.
    for (const key of Object.keys(result)) {
      // Remove names missing in the schema.
      if (!schemaNames.includes(key) && Object.hasOwn(result, key)) {
        // delete result[key];
      } else {
        const childSchema = currentSchema[key] as Record<string, unknown>;
        result[key] = this.buildDataMatchingSchema(childSchema, [...schemaPath, key], result[key], [...valuePath, key]);
      }
    }

    return result;
  }

  /**
   * Match each item in an array to the schema type.
   * @param currentSchema The current schema.
   * @param schemaPath The current path within the schema.
   * @param currentValue The current data.
   * @param valuePath The current path within the value.
   * @return The updated value.
   * @protected
   */
  protected buildDataMatchingSchemaElements(
    currentSchema: Record<string, unknown>,
    schemaPath: string[],
    currentValue: unknown,
    valuePath: string[]
  ): unknown {
    const currentValueType = guessType(currentValue);

    if (!Array.isArray(currentValue) || currentValueType !== 'array') {
      throw this.matchDataSchemaError('array', currentSchema, schemaPath, currentValue, valuePath);
    }

    return currentValue.map((v, i) =>
      this.buildDataMatchingSchema(currentSchema, [...schemaPath], v, [...valuePath, i.toString()])
    );
  }

  /**
   * Match a value to a schema type.
   * @param currentSchema The current schema.
   * @param schemaPath The current path within the schema.
   * @param currentValue The current data.
   * @param valuePath The current path within the value.
   * @return The updated value.
   * @protected
   */
  protected buildDataMatchingSchemaType(
    currentSchema: string | Record<string, unknown>,
    schemaPath: string[],
    currentValue: unknown,
    valuePath: string[]
  ): unknown {
    const currentSchemaType = String(currentSchema);
    const currentValueType = guessType(currentValue);

    // Allow a timestamp as a string.
    const isTimestampString = currentSchemaType === 'string' && currentValueType === 'timestamp';
    // Allow null values.
    const isNull = currentValueType === 'null';

    // The current schema at this point in the schema structure should be a string representing the expected type.
    // An invalid schema might provide an object instead,
    // so check for that by comparing to the guessed type of the current value.
    if (currentValueType !== currentSchemaType && !isNull && !isTimestampString) {
      throw this.matchDataSchemaError(currentSchemaType, currentSchema, schemaPath, currentValue, valuePath);
    }

    return currentValue;
  }

  /**
   * Create an error indicating the data that doesn't match the schema.
   * @param expectedType The expected type of the data.
   * @param currentSchema The current schema.
   * @param schemaPath The current path within the schema.
   * @param currentValue The current data.
   * @param valuePath The current path within the value.
   * @return An Error instance with the details of the match failure.
   * @protected
   */
  protected matchDataSchemaError(
    expectedType: string,
    currentSchema: string | Record<string, unknown>,
    schemaPath: string[],
    currentValue: unknown,
    valuePath: string[]
  ): Error {
    const currentValueType = guessType(currentValue);

    // TODO: do the json type def type names match the guessType names?
    return new Error(
      `Value and schema do not match. ` +
        `Value '${JSON.stringify(currentValue)}' at '${JSON.stringify(valuePath)}' is type '${currentValueType}'. ` +
        `Schema ${JSON.stringify(currentSchema)} at '${JSON.stringify(schemaPath)}' expected type '${expectedType}'.`
    );
  }

  private removeServerOnlyProperties(item: AvailableFormComponentDefinitionOutlines): void {
    if ('constraints' in item) {
      delete item['constraints'];
    }
    if ('overrides' in item) {
      delete item['overrides'];
    }
  }
}
