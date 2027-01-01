import { CheckboxWithDetailsComponent, CheckboxWithDetailsModel } from './component/checkbox-with-details.component';
// Copyright (c) 2023 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { Inject, Injectable, WritableSignal } from '@angular/core';
import {
  AbstractControl,
  AsyncValidatorFn,
  FormArray,
  FormControl,
  FormGroup,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import {
  isEmpty as _isEmpty,
  isFinite as _isFinite,
  merge as _merge,
  set as _set,
  toNumber as _toNumber,
} from 'lodash-es';
import {
  AllComponentClassMapType,
  AllLayoutClassMapType,
  AllModelClassMapType,
  getStaticComponentClassMap,
  getStaticLayoutClassMap,
  getStaticModelClassMap,
} from './static-comp-field.dictionary';
import {
  ConfigService,
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  HttpClientService,
  JSONataClientQuerySourceProperty,
  LoggerService,
  ModifyOptions,
  TranslationService,
  UtilityService,
} from '@researchdatabox/portal-ng-common';
import { PortalNgFormCustomService } from '@researchdatabox/portal-ng-form-custom';
import {
  buildLineagePaths as buildLineagePathsHelper,
  calculateValidationGroups as calculateSharedValidationGroups,
  DynamicScriptResponse,
  FieldModelDefinitionKind,
  FormComponentDefinitionFrame,
  FormComponentDefinitionOutline,
  FormComponentDefinitionKind,
  FormConfigFrame,
  FormFieldComponentStatus,
  FormFieldValidationGroup,
  FormModesConfig,
  FormStatus,
  FormValidationGroups,
  FormValidationGroupsChangeInitial,
  FormValidatorComponentErrors,
  FormValidatorConfig,
  FormValidatorDefinition,
  FormValidatorFns,
  FormValidatorSummaryErrors,
  FormPrehydratePayload,
  FormRuntimeMeta,
  FormRuntimeRequestContext,
  getObjectWithJsonPointer,
  jsonataEvaluateFunc,
  JSONataQueryRuntimeContext,
  JSONataQuerySource,
  JSONataQuerySourceProperty,
  KindNameDefaultsMap,
  KindNameDefaultsMapType,
  LineagePaths,
  queryJSONata,
  ValidatorsSupport,
  FormConstructionError,
  isAdvisoryOnlyValidator,
  SuggestedValidationSummaryComponentName,
  LineagePathsOptional,
  isPrefixLineagePaths,
  isMatchingLineagePaths,
  jsonataDecodeCompile,
  isStaticallyDisabledFormField,
} from '@researchdatabox/sails-ng-common';
import { HttpClient, HttpContext, HttpHeaders } from '@angular/common/http';
import { APP_BASE_HREF } from '@angular/common';
import { firstValueFrom, from, map, Subscription } from 'rxjs';
import { VocabTreeService } from './service/vocab-tree.service';
import { FormLoadConcurrencyState, parseFormLoadConcurrency } from './form-concurrency-state';

// Lazy validator-definition contract provided by index.bundle.js / client-script.ts.
// `formValidatorDefinitions` is the historical synchronous accessor and is preserved
// for any external consumer that still reads it, but the form app now prefers
// `getFormValidatorDefinitions()` so the heavy sails-ng-common deps (jsonata, lodash,
// luxon, marked) load in a separate chunk on demand instead of on every page open.
declare var redboxClientScript: {
  formValidatorDefinitions?: FormValidatorDefinition[];
  getFormValidatorDefinitions?: () => Promise<FormValidatorDefinition[]>;
};

export interface ControlValidationError {
  error: FormValidatorComponentErrors;
  validator?: FormValidatorConfig;
}

interface SuggestedValidatorSummaryCacheEntry {
  validatorKey: string;
  valueKey: string;
  validatorFns: FormValidatorFns;
  errors: FormValidatorComponentErrors[];
}

interface DynamicImportCacheEntry {
  promise: Promise<DynamicScriptResponse>;
  createdAt: number;
}

/**
 *
 * Responsible for retrieving form configuration and building form components.
 *
 * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
 *
 *
 */
@Injectable({
  providedIn: 'root',
})
export class FormService extends HttpClientService {
  protected logName = 'FormService';
  private static readonly MAX_DYNAMIC_IMPORT_CACHE_SIZE = 100;
  // Set to a positive number to enable time-based expiry.
  private static readonly DYNAMIC_IMPORT_CACHE_TTL_MS = 0;
  protected compClassMap: AllComponentClassMapType = {};
  protected modelClassMap: AllModelClassMapType = {};
  protected layoutClassMap: AllLayoutClassMapType = {};
  protected kindNameDefaultsMap: KindNameDefaultsMapType;
  protected validatorsSupport: ValidatorsSupport;

  private requestOptions: Record<string, unknown> = {};
  private loadedValidatorDefinitions?: Map<string, FormValidatorDefinition>;
  private dynamicImportFormCompiledItemsPromises = new Map<string, DynamicImportCacheEntry>();
  private formCompiledItems?: Promise<DynamicScriptResponse>;
  private draftPreviewToken?: string;
  private currentFormMode: FormModesConfig = 'edit';
  private readonly validatorConfigsByErrorKey = new WeakMap<AbstractControl, Map<string, FormValidatorConfig>>();
  private readonly rootAsyncValidations = new WeakMap<
    AbstractControl,
    {
      validation: FormControl<unknown>;
      subscription: Subscription;
    }
  >();
  private readonly requiredApplicability = new WeakMap<AbstractControl, (rule: FormValidatorConfig) => boolean>();
  private readonly advisoryGroupsByDefinition = new WeakMap<FormValidationGroups, string[]>();
  // Suggested validation is read from template getters, so cache by control to avoid rebuilding validators on every change detection pass.
  private suggestedValidatorSummaryCache = new WeakMap<AbstractControl, SuggestedValidatorSummaryCacheEntry>();

  constructor(
    @Inject(PortalNgFormCustomService) private customModuleFormCmpResolverService: PortalNgFormCustomService,
    @Inject(LoggerService) private loggerService: LoggerService,
    @Inject(TranslationService) private translationService: TranslationService,
    @Inject(UtilityService) private utilityService: UtilityService,
    @Inject(VocabTreeService) private vocabTreeService: VocabTreeService,
    @Inject(HttpClient) protected override http: HttpClient,
    @Inject(APP_BASE_HREF) public override rootContext: string,
    @Inject(ConfigService) protected override configService: ConfigService
  ) {
    super(http, rootContext, utilityService, configService);
    // start with the static version, will dynamically merge any custom components later
    _merge(this.modelClassMap, getStaticModelClassMap());
    this.loggerService.debug(
      `${this.logName}: Static component classes:`,
      Object.fromEntries(Object.entries(this.compClassMap).map(([key, value]) => [key, value.name]))
    );

    _merge(this.compClassMap, getStaticComponentClassMap());
    this.loggerService.debug(
      `${this.logName}: Static model classes:`,
      Object.fromEntries(Object.entries(this.modelClassMap).map(([key, value]) => [key, value.name]))
    );

    _merge(this.layoutClassMap, getStaticLayoutClassMap());
    this.loggerService.debug(
      `${this.logName}: Static layout classes:`,
      Object.fromEntries(Object.entries(this.layoutClassMap).map(([key, value]) => [key, value?.constructor?.name]))
    );

    this.kindNameDefaultsMap = KindNameDefaultsMap;

    this.validatorsSupport = new ValidatorsSupport();
  }

  public override async waitForInit(): Promise<any> {
    await super.waitForInit();
    this.requestOptions = this.reqOptsJsonBodyOnly;

    if (!Object.hasOwn(this.requestOptions, 'headers')) {
      this.requestOptions['headers'] = {};
    }
    (this.requestOptions['headers'] as Record<string, string>)['X-ReDBox-Api-Version'] = '2.0';

    this.enableCsrfHeader();
    _merge(this.requestOptions, { context: this.httpContext });
    return this;
  }

  /**
   * Download and consequently loads the form config.
   *
   * Fields can use:
   * - components that are included in this app module
   * - components
   *
   * Returns:
   *  array of form fields containing the corresponding component information, ready for rendering.
   */
  /**
   * Bridge to the `redboxClientScript` global exposed by index.bundle.js.
   *
   * Prefers the lazy `getFormValidatorDefinitions()` getter so heavy deps
   * (jsonata, lodash, luxon, marked) load in their own chunk on demand. Falls
   * back to the pre-existing eager `formValidatorDefinitions` array for
   * backwards compatibility with hosts that still expose only the synchronous
   * shape (older builds, the unit-test setup in `helpers.spec.ts`).
   */
  private async resolveValidatorDefinitions(): Promise<FormValidatorDefinition[]> {
    const bridge = (typeof redboxClientScript !== 'undefined' ? redboxClientScript : undefined) as
      | {
          formValidatorDefinitions?: FormValidatorDefinition[];
          getFormValidatorDefinitions?: () => Promise<FormValidatorDefinition[]>;
        }
      | undefined;
    if (bridge?.getFormValidatorDefinitions) {
      return bridge.getFormValidatorDefinitions();
    }
    if (Array.isArray(bridge?.formValidatorDefinitions)) {
      return bridge.formValidatorDefinitions;
    }
    throw new Error(
      'redboxClientScript validator definitions are not available — index.bundle.js must be loaded before the form app.'
    );
  }

  public async downloadFormComponents(
    oid: string,
    recordType: string,
    editMode: boolean,
    formName: string,
    modulePaths: string[],
    runtimeContext?: FormRuntimeRequestContext
  ): Promise<FormComponentsMap> {
    // Get the form config from the server.
    // Includes the integrated model data (in componentDefinition.model.config.value) for rendering the form.
    const formConfigResp = await this.getFormConfig(oid, recordType, editMode, formName, runtimeContext);
    const formConfig = formConfigResp?.data;
    const formConfigMeta = formConfigResp?.meta ?? {};
    const concurrency = parseFormLoadConcurrency(formConfigMeta, formConfigResp?.responseEntityTag);
    if (!formConfig) {
      throw new Error('Form config from server was empty.');
    }

    this.vocabTreeService.seedFromPayload(formConfigResp?.prehydrate);

    // This form config is the top of the lineage.
    const parentLineagePaths = this.buildLineagePaths({
      angularComponents: [],
      dataModel: [],
      formConfig: ['componentDefinitions'],
      layout: [],
    });

    // Resolve the field and component pairs
    const formMode: FormModesConfig = editMode ? 'edit' : 'view';
    return this.createFormComponentsMap(formConfig, parentLineagePaths, formConfigMeta, formMode, concurrency);
  }

  /**
   * Create form components from the form component definition configuration.
   *
   * @param formConfig The form configuration.
   * @param parentLineagePaths The lineage paths of the parent item.
   * @param meta The metadata from the API request to get the form config.
   * @param formMode The form mode to use.
   * @returns The config and the components built from the config.
   */
  public async createFormComponentsMap(
    formConfig: FormConfigFrame,
    parentLineagePaths: LineagePaths,
    meta?: Record<string, unknown>,
    formMode?: FormModesConfig,
    concurrency: FormLoadConcurrencyState = {}
  ): Promise<FormComponentsMap> {
    this.currentFormMode = formMode ?? this.currentFormMode ?? 'edit';
    if (this.loadedValidatorDefinitions === null || this.loadedValidatorDefinitions === undefined) {
      // load the validator definitions to be used when constructing the form controls
      const definitions = await this.resolveValidatorDefinitions();
      this.loadedValidatorDefinitions = this.validatorsSupport.createValidatorDefinitionMapping(definitions);
      this.loggerService.debug(`Loaded validator definitions`, this.loadedValidatorDefinitions);
    }
    // Pass the record oid (when known) so the compiled items are built from the record's
    // current workflow-stage form rather than the starting-step form. Workflow-stage forms
    // can differ structurally (e.g. extra tabs), which shifts expression keys and otherwise
    // produces "Unknown key" errors when evaluating expressions on non-draft records.
    const metaOid = typeof meta?.['oid'] === 'string' && meta['oid'] ? (meta['oid'] as string) : undefined;
    const compiledItems = formConfig?.type
      ? this.getDynamicImportFormCompiledItems(formConfig.type, metaOid, this.currentFormMode)
      : undefined;
    this.formCompiledItems = compiledItems;

    const componentDefinitions = Array.isArray(formConfig?.componentDefinitions)
      ? formConfig?.componentDefinitions
      : [];

    // The formConfig might be a synthetic one, built only for this method.
    // So, don't add 'componentDefinitions' to the lineage paths.
    // The lineage paths passed to this method are expected to reflect the real structure.
    const components = await this.resolveFormComponentClasses(componentDefinitions, parentLineagePaths);

    // Nested synthetic forms reuse the root's validation group definition.
    if (formConfig.validationGroups && parentLineagePaths.formConfig.length === 1) {
      this.advisoryGroupsByDefinition.set(formConfig.validationGroups, this.advisoryGroups(componentDefinitions));
    }
    // Instantiate the field classes, note these are optional, i.e. components may not have a form bound value
    this.createFormFieldModelInstances(components, formConfig?.enabledValidationGroups, formConfig?.validationGroups);
    return new FormComponentsMap(components, formConfig, meta, concurrency, compiledItems);
  }

  private advisoryGroups(definitions: readonly FormComponentDefinitionFrame[]): string[] {
    const groups = new Set<string>();
    const visit = (definition: FormComponentDefinitionFrame) => {
      const config = definition.component?.config as
        | {
            componentDefinitions?: FormComponentDefinitionFrame[];
            tabs?: FormComponentDefinitionFrame[];
            panels?: FormComponentDefinitionFrame[];
            elementTemplate?: FormComponentDefinitionFrame;
            enabledValidationGroups?: string[];
          }
        | undefined;
      if (definition.component?.class === SuggestedValidationSummaryComponentName) {
        for (const group of config?.enabledValidationGroups ?? []) groups.add(group);
      }
      (config?.componentDefinitions ?? config?.tabs ?? config?.panels)?.forEach(visit);
      if (config?.elementTemplate) visit(config.elementTemplate);
    };
    definitions.forEach(visit);
    return [...groups];
  }

  /**
   * Builds an array of form component details by using the config to find the component details.
   * @param componentDefinitions The config for the components.
   * @param parentLineagePaths The lineage paths of the parent item.
   */
  public async resolveFormComponentClasses(
    componentDefinitions: FormComponentDefinitionFrame[],
    parentLineagePaths: LineagePaths
  ): Promise<FormFieldCompMapEntry[]> {
    const fieldArr: FormFieldCompMapEntry[] = [];
    const compDefInfo = componentDefinitions?.map(i => `'${i?.name}':${i?.component?.class}`) ?? [];
    this.loggerService.info(
      `${this.logName}: resolving ${componentDefinitions?.length ?? 0} component definitions ${compDefInfo.join(',')}`
    );
    const components = componentDefinitions || [];
    for (let index = 0; index < components.length; index++) {
      const componentConfig = components[index];

      const componentName = componentConfig?.name;
      const isModuleCustom = componentConfig.module === 'custom';
      if (this.isDraftPreview && isModuleCustom) continue;

      let modelClass: typeof FormFieldModel<unknown> | undefined = undefined;
      let componentClass: typeof FormFieldBaseComponent<unknown> | undefined = undefined;
      let layoutClass: typeof FormFieldBaseComponent<unknown> | undefined = undefined;

      const modelClassName = componentConfig.model?.class || '';
      const componentClassName = componentConfig.component?.class || '';
      const layoutClassName = componentConfig.layout?.class || '';

      try {
        // Resolve the model. The model is only available for some components.
        // TODO: If the model is available for a component, it must be resolved. Can this be enforced?
        if (modelClassName && modelClassName in this.modelClassMap) {
          modelClass = this.modelClassMap[modelClassName];
          if (modelClass) {
            this.loggerService.debug(
              `${this.logName}: found static map model '${modelClassName}': '${modelClass.name}'.`
            );
          }
        }
        if (modelClassName && modelClass === undefined && isModuleCustom) {
          modelClass = await this.customModuleFormCmpResolverService.getFieldClass(modelClassName);
          if (modelClass) {
            this.loggerService.debug(
              `${this.logName}: found custom module model '${modelClassName}': '${modelClass.name}'.`
            );
            // If the custom model was found, cache it in the class map
            this.modelClassMap[modelClassName] = modelClass;
          }
        }

        // Resolve the component. A component is required.
        // A 'default' component can be defined for each field on the server-side.
        if (componentClassName && componentClassName in this.compClassMap) {
          componentClass = this.compClassMap[componentClassName];
          if (componentClass) {
            this.loggerService.debug(
              `${this.logName}: found static map component '${componentClassName}': '${componentClass.name}'.`
            );
          }
        }
        if (componentClassName && componentClass === undefined && isModuleCustom) {
          // Check for a custom component.
          componentClass = await this.customModuleFormCmpResolverService.getComponentClass(componentClassName);
          if (componentClass) {
            this.loggerService.debug(
              `${this.logName}: found custom module component '${componentClassName}': '${componentClass.name}'.`
            );
            // If the custom component was found, cache it in the class map
            this.compClassMap[componentClassName] = componentClass;
          }
        }

        // Resolve the layout. A layout is optional.
        if (layoutClassName && layoutClassName in this.layoutClassMap) {
          layoutClass = this.layoutClassMap[layoutClassName] ?? undefined;
          if (layoutClass) {
            this.loggerService.debug(
              `${this.logName}: found static map layout '${layoutClassName}': '${layoutClass.name}'.`
            );
          }
        }
        if (layoutClassName && layoutClass === undefined && isModuleCustom) {
          // Check for a custom component.
          layoutClass = await this.customModuleFormCmpResolverService.getComponentClass(layoutClassName);
          if (layoutClass) {
            this.loggerService.debug(
              `${this.logName}: found custom module layout '${layoutClassName}': '${layoutClass.name}'.`
            );
            // If the custom component was found, cache it in the class map
            this.layoutClassMap[layoutClassName] = layoutClass;
          }
        }
      } catch (error) {
        this.loggerService.error(
          `${this.logName}: failed to resolve '${componentName}' ` +
            `with component '${componentClassName}' model '${modelClassName}' layout '${layoutClassName}'`,
          error
        );
      }

      // Compose the field definition.
      // Components may not have a model class, e.g. a static text component.
      let fieldDef = {};
      if (modelClass) {
        _merge(fieldDef, {
          modelClass: modelClass,
        });
      } else if (modelClassName) {
        this.logNotAvailable(modelClassName, 'model class', this.modelClassMap);
      }
      if (componentClass) {
        _merge(fieldDef, {
          componentClass: componentClass,
          compConfigJson: componentConfig,
          layoutClass: layoutClass,
        });
      } else if (componentClassName) {
        this.logNotAvailable(componentClassName, 'component class', this.compClassMap);
        // Don't add to the array if the component class is not available
        fieldDef = {};
      }

      if (componentConfig?.expressions) {
        _set(fieldDef, 'expressions', componentConfig.expressions);
      }

      // Add the field definition to the list if it has the minimum requirements.
      if (!_isEmpty(fieldDef)) {
        _merge(fieldDef, {
          viewMode: this.currentFormMode === 'view',
          // TODO: This may need a check for whether the dataModel should include the component name or not.
          //       Maybe use formService.shouldIncludeInFormControlMap?
          lineagePaths: this.buildLineagePaths(parentLineagePaths, {
            angularComponents: componentName === null ? [] : [componentName],
            dataModel: modelClass && componentName !== null ? [componentName] : [],
            formConfig: [index],
            layout: [`${componentName}-layout`],
          }),
        });
        fieldArr.push(fieldDef as FormFieldCompMapEntry);
      }
    }
    this.loggerService.info(`${this.logName}: resolved form component types:`, fieldArr);
    return fieldArr;
  }

  public createFormFieldModelInstances(
    components: FormFieldCompMapEntry[],
    enabledValidationGroups?: string[] | null,
    validationGroups?: FormValidationGroups | null
  ): void {
    const names = components?.map(i => i?.compConfigJson?.name) ?? [];
    this.loggerService.debug(
      `${this.logName}: create form field model instances from ${components?.length ?? 0} components ${names.join(',')}.`
    );
    for (const entry of components) {
      try {
        this.createFormFieldModelInstance(entry, enabledValidationGroups, validationGroups);
      } catch (error) {
        const pointer = (entry.compConfigJson as FormComponentDefinitionOutline)?.previewDefinition?.pointer;
        if (typeof pointer === 'string') throw new FormConstructionError(pointer + '/model', error);
        throw error;
      }
    }
  }

  public createFormFieldModelInstance(
    compMapEntry: FormFieldCompMapEntry,
    enabledValidationGroups?: string[] | null,
    validationGroups?: FormValidationGroups | null
  ): FormFieldModel<unknown> | null {
    const ModelType = compMapEntry.modelClass;
    const modelConfig = compMapEntry.compConfigJson.model;

    const componentClassName = compMapEntry?.compConfigJson?.component?.class;
    const name = compMapEntry?.compConfigJson?.name;
    const layoutClassName = compMapEntry?.compConfigJson?.layout?.class;
    const modelClassName = compMapEntry?.compConfigJson?.model?.class;

    if (ModelType && modelConfig) {
      compMapEntry.model = new ModelType(modelConfig);
      const formControl = compMapEntry.model.formControl;
      const validators = compMapEntry.model.validators;
      this.setValidators(formControl, validators, enabledValidationGroups, validationGroups, undefined, compMapEntry);
      return compMapEntry.model;
    }

    // Check if there is a default model class name for this field component.
    const sourceDefaultsMap = this.kindNameDefaultsMap.get(FormComponentDefinitionKind);
    const targetDefaultsMap = sourceDefaultsMap?.get(componentClassName);
    const modelClassDefaultName = targetDefaultsMap?.get(FieldModelDefinitionKind);
    const hasModelClassDefault = modelClassDefaultName !== undefined && modelClassDefaultName !== null;

    if (hasModelClassDefault) {
      // If there is a default model class name, then assume that there must be a model class.
      // It is an error to not provide ModelType or not provide modelConfig when there is a default model class name.
      throw new Error(
        `${this.logName}: Model class or model config is not defined for component name ${JSON.stringify(name)}. ` +
          `Component class ${JSON.stringify(componentClassName)} layout class ${JSON.stringify(layoutClassName)} model class ${JSON.stringify(modelClassName)}. ` +
          `The assumption is that if there is a default model class '${JSON.stringify(modelClassDefaultName)}', then a model class must be provided.`
      );
    }

    // Model is optional, so we can return null if the model is not defined and there is no default model class name.
    return null;
  }

  /**
   * Create maps so the component and control can be accessed using the component name.
   * @param compMap
   */
  public groupComponentsByName(compMap: FormComponentsMap): FormComponentsMap {
    this.loggerService.debug(`${this.logName}: group components by name`, compMap);
    const groupMap: any = {};
    const groupWithFormControl: any = {};
    for (let compEntry of compMap.components) {
      const fieldName = compEntry.compConfigJson.name ?? '';

      if (_isEmpty(fieldName)) {
        this.loggerService.info(
          `Field name is empty for component. If you need this component to be part of the form or participate in events, please provide a name.`,
          compEntry
        );
        continue;
      }

      // Populate the map of name to compEntry.
      if (groupMap[fieldName]) {
        throw new Error(
          `${this.logName}: Field name '${fieldName}' is already used. Names must be unique, please change the names to be unique. ` +
            `The existing grouped component names are: ${Object.keys(groupMap).join(',')}`
        );
      }
      groupMap[fieldName] = compEntry;

      // const includeInFormControlMap = this.shouldIncludeInFormControlMap(compEntry);
      // if (!includeInFormControlMap) {
      //   continue;
      // }

      // Populate the map of name to form control.
      if (compEntry.model) {
        const model = compEntry.model;
        const formControl = model.formControl;
        if (formControl && fieldName) {
          groupWithFormControl[fieldName] = formControl;
        }
      } else {
        // Some components may not have a model themselves, but can 'contain' other components.
        if (compEntry.formControlMap && !_isEmpty(compEntry.formControlMap)) {
          // Traverse the model map and add the models to the group map.
          // The form controls added here are child form controls.
          // We made the design choice to add them to the parent level to make them available.
          for (const [name, formControl] of Object.entries(compEntry.formControlMap)) {
            if (formControl && name) {
              groupWithFormControl[name] = formControl;
            }
          }
        }
      }
    }
    compMap.completeGroupMap = groupMap;
    compMap.withFormControl = groupWithFormControl;
    return compMap;
  }

  /** Compute the record metadata sent by Save and displayed in the form debugger. */
  public recordFormPayload(form: AbstractControl | undefined, groupMap: Record<string, FormFieldCompMapEntry> = {}) {
    const formValue = structuredClone((form?.value ?? {}) as Record<string, unknown>);
    for (const [name, compEntry] of Object.entries(groupMap)) {
      const includeByConfig = this.shouldIncludeInFormControlMap(compEntry);
      if (!includeByConfig) {
        delete formValue[name];
      }
    }
    return formValue;
  }

  public shouldIncludeInFormControlMap(
    compEntry: FormFieldCompMapEntry | null | undefined,
    ignoreAggregateDisabled = false
  ): boolean {
    if (!compEntry || (compEntry.compConfigJson && isStaticallyDisabledFormField(compEntry.compConfigJson))) {
      return false;
    }

    const configuredDisabled =
      compEntry.model?.fieldConfig?.config?.disabled ?? compEntry.compConfigJson?.model?.config?.disabled === true;
    const modelDisabled = ignoreAggregateDisabled
      ? configuredDisabled
      : (compEntry.model?.formControl?.disabled ?? configuredDisabled);
    const componentDisabled =
      compEntry.component?.isDisabled ?? compEntry.compConfigJson?.component?.config?.disabled === true;
    const layoutDisabled =
      (compEntry.layout?.componentDefinition
        ? compEntry.layout.componentDefinition.config?.disabled
        : compEntry.compConfigJson?.layout?.config?.disabled) === true;
    return !(modelDisabled || componentDisabled || layoutDisabled);
  }

  /**
   * Get the flat array of validation errors for the given component and all child components.
   * @param mapEntry Gather the validation errors for this component.
   * @return An array of validation errors.
   */
  public getFormValidatorSummaryErrors(
    mapEntry: FormFieldCompMapEntry | null,
    getErrors = (control: AbstractControl) => this.getFormValidatorComponentErrors(control)
  ): FormValidatorSummaryErrors[] {
    const result: FormValidatorSummaryErrors[] = [];

    if (!mapEntry) {
      this.loggerService.warn(`Cannot get form validator summary errors due to missing mapEntry.`);
      return result;
    }

    // Get form component id and label.
    const { id, labelMessage } = this.componentIdLabel(mapEntry.compConfigJson);

    // Get the validation errors from the form control.
    const formControl = mapEntry.model?.formControl;
    const lineagePaths = mapEntry.lineagePaths;
    if (formControl && lineagePaths) {
      const errors = getErrors(formControl);
      if (errors.length > 0) {
        result.push({
          id: mapEntry.labelSuffix ? (lineagePaths.angularComponentsJsonPointer ?? id) : id,
          message: this.validationLabel(labelMessage, mapEntry.labelSuffix),
          errors,
          lineagePaths,
        });
      }
    }

    // Get the validation errors from any child controls.
    for (const childMapEntry of mapEntry.component?.formFieldCompMapEntries ?? []) {
      result.push(...this.getFormValidatorSummaryErrors(childMapEntry, getErrors));
    }

    return result;
  }

  /**
   * Evaluate validators for advisory validation groups without attaching them to controls.
   */
  public async getSuggestedValidatorSummaryErrors(
    mapEntry: FormFieldCompMapEntry | null,
    enabledValidationGroups: string[],
    validationGroups: FormValidationGroups
  ): Promise<FormValidatorSummaryErrors[]> {
    const result: FormValidatorSummaryErrors[] = [];

    if (!mapEntry) {
      this.loggerService.warn(`Cannot get suggested validator summary errors due to missing mapEntry.`);
      return result;
    }

    if (this.isViewOnlyField(mapEntry) || enabledValidationGroups.length === 0) {
      return result;
    }

    if (!this.shouldIncludeInFormControlMap(mapEntry)) {
      // Advisory validators should mirror normal form validation and ignore fields disabled by config.
      return result;
    }

    const formControl = mapEntry.model?.formControl;
    const validators = mapEntry.model?.validators ?? [];
    const lineagePaths = mapEntry.lineagePaths;
    const shouldGetValidationErrors = !!formControl && !formControl.disabled && !!lineagePaths && validators.length > 0;

    // For debugging:
    // this.loggerService.warn(`${this.logName}: getSuggestedValidatorSummaryErrors ${JSON.stringify({
    //   formControlDisabled: formControl?.disabled, validators, lineagePaths,
    //   enabledValidationGroups, validationGroups, shouldGetValidationErrors
    // })}`);

    if (shouldGetValidationErrors) {
      const errors = await this.getCachedSuggestedValidatorComponentErrors(
        formControl,
        this.prepareValidatorConfigs(validators, mapEntry).filter(rule => this.requiredApplies(formControl, rule)),
        enabledValidationGroups,
        validationGroups
      );
      if (errors.length > 0) {
        const { id, labelMessage } = this.componentIdLabel(mapEntry.compConfigJson);
        result.push({
          id: mapEntry.labelSuffix ? (lineagePaths.angularComponentsJsonPointer ?? id) : id,
          message: this.validationLabel(labelMessage, mapEntry.labelSuffix),
          errors,
          lineagePaths,
        });
      }
    }

    for (const childMapEntry of mapEntry.component?.formFieldCompMapEntries ?? []) {
      result.push(
        ...(await this.getSuggestedValidatorSummaryErrors(childMapEntry, enabledValidationGroups, validationGroups))
      );
    }

    return result;
  }

  /**
   * Advisory summaries execute validators outside Angular's normal control pipeline.
   * Cache the expensive validator construction and last error result so template reads
   * stay cheap while still recalculating when validation config or form values change.
   */
  public async getCachedSuggestedValidatorComponentErrors(
    formControl: AbstractControl,
    validators: FormValidatorConfig[],
    enabledValidationGroups: string[],
    validationGroups: FormValidationGroups
  ): Promise<FormValidatorComponentErrors[]> {
    const validatorKey = this.getSuggestedValidatorCacheKey(validators, enabledValidationGroups, validationGroups);
    // Validator output can depend on sibling fields, so include the root form value as well as this control's own value.
    const valueKey = this.getSuggestedValidatorValueKey(formControl);
    const cached = this.suggestedValidatorSummaryCache.get(formControl);

    // For debugging:
    // this.loggerService.warn(`${this.logName}: getCachedSuggestedValidatorComponentErrors ${JSON.stringify({
    //   validators, enabledValidationGroups, validationGroups,
    //   validatorKey, valueKey, cached
    // })}`);

    if (cached?.validatorKey === validatorKey && cached.valueKey === valueKey) {
      return cached.errors;
    }

    const availableGroups = validationGroups ?? {};
    const enabledValidators = this.validatorsSupport.enabledValidators(
      availableGroups,
      enabledValidationGroups,
      validators
    );
    const validatorFns =
      cached?.validatorKey === validatorKey ? cached.validatorFns : this.getValidatorInstances(enabledValidators);
    const errors: FormValidatorComponentErrors[] = [];

    for (const validatorFn of validatorFns.asyncDefs) {
      errors.push(...this.validatorsSupport.getFormValidatorComponentErrors(await validatorFn(formControl)));
    }
    for (const validatorFn of validatorFns.syncDefs) {
      errors.push(...this.validatorsSupport.getFormValidatorComponentErrors(validatorFn(formControl)));
    }

    this.suggestedValidatorSummaryCache.set(formControl, {
      validatorKey,
      valueKey,
      validatorFns,
      errors,
    });

    return errors;
  }

  private getSuggestedValidatorCacheKey(
    validators: FormValidatorConfig[],
    enabledValidationGroups: string[],
    validationGroups: FormValidationGroups
  ): string {
    return JSON.stringify({
      enabledValidationGroups,
      validationGroups: validationGroups ?? {},
      validators,
    });
  }

  private getSuggestedValidatorValueKey(formControl: AbstractControl): string {
    return JSON.stringify({
      disabled: formControl.disabled,
      value: formControl.value,
      rootValue: formControl.root?.value,
    });
  }

  // A field explicitly rendered in View stays read-only and has no interactive
  // validators. Keep validation state on untransformed controls in an embedded
  // edit form so switching its presentation back to Edit restores prompts.
  private isViewOnlyField(entry?: FormFieldCompMapEntry | null): boolean {
    return (
      this.currentFormMode === 'view' &&
      (!entry || this.isDraftPreview || !!entry.compConfigJson.constraints?.allowModes?.includes('view'))
    );
  }

  /**
   * Get the form validator errors for a component's control.
   * @param control
   */
  public getFormValidatorComponentErrors(control: AbstractControl | null | undefined): FormValidatorComponentErrors[] {
    return this.currentFormMode === 'view'
      ? []
      : this.validatorsSupport.getFormValidatorComponentErrors(control?.errors ?? {});
  }

  public getControlValidationErrors(control: AbstractControl): ControlValidationError[] {
    const configs = this.validatorConfigsByErrorKey.get(control);
    return Object.entries(control.errors ?? {}).map(([key, value]) => ({
      error: this.validatorsSupport.getFormValidatorComponentErrors({ [key]: value })[0],
      validator: configs?.get(key),
    }));
  }

  public isValidatorEnabled(
    validator: FormValidatorConfig,
    groups: string[],
    availableGroups: FormValidationGroups
  ): boolean {
    return (
      this.currentFormMode !== 'view' &&
      this.validatorsSupport.isValidatorEnabled(availableGroups, groups, validator) &&
      !isAdvisoryOnlyValidator(availableGroups, validator, this.advisoryGroupsByDefinition.get(availableGroups) ?? [])
    );
  }

  /**
   * Get the component id and translatable label message.
   *
   * @param componentDef The component definition from the form config.
   */
  public componentIdLabel(componentDef: FormComponentDefinitionFrame | null): {
    id: string | null;
    labelMessage: string | null;
  } {
    const idParts = ['form', 'item', 'id'];

    const itemName = componentDef?.name;

    // construct the id so it is different to the model name
    const name = itemName || null;
    const id = name ? [...idParts, name.replaceAll('_', '-')].join('-') : null;

    // the label message comes from componentDefinition.layout.config.label
    const labelMessage = componentDef?.layout?.config?.label || null;

    // build the result
    return { id: id, labelMessage: labelMessage };
  }

  private validationLabel(label: string | null, suffix?: string): string | null {
    if (!suffix) return label;
    return label
      ? `${this.translationService.t(label)} — ${this.translationService.t(suffix)}`
      : this.translationService.t(suffix);
  }

  /**
   * Notification hook for when components are ready.
   */
  public triggerComponentReady(
    name: string,
    formDefMap: FormComponentsMap | undefined,
    componentsLoaded: WritableSignal<boolean>,
    status: WritableSignal<FormStatus>
  ): void {
    if (formDefMap && formDefMap.components && !componentsLoaded()) {
      // Set the overall loaded flag to true if all components are loaded
      const componentsCount = formDefMap.components?.length ?? 0;
      const componentsReady = formDefMap.components.filter(
        componentDef => componentDef.component && componentDef.component.status() === FormFieldComponentStatus.READY
      );
      const componentsNotReady = formDefMap.components.filter(
        componentDef => !componentDef.component || componentDef.component.status() !== FormFieldComponentStatus.READY
      );
      componentsLoaded.set(componentsReady.length === componentsCount);

      const namesReady = componentsReady?.map(i => i?.compConfigJson?.name) ?? [];
      const readyMsg = `${componentsReady.length} child components are ready '${namesReady.join(',')}'.`;
      if (componentsLoaded()) {
        status.set(FormStatus.READY);
        this.loggerService.debug(
          `${this.logName}: All components for ${name} are ready. Form is ready to be used. ${readyMsg}`
        );
      } else {
        const namesNotReady = componentsNotReady?.map(i => i?.compConfigJson?.name) ?? [];
        const waitingMsg = `Component '${name}' is waiting for ${componentsNotReady.length} child components ${namesNotReady.join(',')} to be ready.`;
        this.loggerService.debug(`${this.logName}: ${waitingMsg} ${readyMsg}`);
      }
    }
  }

  private logNotAvailable(name: string, itemType: string, availableItems: { [index: string]: any }): void {
    this.loggerService.error(
      `${this.logName}: ${itemType} with name '${name}' not found in list. ` +
        `Check the spelling and whether it is declared in the following list.`,
      availableItems
    );
  }

  /**
   * Apply the validators to the form control.
   * @param formControl Apply the enabled validators to this form control.
   * @param validators All validators configured on this component.
   * @param enabledValidationGroups The validation group names that are currently enabled. No groups means all validators are enabled.
   * @param validationGroups The available validation groups.
   * @param updateValueAndValidityOpts Recalculates the value and validation status of the control.
   *    By default, it also updates the value and validity of its ancestors.
   *    Root form validators check cross-field rules even while child controls are invalid.
   * @param mapEntry The component map entry related to the form control.
   */
  public async bindRequiredConditions(
    form: AbstractControl,
    entries: FormFieldCompMapEntry[],
    groups: () => string[],
    availableGroups: FormValidationGroups,
    changed: () => void
  ): Promise<Subscription | undefined> {
    const usesCondition = (entry: FormFieldCompMapEntry): boolean =>
      !!entry.model?.validators.some(rule => rule.class === 'required' && Object.hasOwn(rule, 'requiredWhen')) ||
      (entry.compConfigJson.component?.class !== 'RepeatableComponent' &&
        !!entry.component?.formFieldCompMapEntries.some(usesCondition));
    if (this.currentFormMode === 'view' || !entries.some(usesCondition)) return;
    const { bindRequiredConditions } = await import('./required-condition-binding');
    return bindRequiredConditions(
      form,
      entries,
      this.requiredApplicability,
      target => {
        this.setValidators(
          target.model?.formControl,
          target.model?.validators,
          groups(),
          availableGroups,
          { emitEvent: false },
          target
        );
      },
      changed
    );
  }

  private requiredApplies(control: AbstractControl, rule: FormValidatorConfig): boolean {
    return this.requiredApplicability.get(control)?.(rule) ?? true;
  }

  public setValidators(
    formControl?: AbstractControl | null,
    validators?: FormValidatorConfig[] | null,
    enabledValidationGroups?: string[] | null,
    validationGroups?: FormValidationGroups | null,
    updateValueAndValidityOpts?: { doUpdate?: boolean; rootForm?: FormComponentsMap } & ModifyOptions,
    mapEntry?: FormFieldCompMapEntry
  ): void {
    if (!formControl) {
      this.loggerService.warn(`${this.logName}: Cannot set validators because formControl was not provided.`);
      return;
    }

    const originalValidators = validators ?? [];
    const rootForm = updateValueAndValidityOpts?.rootForm;
    const prepared = this.prepareValidatorConfigs(
      originalValidators,
      mapEntry,
      rootForm ? (rootForm.compiledItems ?? null) : undefined
    );
    const availableGroups = validationGroups ?? {};
    const advisoryGroups = this.advisoryGroupsByDefinition.get(availableGroups) ?? [];
    const enabledValidators = this.isViewOnlyField(mapEntry)
      ? []
      : this.validatorsSupport
          .enabledValidators(availableGroups, enabledValidationGroups ?? [], prepared)
          .filter(
            rule =>
              !isAdvisoryOnlyValidator(availableGroups, rule, advisoryGroups) && this.requiredApplies(formControl, rule)
          );
    mapEntry?.model?.blockingValidators.set(enabledValidators);
    // Error keys can change when a same-class rule is enabled or disabled.
    // Keep the original validator config as the identity across group changes.
    const originalByPrepared = new Map(prepared.map((validator, index) => [validator, originalValidators[index]]));
    const configsByKey = new Map<string, FormValidatorConfig>();
    const validatorFns = this.getValidatorInstances(enabledValidators, (key, validator) => {
      configsByKey.set(key, originalByPrepared.get(validator)!);
    });
    if (this.currentFormMode !== 'view' && mapEntry?.component instanceof CheckboxWithDetailsComponent) {
      validatorFns.syncDefs.push(
        mapEntry.component.deferredOptionsValidator(
          enabledValidationGroups ?? [],
          validationGroups ?? {},
          enabledValidators.length > 0
        )
      );
    }
    this.validatorConfigsByErrorKey.set(formControl, configsByKey);

    // For debugging:
    // this.loggerService.debug(`${this.logName}: setting validators to formControl`,
    //   JSON.stringify({definedValidators: validators, enabledValidators, formControlValue: formControl.value, validatorFns}));

    // Set validators to the form control.
    // This may setValidators with an empty array - that is ok, and is necessary to remove existing validators.

    const validateAsync = Validators.composeAsync(validatorFns.asyncDefs);
    if (rootForm) {
      this.setRootValidators(formControl, Validators.compose(validatorFns.syncDefs), validateAsync);
    } else {
      formControl.setValidators(validatorFns.syncDefs);
      formControl.setAsyncValidators(
        validateAsync &&
          (control =>
            from(validateAsync(control)).pipe(
              map(errors => {
                // A save response can attach server issues while interactive validators settle.
                const serverErrors = Object.entries(control.errors ?? {}).filter(([key]) => key.startsWith('server#'));
                return serverErrors.length > 0 ? { ...errors, ...Object.fromEntries(serverErrors) } : errors;
              })
            ))
      );
    }
    if (updateValueAndValidityOpts?.doUpdate !== false) {
      // TODO: Store the first created validator functions per formControl, and use that in .hasValidator.
      //       This should reduce the amount of churn and events.
      formControl.updateValueAndValidity({
        onlySelf: updateValueAndValidityOpts?.onlySelf,
        emitEvent: updateValueAndValidityOpts?.emitEvent,
      });
    }
  }

  private setRootValidators(
    root: AbstractControl,
    validateSync: ValidatorFn | null,
    validateAsync: AsyncValidatorFn | null
  ): void {
    this.clearRootAsyncValidation(root);
    root.setAsyncValidators(null);
    if (!validateAsync) {
      root.setValidators(validateSync);
      return;
    }

    // Angular skips a group's async validators when a child is already invalid.
    // Run the root rules on a detached control so they still see the whole form.
    // The detached control stays out of the metadata and cancels stale checks.
    const validation = new FormControl<unknown>(null);
    validation.setAsyncValidators(() => validateAsync(root));
    const subscription = validation.statusChanges.subscribe(status => {
      if (status === 'PENDING' || root.disabled) return;
      root.setErrors(validation.errors ? { ...root.errors, ...validation.errors } : root.errors);
    });
    this.rootAsyncValidations.set(root, { validation, subscription });

    root.setValidators(control => {
      const syncErrors = validateSync?.(control) ?? null;
      // Explicit revalidation can refresh dependencies without changing the value.
      validation.updateValueAndValidity();
      return validation.errors ? { ...syncErrors, ...validation.errors } : syncErrors;
    });
  }

  public clearRootAsyncValidation(root: AbstractControl | undefined): void {
    if (!root) return;
    const active = this.rootAsyncValidations.get(root);
    if (!active) return;
    this.rootAsyncValidations.delete(root);
    active.subscription.unsubscribe();
    active.validation.setAsyncValidators(null);
    active.validation.updateValueAndValidity({ emitEvent: false });
  }

  public hasPendingValidation(control: AbstractControl | undefined): boolean {
    if (!control || control.disabled) return false;
    if (control.pending || this.rootAsyncValidations.get(control)?.validation.pending) return true;
    // An error on a parent can mask pending descendants in Angular's aggregate status.
    return (
      control.invalid &&
      (control instanceof FormGroup || control instanceof FormArray) &&
      Object.values(control.controls).some(child => this.hasPendingValidation(child))
    );
  }

  /**
   * Update the validators for this component and all child components.
   * @param mapEntry A component's map entry.
   * @param enabledValidationGroups The validation group names that are currently enabled. No groups means all validators are enabled.
   * @param validationGroups The available validation groups.
   */
  public updateValidators(
    mapEntry: FormFieldCompMapEntry,
    enabledValidationGroups?: string[] | null,
    validationGroups?: FormValidationGroups | null
  ): void {
    // Update descendants first so container controls recalculate their aggregate
    // status from the refreshed child validation state.
    for (const childMapEntry of mapEntry?.component?.formFieldCompMapEntries ?? []) {
      this.updateValidators(childMapEntry, enabledValidationGroups, validationGroups);
    }

    // Set the validators for the form control.
    if (mapEntry?.model?.formControl) {
      if (mapEntry.model instanceof CheckboxWithDetailsModel) mapEntry.model.formControl?.refreshRowStatuses();
      const formControl = mapEntry?.model?.formControl;
      const validators = mapEntry?.model?.validators;
      const updateValueAndValidityOpts = { doUpdate: true, onlySelf: true, emitEvent: false };
      this.setValidators(
        formControl,
        validators,
        enabledValidationGroups,
        validationGroups,
        updateValueAndValidityOpts,
        mapEntry
      );
    }
  }

  /**
   * Get the form field configuration for the provided oid or recordtype.
   * @param oid The existing record id.
   * @param recordType The recordtype.
   * @param editable Whether the form config should be the editable form or not.
   * @param formName The optional name of the form.
   * @private
   */
  private async getFormConfig(
    oid: string | null,
    recordType: string,
    editable: boolean,
    formName: string | null = null,
    runtimeContext?: FormRuntimeRequestContext
  ) {
    const ts = new Date().getTime().toString();

    const remainingPaths = oid ? `auto/${oid}` : `${recordType}`;
    const url = this.draftPreviewToken
      ? new URL(`${this.brandingAndPortalUrl}/admin/form-config/draft-preview/${this.draftPreviewToken}/config`)
      : new URL(remainingPaths, `${this.brandingAndPortalUrl}/record/form/`);
    if (!this.draftPreviewToken) {
      url.searchParams.set('ts', ts);
      url.searchParams.set('edit', editable?.toString() ?? 'false');
      if (formName) url.searchParams.set('formName', formName.toString());
    }
    const generationRunId = runtimeContext?.generationRunId;
    if (typeof generationRunId === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(generationRunId)) {
      url.searchParams.set('generationRunId', generationRunId);
    }
    if (editable) {
      url.searchParams.set('formSave', 'true');
      url.searchParams.set('rowEdits', 'true');
    }

    type rawRespType = { data: FormConfigFrame; meta: Record<string, unknown>; prehydrate?: FormPrehydratePayload };
    const baseHeaders = this.requestOptions['headers'];
    const headers = (
      baseHeaders instanceof HttpHeaders
        ? baseHeaders
        : new HttpHeaders((baseHeaders ?? {}) as Record<string, string | string[]>)
    ).set('X-ReDBox-Api-Version', '2.0');
    const context = this.requestOptions['context'];
    const result = await firstValueFrom(
      this.http.get<rawRespType>(url.href, {
        headers,
        ...(context instanceof HttpContext ? { context } : {}),
        observe: 'response',
        responseType: 'json',
      })
    );
    this.loggerService.info(`Get form fields from url: ${url}`, result);
    if (!result.body) {
      throw new Error('Form config response body was empty.');
    }
    return { ...result.body, responseEntityTag: result.headers.get('ETag') };
  }

  /**
   * Get the model data for the given oid, or the form defaults if no oid if given.
   * @param oid The optional oid of an existing record.
   * @param recordType The recordtype.
   */
  public async getModelData(oid?: string, recordType?: string): Promise<Record<string, unknown>> {
    if (this.draftPreviewToken) {
      const result = await firstValueFrom(
        this.http.get<{ data: Record<string, unknown> }>(
          `${this.brandingAndPortalUrl}/admin/form-config/draft-preview/${this.draftPreviewToken}/sample`,
          { headers: { 'X-ReDBox-Api-Version': '2.0' } }
        )
      );
      return result.data;
    }
    if (!oid && !recordType) {
      throw new Error('Must provide oid or recordType.');
    }

    const ts = new Date().getTime().toString();

    const url = oid
      ? new URL(`${this.brandingAndPortalUrl}/record/metadata/${oid}`)
      : new URL(`${this.brandingAndPortalUrl}/record/default/${recordType}`);
    url.searchParams.set('ts', ts);

    const result = await firstValueFrom(
      this.http.get<{ data: Record<string, unknown> }>(url.href, this.requestOptions)
    );
    this.loggerService.info(`Get model data from url: ${url}`, result);
    return result?.['data'] ?? {};
  }

  /**
   * Get all the compiled items for the form.
   * @param recordType The form record type.
   * @param oid The record id.
   * @param formMode The form mode.
   */
  public async getDynamicImportFormCompiledItems(
    recordType: string,
    oid?: string,
    formMode?: FormModesConfig
  ): Promise<DynamicScriptResponse> {
    if (this.draftPreviewToken) {
      return this.utilityService.getDynamicImport(this.brandingAndPortalUrl, [
        'admin',
        'form-config',
        'draft-preview',
        this.draftPreviewToken,
        'compiled',
      ]);
    }
    const normalizedRecordType = String(recordType ?? '').trim() || (oid ? 'auto' : '');
    const cacheKey = JSON.stringify([normalizedRecordType, oid ?? '', formMode ?? '']);
    const cachedPromise = this.getDynamicImportFormCompiledItemsPromise(cacheKey);
    if (cachedPromise) {
      return cachedPromise;
    }
    const path = ['dynamicAsset', 'formCompiledItems', normalizedRecordType];
    if (oid) {
      path.push(oid?.toString());
    }
    const params = formMode === 'edit' ? { edit: 'true' } : undefined;
    const promise = this.utilityService.getDynamicImport(this.brandingAndPortalUrl, path, params).catch(error => {
      this.dynamicImportFormCompiledItemsPromises.delete(cacheKey);
      throw error;
    });
    this.setDynamicImportFormCompiledItemsPromise(cacheKey, promise);
    return await promise;
  }

  public get isDraftPreview(): boolean {
    return !!this.draftPreviewToken;
  }

  public setDraftPreviewToken(token: string): void {
    this.draftPreviewToken = token;
  }

  /**
   * Clear dynamic import cache manually, e.g. after runtime asset refresh.
   */
  public clearDynamicImportFormCompiledItemsCache(): void {
    this.dynamicImportFormCompiledItemsPromises.clear();
  }

  private getDynamicImportFormCompiledItemsPromise(cacheKey: string): Promise<DynamicScriptResponse> | undefined {
    const cacheEntry = this.dynamicImportFormCompiledItemsPromises.get(cacheKey);
    if (!cacheEntry) {
      return undefined;
    }

    if (FormService.DYNAMIC_IMPORT_CACHE_TTL_MS > 0) {
      const ageMs = Date.now() - cacheEntry.createdAt;
      if (ageMs > FormService.DYNAMIC_IMPORT_CACHE_TTL_MS) {
        this.dynamicImportFormCompiledItemsPromises.delete(cacheKey);
        return undefined;
      }
    }

    // Refresh insertion order so this key becomes MRU.
    this.dynamicImportFormCompiledItemsPromises.delete(cacheKey);
    this.dynamicImportFormCompiledItemsPromises.set(cacheKey, cacheEntry);
    return cacheEntry.promise;
  }

  private setDynamicImportFormCompiledItemsPromise(cacheKey: string, promise: Promise<DynamicScriptResponse>): void {
    this.dynamicImportFormCompiledItemsPromises.set(cacheKey, {
      promise,
      createdAt: Date.now(),
    });

    if (this.dynamicImportFormCompiledItemsPromises.size <= FormService.MAX_DYNAMIC_IMPORT_CACHE_SIZE) {
      return;
    }

    const lruCacheKey = this.dynamicImportFormCompiledItemsPromises.keys().next().value;
    if (lruCacheKey) {
      this.dynamicImportFormCompiledItemsPromises.delete(lruCacheKey);
    }
  }

  /**
   * Build the lineage paths from a base item,
   * and add the entries as relative parts at the end of each lineage path.
   * @param base The base paths.
   * @param more The relative paths to append.
   */
  public buildLineagePaths(base?: LineagePaths, more?: LineagePaths): LineagePaths {
    // Delegate to shared helper to keep existing FormService API intact.
    return buildLineagePathsHelper(base, more);
  }

  public rebaseFieldPaths(entries: FormFieldCompMapEntry[], previous: LineagePaths, current: LineagePaths): void {
    for (const child of entries) {
      const paths = child.lineagePaths;
      if (paths) {
        // Compiled expressions still use the same template path after a row moves.
        child.lineagePaths = this.buildLineagePaths({
          ...paths,
          angularComponents: [
            ...current.angularComponents,
            ...paths.angularComponents.slice(previous.angularComponents.length),
          ],
          dataModel: [...current.dataModel, ...paths.dataModel.slice(previous.dataModel.length)],
          layout: [...current.layout, ...paths.layout.slice(previous.layout.length)],
        });
      }
      this.rebaseFieldPaths(child.component?.formFieldCompMapEntries ?? [], previous, current);
    }
  }

  /**
   * Reshapes a FormFieldCompMapEntry into a JSONataClientQuerySourceProperty.
   * @param item The form field entry to transform.
   * @param isLayout True if the provided item is a layout.
   */
  public transformIntoJSONataProperty(
    item: FormFieldCompMapEntry,
    isLayout?: boolean
  ): JSONataClientQuerySourceProperty {
    if (!item) {
      throw new Error(`${this.logName}: Cannot get JSONata property entry for null or undefined item.`);
    }
    const jsonPointer = item.lineagePaths?.angularComponentsJsonPointer;
    let property: JSONataClientQuerySourceProperty = {
      name: item.compConfigJson?.name ?? '',
      lineagePaths: item.lineagePaths,
      jsonPointer: jsonPointer,
    };
    if (isLayout) {
      // add layout
      const layoutJsonPointer = item.lineagePaths?.layoutJsonPointer;
      property = {
        name: item.compConfigJson.layout?.name
          ? item.compConfigJson.layout?.name
          : `${item.compConfigJson.name}-layout`,
        lineagePaths: item.lineagePaths,
        jsonPointer: layoutJsonPointer,
      };
      // ignore children for layout
      return property;
    }
    const children = item?.component?.formFieldCompMapEntries || [];
    if (!_isEmpty(children)) {
      // recursively get the query source for the child items
      property.children = [];
      for (let childItem of children) {
        const childPropertyEntry = this.transformIntoJSONataProperty(childItem);
        property.children.push(childPropertyEntry);
      }
    }
    return property;
  }

  /**
   * Transforms a JSONata entry to a JSON Pointer friendly object.
   *
   * @param jsonDoc arbitrary object to build on
   * @param formFieldEntry The form field entry associated with the JSONata entry.
   * @param jsonataEntry The JSONata entry to be transformed into a JSON Pointer friendly object.
   * @param isLayout True if the provided form field entry is a layout.
   */
  public transformJSONataEntryToJSONPointerSource(
    jsonDoc: Record<string, unknown>,
    formFieldEntry: FormFieldCompMapEntry,
    jsonataEntry: JSONataQuerySourceProperty,
    isLayout?: boolean
  ): object {
    const object: JSONataResultDoc = {
      metadata: {
        formFieldEntry: formFieldEntry,
        component: formFieldEntry.component,
        layout: formFieldEntry.layout,
        model: formFieldEntry.model,
        lineagePaths: formFieldEntry.lineagePaths,
        jsonPointer: isLayout ? jsonataEntry.lineagePaths?.layoutJsonPointer : jsonataEntry.jsonPointer,
      },
    };
    // Recursively build the object structure if there are children
    if (jsonataEntry.children && jsonataEntry.children.length > 0) {
      for (let i = 0; i < jsonataEntry.children.length; i++) {
        const childEntry = jsonataEntry.children[i];
        const childFormFieldEntry = formFieldEntry?.component?.formFieldCompMapEntries?.find(
          c => c.compConfigJson?.name === childEntry.name
        );
        if (childFormFieldEntry) {
          this.transformJSONataEntryToJSONPointerSource(object, childFormFieldEntry, childEntry, isLayout);
        }
      }
    }
    if (isLayout) {
      _set(
        jsonDoc,
        this.getPropertyNameFromJSONPointerAsNumber(
          jsonataEntry.lineagePaths?.layoutJsonPointer,
          `${jsonataEntry.name}-layout`
        ),
        object
      );
    } else {
      _set(jsonDoc, this.getPropertyNameFromJSONPointerAsNumber(jsonataEntry?.jsonPointer, jsonataEntry.name), object);
    }
    return jsonDoc;
  }

  /**
   * Convenience method to get the property name from a JSON Pointer string as a number. Converts last part of the segment to number if possible, otherwise returns the default name. No, the name will not always be a number but conversion is prioritised as per JSON Pointer spec.
   *
   * @param jsonPointer
   * @param defaultName
   * @returns
   */
  private getPropertyNameFromJSONPointerAsNumber(jsonPointer?: string, defaultName: string = ''): string {
    // Intentionally rebuilding the array to decouple this logic from the source of the JSON Pointer data
    const name = jsonPointer?.split('/').pop() || '';
    const num = _toNumber(name);
    return _isFinite(num) ? name : defaultName;
  }

  /**
   * Reshapes a FormFieldCompMapEntry array into a JSONataQuerySource. Needed to prepare for JSONata queries.
   */
  public getJSONataQuerySource(
    origObject: FormFieldCompMapEntry[],
    runtimeContext?: JSONataQueryRuntimeContext
  ): JSONataQuerySource {
    let queryDoc: JSONataQuerySourceProperty[] = [];
    let jsonPointerSource: JSONataResultDoc = {};
    // loop through each item in the original object and build the query source, index is important
    for (let i = 0; i < origObject.length; i++) {
      const item = origObject[i];

      const propertyEntry = this.transformIntoJSONataProperty(item);
      queryDoc.push(propertyEntry);
      const layoutEntry = this.transformIntoJSONataProperty(item, true);
      queryDoc.push(layoutEntry);
      this.transformJSONataEntryToJSONPointerSource(jsonPointerSource, item, propertyEntry);
      this.transformJSONataEntryToJSONPointerSource(jsonPointerSource, item, propertyEntry, true);
    }

    const querySource: JSONataQuerySource = {
      queryOrigSource: origObject,
      querySource: queryDoc,
      jsonPointerSource: jsonPointerSource,
      runtimeContext,
    };
    return querySource;
  }

  /**
   * Queries a JSONata source using the provided expression. Returns an array of FormFieldCompMapEntry objects
   * corresponding to the results, or, if `returnPointerOnly` is true, returns only the JSON pointer strings.
   *
   * @param jsonataSource The JSONataQuerySource to query.
   * @param jsonataExpression The JSONata expression to evaluate.
   * @param returnPointerOnly If true, only the JSON pointer strings are returned. Defaults to false.
   * @returns A Promise resolving to either an array of FormFieldCompMapEntry objects or JSON pointer strings.
   */
  public async queryJSONataSource(
    jsonataSource: JSONataQuerySource,
    jsonataExpression: string,
    returnPointerOnly: boolean = false
  ): Promise<FormFieldCompMapEntry[] | unknown> {
    const queryRes = await queryJSONata(jsonataSource, jsonataExpression);
    if (returnPointerOnly) {
      return queryRes;
    }
    // Return an object/array of FormFieldCompMapEntry based on the JSON pointer result
    const returnArr: FormFieldCompMapEntry[] = [];
    if (Array.isArray(queryRes)) {
      for (let result of queryRes) {
        const obj = getObjectWithJsonPointer(jsonataSource.jsonPointerSource, result.jsonPointer);
        returnArr.push(obj?.val?.metadata?.formFieldEntry);
      }
    }
    return returnArr;
  }

  public translate(value?: string): string {
    if (!value) {
      return '';
    }
    const translated = this.translationService.t(value);
    if (translated === undefined || translated === null || translated === '') {
      return value;
    }
    return translated?.toString() ?? '';
  }

  /**
   * Calculate the new validation group names.
   * @param currentValidationGroups The currently enabled validation groups.
   * @param validationGroups The available validation groups.
   * @param initial The initial validation groups to use when calculating the new validation groups.
   * @param groups The validation group names to include and exclude.
   */
  public calculateValidationGroups(
    currentValidationGroups: string[],
    validationGroups: FormValidationGroups,
    initial?: FormValidationGroupsChangeInitial,
    groups?: FormFieldValidationGroup
  ): string[] {
    const result = calculateSharedValidationGroups(currentValidationGroups, validationGroups, initial, groups);

    for (const diagnostic of result.diagnostics) {
      const message = `${this.logName}: ${diagnostic.message} (${diagnostic.code})`;
      if (diagnostic.severity === 'error') {
        this.loggerService.error(message);
      } else {
        this.loggerService.warn(message);
      }
    }

    // For debugging:
    // this.loggerService.debug(`${this.logName}: Calculated validation groups ${JSON.stringify(enabledNames)} from currentValidationGroups ${JSON.stringify(currentValidationGroups)} validationGroups ${JSON.stringify(validationGroups)} initial ${initial} groups ${JSON.stringify(groups)}`);

    return result.enabledValidationGroups;
  }

  /**
   * Find the first matching form field component map entry by name or lineage path.
   * @param target The form config name or lineage path to look for.
   * @param formFieldCompMapEntries The entries to search in, recursing into any children.
   * @return The first matching entry, or undefined if none match.
   */
  public getFormFieldCompMapEntry(
    target: string | LineagePathsOptional,
    formFieldCompMapEntries: FormFieldCompMapEntry[]
  ): FormFieldCompMapEntry | undefined {
    const collection: FormFieldCompMapEntry[] = [...formFieldCompMapEntries];

    // Use a breadth first search and return the first matching entry.
    while (collection.length > 0) {
      const mapEntry: FormFieldCompMapEntry | undefined = collection.shift();
      if (mapEntry === undefined) {
        return undefined;
      }

      if (typeof target === 'string') {
        // Find component by name only.
        if (mapEntry.compConfigJson?.name === target) {
          return mapEntry;
        }

        // If not found, add the component's children to search.
        collection.push(...(mapEntry.component?.formFieldCompMapEntries ?? []));
      } else if (!!target && mapEntry.lineagePaths) {
        // Find component by checking name against the mapEntry lineage path.
        const entryLineagePaths = mapEntry.lineagePaths;

        if (isMatchingLineagePaths(target, entryLineagePaths)) {
          // The lineage paths match, found!
          return mapEntry;
        }

        if (isPrefixLineagePaths(entryLineagePaths, target)) {
          // If the map entry's lineage paths are a prefix to the target, add the mapEntry's children.
          collection.push(...(mapEntry.component?.formFieldCompMapEntries ?? []));
        }
      } else {
        this.loggerService.warn(
          `${this.logName}: Skipping due to empty name or map entry lineage paths ${JSON.stringify({
            name: target,
            entryLineagePaths: mapEntry.lineagePaths,
          })}`
        );
      }
    }
    return undefined;
  }

  private getValidatorInstances(
    enabledValidators: FormValidatorConfig[],
    onErrorKey?: (key: string, validator: FormValidatorConfig) => void
  ): FormValidatorFns {
    if (this.loadedValidatorDefinitions === null || this.loadedValidatorDefinitions === undefined) {
      const validatorDefinitions = redboxClientScript.formValidatorDefinitions;
      this.loadedValidatorDefinitions = this.validatorsSupport.createValidatorDefinitionMapping(validatorDefinitions);
    }
    const defMap = this.loadedValidatorDefinitions;
    return this.validatorsSupport.createFormValidatorInstancesFromMapping(defMap, enabledValidators, onErrorKey);
  }

  public prepareValidatorConfigs(
    validators: FormValidatorConfig[],
    mapEntry?: FormFieldCompMapEntry,
    rootCompiledItems?: Promise<DynamicScriptResponse> | null
  ): FormValidatorConfig[] {
    const prepared = validators.map(validator => ({
      ...validator,
      config: validator.config ? { ...validator.config } : undefined,
    }));
    this.validatorsSupport.assignJsonataEvaluators(
      prepared,
      (validator: FormValidatorConfig, index: number): unknown => {
        const expression = validator?.config?.['expression']?.toString() ?? '';
        const keys = this.getValidatorCompiledItemKeys(mapEntry, index);
        return async (value: unknown) => {
          const compiled = rootCompiledItems === undefined ? this.formCompiledItems : rootCompiledItems;
          if (compiled && keys.length > 0) {
            try {
              const compiledItems = await compiled;
              for (const key of keys) {
                const result = await compiledItems.evaluate(key, value, {
                  libraries: { jsonata: jsonataDecodeCompile },
                });
                if (result !== undefined) {
                  return result;
                }
              }
            } catch (error) {
              this.loggerService.warn(`${this.logName}: Could not evaluate compiled jsonata validator.`, error);
              if (!rootCompiledItems || !expression) return null;
            }
          }
          return jsonataEvaluateFunc(expression)(value);
        };
      }
    );
    return prepared;
  }

  private getValidatorCompiledItemKeys(mapEntry: FormFieldCompMapEntry | undefined, index: number): string[][] {
    const rootKey = ['validators', index.toString(), 'config', 'expression'];
    const formConfigPath = mapEntry?.lineagePaths?.formConfig ?? [];
    if (formConfigPath.length === 0) {
      return [rootKey];
    }

    const parentPath = formConfigPath.map(path => path.toString());
    const normalizedParentPath = this.normalizeValidatorFormConfigPath(parentPath);
    const canonicalKey = [...normalizedParentPath, 'config', ...rootKey];
    const legacyKey = [...parentPath, 'model', 'config', ...rootKey];

    return [canonicalKey, legacyKey];
  }

  private normalizeValidatorFormConfigPath(path: string[]): string[] {
    if (path.length > 0 && path[0] === 'formConfig') {
      return path.slice(1);
    }
    return path;
  }
}

/**
 *  This is a client-side, Angular specific data model of the downloaded form configuration.
 *  This includes Angular's FormControl instances for binding UI components to the form.
 */
export class FormComponentsMap {
  /**
   * The form component details create from the form configuration.
   */
  components: FormFieldCompMapEntry[];
  /**
   * The form configuration from the server.
   */
  formConfig: FormConfigFrame;
  /**
   * Map of item name to form field component map entry.
   */
  completeGroupMap?: { [key: string]: FormFieldCompMapEntry };
  /**
   * Mapping of name to angular FormControl. Used to create angular form.
   */
  withFormControl?: { [key: string]: FormControl };
  /**
   * Metadata returned with the form config API call.
   */
  formConfigMeta?: FormRuntimeMeta;
  recordEntityTag?: string;
  recordRevision?: number;
  formFingerprint?: string;

  constructor(
    components: FormFieldCompMapEntry[],
    formConfig: FormConfigFrame,
    meta?: FormRuntimeMeta,
    concurrency: FormLoadConcurrencyState = {},
    // Nested component maps must not replace the root form's compiled validator context.
    public readonly compiledItems?: Promise<DynamicScriptResponse>
  ) {
    this.components = components;
    this.formConfig = formConfig;
    this.formConfigMeta = meta;
    this.updateConcurrency(concurrency);
    this.completeGroupMap = undefined;
    this.withFormControl = undefined;
  }

  public updateConcurrency(concurrency: FormLoadConcurrencyState): void {
    this.recordEntityTag = concurrency.entityTag;
    this.recordRevision = concurrency.revision;
    this.formFingerprint = concurrency.formFingerprint;
  }
}

/**
 * Internal interface for resulting document from JSONata query with metadata. This will not be returned to consumers.
 */
interface JSONataResultDoc {
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}
