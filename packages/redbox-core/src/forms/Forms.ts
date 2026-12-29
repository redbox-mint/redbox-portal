import { formEditorOverride, type ReferenceRepositories } from '../persistence/reference/ReferenceRepositories';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import _ from 'lodash';
import { defer } from 'rxjs';
import { PersistenceError } from '../persistence/errors';
import type { JsonValue } from '../persistence/types';
import {
  bindRelatedDisplayContract,
  compileRelatedDisplayContract,
  prepareRelatedViewForm,
  pruneRelatedFormSources,
  pruneRelatedViewValues,
  relatedFormDescriptors,
} from '../related-records/display-descriptors';
import { populateRelatedViewContent } from '../related-records/related-view-content';
// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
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

import { isDeepStrictEqual } from 'node:util';
import {
  collapseDuplicateDefinitions,
  createRefreshManagedDefinition,
} from '../services/createRefreshManagedDefinition';
import { firstValueFrom, Observable, of } from 'rxjs';
import { catchError, map, mergeMap as flatMap, take, tap } from 'rxjs/operators';
import { routeFormContractName } from '../RecordRouteForm';
import { BrandingModel } from '../model/storage/BrandingModel';
import { UserModel } from '../model/storage/UserModel';
import { FormAttributes } from '../persistence/rows';
import type { FormDefinition } from '../persistence/reference/ReferenceRepositories';
import { createSchema } from 'genson-js';
import { previewBehaviours, restrictRecordFormPreview, type PreviewLimitations } from './record-form-preview-policy';
import { checkboxPresentationLookupFallback, VocabInlineFormConfigVisitor } from './VocabInlineFormConfigVisitor';
import {
  FormConstructionError,
  type AvailableFormComponentDefinitionOutlines,
  compareRecordValidationIdentifiers,
  FormConfigFrame,
  FormConfigOutline,
  FormModesConfig,
  RECORD_VALIDATION_REFERENCE_PATTERN,
  ReusableFormDefinitions,
  sanitizeValidationOperationDiscovery,
  ValidationOperationDiscovery,
} from '@researchdatabox/sails-ng-common';
import { ClientFormConfigVisitor } from '../visitor/client.visitor';
import { ConstructFormConfigVisitor } from '../visitor/construct.visitor';
import { ContextVariablesFormConfigVisitor } from '../visitor/context-variables.visitor';
import { TemplateFormConfigVisitor, type RuleTemplateCompileInput } from '../visitor/template.visitor';
import type { TemplateCompileInput } from '@researchdatabox/sails-ng-common';
import { RelatedObjectDataInlineFormConfigVisitor } from '../visitor/related-object-data-inline.visitor';
import type { RecordsService } from '../RecordsService';
import type { RecordValidationCandidate, RecordValidationOperationDiscoveryRequest } from './RecordValidation';
import type { RecordContractContext, RecordContractFormBuildResult } from '../record-contract/record-contract-context';
import {
  CORE_RECORD_CONTRACT_COMPONENT_INVENTORY,
  type CoreRecordContractComponentType,
} from '../record-contract/core-contributors';

type WorkflowStepLike = {
  definitionOnly?: boolean;
  id: string;
  config: { form: string };
  form?: string | number;
  starting?: boolean;
};

/** Snapshot the form-authoring dialect into its existing stored JSON representation. */
function snapshotFormConfiguration(input: unknown): JsonValue {
  const ancestors = new Set<object>();
  const invalid = (): never => {
    throw new PersistenceError(
      'invalid-form-config',
      'Form configuration requires plain data, optional properties, valid dates and legacy regular expressions.'
    );
  };
  const visit = (value: unknown): JsonValue => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    // An omitted array element historically has a JSON null representation.
    if (value === undefined) return null;
    if (typeof value !== 'object' || value === null) return invalid();
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Date.prototype) {
      if (Reflect.ownKeys(value).length || !Number.isFinite(Date.prototype.getTime.call(value))) return invalid();
      return Date.prototype.toISOString.call(value);
    }
    if (prototype === RegExp.prototype) {
      // Preserve the legacy JSON representation; changing pattern semantics is separate work.
      if (Reflect.ownKeys(value).some(key => key !== 'lastIndex')) return invalid();
      return {};
    }
    const array = Array.isArray(value);
    if (prototype !== (array ? Array.prototype : Object.prototype) && !(prototype === null && !array)) return invalid();
    if (ancestors.has(value)) return invalid();
    ancestors.add(value);
    const keys = Reflect.ownKeys(value);
    let result: JsonValue;
    if (array) {
      if (keys.length !== value.length + 1) return invalid();
      const items: JsonValue[] = [];
      for (let index = 0; index < value.length; index++) {
        const property = Object.getOwnPropertyDescriptor(value, String(index));
        if (!property?.enumerable || !('value' in property)) return invalid();
        items.push(visit(property.value));
      }
      result = items;
    } else {
      const fields: Record<string, JsonValue> = {};
      for (const key of keys) {
        const property = Object.getOwnPropertyDescriptor(value, key)!;
        if (typeof key !== 'string' || !property.enumerable || !('value' in property)) return invalid();
        if (property.value !== undefined) {
          Object.defineProperty(fields, key, { value: visit(property.value), enumerable: true });
        }
      }
      result = fields;
    }
    ancestors.delete(value);
    return result;
  };
  return visit(input);
}

function registeredFormConfiguration(name: string, formConfigRaw: Record<string, unknown>): FormConfigFrame {
  return {
    name,
    type: typeof formConfigRaw.type === 'string' ? formConfigRaw.type : '',
    viewCssClasses: formConfigRaw.viewCssClasses as FormConfigFrame['viewCssClasses'],
    editCssClasses: formConfigRaw.editCssClasses as FormConfigFrame['editCssClasses'],
    domElementType: formConfigRaw.domElementType as FormConfigFrame['domElementType'],
    domId: formConfigRaw.domId as FormConfigFrame['domId'],
    defaultComponentConfig: formConfigRaw.defaultComponentConfig as FormConfigFrame['defaultComponentConfig'],
    enabledValidationGroups: formConfigRaw.enabledValidationGroups as FormConfigFrame['enabledValidationGroups'],
    validators: formConfigRaw.validators as FormConfigFrame['validators'],
    validationGroups: formConfigRaw.validationGroups as FormConfigFrame['validationGroups'],
    validationOperations: formConfigRaw.validationOperations as FormConfigFrame['validationOperations'],
    expressions: formConfigRaw.expressions as FormConfigFrame['expressions'],
    behaviours: formConfigRaw.behaviours as FormConfigFrame['behaviours'],
    defaultLayoutComponent: formConfigRaw.defaultLayoutComponent as FormConfigFrame['defaultLayoutComponent'],
    componentDefinitions: formConfigRaw.componentDefinitions as FormConfigFrame['componentDefinitions'],
    metadataWritePolicy: formConfigRaw.metadataWritePolicy as FormConfigFrame['metadataWritePolicy'],
    readMetadata: formConfigRaw.readMetadata as FormConfigFrame['readMetadata'],
    debugValue: formConfigRaw.debugValue as FormConfigFrame['debugValue'],
    attachmentFields: (formConfigRaw.attachmentFields ?? []) as FormConfigFrame['attachmentFields'],
    serverSyncOnSave: formConfigRaw.serverSyncOnSave as FormConfigFrame['serverSyncOnSave'],
  };
}

type RecordLike = {
  redboxOid?: string;
  metaMetadata?: { brandId?: string; form?: string; type?: string };
  metadata?: Record<string, unknown>;
  workflow?: { stage?: string; stageLabel?: string };
  authorization?: {
    edit?: string[];
    view?: string[];
    editRoles?: string[];
    viewRoles?: string[];
    editPending?: string[];
    viewPending?: string[];
  };
};

type FormFieldLike = {
  definition?: { fields?: FormFieldLike[] };
  fields?: FormFieldLike[];
  needsEditAccess?: boolean;
  [key: string]: unknown;
};

type FormComponentNodeLike = {
  name?: string;
  component?: {
    config?: {
      content?: unknown;
      componentDefinitions?: unknown[];
    };
  };
};
export interface FormRecordAccessContext {
  /** Trusted root identity/workflow; current candidate metadata is supplied separately. */
  readonly record?: Readonly<import('../model').RecordModel>;
  readonly portal?: string;
  readonly user: FormRecordAccessUser;
  readonly brand: BrandingModel;
}

/** Populated role facts available on an authenticated request user. */
export interface FormRecordAccessRole {
  readonly id: string;
  readonly name: string;
}

/** Required persisted user facts used by record and form access checks. */
export interface FormRecordAccessUser extends Record<string, unknown> {
  readonly id: string;
  readonly username: string;
  readonly type: string;
  readonly name: string;
  readonly email: string;
  readonly roles: FormRecordAccessRole[];
}

export interface ValidationOperationDiscoveryOptions {
  readonly brand: BrandingModel;
  readonly form: FormAttributes;
  readonly recordType?: string;
  readonly record?: RecordLike | null;
  readonly user?: UserModel | Record<string, unknown> | null;
  readonly editable: boolean;
  readonly targetStep?: string;
  readonly routeFormContract?: unknown;
}

/** Detached configured-form input for candidate-independent record-contract startup compilation. */
export interface ConfiguredRecordContractFormCandidate {
  readonly name: string;
  readonly form: unknown;
  readonly reusableFormDefinitions: unknown;
}

export type PublicFormAttributes = FormAttributes & {
  validationOperations?: ValidationOperationDiscovery[];
};

type RecordValidationDiscoveryService = {
  discoverOperations(request: RecordValidationOperationDiscoveryRequest): Promise<ValidationOperationDiscovery[]>;
};

export interface FormsInput {
  /** Keep hook overrides visible when one public Sails operation calls another. */
  readonly dispatch?: Pick<Forms, 'getFormByName' | 'buildClientFormConfig' | 'inferSchemaFromMetadata'>;
  readonly repository: Pick<ReferenceRepositories, 'forms' | 'workflows' | 'recordTypes'>;
  readonly log: ILogger;
  readonly config: {
    readonly record?: { readonly calendarTimeZone?: string };
    readonly appmode: { readonly bootstrapAlways?: boolean; readonly refreshConfiguredDefinitions?: boolean };
    readonly auth?: { readonly defaultPortal?: string };
    readonly recordtype?: Readonly<Record<string, unknown>>;
    readonly workflow?: Readonly<Record<string, Record<string, { config?: { form?: string } }>>>;
    readonly reusableFormDefinitions?: ReusableFormDefinitions;
  };
  readonly records: Pick<
    RecordsService,
    'resolveRelatedMetadata' | 'getMeta' | 'hasViewAccess' | 'hasEditAccess' | 'hasTransitionRoleAuthorization'
  >;
  readonly validation: RecordValidationDiscoveryService;
  readonly recordTypes: Pick<import('../recordTypes').RecordTypes, 'get'>;
  readonly workflowSteps: {
    getFirst(recordType: import('../model/storage/RecordTypeModel').RecordTypeModel): Observable<unknown>;
    getAllForRecordType(
      recordType?: (Partial<import('../model/storage/RecordTypeModel').RecordTypeModel> & { id?: string }) | null
    ): Observable<readonly { name?: string; starting?: boolean; config?: unknown }[]>;
  };
  readonly vocabulary: import('./VocabInlineFormConfigVisitor').InlineVocabularyInput;
  formRegistry(): Record<string, unknown>;
  defaultBrand(): BrandingModel;
  /** Resolve one authored form default translation key for the brand. */
  translate?(key: string, brand: string): unknown;
}

/** A registry entry that can replace a stored form: an object with component definitions. */
function isFormDefinition(raw: unknown): raw is Record<string, unknown> {
  return _.isPlainObject(raw) && Array.isArray((raw as Record<string, unknown>).componentDefinitions);
}

/**
 * Forms related functions...
 *
 * @author <a target='_' href='https://github.com/shilob'>Shilo Banihit</a>
 */
export class Forms {
  public constructor(private readonly input: FormsInput) {}
  protected get logger(): ILogger {
    return this.input.log;
  }
  private getObservable<T = unknown>(operation: () => PromiseLike<unknown>): Observable<T> {
    let pending: Promise<T> | undefined;
    return defer(() => (pending ??= Promise.resolve().then(operation) as Promise<T>));
  }
  private readonly generatedViewOnlyMetadataComponentName = 'generated_view_only_metadata_display';

  public async bootstrap(workflowStep: WorkflowStepLike, brandingId: string): Promise<unknown> {
    const formName = workflowStep.config.form;
    const form = await this.bootstrapForm(formName, brandingId, { definitionOnly: workflowStep.definitionOnly });
    if (workflowStep.definitionOnly) return form ?? null;
    if (form && workflowStep.form !== form.id) {
      return await this.input.repository.workflows.attachForm(workflowStep.id, form.id);
    }
    if (!form && this.input.config.appmode.refreshConfiguredDefinitions) {
      if (this.configuredWorkflowFormNames().has(formName)) {
        throw new Error(`Form '${formName}' is unavailable for workflow step '${workflowStep.id}'.`);
      }
      // A retired stage that nothing configures no longer needs its form to lift.
      this.logger.warn(`Form '${formName}' is unavailable for historical workflow step '${workflowStep.id}'.`);
    }
    return null;
  }

  /** Forms used by the stages of currently configured record types. */
  private configuredWorkflowFormNames(): Set<string> {
    const names = new Set<string>();
    for (const typeName of Object.keys(this.input.config.recordtype ?? {})) {
      for (const stage of Object.values(this.input.config.workflow?.[typeName] ?? {})) {
        names.add(String(stage?.config?.form || 'generated-view-only'));
      }
    }
    return names;
  }

  /** Consolidate persisted forms and refresh registry entries with no workflow link. */
  public async bootstrapConfiguredForms(brandingId: string, linkedFormNames: readonly string[]): Promise<void> {
    const registry = this.getFormConfigRegistry();
    if (this.input.config.appmode.refreshConfiguredDefinitions) {
      // A configured stage whose form is missing from the registry, or not a form
      // definition, would keep or blank its stored form and write policy;
      // historical stages may keep their stored form.
      const missing = [...this.configuredWorkflowFormNames()].filter(
        formName => !Object.hasOwn(registry, formName) || !isFormDefinition(registry[formName])
      );
      if (missing.length) {
        throw new Error(
          `Configured workflow forms are missing or invalid in the form-config registry: ${missing.sort().join(', ')}.`
        );
      }
      const rows = await this.input.repository.forms.list(brandingId);
      await collapseDuplicateDefinitions(
        this.input.repository.forms,
        rows,
        row => row.name,
        async (kept, removedIds) => {
          await this.input.repository.workflows.repointForms(removedIds, kept.id);
        }
      );
    }

    const linked = new Set(linkedFormNames);
    for (const name of Object.keys(registry)) {
      if (!linked.has(name)) await this.bootstrapForm(name, brandingId, { registry });
    }
  }

  private async bootstrapForm(
    formName: string,
    brandingId: string,
    options: { definitionOnly?: boolean; registry?: Record<string, unknown> }
  ): Promise<FormDefinition | undefined> {
    const { forms } = this.input.repository;
    const criteria = { name: formName, branding: brandingId };
    const { bootstrapAlways, refreshConfiguredDefinitions } = this.input.config.appmode;
    const matches = await forms.listByName(formName, brandingId);
    const override = matches.find(definition => definition[formEditorOverride]);
    if (override) return override;
    let existing = matches.at(0);
    // A draft may have appeared since the Party migration checked. Only the
    // migration's guarded link update may change the workflow in this mode.
    if (options.definitionOnly && existing) return existing;
    const raw = (options.registry ?? this.getFormConfigRegistry())[formName];
    if (bootstrapAlways && !refreshConfiguredDefinitions && existing) {
      await forms.removeByName(formName, brandingId);
      existing = undefined;
    }
    let form = existing;
    // Never replace a stored form (and its write policy) with a malformed registry
    // entry. Without a stored row, refresh-off lifts keep develop's behaviour.
    const usable = isFormDefinition(raw) || (!existing && !refreshConfiguredDefinitions && !!raw);
    if (raw && !usable) {
      this.logger.warn(`Ignoring malformed form-config registry entry '${formName}'; keeping the stored form.`);
    }
    if ((!existing || refreshConfiguredDefinitions) && raw && usable) {
      const formConfigRaw = raw as Record<string, unknown>;
      const formConfig = registeredFormConfiguration(formName, formConfigRaw);
      const configuration = snapshotFormConfiguration(formConfig);
      if (!existing) {
        form = refreshConfiguredDefinitions
          ? await createRefreshManagedDefinition(forms, criteria, { configuration }, () =>
              forms.findByName(formName, brandingId)
            )
          : await forms.createDefinition({ ...criteria, configuration });
      } else if (!isDeepStrictEqual(existing.configuration, configuration)) {
        const updated = await forms.reviseDefinition(existing.id, { configuration });
        if (!updated) throw new Error(`Form '${formName}' disappeared during bootstrap.`);
        form = updated;
      }
    }
    return form;
  }

  private getFormConfigRegistry(): Record<string, unknown> {
    return this.input.formRegistry();
  }

  public registeredFormDefault(name: string): JsonValue | undefined {
    const registry = this.getFormConfigRegistry();
    const form = Object.hasOwn(registry, name) ? registry[name] : undefined;
    if (form && typeof form === 'object' && !Array.isArray(form))
      return snapshotFormConfiguration(registeredFormConfiguration(name, form as Record<string, unknown>));
    return undefined;
  }

  /**
   * Snapshot every registered form without selecting a record, actor, workflow,
   * or operation. RecordSchemaService owns validation and compilation of these
   * detached candidates during its awaited startup phase.
   */
  public listConfiguredRecordContractForms(): readonly ConfiguredRecordContractFormCandidate[] {
    const reusableFormDefinitions = _.cloneDeep(this.input.config.reusableFormDefinitions ?? {});
    return Object.entries(this.getFormConfigRegistry())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, form]) =>
        Object.freeze({
          name,
          form: _.cloneDeep(form),
          reusableFormDefinitions: _.cloneDeep(reusableFormDefinitions),
        })
      );
  }

  public listForms = (brandingId?: string): Observable<FormAttributes[]> => {
    return this.getObservable<FormAttributes[]>(() => this.input.repository.forms.list(brandingId || undefined));
  };

  public getFormByName = (
    formName: string,
    editMode: boolean,
    brandingId?: string
  ): Observable<FormAttributes | null> => {
    const resolvedBrandingId = brandingId?.trim() || this.input.defaultBrand()?.id?.toString().trim() || '';
    return this.getObservable<FormAttributes | null>(() =>
      this.input.repository.forms.findByName(formName, resolvedBrandingId || undefined)
    ).pipe(
      flatMap(form => {
        if (form) {
          return of(form);
        }
        return of(null);
      })
    );
  };

  public async getForm(
    branding: BrandingModel,
    formParam: string,
    editMode: boolean,
    recordType: string,
    currentRec: RecordLike
  ): Promise<FormAttributes | null> {
    // allow client to set the form name to use
    const formName = _.isUndefined(formParam) || _.isEmpty(formParam) ? currentRec.metaMetadata?.form : formParam;

    if (!formName) {
      return null;
    }
    const defaultBrandingId = String(this.input.defaultBrand()?.id ?? '');
    const brandingId = String(branding?.id ?? defaultBrandingId);
    const form = await firstValueFrom(
      (this.input.dispatch ?? this).getFormByName(formName, editMode, brandingId || undefined)
    );
    if (!form?.configuration) {
      return form;
    }

    const resolvedRecordType = String(recordType || currentRec.metaMetadata?.type || '').trim();
    const currentFormType = String(form.configuration.type ?? '').trim();
    if (currentFormType || !resolvedRecordType) {
      return form;
    }

    return {
      ...form,
      configuration: {
        ...form.configuration,
        type: resolvedRecordType,
      },
    } as FormAttributes;
  }

  /**
   * Remove the server-owned operation policy and add only caller-filtered
   * discovery metadata. Nested form configuration is otherwise preserved for
   * compatibility with existing form clients.
   */
  public toPublicForm(
    form: FormAttributes,
    validationOperations?: readonly ValidationOperationDiscovery[]
  ): PublicFormAttributes {
    const configuration = form.configuration;
    const { validationOperations: _internalOperations, ...publicConfiguration } = configuration ?? {};
    const safeOperations = validationOperations
      ?.map(operation => sanitizeValidationOperationDiscovery(operation))
      .filter((operation): operation is ValidationOperationDiscovery => operation !== undefined);
    return {
      ...form,
      ...(configuration ? { configuration: publicConfiguration as FormConfigFrame } : {}),
      ...(safeOperations
        ? {
            validationOperations: safeOperations,
          }
        : {}),
    };
  }

  /**
   * Discover operations using the same form/type/stage policy resolver as a
   * save, after applying existing record-edit and workflow-transition access.
   * Missing services, actor data, or context fail safely to no operations.
   */
  public async discoverValidationOperations(
    options: ValidationOperationDiscoveryOptions
  ): Promise<ValidationOperationDiscovery[]> {
    if (!options.editable) return [];
    const user = (options.user ?? {}) as Record<string, unknown>;
    const username = String(user.username ?? '').trim();
    if (!username) return [];

    try {
      const recordsService = this.input.records;
      const validationService = this.input.validation;
      if (
        !recordsService ||
        typeof recordsService.hasEditAccess !== 'function' ||
        typeof recordsService.hasTransitionRoleAuthorization !== 'function' ||
        !validationService ||
        typeof validationService.discoverOperations !== 'function'
      ) {
        return [];
      }

      const actorRoles = Array.isArray(user.roles) ? user.roles : [];
      const normalizedActorRoles = [
        ...new Set(
          actorRoles
            .map(role =>
              typeof role === 'string' ? role.trim() : String((role as Record<string, unknown>)?.name ?? '').trim()
            )
            .filter(Boolean)
        ),
      ].sort(compareRecordValidationIdentifiers);
      const record = options.record ?? null;
      const canEdit = record
        ? recordsService.hasEditAccess(options.brand, user, actorRoles as Record<string, unknown>[], record)
        : true;
      if (!canEdit) return [];

      const recordTypeName = String(
        record?.metaMetadata?.type ?? options.recordType ?? options.form.configuration?.type ?? ''
      ).trim();
      const brandId = String(record?.metaMetadata?.brandId ?? options.brand?.id ?? '').trim();
      const routeFormName = record ? routeFormContractName(options.routeFormContract, record) : undefined;
      if (options.routeFormContract !== undefined && !routeFormName) return [];
      const formName = String(routeFormName ?? record?.metaMetadata?.form ?? options.form.name ?? '').trim();
      if (!recordTypeName || !brandId || !formName) return [];
      if (record && String(options.form.name ?? '').trim() !== formName) return [];
      if (!record) {
        const configuredFormType = String(options.form.configuration?.type ?? '').trim();
        if (configuredFormType && configuredFormType !== recordTypeName) return [];
      }
      const recordType = await firstValueFrom(this.input.recordTypes.get(options.brand, recordTypeName));
      if (!recordType) return [];
      const workflowSteps = await firstValueFrom(this.input.workflowSteps.getAllForRecordType(recordType));
      if (!record) {
        const requestedContextStep = options.targetStep
          ? (workflowSteps ?? []).find(step => String(step?.name ?? '').trim() === options.targetStep?.trim())
          : (workflowSteps ?? []).find(step => step?.starting === true);
        const contextConfig = requestedContextStep?.config;
        const contextFormName = String(
          contextConfig && typeof contextConfig === 'object' && !Array.isArray(contextConfig)
            ? ((contextConfig as Record<string, unknown>).form ?? '')
            : ''
        ).trim();
        if (!contextFormName || contextFormName !== formName) return [];
      }
      const authorizedTargetSteps = (workflowSteps ?? [])
        .filter(step => recordsService.hasTransitionRoleAuthorization(step, user, options.brand))
        .map(step => String(step?.name ?? '').trim())
        .filter(step => RECORD_VALIDATION_REFERENCE_PATTERN.test(step))
        .sort(compareRecordValidationIdentifiers);
      const targetStep = options.targetStep?.trim();
      if (targetStep && !authorizedTargetSteps.includes(targetStep)) return [];

      const candidate: RecordValidationCandidate = {
        ...(record?.redboxOid ? { redboxOid: String(record.redboxOid) } : {}),
        metadata: record?.metadata ?? {},
        metaMetadata: {
          ...(record?.metaMetadata ?? {}),
          brandId,
          type: recordTypeName,
          form: record?.metaMetadata?.form ?? formName,
        },
        ...(record?.workflow ? { workflow: record.workflow } : {}),
      };
      const operations = await validationService.discoverOperations({
        candidate,
        routeFormContract: options.routeFormContract,
        writeKind: targetStep ? (record ? 'transition' : 'create') : record ? 'update' : 'create',
        ...(targetStep ? { targetStep } : {}),
        actor: { authenticated: true, roles: normalizedActorRoles },
        canEdit: true,
        authorizedTargetSteps,
      });
      const transportTargets = new Set(targetStep ? [targetStep] : authorizedTargetSteps);
      const merged = new Map<string, ValidationOperationDiscovery>();
      for (const operation of operations) {
        const safeOperation = sanitizeValidationOperationDiscovery(operation, transportTargets);
        if (safeOperation) merged.set(safeOperation.name, safeOperation);
      }
      return [...merged.values()].sort((left, right) => compareRecordValidationIdentifiers(left.name, right.name));
    } catch (error: unknown) {
      const errorType = error instanceof Error ? error.name : typeof error;
      const recordType = String(options.record?.metaMetadata?.type ?? options.recordType ?? '').trim();
      const formName = String(options.record?.metaMetadata?.form ?? options.form.name ?? '').trim();
      this.logger.warn(
        `Validation operation discovery was safely omitted` +
          ` (recordType=${RECORD_VALIDATION_REFERENCE_PATTERN.test(recordType) ? recordType : 'unavailable'},` +
          ` form=${RECORD_VALIDATION_REFERENCE_PATTERN.test(formName) ? formName : 'unavailable'},` +
          ` errorType=${errorType}).`
      );
      return [];
    }
  }

  public getFormByStartingWorkflowStep(
    branding: BrandingModel,
    recordType: string,
    _editMode: boolean
  ): Observable<FormAttributes> {
    return this.getObservable<Record<string, unknown> | null>(() =>
      this.input.repository.recordTypes.findByKey(branding.id + '_' + recordType)
    ).pipe(
      flatMap(recordTypeRecord => {
        const recordTypeId = String((recordTypeRecord as Record<string, unknown>)?.id ?? '');
        return this.getObservable<WorkflowStepLike | null>(() =>
          this.input.repository.workflows.findStarting(recordTypeId)
        );
      }),
      flatMap(workflowStep => {
        if (workflowStep?.starting == true) {
          return this.getObservable<FormAttributes | null>(() =>
            this.input.repository.forms.findByName(workflowStep.config.form, branding.id)
          );
        }
        return of(null);
      }),
      flatMap(form => {
        if (form) {
          return of(form);
        }
        return of(null);
      }),
      take(1),
      tap(form => {
        if (!form) {
          this.logger.warn(
            `No starting form found for branding '${String(branding?.id ?? '')}', recordType '${recordType}'`
          );
        }
      }),
      map(form => form as unknown as FormAttributes),
      catchError((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Error loading starting workflow form for branding '${String(
            branding?.id ?? ''
          )}', recordType '${recordType}': ${message}`
        );
        return of(null as unknown as FormAttributes);
      })
    );
  }

  public inferSchemaFromMetadata(record: RecordLike): Record<string, unknown> {
    const schema = createSchema(record.metadata ?? {});
    return schema;
  }

  public async generateFormFromSchema(
    branding: BrandingModel,
    recordType: string,
    record: RecordLike
  ): Promise<FormConfigFrame | Record<string, unknown>> {
    if (recordType == '') {
      recordType = String(_.get(record, 'metaMetadata.type', ''));
      if (recordType == '') {
        return {};
      }
    }

    const schema = (this.input.dispatch ?? this).inferSchemaFromMetadata(record) as {
      properties?: Record<string, unknown>;
    };

    const fieldKeys = _.keys(schema.properties ?? {});

    const buttonsList = [
      {
        class: 'AnchorOrButton',
        roles: ['Admin', 'Librarians'],
        viewOnly: true,
        definition: {
          label: '@view-record-audit-link',
          value: '/@branding/@portal/record/viewAudit/@oid',
          cssClasses: 'btn btn-large btn-info margin-15',
          controlType: 'anchor',
        },
        variableSubstitutionFields: ['value'],
      },
      {
        class: 'SaveButton',
        viewOnly: true,
        roles: ['Admin', 'Librarians'],
        definition: {
          name: 'confirmDelete',
          label: 'Delete this record',
          closeOnSave: true,
          redirectLocation: '/@branding/@portal/dashboard/' + recordType,
          cssClasses: 'btn-danger',
          confirmationMessage: '@dataPublication-confirmDelete',
          confirmationTitle: '@dataPublication-confirmDeleteTitle',
          cancelButtonMessage: '@dataPublication-cancelButtonMessage',
          confirmButtonMessage: '@dataPublication-confirmButtonMessage',
          isDelete: true,
          isSubmissionButton: true,
        },
        variableSubstitutionFields: ['redirectLocation'],
      },
    ];

    const textFieldTemplate = {
      class: 'TextField',
      viewOnly: true,
      definition: {
        name: '',
        label: '',
        help: '',
        type: 'text',
        subscribe: {
          form: {
            onFormLoaded: [
              {
                action: 'utilityService.runTemplate',
                template: '',
                includeFieldInFnCall: true,
              },
            ],
          },
        },
      },
    };

    const groupComponentTemplate = {
      class: 'Container',
      compClass: 'GenericGroupComponent',
      definition: {
        name: '',
        cssClasses: 'form-inline',
        fields: [],
      },
    };

    const groupTextFieldTemplate = {
      class: 'TextField',
      definition: {
        name: '',
        label: '',
        type: 'text',
        groupName: '',
        groupClasses: 'width-30',
        cssClasses: 'width-80 form-control',
      },
    };

    const repeatableGroupComponentTemplate = {
      class: 'RepeatableContainer',
      compClass: 'RepeatableGroupComponent',
      definition: {
        name: '',
        label: '',
        help: '',
        forceClone: ['fields'],
        fields: [],
      },
    };

    const objectFieldHeadingTemplate = {
      class: 'Container',
      compClass: 'TextBlockComponent',
      definition: {
        value: '',
        type: 'h3',
      },
    };

    const mainTitleFieldName = 'title';

    const fieldList = [];

    for (const fieldKey of fieldKeys) {
      const schemaProperty =
        (schema.properties?.[fieldKey] as {
          type?: string;
          items?: { type?: string; properties?: Record<string, { type?: string }> };
          properties?: Record<string, { type?: string }>;
        }) ?? {};

      const schemaType = schemaProperty.type;
      if (schemaType === 'string') {
        const textField = _.cloneDeep(textFieldTemplate);
        _.set(textField.definition, 'name', fieldKey);
        _.set(textField.definition, 'label', fieldKey);
        _.set(
          textField.definition,
          'subscribe.form.onFormLoaded[0].template',
          '<%= _.trim(field.fieldMap["' +
            fieldKey +
            '"].field.value) == "" ? field.translationService.t("@lookup-record-field-empty") : field.fieldMap["' +
            fieldKey +
            '"].field.value %>'
        );
        fieldList.push(textField);
      }
      if (schemaType === 'array') {
        const itemType = schemaProperty.items?.type;
        if (itemType === 'string') {
          const textField = _.cloneDeep(textFieldTemplate);
          _.set(textField.definition, 'name', fieldKey);
          _.set(textField.definition, 'label', fieldKey);
          _.set(
            textField.definition,
            'subscribe.form.onFormLoaded[0].template',
            '<%= _.isEmpty(_.trim(field.fieldMap["' +
              fieldKey +
              '"].field.value)) ? [field.translationService.t("@lookup-record-field-empty")] : field.fieldMap["' +
              fieldKey +
              '"].field.value %>'
          );
          fieldList.push(textField);
        } else if (itemType === 'object') {
          const objectFieldKeys = _.keys(schemaProperty.items?.properties ?? {});
          const repeatableGroupField = _.cloneDeep(repeatableGroupComponentTemplate);
          const groupField = _.cloneDeep(groupComponentTemplate);
          const groupFieldList = [];

          for (const objectFieldKey of objectFieldKeys) {
            const innerProperty = schemaProperty.items?.properties?.[objectFieldKey];
            if (innerProperty?.type === 'string') {
              const textField = _.cloneDeep(groupTextFieldTemplate);
              _.set(textField.definition, 'name', objectFieldKey);
              _.set(textField.definition, 'label', objectFieldKey);
              _.set(textField.definition, 'groupName', 'item');
              groupFieldList.push(textField);
            }
          }

          _.set(groupField.definition, 'name', 'item');
          _.set(groupField.definition, 'fields', groupFieldList);
          _.set(repeatableGroupField.definition, 'name', fieldKey);
          _.set(repeatableGroupField.definition, 'label', fieldKey);
          _.set(repeatableGroupField.definition, 'fields', [groupField]);
          fieldList.push(repeatableGroupField);
        }
      } else if (schemaType === 'object') {
        const objectFieldKeys = _.keys(schemaProperty.properties ?? {});
        const groupField = _.cloneDeep(groupComponentTemplate);
        const groupFieldList = [];

        for (const objectFieldKey of objectFieldKeys) {
          const innerProperty = schemaProperty.properties?.[objectFieldKey];
          if (innerProperty?.type === 'string') {
            const textField = _.cloneDeep(groupTextFieldTemplate);
            _.set(textField.definition, 'name', objectFieldKey);
            _.set(textField.definition, 'label', objectFieldKey);
            _.set(textField.definition, 'groupName', fieldKey);
            groupFieldList.push(textField);
          }
        }

        const objectFieldHeading = _.cloneDeep(objectFieldHeadingTemplate);
        _.set(objectFieldHeading.definition, 'value', fieldKey);
        fieldList.push(objectFieldHeading);

        _.set(groupField.definition, 'name', fieldKey);
        _.set(groupField.definition, 'fields', groupFieldList);
        fieldList.push(groupField);
      }
    }

    const formObject = {
      name: 'generated-view-only',
      type: recordType,
      editCssClasses: 'row col-md-12',
      viewCssClasses: 'row col-md-offset-1 col-md-10',
      messages: {},
      attachmentFields: [],
      componentDefinitions: [],
      fields: [
        {
          class: 'Container',
          compClass: 'TextBlockComponent',
          viewOnly: true,
          definition: {
            name: mainTitleFieldName,
            type: 'h1',
          },
        },
        {
          class: 'Container',
          compClass: 'GenericGroupComponent',
          definition: {
            cssClasses: 'form-inline',
            fields: buttonsList,
          },
        },
        {
          class: 'TabOrAccordionContainer',
          compClass: 'TabOrAccordionContainerComponent',
          definition: {
            id: 'mainTab',
            accContainerClass: 'view-accordion',
            expandAccordionsOnOpen: true,
            fields: [
              {
                class: 'Container',
                editOnly: true,
                definition: {
                  id: 'main',
                  label: '@lookup-record-details-' + recordType,
                  active: true,
                  fields: fieldList,
                },
              },
            ],
          },
        },
      ],
    };

    const form: FormConfigFrame = formObject as FormConfigFrame;

    return form;
  }

  public filterFieldsHasEditAccess(fields: FormFieldLike[], hasEditAccess: boolean): void {
    _.remove(fields, (field: FormFieldLike) => {
      return field.needsEditAccess && hasEditAccess != true;
    });
    _.forEach(fields, (field: FormFieldLike) => {
      const nestedFields = field.definition?.fields;
      if (!_.isEmpty(nestedFields)) {
        this.filterFieldsHasEditAccess(nestedFields as FormFieldLike[], hasEditAccess);
      }
    });
  }

  public flattenFields(fields: FormFieldLike[], fieldArr: FormFieldLike[]): void {
    _.map(fields, (f: FormFieldLike) => {
      fieldArr.push(f);
      if (f.fields) {
        this.flattenFields(f.fields, fieldArr);
      }
    });
  }

  private buildFormConfigTranslator(branding = 'default'): ((key: string) => string) | undefined {
    if (!this.input.translate) return undefined;
    return key => {
      try {
        return String(this.input.translate?.(key, branding || 'default') ?? key);
      } catch {
        this.logger.warn('Failed to translate form config value.');
        return key;
      }
    };
  }

  /** Extract client templates through the same owned form and vocabulary pipeline. */
  public async extractRawTemplates(
    item: FormConfigFrame,
    formMode: FormModesConfig,
    userRoles?: string[],
    recordMetadata?: Record<string, unknown> | null,
    reusableFormDefs?: ReusableFormDefinitions,
    recordAccessContext?: FormRecordAccessContext
  ): Promise<TemplateCompileInput[]> {
    const existingRecordPresentation = !!recordAccessContext?.record?.redboxOid && recordMetadata != null;
    const branding = recordAccessContext?.brand.name;
    // Compile the same authorized, hydrated view returned by getForm.
    // Selection-dependent templates (for example empty vs selected options)
    // must use current source values, not an unresolved placeholder.
    if (formMode === 'view' && recordAccessContext && compileRelatedDisplayContract(item, reusableFormDefs)) {
      const form = await (this.input.dispatch ?? this).buildClientFormConfig(
        item,
        formMode,
        userRoles,
        recordMetadata,
        reusableFormDefs,
        branding,
        undefined,
        recordAccessContext,
        false,
        false,
        { existingRecordPresentation }
      );
      // The client carrier strips behaviour templates; compile their raw definitions.
      form.behaviours = _.cloneDeep(item.behaviours);
      return await new TemplateFormConfigVisitor(this.logger).start({ form });
    }
    const constructor = new ConstructFormConfigVisitor(this.logger, this.input.config.record ?? {});
    const constructedForm = await constructor.start({ data: item, reusableFormDefs, formMode, record: recordMetadata });
    const vocabVisitor = new VocabInlineFormConfigVisitor(this.logger, this.input.vocabulary);
    await vocabVisitor.resolveVocabs(constructedForm, branding, {
      includeHistoricalValues: recordMetadata !== null && recordMetadata !== undefined,
      checkboxLookupFallback: existingRecordPresentation ? checkboxPresentationLookupFallback(this.logger) : undefined,
    });
    const contextVariablesVisitor = new ContextVariablesFormConfigVisitor(this.logger);
    await contextVariablesVisitor.applyContextVariables(constructedForm);
    const rawBehaviours = _.cloneDeep(constructedForm.behaviours);

    const clientVisitor = new ClientFormConfigVisitor(this.logger);
    const clientForm = await clientVisitor.start({
      form: constructedForm,
      formMode,
      userRoles,
      reusableFormDefs,
    });

    const form = clientForm;
    form.behaviours = rawBehaviours;

    const visitor = new TemplateFormConfigVisitor(this.logger);
    return await visitor.start({ form });
  }

  /**
   * Convert a server-side form config to a client-side form config.
   *
   * @param item The source item.
   * @param formMode The form mode.
   * @param userRoles The current user's roles.
   * @param recordMetadata The record metadata.
   * @param reusableFormDefs The reusable form definitions.
   * @param branding The branding override.
   * @param contextVariablesMap A mapping of context variable name to value.
   * @param options Set existingRecordPresentation only for authorized record pages, including PDF rendering.
   */
  public async buildClientFormConfig(
    item: FormConfigFrame,
    formMode?: FormModesConfig,
    userRoles?: string[],
    recordMetadata?: Record<string, unknown> | null,
    reusableFormDefs?: ReusableFormDefinitions,
    branding?: string,
    contextVariablesMap?: Record<string, unknown>,
    recordAccessContext?: FormRecordAccessContext,
    preserveDefaultValues = false,
    // Projection reads must not resolve another level of related source data.
    suppressRelatedResolution = false,
    options: {
      hydrateVocabulary?: boolean;
      existingRecordPresentation?: boolean;
      captureTemplates?: (entries: RuleTemplateCompileInput[]) => void;
      captureAuthoredTemplates?: (form: FormConfigOutline, entries: RuleTemplateCompileInput[]) => void;
      captureRuleBindings?: Parameters<ClientFormConfigVisitor['start']>[0]['captureRuleBindings'];
      preview?: boolean;
      locateConstruction?: boolean;
      capturePreviewLimitations?: (limitations: PreviewLimitations) => void;
    } = {}
  ): Promise<FormConfigOutline> {
    // Compile canonical persistence declarations before construction transforms/pruning.
    const declarations = compileRelatedDisplayContract(item, reusableFormDefs);
    let relatedRecordType: import('../model/storage/RecordTypeModel').RecordTypeModel | undefined;
    let relatedRecords: import('@researchdatabox/sails-ng-common').RelatedFormDescriptors | undefined;
    if (declarations) {
      if (!recordAccessContext || !item.type) {
        throw new Error('Related form descriptors require trusted brand and record type context');
      }
      const recordType = await firstValueFrom(this.input.recordTypes.get(recordAccessContext.brand, item.type));
      relatedRecordType = recordType;
      const contract = bindRelatedDisplayContract(declarations, item.type, recordType?.relatedTo ?? []);
      relatedRecords = relatedFormDescriptors(contract!);
    }
    const constructor = new ConstructFormConfigVisitor(this.logger, this.input.config.record ?? {});
    const { captureTemplates, preview } = options;
    const constructed = await constructor.start({
      data:
        formMode === 'view' && relatedRecords ? prepareRelatedViewForm(item, relatedRecords, reusableFormDefs) : item,
      reusableFormDefs,
      formMode,
      record: recordMetadata,
      preserveDefaultValues,
      translate: this.buildFormConfigTranslator(branding),
      preview: preview || options.locateConstruction,
      relatedViewPrepared: formMode === 'view' && !!relatedRecords,
    });
    if (relatedRecords) constructed.relatedRecords = relatedRecords;
    // Schema assistance needs effective names and nesting, without reading
    // vocabulary pages. Normal record/client and contract builds still hydrate.
    if (options.hydrateVocabulary !== false) {
      const existingRecordPresentation =
        options.existingRecordPresentation &&
        recordAccessContext?.record?.redboxOid &&
        recordMetadata != null &&
        (formMode === 'edit' || formMode === 'view');
      const vocabVisitor = new VocabInlineFormConfigVisitor(this.logger, this.input.vocabulary);
      await vocabVisitor.resolveVocabs(constructed, branding, {
        resolveReferences: preview ? 'flat' : undefined,
        includeHistoricalValues: recordMetadata !== null && recordMetadata !== undefined,
        resolveDeferredCheckboxDetails: formMode === 'view' || suppressRelatedResolution,
        checkboxLookupFallback: existingRecordPresentation
          ? checkboxPresentationLookupFallback(this.logger)
          : undefined,
        lookupCaller: recordAccessContext
          ? {
              ...recordAccessContext,
              roles: recordAccessContext.user.roles,
              portal: recordAccessContext.portal ?? this.input.config.auth?.defaultPortal ?? '',
            }
          : undefined,
      });
    }
    const contextVariablesVisitor = new ContextVariablesFormConfigVisitor(this.logger);
    await contextVariablesVisitor.applyContextVariables(constructed, contextVariablesMap, recordMetadata == null);
    const limitations: PreviewLimitations = { components: [], operations: 0, behaviours: 0 };
    if (preview) constructed.behaviours = previewBehaviours(constructed.behaviours, limitations);
    if (options.captureAuthoredTemplates) {
      // Preview placeholders replace some components before the final template
      // visit. Inspect their authored templates before that substitution.
      const entries = await new TemplateFormConfigVisitor(this.logger).start({
        form: constructed,
        captureRuleLocations: true,
      });
      options.captureAuthoredTemplates(constructed, entries);
    }
    // create the client form config
    const rawBehaviours = captureTemplates ? _.cloneDeep(constructed.behaviours) : undefined;
    const visitor = new ClientFormConfigVisitor(this.logger);
    const result = await visitor.start({
      form: constructed,
      formMode,
      userRoles,
      reusableFormDefs,
      deferRelatedViewTransforms: formMode === 'view' && !!relatedRecords,
      captureRuleBindings: options.captureRuleBindings,
      beforeViewTransforms: preview
        ? form => {
            if (form.componentDefinitions?.length) restrictRecordFormPreview(form, limitations);
          }
        : undefined,
    });
    if ((preview || options.locateConstruction) && !result?.componentDefinitions?.length) {
      const mode = formMode === 'edit' ? 'Edit' : 'View';
      const roles = userRoles?.length ? userRoles.join(', ') : 'a user with no selected role';
      const explanation = `No fields are available in the ${mode} form for ${roles}. Check field access.`;
      throw new FormConstructionError('/componentDefinitions', new Error(explanation), explanation);
    }
    if (!result) {
      throw new Error(
        `The form config is invalid because all form fields were removed, ` +
          `the form config must have at least one field the current user can view: ${JSON.stringify({
            item,
            formMode,
            userRoles,
            recordData: recordMetadata,
            reusableFormDefs,
          })}`
      );
    }

    pruneRelatedFormSources(result);
    if (formMode === 'view' && relatedRecords) pruneRelatedViewValues(result);

    if (!preview && recordAccessContext && !suppressRelatedResolution && (recordMetadata || relatedRecords)) {
      const recordsService = this.input.records;
      const relatedVisitor = new RelatedObjectDataInlineFormConfigVisitor(this.logger, recordsService);
      let accessContext = recordAccessContext;
      if (relatedRecords?.sources.length && !recordAccessContext.record?.redboxOid) {
        // A new record has no stored workflow. Derive its starting stage from
        // trusted configuration, just as the starting-form lookup does.
        const startingStep = (await firstValueFrom(this.input.workflowSteps.getFirst(relatedRecordType!))) as {
          name?: string;
        } | null;
        const stage = String(startingStep?.name ?? '').trim();
        if (!stage) throw new Error('Related form resolution requires a starting workflow stage');
        accessContext = {
          ...recordAccessContext,
          record: {
            ...recordAccessContext.record,
            workflow: { stage },
          } as import('../model').RecordModel,
        };
      }
      await relatedVisitor.resolve(result, recordMetadata ?? {}, accessContext);
    }

    if (formMode === 'view' && relatedRecords) {
      await populateRelatedViewContent(result, recordMetadata ?? {}, {
        ...contextVariablesMap,
        user: { ...recordAccessContext?.user, roles: userRoles ?? [] },
      });
      // References cannot change in view mode. After authorized hydration,
      // use the same content presentation as every other view field.
      visitor.completeRelatedViewTransforms();
      pruneRelatedFormSources(result);
    }
    if (preview) options.capturePreviewLimitations?.(limitations);

    if (captureTemplates) {
      // Use the exact projected tree sent to the browser. Its positions are part
      // of the template keys, including when a role or mode prunes a field.
      const projectedBehaviours = result.behaviours;
      try {
        result.behaviours = rawBehaviours;
        captureTemplates(
          await new TemplateFormConfigVisitor(this.logger).start({
            form: result,
            captureRuleLocations: preview || options.locateConstruction,
          })
        );
      } finally {
        result.behaviours = projectedBehaviours;
      }
    }

    const componentDefinitions = result.componentDefinitions as unknown[] | undefined;
    if (componentDefinitions?.length) {
      const metadataComponent = this.findComponentDefinitionByName(
        componentDefinitions,
        this.generatedViewOnlyMetadataComponentName
      );
      if (metadataComponent?.component?.config) {
        metadataComponent.component.config.content = _.cloneDeep(recordMetadata ?? {});
      }
    }

    return result;
  }

  /**
   * Build the effective form used to compile a record contract.
   *
   * Create contracts deliberately use the form defaults rather than a synthetic
   * record candidate. This keeps candidate-dependent form branches available to
   * the contract compiler. Update contracts use the authoritative existing record.
   */
  public async buildContractFormConfig(
    context: RecordContractContext,
    recordAccessContext?: FormRecordAccessContext
  ): Promise<RecordContractFormBuildResult> {
    const { resolution } = context;
    const sourceForm: FormConfigFrame = _.cloneDeep({
      ...resolution.sourceForm,
      componentDefinitions: [...resolution.sourceForm.componentDefinitions],
    });
    const reusableFormDefinitions: ReusableFormDefinitions = {};
    for (const [name, definitions] of Object.entries(resolution.reusableFormDefinitions)) {
      reusableFormDefinitions[name] = _.cloneDeep([...definitions]);
    }
    const recordMetadata =
      context.publicContext.kind === 'update'
        ? _.cloneDeep((context.resolution.existingRecord?.metadata ?? {}) as Record<string, unknown>)
        : null;

    const effectiveForm = await (this.input.dispatch ?? this).buildClientFormConfig(
      sourceForm,
      resolution.formMode,
      [...resolution.actor.roles],
      recordMetadata,
      reusableFormDefinitions,
      context.publicContext.brand,
      _.cloneDeep(resolution.contextVariables),
      recordAccessContext
        ? {
            ...recordAccessContext,
            record:
              context.publicContext.kind === 'update'
                ? ((context.resolution.existingRecord ?? recordAccessContext.record) as import('../model').RecordModel)
                : recordAccessContext.record,
          }
        : undefined,
      true
    );
    effectiveForm.componentDefinitions = this.retainSubmittableContractComponents(
      effectiveForm.componentDefinitions ?? []
    );
    if (effectiveForm.componentDefinitions.length === 0) {
      return { ok: false, reason: 'empty-effective-form' };
    }

    return { ok: true, effectiveForm };
  }

  /** Prune known display-only core leaves and structural shells emptied by that pruning. */
  private retainSubmittableContractComponents(
    componentDefinitions: AvailableFormComponentDefinitionOutlines[]
  ): AvailableFormComponentDefinitionOutlines[] {
    const nestedKeys = ['componentDefinitions', 'tabs', 'panels', 'headerActions'] as const;
    return componentDefinitions.filter(componentDefinition => {
      // The client visitor empties role- or mode-restricted entries in place (e.g. a reviewer-only tab); they hold no fields.
      if (!componentDefinition?.component) return false;
      const componentType = componentDefinition.component.class;
      const classification = Object.prototype.hasOwnProperty.call(
        CORE_RECORD_CONTRACT_COMPONENT_INVENTORY,
        componentType
      )
        ? CORE_RECORD_CONTRACT_COMPONENT_INVENTORY[componentType as CoreRecordContractComponentType]
        : undefined;
      const config = componentDefinition.component.config as
        Partial<Record<(typeof nestedKeys)[number], AvailableFormComponentDefinitionOutlines[]>> | undefined;
      let nestedComponentCount = 0;
      let hasNestedComponents = false;

      for (const key of nestedKeys) {
        if (!config) break;
        const children = config[key];
        if (!Array.isArray(children)) continue;
        hasNestedComponents = true;
        const retained = this.retainSubmittableContractComponents(children);
        config[key] = retained;
        nestedComponentCount += retained.length;
      }

      if (classification === 'non-persisting') return false;
      if (classification === 'container') return hasNestedComponents && nestedComponentCount > 0;
      return true;
    });
  }

  private findComponentDefinitionByName(
    componentDefinitions: unknown[],
    targetName: string
  ): FormComponentNodeLike | undefined {
    for (const componentDefinition of componentDefinitions) {
      const typedDefinition = componentDefinition as FormComponentNodeLike;
      if (typedDefinition?.name === targetName) {
        return typedDefinition;
      }

      const nestedDefinitions = typedDefinition?.component?.config?.componentDefinitions;
      if (nestedDefinitions?.length) {
        const nestedMatch = this.findComponentDefinitionByName(nestedDefinitions, targetName);
        if (nestedMatch) {
          return nestedMatch;
        }
      }
    }

    return undefined;
  }
}
