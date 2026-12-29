import { checkboxDetailsDisplayFields, readCheckboxWithDetailsRows } from './component/checkbox-with-details.helper';
import {
  CheckboxWithDetailsComponentName,
  CheckboxWithDetailsFieldComponentConfigOutline,
  CheckboxWithDetailsFormComponentDefinitionOutline,
} from './component/checkbox-with-details.outline';
import { ruleValueKind, transformedRuleSource } from './generated-form-rules';
import { SimpleInputComponentName, SimpleInputFormComponentDefinitionOutline } from './component/simple-input.outline';
import {
  ContentComponentName,
  ContentFormComponentDefinitionFrame,
  ContentFormComponentDefinitionOutline,
} from './component/content.outline';
import {
  AllFormComponentDefinitionOutlines,
  AvailableFormComponentDefinitionFrames,
  ReusableFormDefinitions,
} from './dictionary.outline';
import { TextAreaComponentName, TextAreaFormComponentDefinitionOutline } from './component/text-area.outline';
import {
  CheckboxInputComponentName,
  CheckboxInputFormComponentDefinitionFrame,
  CheckboxInputFormComponentDefinitionOutline,
} from './component/checkbox-input.outline';
import {
  RadioInputComponentName,
  RadioInputFormComponentDefinitionFrame,
  RadioInputFormComponentDefinitionOutline,
} from './component/radio-input.outline';
import { DateInputComponentName, DateInputFormComponentDefinitionOutline } from './component/date-input.outline';
import { DefaultTransformsType, KnownTransformsType } from './form-override.outline';
import {
  cloneDeep as _cloneDeep,
  isPlainObject as _isPlainObject,
  merge as _merge,
  mergeWith as _mergeWith,
} from 'lodash';

import {
  DropdownInputComponentName,
  DropdownInputFormComponentDefinitionOutline,
} from './component/dropdown-input.outline';
import { TabContentComponentName } from './component/tab-content.outline';

import { ReusableComponentName, ReusableFormComponentDefinitionFrame } from './component/reusable.outline';
import { FormModesConfig } from './shared.outline';
import { isTypeFormComponentDefinitionName, isTypeReusableComponent } from './form-types.outline';
import { FormConstructionError, PropertiesHelper } from './visitor/common.model';
import { ILogger } from '../logger.model';
import { ContentFieldComponentConfig } from './component/content.model';
import {
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFormComponentDefinitionOutline,
  QuestionTreeQuestion,
  QuestionTreeQuestionAnswer,
  QuestionTreeComponentName,
  QuestionTreeOutcomeInfoKey,
} from './component/question-tree.outline';
import { TabFormComponentDefinitionOutline, TabComponentName } from './component/tab.outline';
import {
  AccordionComponentName,
  AccordionFormComponentDefinitionFrame,
  AccordionFormComponentDefinitionOutline,
  AccordionLayoutName,
  AccordionPanelComponentName,
  AccordionPanelFormComponentDefinitionFrame,
  AccordionPanelFormComponentDefinitionOutline,
  AccordionPanelLayoutName,
} from './component/accordion.outline';
import {
  AccordionFieldComponentConfig,
  AccordionFieldLayoutConfig,
  AccordionPanelFieldComponentConfig,
  AccordionPanelFieldLayoutConfig,
} from './component/accordion.model';
import { RepeatableComponentName, RepeatableFormComponentDefinitionOutline } from './component/repeatable.outline';
import { GroupFieldComponentName, GroupFormComponentDefinitionOutline } from './component/group.outline';
import {
  CheckboxTreeComponentName,
  CheckboxTreeFormComponentDefinitionOutline,
} from './component/checkbox-tree.outline';
import {
  TypeaheadInputComponentName,
  TypeaheadInputFormComponentDefinitionOutline,
} from './component/typeahead-input.outline';
import {
  RichTextEditorComponentName,
  RichTextEditorFormComponentDefinitionOutline,
} from './component/rich-text-editor.outline';
import { MapComponentName } from './component/map.outline';
import { FileUploadComponentName, FileUploadFormComponentDefinitionOutline } from './component/file-upload.outline';
import { PDFListComponentName, PDFListFormComponentDefinitionOutline } from './component/pdf-list.outline';
import {
  DataLocationComponentName,
  DataLocationFormComponentDefinitionOutline,
} from './component/data-location.outline';
import {
  PublishDataLocationSelectorComponentName,
  PublishDataLocationSelectorFormComponentDefinitionOutline,
} from './component/publish-data-location-selector.outline';
import { TypeaheadInputModelOptionValue, TypeaheadInputModelValueType } from './component/typeahead-input.outline';
import { FormComponentDefinitionOutline, FormConstraintConfigOutline } from './form-component.outline';
import { isActiveRequiredRule } from '../validation/validators-support';
import { SimpleInputFormComponentDefinitionFrame } from './component/simple-input.outline';
import { LineagePaths } from './names/naming-helpers';
import { QuestionTreeHelper } from './component/question-tree.helper';

/** Server-only provenance for projecting saved values after a view transform.
 * Symbol properties survive the internal deep clones but are never serialized.
 */
export const viewMetadataSource = Symbol('viewMetadataSource');
/** An authored component change can affect which children a view presents. */
export const explicitViewComponentTransform = Symbol('explicitViewComponentTransform');

export class FormOverride {
  private logName = 'FormOverride';
  private propertiesHelper: PropertiesHelper;
  private logger: ILogger;
  private activeReusableFormDefs: ReusableFormDefinitions;
  private readonly reusableFragmentSlotNames = new Set<string>([
    'rootExpr',
    'headersHtml',
    'cellsHtml',
    'rowsHtml',
    'itemBodyHtml',
    'itemClass',
    'labelHtml',
    'valueHtml',
    'valueExpr',
    'typeHeaderHtml',
    'locationHeaderHtml',
    'notesHeaderCellHtml',
    'iscHeaderCellHtml',
    'notesCellHtml',
    'iscCellHtml',
  ]);
  private readonly reusableViewTemplateKeys = {
    leafPlain: 'view-template-leaf-plain',
    leafDate: 'view-template-leaf-date',
    leafOptionEmpty: 'view-template-leaf-option-empty',
    leafOptionSingle: 'view-template-leaf-option-single',
    leafOptionMulti: 'view-template-leaf-option-multi',
    leafRichText: 'view-template-leaf-rich-text',
    leafFileUpload: 'view-template-leaf-file-upload',
    leafPDFList: 'view-template-leaf-pdf-list',
    leafDataLocation: 'view-template-leaf-data-location',
    leafPublishDataLocationSelector: 'view-template-leaf-publish-data-location-selector',
    leafCheckboxTree: 'view-template-leaf-checkbox-tree',
    leafLink: 'view-template-leaf-link',
    groupContainer: 'view-template-group-container',
    groupRowWithLabel: 'view-template-group-row-with-label',
    groupRowNoLabel: 'view-template-group-row-no-label',
    repeatableTable: 'view-template-repeatable-table',
    repeatableList: 'view-template-repeatable-list',
  } as const;
  private readonly linkLeafFallbackTemplate = `{{#if [[valueExpr]]}}<a href="{{default [[valueExpr]] ""}}" target="_blank" rel="noopener noreferrer">{{default [[valueExpr]] ""}}</a>{{/if}}`;
  private readonly dataLocationLeafFallbackTemplate = `{{#if [[valueExpr]]}}<div class="table-responsive mt-2"><table class="table table-bordered table-striped table-hover mb-0 rb-view-data-location"><thead><tr><th width="15%">[[typeHeaderHtml]]</th><th width="40%">[[locationHeaderHtml]]</th>[[notesHeaderCellHtml]][[iscHeaderCellHtml]]</tr></thead><tbody>{{#each [[valueExpr]]}}<tr><td>{{default this.typeLabel this.type}}</td><td>{{#if (or (eq this.type "url") (eq this.type "attachment"))}}{{#if (attachmentDownloadUrl this @root.oid @root.branding @root.portal)}}<a href="{{attachmentDownloadUrl this @root.oid @root.branding @root.portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.location}}</a>{{else}}{{default this.name this.location}}{{/if}}{{else}}<span>{{default this.name this.location}}</span>{{/if}}</td>[[notesCellHtml]][[iscCellHtml]]</tr>{{/each}}</tbody></table></div>{{/if}}`;
  private readonly pdfListLeafFallbackTemplate = `{{#if [[valueExpr]]}}<ul class="rb-view-pdf-list">{{#each [[valueExpr]]}}<li>{{default this.fileName this.label}}</li>{{/each}}</ul>{{/if}}`;
  private readonly publishDataLocationSelectorLeafFallbackTemplate = `{{#if [[valueExpr]]}}<div class="table-responsive mt-2"><table class="table table-bordered table-striped table-hover mb-0 rb-view-publish-data-location-selector"><thead><tr><th width="15%">[[typeHeaderHtml]]</th><th width="35%">[[locationHeaderHtml]]</th>[[notesHeaderCellHtml]][[iscHeaderCellHtml]]</tr></thead><tbody>{{#each [[valueExpr]]}}{{#if this.selected}}<tr><td>{{default this.typeLabel this.type}}</td><td>{{#if (or (eq this.type "url") (eq this.type "attachment"))}}{{#if (attachmentDownloadUrl this @root.oid @root.branding @root.portal)}}<a href="{{attachmentDownloadUrl this @root.oid @root.branding @root.portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.location}}</a>{{else}}{{default this.name this.location}}{{/if}}{{else}}<span>{{default this.name this.location}}</span>{{/if}}</td>[[notesCellHtml]][[iscCellHtml]]</tr>{{/if}}{{/each}}</tbody></table></div>{{/if}}`;
  private readonly questionTreeHelper: QuestionTreeHelper;
  private readonly forcedViewTransformOverrideKey = '__forceViewTransform';

  constructor(logger: ILogger) {
    this.logger = logger;
    this.propertiesHelper = new PropertiesHelper();
    this.activeReusableFormDefs = {};
    this.questionTreeHelper = new QuestionTreeHelper(logger);
  }

  /**
   * Defines the known transforms between two form components.
   * @private
   */
  private knownTransforms: KnownTransformsType = {
    [SimpleInputComponentName]: {
      [ContentComponentName]: this.sourceSimpleInputComponentTargetContentComponent,
    },
    [TextAreaComponentName]: {
      [ContentComponentName]: this.sourceTextAreaComponentTargetContentComponent,
    },
    [DropdownInputComponentName]: {
      [ContentComponentName]: this.sourceDropdownInputComponentTargetContentComponent,
    },
    [CheckboxWithDetailsComponentName]: {
      [ContentComponentName]: this.sourceCheckboxWithDetailsTargetContent,
    },
    [CheckboxInputComponentName]: {
      [ContentComponentName]: this.sourceCheckboxInputComponentTargetContentComponent,
    },
    [RadioInputComponentName]: {
      [ContentComponentName]: this.sourceRadioInputComponentTargetContentComponent,
    },
    [DateInputComponentName]: {
      [ContentComponentName]: this.sourceDateInputComponentTargetContentComponent,
    },
    [TypeaheadInputComponentName]: {
      [ContentComponentName]: this.sourceTypeaheadInputComponentTargetContentComponent,
    },
    [RichTextEditorComponentName]: {
      [ContentComponentName]: this.sourceRichTextEditorComponentTargetContentComponent,
    },
    [FileUploadComponentName]: {
      [ContentComponentName]: this.sourceFileUploadComponentTargetContentComponent,
    },
    [PDFListComponentName]: {
      [ContentComponentName]: this.sourcePDFListComponentTargetContentComponent,
    },
    [DataLocationComponentName]: {
      [ContentComponentName]: this.sourceDataLocationComponentTargetContentComponent,
    },
    [PublishDataLocationSelectorComponentName]: {
      [ContentComponentName]: this.sourcePublishDataLocationSelectorComponentTargetContentComponent,
    },
    [RepeatableComponentName]: {
      [ContentComponentName]: this.sourceRepeatableComponentTargetContentComponent,
    },
    [GroupFieldComponentName]: {
      [ContentComponentName]: this.sourceGroupComponentTargetContentComponent,
    },
    [TabComponentName]: {
      [AccordionComponentName]: this.sourceTabComponentTargetAccordionComponent,
    },
    [CheckboxTreeComponentName]: {
      [ContentComponentName]: this.sourceCheckboxTreeComponentTargetContentComponent,
    },
    [QuestionTreeComponentName]: {
      [ContentComponentName]: this.sourceQuestionTreeComponentTargetContentComponent,
    },
  };

  canTransform(source: keyof KnownTransformsType, target: string): boolean {
    return source === target || Object.hasOwn(this.knownTransforms[source] ?? {}, target);
  }

  /**
   * Specifies the 'default' transforms that will be done without needing to be specified.
   * The defaults can be overridden by specifying the transform in overrides.formModeClasses.
   * @private
   */
  private defaultTransforms: DefaultTransformsType = {
    [SimpleInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [TextAreaComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [DropdownInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [CheckboxWithDetailsComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [CheckboxInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [RadioInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [DateInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [TypeaheadInputComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [RichTextEditorComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [FileUploadComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [PDFListComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [DataLocationComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [PublishDataLocationSelectorComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [RepeatableComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [GroupFieldComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [TabComponentName]: {
      view: {
        component: AccordionComponentName,
        layout: AccordionLayoutName,
      },
    },
    [CheckboxTreeComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
    [QuestionTreeComponentName]: {
      view: {
        component: ContentComponentName,
      },
    },
  };

  private readonly tableCompatibleLeafComponentNames = new Set<string>([
    SimpleInputComponentName,
    TextAreaComponentName,
    DateInputComponentName,
    DropdownInputComponentName,
    CheckboxInputComponentName,
    RadioInputComponentName,
    TypeaheadInputComponentName,
    RichTextEditorComponentName,
    MapComponentName,
    ContentComponentName,
    CheckboxTreeComponentName,
    DataLocationComponentName,
    PublishDataLocationSelectorComponentName,
  ]);

  public hasDefaultViewTransform(className: string | undefined): boolean {
    if (!className || !(className in this.defaultTransforms)) {
      return false;
    }
    return !!this.defaultTransforms[className as keyof DefaultTransformsType]?.view;
  }

  /**
   * Apply any reusable form configs in the form component definitions.
   * @param items The form component definitions.
   * @param reusableFormDefs
   * @protected
   */
  public applyOverridesReusable(
    items: AvailableFormComponentDefinitionFrames[],
    reusableFormDefs: ReusableFormDefinitions,
    visitedReusableFormNames: Set<string> = new Set<string>(),
  ): AvailableFormComponentDefinitionFrames[] {
    const reusableFormDefNames = Object.keys(reusableFormDefs ?? {}).sort();
    for (const [index, item] of items.entries()) {
      let expandedItems: AvailableFormComponentDefinitionFrames[];
      try {
        if (!isTypeReusableComponent(item, reusableFormDefNames)) continue;
        expandedItems = this.applyOverrideReusableExpand(item, reusableFormDefs, visitedReusableFormNames);
      } catch (error) {
        const pointer = (item as Partial<FormComponentDefinitionOutline>).previewDefinition?.pointer;
        if (pointer && !(error instanceof FormConstructionError)) {
          throw new FormConstructionError(
            pointer + '/overrides/reusableFormName',
            error,
            'check the shared definition and the changes applied to it on this form.',
          );
        }
        throw error;
      }

      // Replace this slot in a copy so expansion cannot change the array being visited.
      const next = [...items];
      next.splice(index, 1, ...expandedItems);
      return this.applyOverridesReusable(next, reusableFormDefs, visitedReusableFormNames);
    }
    return items;
  }

  /**
   * Expand a reusable form config definition to the actual form component definition(s).
   * @param item The reusable form component definition.
   * @param reusableFormDefs
   * @protected
   */
  protected applyOverrideReusableExpand(
    item: ReusableFormComponentDefinitionFrame,
    reusableFormDefs: ReusableFormDefinitions,
    visitedReusableFormNames: Set<string> = new Set<string>(),
  ): AvailableFormComponentDefinitionFrames[] {
    if (item.relatedDisplay !== undefined) {
      throw new Error(
        'Declare relatedDisplay on the effective reusable field or group, not on a ReusableComponent usage.',
      );
    }
    const reusableFormName = item?.overrides?.reusableFormName ?? '';

    if (visitedReusableFormNames.has(reusableFormName)) {
      const visitedPath = [...visitedReusableFormNames, reusableFormName].join(' -> ');
      throw new Error(
        `Circular reusable form reference detected for '${reusableFormName}'. Expansion path: ${visitedPath}.`,
      );
    }

    visitedReusableFormNames.add(reusableFormName);

    const expandedItemsRaw = Object.keys(reusableFormDefs).includes(reusableFormName)
      ? reusableFormDefs[reusableFormName]
      : [];
    try {
      const expandedItems = this.applyOverridesReusable(expandedItemsRaw, reusableFormDefs, visitedReusableFormNames);
      const additionalItemsRaw = item.component.config?.componentDefinitions ?? [];
      const additionalItems = this.applyOverridesReusable(
        additionalItemsRaw,
        reusableFormDefs,
        visitedReusableFormNames,
      );

      const expandedItemNames = expandedItems.map((i) => i.name);
      const extraAdditionalItems = additionalItems.filter((i) => !expandedItemNames.includes(i.name));
      if (extraAdditionalItems.length > 0) {
        throw new Error(
          'Invalid usage of reusable form config. ' +
            `Each item in the ${ReusableComponentName} componentDefinitions must have a name that matches an item in the reusable form config '${reusableFormName}'. ` +
            `Names '${extraAdditionalItems.map((i) => i.name)}' did not match any reusable form config items. ` +
            `Available names are '${expandedItems
              .map((i) => i.name)
              .sort()
              .join(', ')}'.`,
        );
      }

      const preserveWrapperExpressions = expandedItems.length === 1 && item.expressions !== undefined;
      const result = [];
      for (const expandedItem of expandedItems) {
        const additionalItemsMatched = additionalItems.filter(
          (additionalItem) => expandedItem.name === additionalItem.name,
        );
        if (additionalItemsMatched.length > 1) {
          throw new Error(
            'Invalid usage of reusable form config. ' +
              `Each item in the ${ReusableComponentName} componentDefinitions must have a unique name. ` +
              `These names were not unique '${Array.from(new Set(additionalItemsMatched.map((i) => i.name)))
                .sort()
                .join(', ')}'.`,
          );
        }

        if (additionalItemsMatched.length === 1) {
          const additionalItem = additionalItemsMatched[0];
          const known = {
            component: { reusable: expandedItem.component.class, additional: additionalItem.component.class },
            model: { reusable: expandedItem.model?.class, additional: additionalItem.model?.class },
            layout: { reusable: expandedItem.layout?.class, additional: additionalItem.layout?.class },
          };
          for (const [key, values] of Object.entries(known)) {
            const reusableValue = values.reusable;
            const additionalValue = values.additional;
            if (reusableValue && additionalValue && reusableValue !== additionalValue) {
              throw new Error(
                'Invalid usage of reusable form config. The class must match the reusable form config. ' +
                  "To change the class, use 'formModeClasses'. " +
                  `The ${key} class in reusable form config '${reusableFormName}' item '${expandedItem.name}' ` +
                  `is '${reusableValue}' given class was '${additionalValue}'.`,
              );
            }
          }
        }

        const newItem = _mergeWith(
          {},
          expandedItem,
          additionalItemsMatched.length === 1 ? additionalItemsMatched[0] : {},
          (objValue, srcValue, key) => {
            if (key === 'expressions' && Array.isArray(srcValue)) {
              return srcValue;
            }
            return undefined;
          },
        );
        const preview = (item as Partial<FormComponentDefinitionOutline>).previewDefinition;
        if (preview) {
          const previewItem = newItem as Partial<FormComponentDefinitionOutline>;
          previewItem.previewDefinition ??= preview;
        }
        if (preserveWrapperExpressions) {
          newItem.expressions = item.expressions;
        }
        // Apply replaceName during reusable expansion so downstream data-model path binding
        // uses the final component name rather than the reusable template name.
        if (additionalItemsMatched.length === 1 && additionalItemsMatched[0].overrides?.replaceName !== undefined) {
          newItem.name = additionalItemsMatched[0].overrides?.replaceName;
        }
        result.push(newItem);
      }

      return result;
    } finally {
      visitedReusableFormNames.delete(reusableFormName);
    }
  }

  /**
   * Apply any overrides that transform a component into another component.
   * @param source The original component.
   * @param formMode The current form mode.
   * @param options Additional options for applying override transforms.
   * @param options.phase The phase of the form config processing to run.
   * @param options.reusableFormDefs The available reusable form definitions.
   * @param options.removeOverrides True to remove all overrides, false to retain the overrides that the client visitor might use.
   * @returns The transformed form component.
   */
  public applyOverrideTransform(
    source: AllFormComponentDefinitionOutlines,
    formMode: FormModesConfig,
    options?: { phase?: 'construct' | 'client'; reusableFormDefs?: ReusableFormDefinitions; removeOverrides?: boolean },
  ): AllFormComponentDefinitionOutlines {
    const original: AllFormComponentDefinitionOutlines = _cloneDeep(source);
    const phase = options?.phase ?? 'construct';
    this.activeReusableFormDefs = options?.reusableFormDefs ?? {};

    // Get the component class name, this is also used as the form component identifier.
    const originalComponentClassName = original.component.class;

    // Get the provided transforms for the provided form mode.
    let transforms = original?.overrides?.formModeClasses?.[formMode] ?? {};

    const fail = (setting: string, error: unknown, explanation?: string): never => {
      const pointer = source.previewDefinition?.pointer;
      if (pointer !== undefined)
        throw new FormConstructionError(
          pointer + '/overrides/formModeClasses/' + formMode + '/' + setting,
          error,
          explanation,
        );
      throw error;
    };

    // Apply any default transform for the provided form mode.
    const deferViewModeContentFlatteningAtConstruct =
      phase === 'construct' &&
      formMode === 'view' &&
      new Set<string>([RepeatableComponentName, GroupFieldComponentName]).has(originalComponentClassName);
    const shouldForceViewTransform =
      (original?.overrides as Record<string, unknown> | undefined)?.[this.forcedViewTransformOverrideKey] === true;
    const skipAutomaticViewTransform =
      formMode === 'view' &&
      !shouldForceViewTransform &&
      originalComponentClassName !== CheckboxWithDetailsComponentName &&
      original.constraints?.allowModes?.includes('view') === true;

    const hasExplicitTemplate = typeof transforms.template === 'string' && transforms.template.trim().length > 0;
    if (
      originalComponentClassName in this.defaultTransforms &&
      !deferViewModeContentFlatteningAtConstruct &&
      (!skipAutomaticViewTransform || hasExplicitTemplate)
    ) {
      const defaultTransform = this.defaultTransforms[originalComponentClassName] ?? {};
      if (formMode in defaultTransform) {
        const defaultTransformClasses = defaultTransform[formMode] ?? {};
        transforms = _merge({}, defaultTransformClasses, transforms);
      }
    }
    const transformComponentClassName = transforms?.component;

    // Check that the transform is valid.
    if (!transformComponentClassName && (transforms.model || transforms.layout)) {
      fail(
        transforms.model ? 'model' : 'layout',
        new Error('A transform must specify the component class when specifying other classes.'),
        'choose a component class for this transform, or remove the model and layout overrides.',
      );
    }

    // Get the known transformations for the source form component definition.
    const sourceKnownTransforms = this.knownTransforms[originalComponentClassName] ?? {};

    // Return the source unmodified if there are no transforms specified.
    // Return the source unmodified if the transformation is to the same component
    const isTransformExpected =
      transformComponentClassName &&
      transformComponentClassName !== originalComponentClassName &&
      Object.keys(transforms).length > 0;

    // If a transform was provided, check that it is a known transform.
    const transformFunc =
      isTransformExpected && Object.hasOwn(sourceKnownTransforms, transformComponentClassName)
        ? sourceKnownTransforms[transformComponentClassName]
        : undefined;
    if (isTransformExpected && typeof transformFunc !== 'function') {
      fail(
        'component',
        new Error(
          `The source component class '${originalComponentClassName}' does not define a transform to target component class '${transformComponentClassName}'.`,
        ),
        `choose a compatible component for the ${formMode === 'view' ? 'View' : 'Edit'} transform.`,
      );
    }

    const hasTransform = typeof transformFunc === 'function';
    let result = original;
    try {
      if (hasTransform) result = transformFunc.call(this, original, formMode);
    } catch (error) {
      fail('component', error, `check the ${formMode === 'view' ? 'View' : 'Edit'} transform and its field settings.`);
    }
    if (original.previewDefinition) result.previewDefinition = original.previewDefinition;
    if (original.readShape !== undefined) result.readShape = original.readShape;
    if (original.relatedDisplay !== undefined) {
      result.relatedDisplay = { ...original.relatedDisplay };
    }
    if (formMode === 'view' && hasTransform && result.component?.class === ContentComponentName) {
      Object.assign(result, { [viewMetadataSource]: original });
    }
    if (formMode === 'view' && hasTransform && original.overrides?.formModeClasses?.view?.component) {
      Object.assign(result, { [explicitViewComponentTransform]: true });
    }
    if (
      formMode === 'view' &&
      hasTransform &&
      result?.component?.class === ContentComponentName &&
      typeof transforms.template === 'string' &&
      transforms.template.trim().length > 0 &&
      result.component.config !== undefined
    ) {
      result.component.config.template = transforms.template;
      result.component.config.visible = true;
      if (original.layout?.config?.visible === false && result.layout?.config !== undefined) {
        result.layout.config.visible = !this.isDeepEmpty(result.component.config.content);
      }
    }

    // Use 'replaceName' to update the form component name.
    if (original.overrides?.replaceName !== undefined) {
      result.name = original.overrides?.replaceName;
    }

    // Remove the 'overrides' property, as it has been applied and so should not be present in the form config.
    if ('overrides' in result && (phase === 'client' || options?.removeOverrides === true || formMode !== 'view')) {
      // In the client phase or if the formMode is not 'view', the overrides have already been applied.
      // The 'options.removeOverrides' setting provides a way to obtain the 'construct' phase with the overrides removed.
      delete result.overrides;
    } else if ('overrides' in result && phase === 'construct') {
      // The client visitor might use the overrides.formModeClasses[formMode] properties.
      // Keep them in the construct phase, unless options?.removeOverrides is true.
      delete result.overrides?.replaceName;
      delete result.overrides?.reusableFormName;
    }

    if (isTransformExpected) {
      this.logger.verbose(
        `Component '${source?.name}' ${hasTransform ? 'transformed' : 'unmodified'} ` +
          `from '${originalComponentClassName}' to '${transformComponentClassName}'.`,
      );
    }

    return result;
  }

  /* Additional Question Tree */

  /**
   * Create reusable components from the question tree questions DSL.
   * @param name The form component name.
   * @param lineagePath The form component lineage path.
   * @param item The question tree component.
   * @param modelData The question tree model data.
   * @private
   */
  public applyQuestionTreeDsl(
    name: string | null,
    lineagePath: LineagePaths,
    item: QuestionTreeFieldComponentDefinitionOutline,
    modelData?: unknown,
  ): AvailableFormComponentDefinitionFrames[] {
    if (!name) {
      throw new Error(`${this.logName}: A name is required to apply the question tree DSL.`);
    }
    const availableOutcomeValues = (item.config?.availableOutcomes ?? []).map((i) => i.value);
    const availableMeta = item.config?.availableMeta ?? {};
    const questions = item.config?.questions ?? [];

    // Prepare question and answer info to assist checking for valid structure
    const { errors, questionAnswerValuesMap } = this.questionTreeHelper.validateQuestions(questions);

    questions.forEach((question, questionIndex) => {
      errors.push(
        ...this.questionTreeHelper.validateQuestion(
          question,
          questionIndex,
          availableOutcomeValues,
          availableMeta,
          questionAnswerValuesMap,
        ),
      );
    });

    if (errors.length > 0) {
      throw new Error(`${this.logName}: Question tree is not valid: ${errors.join(' ')}`);
    }

    const result: AvailableFormComponentDefinitionFrames[] = questions.map((question) =>
      this.questionTreeHelper.transformQuestionConfig(name, lineagePath, item, modelData, question.id, questions),
    );

    // Add hidden inputs for outcome info.
    // This component allows the outcome and details to be stored within the question tree data model.
    const outcomeComponent: AvailableFormComponentDefinitionFrames = {
      name: QuestionTreeOutcomeInfoKey,
      component: { class: 'SimpleInputComponent', config: { type: 'hidden', visible: false } },
      layout: { class: 'DefaultLayout', config: { visible: false } },
    };
    result.push(outcomeComponent);

    return result;
  }

  /**
   * Check that only the allowed form component frames have been used.
   * @param items The form components after reusable components have been applied.
   * @private
   */
  public applyQuestionTreeFrames(
    items: AvailableFormComponentDefinitionFrames[],
  ): AvailableFormComponentDefinitionFrames[] {
    const result: AvailableFormComponentDefinitionFrames[] = [];
    for (const item of items) {
      if (isTypeFormComponentDefinitionName<SimpleInputFormComponentDefinitionFrame>(item, SimpleInputComponentName)) {
        result.push(item);
        continue;
      }
      if (
        isTypeFormComponentDefinitionName<CheckboxInputFormComponentDefinitionFrame>(item, CheckboxInputComponentName)
      ) {
        result.push(item);
        continue;
      }
      if (isTypeFormComponentDefinitionName<RadioInputFormComponentDefinitionFrame>(item, RadioInputComponentName)) {
        result.push(item);
        continue;
      }
      if (isTypeFormComponentDefinitionName<ReusableFormComponentDefinitionFrame>(item, ReusableComponentName)) {
        result.push(item);
        continue;
      }
      throw new Error(
        `${this.logName}: Invalid form component frame ${item.name} class ${item.component.class} in Question Tree.`,
      );
    }
    return result;
  }

  /* Transforms between components */

  private resolveReusableViewTemplate(templateKey: string, fallbackTemplate: string): string {
    const reusableDefs = this.activeReusableFormDefs ?? {};
    const reusableEntry = reusableDefs[templateKey];
    if (!Array.isArray(reusableEntry)) {
      this.logger.debug(`Reusable view template key '${templateKey}' missing, using fallback template.`);
      return fallbackTemplate;
    }
    if (reusableEntry.length !== 1) {
      this.logger.debug(
        `Reusable view template key '${templateKey}' must contain exactly one component definition, found ${reusableEntry.length}. Using fallback template.`,
      );
      return fallbackTemplate;
    }

    const reusableDef = reusableEntry[0];
    const reusableClassName = reusableDef?.component?.class;
    if (reusableClassName !== ContentComponentName) {
      this.logger.debug(
        `Reusable view template key '${templateKey}' expected class '${ContentComponentName}', got '${reusableClassName ?? ''}'. Using fallback template.`,
      );
      return fallbackTemplate;
    }

    const template = (reusableDef.component.config as { template?: string } | undefined)?.template?.trim?.() ?? '';
    if (template.length === 0) {
      this.logger.debug(
        `Reusable view template key '${templateKey}' has empty ContentComponent template, using fallback template.`,
      );
      return fallbackTemplate;
    }

    return template;
  }

  private substituteReusableTemplateSlots(template: string, slots: Record<string, string>): string {
    let resolved = template;
    for (const [slot, value] of Object.entries(slots)) {
      if (!this.reusableFragmentSlotNames.has(slot)) {
        continue;
      }
      resolved = resolved.split(`[[${slot}]]`).join(value);
      resolved = resolved.split(`{{${slot}}}`).join(value);
      resolved = resolved.split(`{{{${slot}}}}`).join(value);
    }
    return resolved;
  }

  private sourceSimpleInputComponentTargetContentComponent(
    source: SimpleInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    this.commonContentPlain(source, target);

    const sourceConfig = source.component?.config as { type?: string } | undefined;
    if (sourceConfig?.type === 'url' && target.component.config !== undefined) {
      const template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafLink,
        this.linkLeafFallbackTemplate,
      );
      target.component.config.template = this.substituteReusableTemplateSlots(template, { valueExpr: 'content' });
    }
    if (sourceConfig?.type === 'hidden') {
      if (target.component.config) {
        target.component.config.visible = false;
      }

      const targetLayoutConfig = target.layout?.config as { visible?: boolean } | undefined;
      if (targetLayoutConfig) {
        targetLayoutConfig.visible = false;
      }
    }

    return target;
  }

  private sourceTextAreaComponentTargetContentComponent(
    source: TextAreaFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (target.component.config !== undefined && source.model?.config?.value !== undefined) {
      target.component.config.content = source.model.config.value;
      target.component.config.template = `<span>{{{plaintextToHtml content}}}</span>`;
    }
    return target;
  }

  private sourceDropdownInputComponentTargetContentComponent(
    source: DropdownInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (target.component.config !== undefined && source.model?.config?.value !== undefined) {
      const value = source.model.config.value;
      const options = source.component.config?.options ?? [];
      const values = value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
      this.commonContentOptionList(target, values, options);
    }
    return target;
  }

  private sourceCheckboxInputComponentTargetContentComponent(
    source: CheckboxInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);

    const value = source.model?.config?.value;
    if (target.component.config && source.component.config?.booleanMode) {
      target.component.config.content = value;
      target.component.config.template = this.renderBooleanCheckbox('content', source);
    } else if (target.component.config && value !== undefined) {
      const values = value === null ? [] : Array.isArray(value) ? value : [value];
      this.commonContentOptionList(target, values, source.component.config?.options);
    }

    return target;
  }

  private sourceCheckboxWithDetailsTargetContent(
    source: CheckboxWithDetailsFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (target.component.config) {
      const saved = readCheckboxWithDetailsRows(source.model?.config?.value);
      const project = this.checkboxDetailsViewProjection(source);
      target.component.config.content = project ? project(saved) : saved;
      target.component.config.template = this.renderCheckboxDetailsView('content');
    }
    return target;
  }

  /**
   * Keep the saved row shape available in the template context and attach
   * presentation only to selected rows. Build the lookup once per field,
   * including fields rendered many times through a repeatable template.
   */
  private checkboxDetailsViewProjection(
    component: AllFormComponentDefinitionOutlines,
  ): ((value: unknown) => unknown) | undefined {
    const className = component.component.class;
    const override = component.overrides?.formModeClasses?.view;
    if (
      override?.component !== className &&
      override?.template?.trim() &&
      this.effectiveViewTargetsContentComponent(className, override)
    )
      return undefined;

    if (className === CheckboxWithDetailsComponentName) {
      const config = component.component.config as CheckboxWithDetailsFieldComponentConfigOutline | undefined;
      const options = new Map((config?.options ?? []).map((option) => [option.value, option]));
      return (value) =>
        readCheckboxWithDetailsRows(value).map((row) => {
          const option = options.get(row.value);
          return {
            ...row,
            label: option?.label ?? row.value,
            displayDetails: checkboxDetailsDisplayFields(config, row),
          };
        });
    }
    if (className === RepeatableComponentName) {
      const template = (component as RepeatableFormComponentDefinitionOutline).component.config?.elementTemplate;
      const project = template && this.checkboxDetailsViewProjection(template);
      return project && ((value) => (Array.isArray(value) ? value.map(project) : value));
    }
    if (className === GroupFieldComponentName) {
      const fields = new Map<string, (value: unknown) => unknown>();
      for (const child of this.getRenderableGroupChildren(component) ?? []) {
        const project = this.checkboxDetailsViewProjection(child);
        if (child.name && project) fields.set(child.name, project);
      }
      if (fields.size > 0) {
        return (value) =>
          _isPlainObject(value)
            ? Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(([name, entry]) => {
                  const project = fields.get(name);
                  return [name, project ? project(entry) : entry];
                }),
              )
            : value;
      }
    }
    return undefined;
  }

  private renderCheckboxDetailsView(expression: string): string {
    return [
      `{{#if ${expression}}}<ul class="rb-view-checkbox-details">`,
      `{{#each ${expression} as |row|}}<li><strong>{{#with @root}}{{t row.label}}{{/with}}</strong>`,
      '{{#if row.displayDetails}}<dl>{{#each row.displayDetails as |detail|}}',
      '<dt>{{#with @root}}{{t detail.label}}{{/with}}</dt><dd>{{{plaintextToHtml detail.answer}}}</dd>',
      '{{/each}}</dl>{{/if}}</li>{{/each}}</ul>{{/if}}',
    ].join('');
  }

  private sourceRadioInputComponentTargetContentComponent(
    source: RadioInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);

    if (target.component.config !== undefined && source.model?.config?.value !== undefined) {
      // Radio value can be string, null, array. If string or array, get the labels.
      // Can have 0 or 1 values.
      const values =
        source.model.config.value === null
          ? []
          : Array.isArray(source.model.config.value)
            ? source.model.config.value
            : [source.model.config.value];
      const options = source.component.config?.options ?? [];

      this.commonContentOptionList(target, values, options);
    }

    return target;
  }

  private sourceDateInputComponentTargetContentComponent(
    source: DateInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);

    if (target.component.config !== undefined && source.model?.config?.value !== undefined) {
      target.component.config.content = source.model.config.value;
      target.component.config.template = this.renderDateInputValue('content', source);
    }

    return target;
  }

  private sourceTypeaheadInputComponentTargetContentComponent(
    source: TypeaheadInputFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }

    const value = source.model.config.value;
    const displayValue = this.resolveTypeaheadContentValue(value, source);
    const configured = source.component.config;
    const valueField = configured?.valueField || 'value';
    const storedCode =
      value && typeof value === 'object'
        ? (value[valueField] ??
          this.getConfiguredTypeaheadStoredValue(
            value,
            valueField,
            source,
            this.isConfiguredTypeaheadValueField.bind(this),
          ))
        : value;
    target.component.config.content =
      source.previewDefinition?.sampleLookup && (storedCode === 'preview-option-1' || storedCode === 'preview-option-2')
        ? storedCode
        : displayValue;
    target.component.config.template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafPlain,
      `<span>{{content}}</span>`,
    );
    if (source.previewDefinition?.sampleLookup) {
      target.component.config.template = this.renderPreviewLookup('content', target.component.config.template);
    }

    return target;
  }

  private resolveTypeaheadContentValue(
    value: TypeaheadInputModelValueType | undefined,
    source: TypeaheadInputFormComponentDefinitionOutline,
  ): string {
    if (typeof value === 'string') {
      return value;
    }
    if (!value || typeof value !== 'object') {
      return '';
    }

    const configuredValue = value as TypeaheadInputModelOptionValue;
    const componentConfig = source.component.config as
      | {
          labelField?: string;
          valueField?: string;
          optionObjectFields?: Record<string, string>;
        }
      | undefined;

    const labelField = componentConfig?.labelField?.trim?.() || 'label';
    const valueField = componentConfig?.valueField?.trim?.() || 'value';
    const preferredFields = this.getTypeaheadDisplayFields(source);
    const candidates = [
      configuredValue.label,
      this.getConfiguredTypeaheadStoredValue(
        configuredValue,
        labelField,
        source,
        this.isConfiguredTypeaheadLabelField.bind(this),
      ),
      configuredValue[labelField],
      ...preferredFields.map((field) =>
        this.getConfiguredTypeaheadStoredValue(
          configuredValue,
          field,
          source,
          this.isConfiguredTypeaheadLabelField.bind(this),
        ),
      ),
      ...preferredFields.map((field) => configuredValue[field]),
      this.getConfiguredTypeaheadStoredValue(
        configuredValue,
        valueField,
        source,
        this.isConfiguredTypeaheadValueField.bind(this),
      ),
      configuredValue[valueField],
      configuredValue.value,
    ];

    const resolvedValue = candidates.find((candidate) => candidate !== undefined && candidate !== null);
    return resolvedValue === undefined ? '' : String(resolvedValue);
  }

  private getConfiguredTypeaheadStoredValue(
    value: TypeaheadInputModelOptionValue,
    sourcePath: string,
    source: TypeaheadInputFormComponentDefinitionOutline,
    matchesField: (
      fieldName: string,
      configuredSourcePath: string,
      source: TypeaheadInputFormComponentDefinitionOutline,
    ) => boolean,
  ): unknown {
    const optionObjectFields = this.getTypeaheadOptionObjectFields(source);
    const directMatch = Object.entries(optionObjectFields).find(
      ([fieldName, configuredSourcePath]) => configuredSourcePath === sourcePath && value[fieldName] !== undefined,
    );
    if (directMatch) {
      return value[directMatch[0]];
    }

    const semanticMatch = Object.entries(optionObjectFields).find(
      ([fieldName, configuredSourcePath]) =>
        matchesField(fieldName, configuredSourcePath, source) && value[fieldName] !== undefined,
    );
    return semanticMatch ? value[semanticMatch[0]] : undefined;
  }

  private getTypeaheadOptionObjectFields(source: TypeaheadInputFormComponentDefinitionOutline): Record<string, string> {
    const optionObjectFields = (source.component.config as { optionObjectFields?: unknown } | undefined)
      ?.optionObjectFields;
    if (!optionObjectFields || typeof optionObjectFields !== 'object' || Array.isArray(optionObjectFields)) {
      return {};
    }
    return optionObjectFields as Record<string, string>;
  }

  private isConfiguredTypeaheadLabelField(
    fieldName: string,
    sourcePath: string,
    source: TypeaheadInputFormComponentDefinitionOutline,
  ): boolean {
    const labelField = (source.component.config as { labelField?: string } | undefined)?.labelField ?? 'label';
    return fieldName === labelField || sourcePath === labelField || fieldName === 'label' || sourcePath === 'label';
  }

  private isConfiguredTypeaheadValueField(
    fieldName: string,
    sourcePath: string,
    source: TypeaheadInputFormComponentDefinitionOutline,
  ): boolean {
    const valueField = (source.component.config as { valueField?: string } | undefined)?.valueField ?? 'value';
    return fieldName === valueField || sourcePath === valueField || fieldName === 'value' || sourcePath === 'value';
  }

  private sourceRichTextEditorComponentTargetContentComponent(
    source: RichTextEditorFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    const outputFormat = this.resolveRichTextOutputFormat(source);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }

    target.component.config.content = source.model.config.value;
    const fallbackTemplate = `{{{markdownToHtml content "${this.escapeForHandlebarsLiteral(outputFormat)}"}}}`;
    target.component.config.template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafRichText,
      fallbackTemplate,
    );
    target.component.config = {
      ...target.component.config,
      outputFormat,
    };

    return target;
  }

  private resolveRichTextOutputFormat(source: RichTextEditorFormComponentDefinitionOutline): 'html' | 'markdown' {
    return (source.component?.config as { outputFormat?: 'html' | 'markdown' } | undefined)?.outputFormat ?? 'html';
  }

  private sourceFileUploadComponentTargetContentComponent(
    source: FileUploadFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }
    target.component.config.content = source.model.config.value;
    const uploadTemplate = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafFileUpload,
      `<ul class="rb-view-file-upload">{{#each [[valueExpr]]}<li>{{#if (attachmentDownloadUrl this oid branding portal)}}<a href="{{attachmentDownloadUrl this oid branding portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.fileId}}</a>{{else}}{{default this.name this.fileId}}{{/if}}{{#if this.notes}}<div class="text-muted"><small>{{this.notes}}</small></div>{{/if}}</li>{{/each}}</ul>`,
    );
    target.component.config.template = this.substituteReusableTemplateSlots(uploadTemplate, { valueExpr: 'content' });
    return target;
  }

  private sourceDataLocationComponentTargetContentComponent(
    source: DataLocationFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }
    target.component.config.content = source.model.config.value;
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafDataLocation,
      this.dataLocationLeafFallbackTemplate,
    );
    const componentConfig = source.component?.config as
      | {
          typeHeader?: string;
          locationHeader?: string;
          notesHeader?: string;
          iscHeader?: string;
          notesEnabled?: boolean;
          iscEnabled?: boolean;
        }
      | undefined;
    const typeHeader = componentConfig?.typeHeader ?? 'Type';
    const locationHeader = componentConfig?.locationHeader ?? 'Location';
    const notesHeader = componentConfig?.notesHeader ?? 'Notes';
    const iscHeader = componentConfig?.iscHeader ?? 'Information Security Classification';
    const notesEnabled = componentConfig?.notesEnabled !== false;
    const iscEnabled = componentConfig?.iscEnabled === true;
    target.component.config.template = this.substituteReusableTemplateSlots(template, {
      valueExpr: 'content',
      typeHeaderHtml: `{{t "${this.escapeForHandlebarsLiteral(typeHeader)}"}}`,
      locationHeaderHtml: `{{t "${this.escapeForHandlebarsLiteral(locationHeader)}"}}`,
      notesHeaderCellHtml: notesEnabled
        ? `<th width="20%">{{t "${this.escapeForHandlebarsLiteral(notesHeader)}"}}</th>`
        : '',
      iscHeaderCellHtml: iscEnabled ? `<th width="20%">{{t "${this.escapeForHandlebarsLiteral(iscHeader)}"}}</th>` : '',
      notesCellHtml: notesEnabled ? `<td>{{default this.notes ""}}</td>` : '',
      iscCellHtml: iscEnabled ? `<td>{{default this.isc ""}}</td>` : '',
    });
    return target;
  }

  private sourcePDFListComponentTargetContentComponent(
    source: PDFListFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source as unknown as AllFormComponentDefinitionOutlines, formMode);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }
    target.component.config.content = source.model.config.value;
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafPDFList,
      this.pdfListLeafFallbackTemplate,
    );
    target.component.config.template = this.substituteReusableTemplateSlots(template, {
      valueExpr: 'content',
    });
    return target;
  }

  private sourcePublishDataLocationSelectorComponentTargetContentComponent(
    source: PublishDataLocationSelectorFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source as unknown as AllFormComponentDefinitionOutlines, formMode);
    if (!target.component.config || source.model?.config?.value === undefined) {
      return target;
    }
    target.component.config.content = source.model.config.value;
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafPublishDataLocationSelector,
      this.publishDataLocationSelectorLeafFallbackTemplate,
    );
    const componentConfig = source.component?.config as
      | {
          typeHeader?: string;
          locationHeader?: string;
          notesHeader?: string;
          iscHeader?: string;
          notesEnabled?: boolean;
          iscEnabled?: boolean;
        }
      | undefined;
    const typeHeader = componentConfig?.typeHeader ?? 'Type';
    const locationHeader = componentConfig?.locationHeader ?? 'Location';
    const notesHeader = componentConfig?.notesHeader ?? 'Notes';
    const iscHeader = componentConfig?.iscHeader ?? 'Information Security Classification';
    const notesEnabled = componentConfig?.notesEnabled !== false;
    const iscEnabled = componentConfig?.iscEnabled === true;
    target.component.config.template = this.substituteReusableTemplateSlots(template, {
      valueExpr: 'content',
      typeHeaderHtml: `{{t "${this.escapeForHandlebarsLiteral(typeHeader)}"}}`,
      locationHeaderHtml: `{{t "${this.escapeForHandlebarsLiteral(locationHeader)}"}}`,
      notesHeaderCellHtml: notesEnabled
        ? `<th width="20%">{{t "${this.escapeForHandlebarsLiteral(notesHeader)}"}}</th>`
        : '',
      iscHeaderCellHtml: iscEnabled ? `<th width="20%">{{t "${this.escapeForHandlebarsLiteral(iscHeader)}"}}</th>` : '',
      notesCellHtml: notesEnabled ? `<td>{{default this.notes ""}}</td>` : '',
      iscCellHtml: iscEnabled ? `<td>{{default this.isc ""}}</td>` : '',
    });
    return target;
  }

  private sourceCheckboxTreeComponentTargetContentComponent(
    source: CheckboxTreeFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source as any, formMode);
    if (!target.component.config) {
      return target;
    }

    if (source.model?.config?.value !== undefined) {
      target.component.config.content = source.model.config.value;
    }

    target.component.config.template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.leafCheckboxTree,
      `<ul>{{#each content}}<li>{{default this.label this.notation}}</li>{{/each}}</ul>`,
    );

    return target;
  }

  private sourceQuestionTreeComponentTargetContentComponent(
    source: QuestionTreeFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source as unknown as AllFormComponentDefinitionOutlines, formMode);
    if (!target.component.config) {
      return target;
    }

    const answers = this.buildQuestionTreeViewRows(source);
    target.component.config.content = answers;
    target.component.config.template =
      '{{#if content}}<div class="rb-view-group">{{#each content}}<div class="rb-view-row"><div class="rb-view-label">{{#with @root}}{{t ../questionLabel}}{{/with}}</div><div class="rb-view-value">{{#if answerLabels}}<ul>{{#each answerLabels}}<li>{{#with @root}}{{t ../label}}{{/with}}</li>{{/each}}</ul>{{else}}{{#with @root}}{{t ../answerLabel}}{{/with}}{{/if}}</div></div>{{/each}}</div>{{/if}}';
    return target;
  }

  private isDeepEmpty(value: any): boolean {
    if (value === null || value === undefined || value === '') {
      return true;
    }
    if (Array.isArray(value)) {
      return value.every((item) => this.isDeepEmpty(item));
    }
    if (typeof value === 'object') {
      return Object.values(value).every((val) => this.isDeepEmpty(val));
    }
    return false;
  }

  private buildQuestionTreeViewRows(source: QuestionTreeFormComponentDefinitionOutline): Array<{
    questionLabel: string;
    answerLabel?: string;
    answerLabels?: Array<{ label: string }>;
  }> {
    const questions = source.component?.config?.questions ?? [];
    const valueMap = (source.model?.config?.value ?? {}) as Record<string, unknown>;
    const childComponentMap = new Map(
      (source.component?.config?.componentDefinitions ?? []).map((componentDefinition) => [
        componentDefinition.name,
        componentDefinition,
      ]),
    );
    const rows: Array<{ questionLabel: string; answerLabel?: string; answerLabels?: Array<{ label: string }> }> = [];

    for (const question of questions) {
      const childComponent = childComponentMap.get(question.id);
      const selectedValues = this.normaliseQuestionTreeAnswerValues(
        valueMap[question.id] ??
          childComponent?.model?.config?.value ??
          (childComponent?.component?.config as { content?: unknown } | undefined)?.content,
      );
      if (selectedValues.length === 0) {
        continue;
      }

      const answerLabels = selectedValues.map((value) =>
        this.resolveQuestionTreeAnswerLabel(source.name ?? undefined, question, childComponent, value),
      );
      if (answerLabels.length === 0) {
        continue;
      }

      rows.push({
        questionLabel: this.resolveQuestionTreeQuestionLabel(source.name ?? undefined, question),
        ...(answerLabels.length === 1
          ? { answerLabel: answerLabels[0] }
          : { answerLabels: answerLabels.map((label) => ({ label })) }),
      });
    }

    return rows;
  }

  private normaliseQuestionTreeAnswerValues(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      return [value];
    }
    return [];
  }

  private resolveQuestionTreeQuestionLabel(componentName: string | undefined, question: QuestionTreeQuestion): string {
    if (typeof question.label === 'string' && question.label.trim().length > 0) {
      return question.label;
    }
    const keyPrefix = (componentName ?? '').trim().replace(/^@+/, '') || 'questiontree';
    return `@${keyPrefix}-item-${question.id}-label`;
  }

  private resolveQuestionTreeAnswerLabel(
    componentName: string | undefined,
    question: QuestionTreeQuestion,
    childComponent: AvailableFormComponentDefinitionFrames | AllFormComponentDefinitionOutlines | undefined,
    answerValue: string,
  ): string {
    const generatedOptionLabel = (
      childComponent?.component?.config as { options?: Array<{ value?: string; label?: string | null }> } | undefined
    )?.options?.find((option) => option.value === answerValue)?.label;
    if (typeof generatedOptionLabel === 'string' && generatedOptionLabel.trim().length > 0) {
      return generatedOptionLabel;
    }
    const matchedAnswer = question.answers.find((answer) => answer.value === answerValue);
    if (!matchedAnswer) {
      return answerValue;
    }
    return this.resolveQuestionTreeAnswerLabelFromConfig(componentName, question.id, matchedAnswer);
  }

  private resolveQuestionTreeAnswerLabelFromConfig(
    componentName: string | undefined,
    questionId: string,
    answer: QuestionTreeQuestionAnswer,
  ): string {
    if (typeof answer.label === 'string' && answer.label.trim().length > 0) {
      return answer.label;
    }
    const keyPrefix = (componentName ?? '').trim().replace(/^@+/, '') || 'questiontree';
    return `@${keyPrefix}-${questionId}-${answer.value}`;
  }

  private sourceRepeatableComponentTargetContentComponent(
    source: RepeatableFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (target.component.config) {
      const rawArray = Array.isArray(source.model?.config?.value) ? source.model?.config?.value : [];
      const rows = rawArray.filter((item) => !this.isDeepEmpty(item));
      const project = this.checkboxDetailsViewProjection(source);
      target.component.config.content = project ? project(rows) : rows;
      target.component.config.template = this.generateTemplateForComponent(source, 'content');
    }
    return target;
  }

  private extractDescendantValues(component: AllFormComponentDefinitionOutlines): Record<string, any> {
    const values: Record<string, any> = {};
    const traverse = (comp: AllFormComponentDefinitionOutlines) => {
      if (comp.name) {
        let valueToSet: any = '';
        if (comp.model && comp.model.config) {
          const modelValue = comp.model.config.value;
          const defaultValue = comp.model.config.defaultValue;
          valueToSet = modelValue !== undefined ? modelValue : defaultValue !== undefined ? defaultValue : '';
        }
        values[comp.name] = valueToSet;
      }
      const config = comp.component?.config as Record<string, unknown> | undefined;
      if (config) {
        if (Array.isArray(config.componentDefinitions)) {
          (config.componentDefinitions as AllFormComponentDefinitionOutlines[]).forEach(traverse);
        }
        if (Array.isArray(config.tabs)) {
          (config.tabs as AllFormComponentDefinitionOutlines[]).forEach(traverse);
        }
        if (Array.isArray(config.panels)) {
          (config.panels as AllFormComponentDefinitionOutlines[]).forEach(traverse);
        }
        // Reusable component elements within a group
        if (config.elementTemplate) {
          traverse(config.elementTemplate as AllFormComponentDefinitionOutlines);
        }
      }
    };

    // Do not capture the group's own value, just start traversing its children.
    // (If the group had a value, we wouldn't need to rebuild it from descendants).
    const rootConfig = component.component?.config as Record<string, unknown> | undefined;
    if (rootConfig) {
      if (Array.isArray(rootConfig.componentDefinitions)) {
        (rootConfig.componentDefinitions as AllFormComponentDefinitionOutlines[]).forEach(traverse);
      }
      if (Array.isArray(rootConfig.tabs)) {
        (rootConfig.tabs as AllFormComponentDefinitionOutlines[]).forEach(traverse);
      }
      if (Array.isArray(rootConfig.panels)) {
        (rootConfig.panels as AllFormComponentDefinitionOutlines[]).forEach(traverse);
      }
    }
    return values;
  }

  private pruneGroupValue(
    value: unknown,
    componentDefinitions: AllFormComponentDefinitionOutlines[],
    keepEmptyFields = false,
  ): Record<string, unknown> | undefined {
    if (!_isPlainObject(value) || (!keepEmptyFields && this.isDeepEmpty(value as Record<string, unknown>))) {
      return undefined;
    }
    const result: Record<string, unknown> = {};
    const renderableDefs = componentDefinitions.filter(
      (c) =>
        this.isViewRenderableComponent(c) &&
        (c.component?.class !== ContentComponentName ||
          !!(c as { [viewMetadataSource]?: { model?: unknown } })[viewMetadataSource]?.model),
    );
    const childNames = new Set(renderableDefs.map((c) => c.name).filter((n): n is string => typeof n === 'string'));
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (!childNames.has(key)) {
        continue;
      }
      const childDef = renderableDefs.find((c) => c.name === key);
      const childIsGroup = childDef?.component?.class === GroupFieldComponentName;
      const childIsRepeatable = childDef?.component?.class === RepeatableComponentName;
      if (childIsGroup) {
        const childChildren =
          (childDef?.component?.config as { componentDefinitions?: AllFormComponentDefinitionOutlines[] } | undefined)
            ?.componentDefinitions ?? [];
        const nestedPruned = this.pruneGroupValue(val, childChildren);
        if (nestedPruned !== undefined) {
          result[key] = nestedPruned;
        }
      } else if (childIsRepeatable && Array.isArray(val)) {
        const elementTemplate = (
          childDef?.component?.config as { elementTemplate?: AllFormComponentDefinitionOutlines } | undefined
        )?.elementTemplate;
        const elementChildren =
          elementTemplate?.component?.class === GroupFieldComponentName
            ? ((
                elementTemplate?.component?.config as
                  { componentDefinitions?: AllFormComponentDefinitionOutlines[] } | undefined
              )?.componentDefinitions ?? [])
            : [];
        if (elementChildren.length > 0) {
          result[key] = val.map((item: unknown) => {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              return this.pruneGroupValue(item, elementChildren) ?? {};
            }
            return item;
          });
        } else {
          result[key] = val;
        }
      } else {
        result[key] = val;
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  private sourceGroupComponentTargetContentComponent(
    source: GroupFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const target = this.commonContentComponent(source, formMode);
    if (target.component.config) {
      const contentValue = source.model?.config?.value;
      const children = source?.component?.config?.componentDefinitions ?? [];
      const prunedValue = this.pruneGroupValue(contentValue, children);
      const displayValue =
        prunedValue && !this.isDeepEmpty(prunedValue)
          ? prunedValue
          : // Empty permitted fields still describe the shape used by repeatable templates.
            (this.pruneGroupValue(this.extractDescendantValues(source), children, true) ?? {});
      const project = this.checkboxDetailsViewProjection(source);
      target.component.config.content = project ? project(displayValue) : displayValue;
      target.component.config.template = this.generateTemplateForComponent(source, 'content');
    }
    return target;
  }

  private generateTemplateForComponent(component: AllFormComponentDefinitionOutlines, rootExpr: string): string {
    const className = component?.component?.class;
    if (className === RepeatableComponentName) {
      return this.generateRepeatableTemplate(component as RepeatableFormComponentDefinitionOutline, rootExpr);
    }
    if (className === GroupFieldComponentName) {
      return this.generateGroupTemplate(component as GroupFormComponentDefinitionOutline, rootExpr);
    }
    return this.renderLeafValue(component, rootExpr, []);
  }

  private generateRepeatableTemplate(component: RepeatableFormComponentDefinitionOutline, rootExpr: string): string {
    const elementTemplate = component?.component?.config?.elementTemplate;
    if (!elementTemplate) {
      return `<div class="rb-view-repeatable rb-view-repeatable-list"></div>`;
    }

    const elementViewOverride = (
      elementTemplate as { overrides?: { formModeClasses?: Record<string, { component?: string; template?: string }> } }
    )?.overrides?.formModeClasses?.view;
    const elementClassName = elementTemplate?.component?.class ?? '';
    const elementIsIdentity = elementViewOverride?.component === elementClassName;
    const elementHasCustomTemplate =
      !elementIsIdentity &&
      typeof elementViewOverride?.template === 'string' &&
      elementViewOverride.template.trim().length > 0 &&
      this.effectiveViewTargetsContentComponent(elementClassName, elementViewOverride);
    if (elementHasCustomTemplate) {
      return this.renderRepeatableFallback(elementTemplate, rootExpr);
    }

    const groupChildren = this.getRenderableGroupChildren(elementTemplate);
    const tableEligible = !!groupChildren && this.isTableEligibleGroupChildren(groupChildren);
    this.logger.debug(
      `Repeatable view transform '${component.name}' using ${tableEligible ? 'table' : 'fallback'} layout.`,
    );

    if (tableEligible && groupChildren) {
      return this.renderRepeatableTable(groupChildren, rootExpr);
    }
    return this.renderRepeatableFallback(elementTemplate, rootExpr);
  }

  private generateGroupTemplate(component: GroupFormComponentDefinitionOutline, rootExpr: string): string {
    const children = this.getRenderableGroupChildren(component) ?? [];
    const rows = children.map((child) => this.renderLabelValueRow(child, rootExpr)).join('');
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.groupContainer,
      `<div class="rb-view-group">[[rowsHtml]]</div>`,
    );
    return this.substituteReusableTemplateSlots(template, { rowsHtml: rows });
  }

  private renderRepeatableTable(children: AllFormComponentDefinitionOutlines[], rootExpr: string): string {
    const headers = children.map((child) => `<th>${this.resolveTranslatedLabel(child)}</th>`).join('');
    const cells = children
      .map(
        (child) =>
          `<td${this.previewDefinitionClass(child)}>${this.renderLeafValue(child, 'this', child.name === null ? [] : [child.name])}</td>`,
      )
      .join('');
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.repeatableTable,
      `{{#if [[rootExpr]]}}<div class="rb-view-repeatable rb-view-repeatable-table-wrapper"><table class="table table-striped table-sm rb-view-repeatable-table"><thead><tr>[[headersHtml]]</tr></thead><tbody>{{#each [[rootExpr]]}}<tr>[[cellsHtml]]</tr>{{/each}}</tbody></table></div>{{/if}}`,
    );
    return this.substituteReusableTemplateSlots(template, { rootExpr, headersHtml: headers, cellsHtml: cells });
  }

  private renderRepeatableFallback(elementTemplate: AllFormComponentDefinitionOutlines, rootExpr: string): string {
    const elementClassName = elementTemplate?.component?.class ?? '';
    const isLeafElement = elementClassName !== GroupFieldComponentName && elementClassName !== RepeatableComponentName;
    const itemBody = isLeafElement
      ? this.wrapPreviewDefinition(elementTemplate, this.renderLeafValue(elementTemplate, 'this', []))
      : this.renderComponentBody(elementTemplate, 'this');
    const itemClass =
      elementClassName === GroupFieldComponentName || elementClassName === RepeatableComponentName
        ? 'rb-view-repeatable-card'
        : 'rb-view-repeatable-card rb-view-repeatable-card--leaf';
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.repeatableList,
      `{{#if [[rootExpr]]}}<div class="rb-view-repeatable rb-view-repeatable-list">{{#each [[rootExpr]]}}<div class="[[itemClass]]">[[itemBodyHtml]]</div>{{/each}}</div>{{/if}}`,
    );
    return this.substituteReusableTemplateSlots(template, { rootExpr, itemBodyHtml: itemBody, itemClass });
  }

  private effectiveViewTargetsContentComponent(
    className: string | undefined,
    viewOverride: { component?: string; template?: string } | undefined,
  ): boolean {
    if (!className) return false;
    if (viewOverride?.component === ContentComponentName) return true;
    if (this.hasDefaultViewTransform(className)) {
      const defaultTransform = this.defaultTransforms[className as keyof DefaultTransformsType]?.view;
      return defaultTransform?.component === ContentComponentName || defaultTransform?.component === undefined;
    }
    return false;
  }

  private renderComponentBody(component: AllFormComponentDefinitionOutlines, rootExpr: string): string {
    const className = component?.component?.class;
    const viewOverride = (
      component as { overrides?: { formModeClasses?: Record<string, { component?: string; template?: string }> } }
    )?.overrides?.formModeClasses?.view;
    const overrideComponent = viewOverride?.component;
    const isIdentityViewOverride = typeof overrideComponent === 'string' && overrideComponent === className;
    if (
      !isIdentityViewOverride &&
      typeof viewOverride?.template === 'string' &&
      viewOverride.template.trim().length > 0 &&
      this.effectiveViewTargetsContentComponent(className, viewOverride)
    ) {
      return `{{#with ${rootExpr} includeZero=true as |content|}}{{#with @root as |__root__|}}${viewOverride.template}{{/with}}{{/with}}`;
    }
    if (className === GroupFieldComponentName) {
      const children = this.getRenderableGroupChildren(component) ?? [];
      return children.map((child) => this.renderLabelValueRow(child, rootExpr)).join('');
    }
    if (className === RepeatableComponentName) {
      const nestedRoot = this.buildNestedExpression(rootExpr, component?.name ?? undefined);
      return this.generateRepeatableTemplate(component as RepeatableFormComponentDefinitionOutline, nestedRoot);
    }
    return this.renderLeafValue(component, rootExpr, component?.name ? [component.name] : []);
  }

  private renderLabelValueRow(component: AllFormComponentDefinitionOutlines, rootExpr: string): string {
    const label = this.resolveTranslatedLabel(component);
    const valueExpr = this.renderComponentBody(component, rootExpr);
    if (label.trim().length === 0) {
      const template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.groupRowNoLabel,
        `<div class="rb-view-row"><div class="rb-view-value">[[valueHtml]]</div></div>`,
      );
      return this.wrapPreviewDefinition(
        component,
        this.substituteReusableTemplateSlots(template, { valueHtml: valueExpr }),
      );
    }
    const template = this.resolveReusableViewTemplate(
      this.reusableViewTemplateKeys.groupRowWithLabel,
      `<div class="rb-view-row"><div class="rb-view-label">[[labelHtml]]</div><div class="rb-view-value">[[valueHtml]]</div></div>`,
    );
    return this.wrapPreviewDefinition(
      component,
      this.substituteReusableTemplateSlots(template, { labelHtml: label, valueHtml: valueExpr }),
    );
  }

  private previewDefinitionClass(component: AllFormComponentDefinitionOutlines): string {
    const pointer = component.previewDefinition?.pointer;
    return pointer ? ` class="rb-preview-definition-${encodeURIComponent(pointer)}"` : '';
  }

  private wrapPreviewDefinition(component: AllFormComponentDefinitionOutlines, html: string): string {
    const marker = this.previewDefinitionClass(component);
    return marker ? `<div${marker}>${html}</div>` : html;
  }

  private renderBooleanCheckbox(expression: string, component: AllFormComponentDefinitionOutlines): string {
    const config = component.component.config as { options?: Array<{ label?: string }> } | undefined;
    const rules = (component.model?.config?.validators ?? []).filter(isActiveRequiredRule);
    const yesNo =
      rules.some((rule) => rule.class === 'required') && !rules.some((rule) => rule.class === 'requiredTrue');
    const yes = (!yesNo && config?.options?.[0]?.label) || '@form-confirm-dialog-yes';
    return (
      `{{#if (eq ${expression} true)}}{{#with @root}}{{t "${this.escapeForHandlebarsLiteral(yes)}"}}{{/with}}` +
      `{{else}}{{#if (eq ${expression} false)}}{{#with @root}}{{t "@form-confirm-dialog-no"}}{{/with}}{{/if}}{{/if}}`
    );
  }

  private renderPreviewLookup(expression: string, fallback: string): string {
    const sample = (number: number) =>
      `<span>{{#with @root}}{{t "form-preview-option-${number}"}}{{/with}}</span> ` +
      '<small class="text-muted">{{#with @root}}{{t "form-preview-sample-results"}}{{/with}}</small>';
    const matches = (number: number) => {
      const code = `"preview-option-${number}"`;
      return `(or (eq ${expression} ${code}) (eq (get ${expression} "value" "") ${code}))`;
    };
    return (
      `{{#if ${matches(1)}}}${sample(1)}{{else}}` + `{{#if ${matches(2)}}}${sample(2)}{{else}}${fallback}{{/if}}{{/if}}`
    );
  }

  private renderLeafValue(
    component: AllFormComponentDefinitionOutlines,
    rootExpr: string,
    pathParts: string[],
  ): string {
    const className = component?.component?.class ?? '';
    const expression = this.safeValueExpression(rootExpr, pathParts);
    if (component.previewDefinition?.unavailable) {
      return (
        `<p class="text-muted">{{default "${this.escapeForHandlebarsLiteral(component.previewDefinition.unavailable)}" ""}} ` +
        '{{#with @root}}{{t "form-preview-component-unavailable"}}{{/with}}</p>'
      );
    }

    const viewOverride = (
      component as { overrides?: { formModeClasses?: Record<string, { component?: string; template?: string }> } }
    )?.overrides?.formModeClasses?.view;
    const overrideComponent = viewOverride?.component;
    const isIdentityViewOverride = typeof overrideComponent === 'string' && overrideComponent === className;
    if (
      !isIdentityViewOverride &&
      typeof viewOverride?.template === 'string' &&
      viewOverride.template.trim().length > 0 &&
      this.effectiveViewTargetsContentComponent(className, viewOverride)
    ) {
      return `{{#with ${expression} includeZero=true as |content|}}{{#with @root as |__root__|}}${viewOverride.template}{{/with}}{{/with}}`;
    }

    if (className === FileUploadComponentName) {
      const fileTemplate = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafFileUpload,
        `<ul class="rb-view-file-upload">{{#each [[valueExpr]]}<li>{{#if (attachmentDownloadUrl this oid branding portal)}}<a href="{{attachmentDownloadUrl this oid branding portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.fileId}}</a>{{else}}{{default this.name this.fileId}}{{/if}}{{#if this.notes}}<div class="text-muted"><small>{{this.notes}}</small></div>{{/if}}</li>{{/each}}</ul>`,
      );
      return this.substituteReusableTemplateSlots(fileTemplate, { valueExpr: expression });
    }
    if (className === PDFListComponentName) {
      const pdfListTemplate = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafPDFList,
        this.pdfListLeafFallbackTemplate,
      );
      return this.substituteReusableTemplateSlots(pdfListTemplate, { valueExpr: expression });
    }
    if (className === DataLocationComponentName) {
      const dataLocationTemplate = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafDataLocation,
        this.dataLocationLeafFallbackTemplate,
      );
      return this.substituteReusableTemplateSlots(dataLocationTemplate, { valueExpr: expression });
    }
    if (className === PublishDataLocationSelectorComponentName) {
      const publishDataLocationSelectorTemplate = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafPublishDataLocationSelector,
        this.publishDataLocationSelectorLeafFallbackTemplate,
      );
      return this.substituteReusableTemplateSlots(publishDataLocationSelectorTemplate, { valueExpr: expression });
    }
    if (className === ContentComponentName) {
      const template =
        component?.component?.config && 'template' in component.component.config
          ? (component.component.config as { template?: string }).template
          : undefined;
      const trimmedTemplate = (template ?? '').trim();

      if (
        trimmedTemplate.startsWith('{{#if (eq content true)}}') &&
        trimmedTemplate.includes('{{#if (eq content false)}}')
      ) {
        // The generic #with wrapper suppresses false, which is a valid answer.
        return trimmedTemplate.replaceAll('(eq content ', `(eq ${expression} `);
      }

      if (
        trimmedTemplate === this.reusableViewTemplateKeys.leafCheckboxTree ||
        trimmedTemplate === 'view-template-leaf-checkbox-tree' ||
        trimmedTemplate.includes('<ul>{{#each content}}<li>{{default this.label this.notation}}</li>{{/each}}</ul>')
      ) {
        return `<ul>{{#each ${expression}}}<li>{{default this.label this.notation}}</li>{{/each}}</ul>`;
      }

      if (
        trimmedTemplate === this.reusableViewTemplateKeys.leafDate ||
        trimmedTemplate === 'view-template-leaf-date' ||
        trimmedTemplate.includes('{{formatDate content')
      ) {
        const formatMatch = trimmedTemplate.match(
          /\{\{\s*formatDate\s+content\s+("(?:\\.|[^"\\])+"(?: zone="utc")?)\s*\}\}/,
        );
        const templateFormat = formatMatch?.[1];
        const dateValueTemplate = `{{default ${expression} ""}}`;
        if (templateFormat) {
          return `<span data-value="${dateValueTemplate}">{{formatDate ${expression} ${templateFormat}}}</span>`;
        }
        return `<span data-value="${dateValueTemplate}">{{formatDate ${expression}}}</span>`;
      }

      if (
        trimmedTemplate === '{{content}}' ||
        trimmedTemplate === '{{{content}}}' ||
        trimmedTemplate === '<span>{{content}}</span>'
      ) {
        return this.renderDisplayValue(expression);
      }
      return `{{#with ${expression} includeZero=true as |content|}}{{#with @root as |__root__|}}${trimmedTemplate}{{/with}}{{/with}}`;
    }
    if (className === CheckboxWithDetailsComponentName) {
      return this.renderCheckboxDetailsView(expression);
    }
    if (className === CheckboxTreeComponentName) {
      const template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafCheckboxTree,
        `<ul>{{#each [[valueExpr]]}}<li>{{default this.label this.notation}}</li>{{/each}}</ul>`,
      );
      return this.substituteReusableTemplateSlots(template, { valueExpr: expression });
    }
    if (className === SimpleInputComponentName && (component?.component?.config as { type?: string })?.type === 'url') {
      const template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafLink,
        this.linkLeafFallbackTemplate,
      );
      return this.substituteReusableTemplateSlots(template, { valueExpr: expression });
    }
    if (className === TextAreaComponentName) {
      return `<span>{{{plaintextToHtml ${expression}}}}</span>`;
    }
    if (className === TypeaheadInputComponentName) {
      const fallback = this.renderTypeaheadValue(expression, component);
      return component.previewDefinition?.sampleLookup ? this.renderPreviewLookup(expression, fallback) : fallback;
    }
    if (className === DateInputComponentName) {
      return this.renderDateInputValue(expression, component as DateInputFormComponentDefinitionOutline);
    }
    if (className === RichTextEditorComponentName) {
      return this.renderRichTextEditorValue(expression, component as RichTextEditorFormComponentDefinitionOutline);
    }
    if (className === SimpleInputComponentName) {
      return this.renderDisplayValue(expression);
    }
    if (
      className === DropdownInputComponentName ||
      className === CheckboxInputComponentName ||
      className === RadioInputComponentName
    ) {
      const options = this.getOptionLabelPairs(component);
      if (className === CheckboxInputComponentName) {
        if ((component.component.config as { booleanMode?: boolean } | undefined)?.booleanMode) {
          return this.renderBooleanCheckbox(expression, component);
        }
        return this.renderOptionListValue(expression, options);
      }
      return this.renderOptionSingleValue(expression, options);
    }
    return `{{default ${expression} ""}}`;
  }

  private renderDateInputValue(expression: string, component: DateInputFormComponentDefinitionOutline): string {
    const config = component.component.config;
    const includeTime =
      !component.model?.config?.dateOnly && (config?.enableTimePicker || config?.bsFullConfig?.withTimepicker);
    let format = config?.dateFormat?.trim() || 'YYYY/MM/DD';
    const zone = includeTime && config?.bsFullConfig?.useUtc ? ' zone="utc"' : '';
    if (includeTime) {
      format = config?.bsFullConfig?.dateInputFormat?.trim?.() || format;
      if (!/[Hh]/.test(format.replace(/\[[^\]]*\]/g, ''))) format += ' HH:mm';
    }
    const value = expression === 'content' ? '{{content}}' : `{{default ${expression} ""}}`;
    return `<span data-value="${value}">{{formatDate ${expression} ${JSON.stringify(format)}${zone}}}</span>`;
  }

  private renderRichTextEditorValue(
    expression: string,
    component: RichTextEditorFormComponentDefinitionOutline,
  ): string {
    const outputFormat = this.resolveRichTextOutputFormat(component);
    return `{{{markdownToHtml ${expression} "${this.escapeForHandlebarsLiteral(outputFormat)}"}}}`;
  }

  private renderTypeaheadValue(expression: string, component: AllFormComponentDefinitionOutlines): string {
    const arrayItem = this.renderTypeaheadScalarValue('this', component);
    const singleValue = this.renderTypeaheadScalarValue(expression, component);
    return `{{#if ${expression}}}{{#if (isArray ${expression})}}<ul>{{#each ${expression}}}<li>${arrayItem}</li>{{/each}}</ul>{{else}}${singleValue}{{/if}}{{/if}}`;
  }

  private renderTypeaheadScalarValue(expression: string, component: AllFormComponentDefinitionOutlines): string {
    const fields = this.getTypeaheadDisplayFields(component);
    return this.renderDisplayScalarValue(expression, fields);
  }

  private renderDisplayValue(expression: string): string {
    const fields = this.getCommonDisplayFields();
    const arrayItem = this.renderDisplayScalarValue('this', fields);
    const singleValue = this.renderDisplayScalarValue(expression, fields);
    return `{{#if ${expression}}}{{#if (isArray ${expression})}}<ul>{{#each ${expression}}}<li>${arrayItem}</li>{{/each}}</ul>{{else}}${singleValue}{{/if}}{{/if}}`;
  }

  private renderDisplayScalarValue(expression: string, fields: string[]): string {
    const objectBranches = fields
      .map(
        (field) =>
          `{{#if (get ${expression} "${this.escapeForHandlebarsLiteral(field)}" "")}}` +
          `<span>{{{plaintextToHtml (get ${expression} "${this.escapeForHandlebarsLiteral(field)}" "")}}}</span>` +
          '{{else}}',
      )
      .join('');

    return (
      `{{#if (isObject ${expression})}}${objectBranches}` +
      `{{{renderMetadataValue ${expression}}}}${'{{/if}}'.repeat(fields.length)}` +
      `{{else}}<span>{{{plaintextToHtml ${expression}}}}</span>{{/if}}`
    );
  }

  private getTypeaheadDisplayFields(component: AllFormComponentDefinitionOutlines): string[] {
    const componentConfig = component?.component?.config as { labelField?: string; valueField?: string } | undefined;
    const fields = [componentConfig?.labelField, ...this.getCommonDisplayFields(), componentConfig?.valueField];
    return Array.from(
      new Set(fields.filter((field): field is string => typeof field === 'string' && field.trim().length > 0)),
    );
  }

  private getCommonDisplayFields(): string[] {
    return ['label', 'name', 'title', 'dc_title', 'dc_description', 'utf8_name', 'value'];
  }

  private getOptionLabelPairs(component: AllFormComponentDefinitionOutlines): Array<{ value: string; label: string }> {
    const componentConfig = component?.component?.config as
      { options?: Array<{ value?: unknown; label?: unknown }> } | undefined;
    return (componentConfig?.options ?? [])
      .filter((option) => option?.value !== undefined && option?.label !== undefined)
      .map((option) => ({
        value: String(option.value),
        label: String(option.label),
      }));
  }

  private renderOptionSingleValue(expression: string, options: Array<{ value: string; label: string }>): string {
    if (options.length === 0) {
      return `{{default ${expression} ""}}`;
    }
    const optionBranches = options
      .map(
        (option) =>
          `{{#if (eq ${expression} "${this.escapeForHandlebarsLiteral(option.value)}")}}` +
          `<span data-value="{{default ${expression} ""}}">{{t "${this.escapeForHandlebarsLiteral(option.label)}"}}</span>` +
          '{{else}}',
      )
      .join('');
    return `${optionBranches}<span>{{default ${expression} ""}}</span>${'{{/if}}'.repeat(options.length)}`;
  }

  private renderOptionListValue(expression: string, options: Array<{ value: string; label: string }>): string {
    if (options.length === 0) {
      return `{{default ${expression} ""}}`;
    }
    const singleValue = this.renderOptionSingleValue(expression, options);
    const optionBranches = options
      .map(
        (option) =>
          `{{#if (eq this "${this.escapeForHandlebarsLiteral(option.value)}")}}` +
          `<li data-value="{{this}}">{{t "${this.escapeForHandlebarsLiteral(option.label)}"}}</li>` +
          '{{else}}',
      )
      .join('');
    return (
      `{{#if ${expression}}}{{#if (isArray ${expression})}}<ul>{{#each ${expression}}}${optionBranches}` +
      `<li>{{this}}</li>${'{{/if}}'.repeat(options.length)}{{/each}}</ul>{{else}}${singleValue}{{/if}}{{/if}}`
    );
  }

  private getGroupChildren(component: AllFormComponentDefinitionOutlines): AllFormComponentDefinitionOutlines[] | null {
    if (component?.component?.class !== GroupFieldComponentName) {
      return null;
    }
    const componentDefinitions =
      component?.component?.config && 'componentDefinitions' in component.component.config
        ? (component.component.config as { componentDefinitions?: AllFormComponentDefinitionOutlines[] })
            .componentDefinitions
        : [];
    return componentDefinitions ?? [];
  }

  private isViewRenderableComponent(component: AllFormComponentDefinitionOutlines): boolean {
    const componentConfig = component?.component?.config as { visible?: boolean; type?: string } | undefined;
    const viewOverride = (component as { overrides?: { formModeClasses?: Record<string, { template?: string }> } })
      ?.overrides?.formModeClasses?.view;
    const hasEffectiveViewTemplate =
      typeof viewOverride?.template === 'string' &&
      viewOverride.template.trim().length > 0 &&
      this.effectiveViewTargetsContentComponent(component?.component?.class, viewOverride);
    if (hasEffectiveViewTemplate) {
      return true;
    }
    if (componentConfig?.visible === false || componentConfig?.type === 'hidden') {
      return false;
    }

    const layoutConfig = component?.layout?.config as { visible?: boolean } | undefined;
    return layoutConfig?.visible !== false;
  }

  private getRenderableGroupChildren(
    component: AllFormComponentDefinitionOutlines,
  ): AllFormComponentDefinitionOutlines[] | null {
    const children = this.getGroupChildren(component);
    if (!children) {
      return null;
    }
    return children.filter((child) => this.isViewRenderableComponent(child));
  }

  private isTableEligibleGroupChildren(children: AllFormComponentDefinitionOutlines[]): boolean {
    const names = new Set<string>();
    for (const child of children) {
      const childName = child?.name?.trim?.() ?? '';
      if (childName.length === 0 || names.has(childName)) {
        this.logger.debug(
          `Repeatable view transform table eligibility failed due to duplicate/empty child name '${child?.name ?? ''}'.`,
        );
        return false;
      }
      names.add(childName);

      const className = child?.component?.class ?? '';
      if (!this.tableCompatibleLeafComponentNames.has(className) || className === FileUploadComponentName) {
        this.logger.debug(`Repeatable view transform table eligibility failed for class '${className}'.`);
        return false;
      }
    }
    return children.length > 0;
  }

  private resolveTranslatedLabel(component: AllFormComponentDefinitionOutlines): string {
    const layoutConfig = component?.layout?.config as { label?: string } | undefined;
    const componentConfig = component?.component?.config as { label?: string } | undefined;
    const rawLabel = componentConfig?.label ?? layoutConfig?.label;
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (label.length > 0) {
      return `{{t "${this.escapeForHandlebarsLiteral(label)}"}}`;
    }
    const name = typeof component?.name === 'string' ? component.name.trim() : '';
    return this.escapeForHandlebarsLiteral(name);
  }

  private safeValueExpression(rootExpr: string, pathParts: string[]): string {
    const cleanedParts = (pathParts ?? []).filter((part) => typeof part === 'string' && part.trim().length > 0);
    if (cleanedParts.length === 0) {
      return rootExpr;
    }
    return `(get ${rootExpr} "${this.escapeForHandlebarsLiteral(cleanedParts.join('.'))}" "")`;
  }

  private buildNestedExpression(rootExpr: string, part?: string): string {
    if (!part || part.trim().length === 0) {
      return rootExpr;
    }
    return `(get ${rootExpr} "${this.escapeForHandlebarsLiteral(part)}" "")`;
  }

  private escapeForHandlebarsLiteral(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private sourceTabComponentTargetAccordionComponent(
    source: TabFormComponentDefinitionOutline,
    formMode: FormModesConfig,
  ): AccordionFormComponentDefinitionOutline {
    const frame: AccordionFormComponentDefinitionFrame = {
      name: source.name,
      component: {
        class: AccordionComponentName,
        config: {
          panels: [],
          startingOpenMode: 'all-open',
        },
      },
      layout: {
        class: AccordionLayoutName,
        config: {},
      },
      module: source.module,
      expressions: source.expressions,
      constraints: source.constraints,
      overrides: source.overrides,
    };

    const target = this.propertiesHelper.sharedConstructFormComponent(frame);
    if (!isTypeFormComponentDefinitionName<AccordionFormComponentDefinitionOutline>(target, AccordionComponentName)) {
      throw new Error(
        `Could not create class for form component class name '${AccordionComponentName}': ${JSON.stringify(target)}.`,
      );
    }

    if (source.expressions?.length) {
      target.expressions = source.expressions;
    }

    target.component.config = new AccordionFieldComponentConfig();
    if (!target.layout) {
      throw new Error(`Could not create layout class for '${AccordionComponentName}'.`);
    }
    target.layout.config = target.layout.config ?? new AccordionFieldLayoutConfig();

    this.propertiesHelper.sharedPopulateFieldComponentConfig(target.component.config, source.component?.config);
    this.propertiesHelper.sharedPopulateFieldLayoutConfig(target.layout.config, source.layout?.config);
    target.component.config.startingOpenMode = 'all-open';
    target.component.config.panels = [];

    const tabs = source.component?.config?.tabs ?? [];
    tabs.forEach((tab, index) => {
      if (!isTypeFormComponentDefinitionName(tab, TabContentComponentName)) {
        this.logger.warn(
          `Tab to accordion transform skipped invalid tab at index ${index} for component '${source.name}'.`,
        );
        return;
      }
      if (!this.isModeAllowed(tab.constraints, formMode)) {
        return;
      }

      const buttonLabelCandidate = tab.layout?.config?.buttonLabel;
      const tabNameCandidate = tab.name;
      const buttonLabel =
        typeof buttonLabelCandidate === 'string' && buttonLabelCandidate.trim().length > 0
          ? buttonLabelCandidate
          : typeof tabNameCandidate === 'string' && tabNameCandidate.trim().length > 0
            ? tabNameCandidate
            : `${index}`;
      const panelFrame: AccordionPanelFormComponentDefinitionFrame = {
        name: tab.name ?? `panel-${index}`,
        constraints: tab.constraints,
        component: {
          class: AccordionPanelComponentName,
          config: {
            componentDefinitions: tab.component?.config?.componentDefinitions ?? [],
          },
        },
        layout: {
          class: AccordionPanelLayoutName,
          config: {
            buttonLabel,
          },
        },
      };

      const panel = this.propertiesHelper.sharedConstructFormComponent(panelFrame);
      if (
        !isTypeFormComponentDefinitionName<AccordionPanelFormComponentDefinitionOutline>(
          panel,
          AccordionPanelComponentName,
        )
      ) {
        this.logger.warn(`Tab to accordion transform skipped panel at index ${index} for component '${source.name}'.`);
        return;
      }

      if (tab.previewDefinition) panel.previewDefinition = tab.previewDefinition;
      panel.component.config = panel.component.config ?? new AccordionPanelFieldComponentConfig();
      if (!panel.layout) {
        throw new Error(`Could not create layout class for '${AccordionPanelComponentName}'.`);
      }
      panel.layout.config = panel.layout.config ?? new AccordionPanelFieldLayoutConfig();

      this.propertiesHelper.sharedPopulateFieldComponentConfig(panel.component.config, panelFrame.component.config);
      // sharedPopulateFieldComponentConfig only maps common fields, so preserve panel children explicitly.
      panel.component.config.componentDefinitions = (panelFrame.component.config?.componentDefinitions ??
        []) as typeof panel.component.config.componentDefinitions;
      this.propertiesHelper.sharedPopulateFieldLayoutConfig(panel.layout.config, panelFrame.layout?.config);
      this.propertiesHelper.setPropOverride('buttonLabel', panel.layout.config, panelFrame.layout?.config);
      if (tab.expressions?.length) {
        panel.expressions = tab.expressions;
      }

      target.component.config?.panels.push(panel);
    });

    return target;
  }

  private isModeAllowed(constraints: FormConstraintConfigOutline | undefined, formMode: FormModesConfig): boolean {
    if (constraints?.denyModes?.includes(formMode)) return false;
    const allowModes = constraints?.allowModes;
    if (!Array.isArray(allowModes) || allowModes.length === 0) {
      return true;
    }
    return allowModes.includes(formMode);
  }

  private forceAllowModeForTransformedTree(componentDefinition: any, formMode: FormModesConfig): void {
    if (!componentDefinition || typeof componentDefinition !== 'object') {
      return;
    }

    const constraints = componentDefinition.constraints ?? { authorization: { allowRoles: [] }, allowModes: [] };
    constraints.allowModes = Array.isArray(constraints.allowModes) ? constraints.allowModes : [];
    if (!constraints.allowModes.includes(formMode)) {
      constraints.allowModes.push(formMode);
    }
    componentDefinition.constraints = constraints;

    const nested = componentDefinition?.component?.config;
    if (!nested || typeof nested !== 'object') {
      return;
    }

    (nested.componentDefinitions ?? []).forEach((child: any) => this.forceAllowModeForTransformedTree(child, formMode));
    (nested.tabs ?? []).forEach((child: any) => this.forceAllowModeForTransformedTree(child, formMode));
    (nested.panels ?? []).forEach((child: any) => this.forceAllowModeForTransformedTree(child, formMode));
    if (nested.elementTemplate) {
      this.forceAllowModeForTransformedTree(nested.elementTemplate, formMode);
    }
  }

  private commonContentComponent(
    source: AllFormComponentDefinitionOutlines,
    formMode: FormModesConfig,
  ): ContentFormComponentDefinitionOutline {
    const frame: ContentFormComponentDefinitionFrame = {
      name: source.name,
      component: {
        class: 'ContentComponent',
        config: {},
      },
      module: source.module,
      expressions: source.expressions,
      constraints: source.constraints,
      overrides: source.overrides,
    };
    // Set the optional properties only if the source has them.
    if (source.layout) {
      frame.layout = source.layout;
    }

    const target = this.propertiesHelper.sharedConstructFormComponent(frame);
    if (!isTypeFormComponentDefinitionName<ContentFormComponentDefinitionOutline>(target, ContentComponentName)) {
      throw new Error(
        `Could not create class for form component class name 'ContentComponent': ${JSON.stringify(target)}.`,
      );
    }

    // Preserve explicit visibility settings and project the editor's rules against saved data.
    target.expressions = (source.expressions ?? []).filter(({ config }) =>
      config.runInViewMode !== false && config.runInView !== false && 'target' in config &&
      (config.target === 'field.visible' || config.target === 'layout.visible' ||
        (config.runInViewMode === true && config.target === 'component.visible')));
    if (formMode === 'view') {
      const kind = source.model && ruleValueKind(source);
      if (kind) Object.assign(target, {
        [transformedRuleSource]: { kind, value: source.model?.config?.value },
      });
    }


    target.component.config = new ContentFieldComponentConfig();

    // TODO: does it make sense to copy all shared properties? The css classes might need to be different?
    this.propertiesHelper.sharedPopulateFieldComponentConfig(target.component.config, source.component.config);
    if (target.layout) {
      target.layout.config = target.layout.config ?? {};
      this.propertiesHelper.sharedPopulateFieldLayoutConfig(target.layout.config, source.layout?.config);
    }

    return target;
  }

  private commonContentOptionList(
    target: ContentFormComponentDefinitionOutline,
    values: (string | number | boolean)[],
    options?: { label: string; value: string | number | boolean }[],
  ): void {
    if (!target.component.config) {
      return;
    }
    const targetCompConf = target.component.config;
    const normalizedValues = values.filter((value) => value !== '');
    const optionLabel = (value: string | number | boolean) =>
      options?.find((option) => option.value === value)?.label ??
      (typeof value === 'string' ? undefined : options?.find((option) => option.value === String(value))?.label) ??
      String(value);

    if (normalizedValues.length === 0) {
      // Empty
      targetCompConf.content = undefined;
      targetCompConf.template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafOptionEmpty,
        `<span></span>`,
      );
    } else if (normalizedValues.length === 1) {
      // One value
      const value = normalizedValues[0];
      targetCompConf.content = { value, label: optionLabel(value) };
      targetCompConf.template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafOptionSingle,
        `<span data-value="{{content.value}}">{{#with @root}}{{t content.label}}{{/with}}</span>`,
      );
    } else {
      // More than one value
      targetCompConf.content = normalizedValues.map(
        (value) => options?.find((option) => option.value === value) ?? { value, label: optionLabel(value) },
      );
      targetCompConf.template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafOptionMulti,
        `<ul>{{#each content}}<li data-value="{{this.value}}">{{#with @root}}{{t ../label}}{{/with}}</li>{{/each}}</ul>`,
      );
    }
  }

  private commonContentPlain(
    source: AllFormComponentDefinitionOutlines,
    target: ContentFormComponentDefinitionOutline,
  ): void {
    if (target.component.config !== undefined && source.model?.config?.value !== undefined) {
      target.component.config.content = source.model.config.value;
      target.component.config.template = this.resolveReusableViewTemplate(
        this.reusableViewTemplateKeys.leafPlain,
        `<span>{{content}}</span>`,
      );
    }
  }
}

/** Reusable values without a name inherit their usage wrapper's metadata identity.
 * Shared by canonical metadata contract compilers; explicit expanded names win.
 */
export function effectiveReusableComponents<T extends import('./form-component.outline').FormComponentDefinitionFrame>(
  wrapper: import('./form-component.outline').FormComponentDefinitionFrame,
  expanded: readonly T[],
): T[] {
  return expanded.map((component) => {
    if (component.name || !wrapper.name || component.overrides?.replaceName === '') return component;
    const overrides = { ...component.overrides };
    delete overrides.replaceName;
    return { ...component, name: wrapper.name, overrides: Object.keys(overrides).length ? overrides : undefined };
  });
}
