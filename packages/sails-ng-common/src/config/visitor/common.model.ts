import { formAnswerSegment } from '../form-arrangement.js';
import { ILogger } from '../../logger.model.js';
import { FieldLayoutConfigFrame } from '../field-layout.outline.js';
import { FieldComponentConfigFrame } from '../field-component.outline.js';
import { FieldModelConfigFrame } from '../field-model.outline.js';
import { FormComponentDefinitionFrame, FormComponentDefinitionOutline } from '../form-component.outline.js';
import { CanVisit, FormConfigVisitorOutline } from './base.outline.js';
import { FormConstraintAuthorizationConfig, FormConstraintConfig } from '../form-component.model.js';
import {
  FieldComponentDefinitionMap,
  FieldLayoutDefinitionMap,
  FieldModelDefinitionMap,
  FormComponentDefinitionMap,
  KindNameDefaultsMap,
  KindNameDefaultsMapType,
  VisitorComponentClassDefMapType,
  VisitorFormComponentClassDefMapType,
  VisitorLayoutClassDefMapType,
  VisitorModelClassDefMapType,
} from '../dictionary.model.js';
import {
  buildLineagePaths,
  LineagePath,
  LineagePaths,
  LineagePathsPartial,
  normaliseVisual,
} from '../names/naming-helpers.js';
import { AllFormComponentDefinitionOutlines } from '../dictionary.outline.js';
import { FieldLayoutDefinitionKind, FieldModelDefinitionKind, FormComponentDefinitionKind } from '../shared.outline.js';

export class PropertiesHelper {
  private fieldComponentMap: VisitorComponentClassDefMapType;
  private fieldModelMap: VisitorModelClassDefMapType;
  private fieldLayoutMap: VisitorLayoutClassDefMapType;
  private formComponentMap: VisitorFormComponentClassDefMapType;
  private kindNameDefaultsMap: KindNameDefaultsMapType;

  constructor() {
    this.fieldComponentMap = FieldComponentDefinitionMap;
    this.fieldModelMap = FieldModelDefinitionMap;
    this.fieldLayoutMap = FieldLayoutDefinitionMap;
    this.formComponentMap = FormComponentDefinitionMap;
    this.kindNameDefaultsMap = KindNameDefaultsMap;
  }

  /**
   * Create a new instance of a form component.
   * Populate the common form component properties.
   * @param currentData The form component definition.
   */
  public sharedConstructFormComponent(currentData: FormComponentDefinitionFrame): AllFormComponentDefinitionOutlines {
    // The class to use is identified by the class property string values in the field definitions.
    const formComponentClassString = currentData?.component?.class;
    if (typeof formComponentClassString !== 'string' || formComponentClassString.trim().length === 0) {
      throw new Error(
        `Missing required 'component.class' in form component '${currentData?.name ?? '<unknown>'}': ${JSON.stringify(currentData)}`
      );
    }

    // The class to use is identified by the class property string values in the field definitions.
    // The form component is identifier the component field class string
    const formComponentClass = this.formComponentMap?.get(formComponentClassString);

    // Create new instance
    if (!formComponentClass) {
      const knownFormComponentClassNames = [...this.formComponentMap.keys()].sort().join(', ');
      throw new Error(
        `Could not find class for form component class name '${formComponentClassString}'. ` +
          `Known classes: [${knownFormComponentClassNames}]. ` +
          `Item: ${JSON.stringify(currentData)}`
      );
    }

    const item = new formComponentClass();

    // Set the simple properties
    item.name = currentData.name;
    item.module = currentData.module;
    if (currentData.readShape !== undefined) item.readShape = currentData.readShape;
    if (currentData.relatedDisplay !== undefined) {
      item.relatedDisplay = { ...currentData.relatedDisplay };
    }

    // Set the constraints
    item.constraints = new FormConstraintConfig();
    item.constraints.allowModes = currentData?.constraints?.allowModes ?? [];
    if (currentData?.constraints?.denyModes !== undefined) {
      item.constraints.denyModes = currentData.constraints.denyModes;
    }

    item.constraints.authorization = new FormConstraintAuthorizationConfig();
    item.constraints.authorization.allowRoles = currentData?.constraints?.authorization?.allowRoles ?? [];
    item.constraints.authorization.denyRoles = currentData?.constraints?.authorization?.denyRoles ?? [];

    // TODO: Commented out below while we decide on how to handle 'form-level' expressions
    // Set the expressions
    // item.expressions = new FormExpressionsConfig();
    // for (const [key, value] of Object.entries(currentData.expressions ?? {})) {
    //     item.expressions[key] = value;
    // }

    // Set the overrides, as they might be used to transform this component into other components.
    item.overrides = currentData.overrides;

    // Create the field component class instance.
    const componentClassString = currentData?.component?.class;
    const componentClass = this.fieldComponentMap?.get(componentClassString);
    if (!componentClass) {
      throw new Error(`Could not find class for field component class string '${componentClassString}'.`);
    }
    item.component = new componentClass();

    const sourceDefaultsMap = this.kindNameDefaultsMap.get(FormComponentDefinitionKind);
    const targetDefaultsMap = sourceDefaultsMap?.get(componentClassString);

    // Create the model class instance.
    // If there is no model class, use the default if there is one.
    const modelClassDefaultName = targetDefaultsMap?.get(FieldModelDefinitionKind);
    const modelClassString = currentData?.model?.class ?? modelClassDefaultName;
    const modelClass = modelClassString ? this.fieldModelMap?.get(modelClassString) : null;
    if (modelClassString && !modelClass) {
      throw new Error(`Could not find class for field model class string '${modelClassString}'.`);
    }
    const model = modelClass ? new modelClass() : undefined;
    item.model = model;
    if (model) {
      this.setFieldClassName(currentData, 'model', modelClassString);
    }

    // Create the layout class instance.
    // If there is no layout class, use the default if there is one.
    const layoutClassDefaultName = targetDefaultsMap?.get(FieldLayoutDefinitionKind);
    const layoutClassString = currentData?.layout?.class ?? layoutClassDefaultName;
    const layoutClass = layoutClassString ? this.fieldLayoutMap?.get(layoutClassString) : null;
    if (layoutClassString && !layoutClass) {
      throw new Error(`Could not find class for field layout class string '${layoutClassString}'.`);
    }
    const layout = layoutClass ? new layoutClass() : undefined;
    item.layout = layout;
    if (layout) {
      this.setFieldClassName(currentData, 'layout', layoutClassString);
    }

    return item;
  }

  /**
   * Set the common field component config properties.
   * @param item Set the value of the named properties on this item.
   * @param config Get the value of the named properties from this config.
   */
  public sharedPopulateFieldComponentConfig(item: FieldComponentConfigFrame, config?: FieldComponentConfigFrame) {
    this.setPropOverride('readonly', item, config);
    this.setPropOverride('relatedViewPreserved', item, config);
    this.setPropOverride('visible', item, config);
    this.setPropOverride('editMode', item, config);
    this.setPropOverride('label', item, config);
    this.setPropOverride('defaultComponentCssClasses', item, config);
    this.setPropOverride('hostCssClasses', item, config);
    this.setPropOverride('wrapperCssClasses', item, config);
    this.setPropOverride('disabled', item, config);
    this.setPropOverride('autofocus', item, config);
    this.setPropOverride('tooltip', item, config);
    this.setPropOverride('onItemSelect', item, config);
    this.setPropOverride('syncSources', item, config);
  }

  /**
   * Set the common field model config properties.
   * @param item Set the value of the named properties on this item.
   * @param config Get the value of the named properties from this config.
   */
  public sharedPopulateFieldModelConfig(item: FieldModelConfigFrame<unknown>, config?: FieldModelConfigFrame<unknown>) {
    this.setPropOverride('value', item, config);
    this.setPropOverride('defaultValue', item, config);
    this.setPropOverride('newEntryValue', item, config);
    this.setPropOverride('validators', item, config);
    this.setPropOverride('wrapperCssClasses', item, config);
    this.setPropOverride('editCssClasses', item, config);
    this.setPropOverride('disabled', item, config);
  }

  /**
   * Set the common field layout config properties.
   * @param item Set the value of the named properties on this item.
   * @param config Get the value of the named properties from this config.
   */
  public sharedPopulateFieldLayoutConfig(item: FieldLayoutConfigFrame, config?: FieldLayoutConfigFrame) {
    this.sharedPopulateFieldComponentConfig(item, config);
    this.setPropOverride('labelRequiredStr', item, config);
    this.setPropOverride('helpText', item, config);
    this.setPropOverride('cssClassesMap', item, config);
    this.setPropOverride('helpTextVisibleOnInit', item, config);
    this.setPropOverride('helpTextVisible', item, config);
  }

  /**
   * Set the property on target.
   * Retain the target property value if it is not undefined.
   * Use the value of the property from the first source with a non-undefined property of the same name.
   *
   * @param target Set the name property on the target.
   * @param name The property to set.
   * @param sources The sources that might have the name property.
   */
  public setPropDefault(
    name: string,
    target: { [x: string]: any },
    ...sources: ({ [x: string]: any } | null | undefined)[]
  ) {
    if (target === undefined || target === null) {
      throw new Error('Target provided to setPropDefault was undefined or null.');
    }
    if (name === undefined || name === null) {
      throw new Error('Property name provided to setPropDefault was undefined or null.');
    }

    const propValue = [target, ...sources].find(val => val?.[name] !== undefined)?.[name];
    if (propValue !== undefined) {
      target[name] = propValue;
    }
  }

  /**
   * Set the property on target.
   * Override the value of the property from the last source with a non-undefined property of the same name.
   * @param name The property to set.
   * @param target Set the name property on the target.
   * @param sources The sources that might have the name property.
   */
  public setPropOverride(
    name: string,
    target: { [x: string]: any },
    ...sources: ({ [x: string]: any } | null | undefined)[]
  ) {
    if (target === undefined || target === null) {
      throw new Error('Target provided to setPropOverride was undefined or null.');
    }
    if (name === undefined || name === null) {
      throw new Error('Property name provided to setPropOverride was undefined or null.');
    }

    const propValue = [target, ...sources].findLast(val => val?.[name] !== undefined)?.[name];
    if (propValue !== undefined) {
      target[name] = propValue;
    }
  }

  /**
   * Convert a value to a field reference that can be used in a JSONata expression.
   * @param value The value to convert.
   * @return The value ready to be used as a field reference in a JSON expression.
   */
  public toFieldReference(value: unknown): string {
    // Normalise the string to a form useful for comparing identifiers.
    const fieldRaw = normaliseVisual(value);
    // see: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/codePointAt
    const fieldReference = [...fieldRaw].map(char => {
      const codePoint = char.codePointAt(0);
      if (codePoint === undefined) {
        return '';
      }
      // Numbers 0 - 9
      if (codePoint >= 48 && codePoint <= 57) {
        return char;
      }
      // Letters A - Z
      if (codePoint >= 65 && codePoint <= 90) {
        return char;
      }
      // Letters a - z
      if (codePoint >= 97 && codePoint <= 122) {
        return char;
      }
      // Selected punctuation used in identifiers - : colon 58, @ at sign 64,
      // - hyphen minus 45, . full stop 46, _ low line 95
      if ([58, 64, 45, 46, 95].includes(codePoint)) {
        return char;
      }
      // Anything else is replaced with '_'
      return '_';
    });
    return fieldReference.join('');
  }

  /**
   * Convert a lineage path to a set of dot-separated field references for a JSONata expression.
   * @param path The lineage path to convert.
   * @return The path ready to be used as field references in a JSON expression.
   */
  public lineagePathToExpressionIdentifiers(path: LineagePath): string {
    // Escape unexpected characters.
    const pathFieldRefs = path.map(i => this.toFieldReference(i));
    // Use backticks to build each item in the jsonata identifier.
    const identifiers = pathFieldRefs.map(i => `\`${i}\``);
    // Join identifiers using dot.
    return identifiers.join('.');
  }

  private setFieldClassName(
    currentData: FormComponentDefinitionFrame,
    fieldTypeName: 'model' | 'layout',
    className: string | null | undefined
  ) {
    if (currentData === undefined || currentData === null || className === undefined || className === null) {
      return;
    }
    if (currentData[fieldTypeName] === undefined || currentData[fieldTypeName] === null) {
      currentData[fieldTypeName] = { class: className };
      return;
    } else if (currentData[fieldTypeName]?.class === undefined || currentData[fieldTypeName]?.class === null) {
      currentData[fieldTypeName].class = className;
    }
  }
}

export class FormConstructionError extends Error {
  constructor(
    readonly pointer: string,
    cause: unknown,
    readonly explanation?: string
  ) {
    super(cause instanceof Error ? cause.message : 'Could not construct the form.', { cause });
  }
}

export class FormPathHelper {
  protected logName = 'FormPathHelper';

  protected logger: ILogger;
  private visitor: FormConfigVisitorOutline;

  private _formPath: LineagePaths;

  constructor(
    logger: ILogger,
    visitor: FormConfigVisitorOutline,
    private readonly locateError?: (path: LineagePath) => string
  ) {
    this.logger = logger;
    this.visitor = visitor;

    this._formPath = buildLineagePaths();
  }

  /**
   * Get the current form paths.
   */
  get formPath(): LineagePaths {
    // Return a copy so the current form paths cannot be changed.
    return {
      angularComponents: [...this._formPath.angularComponents],
      angularComponentsJsonPointer: this._formPath.angularComponentsJsonPointer?.toString(),
      dataModel: [...this._formPath.dataModel],
      formConfig: [...this._formPath.formConfig],
      layout: [...this._formPath.layout],
      layoutJsonPointer: this._formPath.layoutJsonPointer?.toString(),
    };
  }

  /**
   * Get the current model name.
   */
  get modelName(): string | null {
    if (this._formPath.dataModel.length > 0) {
      return this._formPath.dataModel[this._formPath.dataModel.length - 1]?.toString();
    }
    return null;
  }

  public reset() {
    this._formPath = buildLineagePaths();
  }

  /**
   * Call accept on the provided item and set the current path with the given suffix.
   * Set the current path to the previous value after the accept method is done.
   * @param item The item to visit.
   * @param more The lineage paths to add to the end of the current paths.
   */
  public async acceptFormPath(item: CanVisit, more?: LineagePathsPartial): Promise<void> {
    if (!item) {
      this.logger?.warn?.(`${this.logName}: acceptFormPath requires an item: ${JSON.stringify(item)}`);
      return;
    }
    // Copy the original lineage paths so they can be restored.
    const original = buildLineagePaths(this._formPath);
    try {
      this._formPath = buildLineagePaths(original, more);
      await item.accept(this.visitor);
    } catch (error) {
      if (this.locateError && !(error instanceof FormConstructionError))
        throw new FormConstructionError(this.locateError(this._formPath.formConfig), error);
      throw error;
    } finally {
      this._formPath = original;
    }
  }

  /**
   * Call accept on the properties of the form component definition outline that can be visited.
   * @param item The form component definition outline.
   */
  public async acceptFormComponentDefinition(item: FormComponentDefinitionOutline): Promise<void> {
    await this.acceptFormPath(item.component, { formConfig: ['component'] });
    if (item.model) {
      await this.acceptFormPath(item.model, { formConfig: ['model'] });
    }
    if (item.layout) {
      await this.acceptFormPath(item.layout, { formConfig: ['layout'] });
    }
  }

  public lineagePathsForFormConfigComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForGroupFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForTabFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'tabs', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForTabContentFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForAccordionFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'panels', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForAccordionPanelFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForRepeatableFieldComponentDefinition(item: FormComponentDefinitionOutline): LineagePathsPartial {
    return {
      formConfig: ['config', 'elementTemplate'],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForReusableFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  public lineagePathsForQuestionTreeFieldComponentDefinition(
    item: FormComponentDefinitionOutline,
    index: number
  ): LineagePathsPartial {
    return {
      formConfig: ['config', 'componentDefinitions', index.toString()],
      dataModel: FormPathHelper.metadataTokensForComponent(item),
      angularComponents: this.getFormPathAngularComponents(item),
      layout: this.getFormPathLayout(item),
    };
  }

  /** Metadata lineage shared by canonical descriptor compilation and visitors. */
  public static metadataTokensForComponent(item: FormComponentDefinitionOutline): string[] {
    return formAnswerSegment(item);
  }

  private getFormPathAngularComponents(item: FormComponentDefinitionOutline) {
    const itemName = item?.name ?? '';
    const angularComponents: LineagePath = [];
    // TODO: don't include the top-level form config name
    if (itemName) {
      angularComponents.push(itemName);
    }
    return angularComponents;
  }

  private getFormPathLayout(item: FormComponentDefinitionOutline): LineagePath {
    const itemName = item?.name ?? '';
    const layout: LineagePath = [];
    if (itemName) {
      layout.push(`${itemName}-layout`);
    }
    return layout;
  }
}
