import { compileRelatedDisplayContract } from '../related-records/display-descriptors';
import type { FormRecordAccessContext } from './FormsService';
// Copyright (c) 2025 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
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

import { Services as services } from '../CoreService';
import { PopulateExportedMethods } from '../decorator/PopulateExportedMethods.decorator';
import {
    guessType, FormValidatorSummaryErrors,
    FormConfigFrame, FormConfigOutline, TemplateCompileInput, FormModesConfig,
    ReusableFormDefinitions, arrayStartsWithArray, diffRecordValues,
    RecordValueChange, RecordValuePath
} from "@researchdatabox/sails-ng-common";
import {firstValueFrom} from "rxjs";
import { ValidatorFormConfigVisitor } from "../visitor/validator.visitor";
import { DataValueFormConfigVisitor } from "../visitor/data-value.visitor";
import { JsonTypeDefSchemaFormConfigVisitor } from "../visitor/json-type-def.visitor";
import { filterSelectorGates } from "../visitor/validator-eligibility";
import { TemplateFormConfigVisitor } from "../visitor/template.visitor";
import { ConstructFormConfigVisitor } from "../visitor/construct.visitor";
import { projectViewMetadata } from '../ViewFormMetadata';
import { ClientFormConfigVisitor } from '../visitor/client.visitor';
import { checkboxPresentationLookupFallback, VocabInlineFormConfigVisitor } from '../visitor/vocab-inline.visitor';
import { ContextVariablesFormConfigVisitor } from '../visitor/context-variables.visitor';
import { mergeFormSaveMetadata, type FormRowSave } from '../utilities/FormSaveMetadata';

const isPermittedChangesSchemaObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const requirePermittedChangesSchemaObject = (value: unknown): Record<string, unknown> => {
    if (!isPermittedChangesSchemaObject(value)) {
        throw new Error(`Invalid permittedChanges object, schema definitions must be objects: ${JSON.stringify(value)}`);
    }
    return value;
};




export namespace Services {

    export type BasicRedboxRecord = {
        redboxOid: string,
        metaMetadata?: Record<string, unknown>,
        metadata: Record<string, unknown>,
    } & Record<string, unknown>;

    /**
     * The path from the root of the item to the key in the original, which has a change.
     * Object property keys are strings, array indicies are integers.
     */
    export type FormRecordConsistencyChangePath = RecordValuePath;

    /**
     * The properties of one change.
     */
    export type FormRecordConsistencyChange = RecordValueChange;

    /**
     * A service for verifying that form config and one or two associated Records are consistent.
     *
     * This service does 4 main things:
     * - compares a record to a form config json schema and returns changes
     * - merges a stored record to a record sent from a client, and creates a consistent record based on the current user's access
     * - compares two full records and returns changes
     * - generate a form config showing only the changes, from a record and the changes to the record
     *
     * These functions are in the same service because they are conceptually similar
     * and the functionality to implement them overlaps.
     */
    @PopulateExportedMethods
    export class FormRecordConsistency extends services.Core.Service {
        /**
         * Update a stored record by merging the stored record and the new record,
         * using knowledge of the current user's access to the record properties.
         *
         * The existing original record will be retrieved from storage.
         * The existing original record won't be changed.
         *
         * @param changed The new record.
         * @param formMode The form mode.
         * @param reusableFormDefs The reusable form definitions.
         * @return The merged record.
         */
        public async mergeRecord(
            changed: BasicRedboxRecord, formMode: FormModesConfig, reusableFormDefs?: ReusableFormDefinitions
        ): Promise<BasicRedboxRecord> {
            // get the original record
            const original = await RecordsService.getMeta(changed.redboxOid);

            // get the original record's form config
            const formName = changed?.metaMetadata?.['form'];
            const defaultBrandId = String(BrandingService.getDefault()?.id ?? '');
            const brandId = String(changed?.metaMetadata?.['brandId'] ?? defaultBrandId);
            const isEditMode = formMode === "edit";
            const formRecord = await firstValueFrom(FormsService.getFormByName(String(formName ?? ""), isEditMode, brandId));
            const formConfig = formRecord?.configuration;
            if (!formConfig) {
                throw new Error(`Form configuration not found for form: ${formName}`);
            }

            // build the client form config
            const userRoles: string[] | undefined = undefined;
            const recordMetadata = original?.metadata;
            const clientFormConfig = await FormsService.buildClientFormConfig(formConfig, formMode, userRoles, recordMetadata, reusableFormDefs);

            // merge the original and changed records using the client form config to know which changes to include
            return await this.mergeRecordClientFormConfig(original as unknown as BasicRedboxRecord, changed, clientFormConfig, formMode, reusableFormDefs);
        }

        /**
         * Merge the existing original and changed records using the clientFormConfig.
         * No changes are made to the records. The return value is a new instance.
         *
         * Note that arrays are merged by either of these approaches:
         *   - the user has full access to the array, the new array will be the full array, so replace any existing array
         *   - the user has no access to the array, so leave the existing array
         *
         * The implication of the array merging approach is that arrays cannot contain components that have constraints,
         * as it is not possible to determine which array element an existing component's value should be part of, as the array elements may have been moved.
         *
         * @param original The existing original record.
         * @param changed The new record.
         * @param clientFormConfig The client form config, the fields the current user can't access are already filtered out.
         * @param formMode The form mode.
         * @param reusableFormDefs The reusable form definitions.
         * @return The merged record.
         */
        public async mergeRecordClientFormConfig(
            original: BasicRedboxRecord,
            changed: BasicRedboxRecord,
            clientFormConfig: FormConfigFrame,
            formMode: FormModesConfig,
            reusableFormDefs?: ReusableFormDefinitions,
            options?: { partialFormSave?: boolean; rows?: FormRowSave }
        ): Promise<BasicRedboxRecord> {
            const permittedChanges = options?.partialFormSave
                ? await this.buildEditSaveSchema(clientFormConfig, reusableFormDefs)
                : await this.buildSchemaForClientFormConfig(clientFormConfig, formMode, reusableFormDefs);
            const originalMetadata = original?.metadata ?? {};
            const changedMetadata = changed?.metadata ?? {};
            return {
                ...original,
                redboxOid: original?.redboxOid ?? "",
                metadata: options?.partialFormSave
                    ? mergeFormSaveMetadata(originalMetadata, changedMetadata, permittedChanges, options.rows)
                    : this.mergeRecordMetadataPermitted(originalMetadata, changedMetadata, permittedChanges, this.compareRecords(original, changed)),
            }
        }

        /** Saved values for the fields in a view form that has already passed the role and mode checks. */
        public metadataForViewForm(metadata: Record<string, unknown>, viewForm: FormConfigFrame): Record<string, unknown> {
            return projectViewMetadata(metadata, viewForm);
        }

        /**
         * Project authoritative metadata to the fields in an already filtered client form.
         * This intentionally uses an empty original so server-only metadata is not retained.
         */
        public async projectMetadataClientFormConfig(
            metadata: Record<string, unknown>,
            clientFormConfig: FormConfigFrame,
            formMode: FormModesConfig,
            reusableFormDefs?: ReusableFormDefinitions
        ): Promise<Record<string, unknown>> {
            const projected = await this.mergeRecordClientFormConfig(
                {
                    redboxOid: '',
                    metadata: {},
                },
                {
                    redboxOid: '',
                    metadata,
                },
                clientFormConfig,
                formMode,
                reusableFormDefs
            );
            return projected.metadata;
        }

        /**
         * Merge the original and changed records, using the client form config to know which changes to include.
         * @param original The existing original record.
         * @param changed The new record.
         * @param permittedChanges The schema describing which properties are available to be modified.
         * @param changes The differences between the original and the changed items.
         * @param currentPath The path to the current point in the structure.
         */
        public mergeRecordMetadataPermitted(
            original: object,
            changed: object,
            permittedChanges: Record<string, unknown> | unknown,
            changes: FormRecordConsistencyChange[],
            currentPath?: FormRecordConsistencyChangePath
        ): Record<string, unknown> {
            // ensure there is a current path
            currentPath = currentPath ?? [];

            // filter the changes to only those relevant to the current path
            const relevantChanges = changes?.filter(i => {
                return !currentPath || arrayStartsWithArray(currentPath, i?.path);
            });

            // check all keys in either the original or changes objects
            const {keys: originalKeys} = this.toKeysEntries(original);
            const {keys: changedKeys} = this.toKeysEntries(changed);
            const allKeys = new Set<string | number>(originalKeys);
            changedKeys.forEach(i => allKeys.add(i));

            // permittedChanged is in JSON Type Def format
            // permitted changes is always for an object (i.e. has property 'properties')
            const originalRecord = original as Record<string | number, unknown>;
            const changedRecord = changed as Record<string | number, unknown>;
            const permittedChangesObj = permittedChanges as Record<string | number, unknown>;
            if (permittedChangesObj?.type === 'object') {
                return changedRecord;
            }
            // if (!('properties' in permittedChangesObj)) {
            //     throw new Error(`Permitted changes must have an object, a 'properties' property, at the top level ${JSON.stringify(permittedChanges)}`)
            // }
            const permittedChangesProps = (('properties' in permittedChangesObj || 'optionalProperties' in permittedChangesObj)
              ? {
                  ...((permittedChangesObj['properties'] ?? {}) as Record<string | number, unknown>),
                  ...((permittedChangesObj['optionalProperties'] ?? {}) as Record<string | number, unknown>),
                }
              : permittedChangesObj) as Record<string | number, unknown>;


            // create a new record instance
            const result: Record<string | number, unknown> = {
                // for debugging:
                // _meta: {keys:Array.from(allKeys),currentPath:currentPath},
            };

            // for each key, evaluate the value
            for (const key of allKeys) {
                // pre-calculate aspects of the original item
                const isKeyInOriginal = key in originalRecord;
                const originalValue = isKeyInOriginal ? originalRecord[key] : undefined;

                // pre-calculate aspects of the changed item
                const isKeyInChanged = key in changedRecord;
                const changedValue = isKeyInChanged ? changedRecord[key] : undefined;
                const changedValueType = guessType(changedValue);

                // pre-calculate aspects of the permitted changes
                const isKeyInPermittedChange = key in permittedChangesProps;
                const permittedChangesValue = permittedChangesProps?.[key];
                const permittedChangesValueObj = isKeyInPermittedChange
                  ? requirePermittedChangesSchemaObject(permittedChangesValue)
                  : undefined;
                const isPermittedChangeObject = isKeyInPermittedChange && !!permittedChangesValueObj
                  && ('properties' in permittedChangesValueObj || 'optionalProperties' in permittedChangesValueObj);
                const isPermittedChangeArray = isKeyInPermittedChange && !!permittedChangesValueObj && 'elements' in permittedChangesValueObj;
                const isPermittedChangeType = isKeyInPermittedChange && !!permittedChangesValueObj && 'type' in permittedChangesValueObj;
                const isPermittedChangeEmpty = !!permittedChangesValueObj
                  && Object.keys(permittedChangesValueObj).every(key => key === 'metadata');
                const originalValueForMerge = isKeyInOriginal
                  ? originalValue
                  : isPermittedChangeArray
                    ? []
                    : isPermittedChangeObject
                      ? {}
                      : undefined;
                const originalValueForMergeType = guessType(originalValueForMerge);

                // ensure the permitted changes item is valid
                const isPermittedChangeMatches = {
                    isPermittedChangeObject: isPermittedChangeObject,
                    isPermittedChangeArray: isPermittedChangeArray,
                    isPermittedChangeType: isPermittedChangeType,
                    isPermittedChangeEmpty: isPermittedChangeEmpty,
                };
                if (isKeyInPermittedChange && Object.values(isPermittedChangeMatches).filter((i: boolean) => i === true).length !== 1) {
                    throw new Error(`Invalid permittedChanges object, all definitions must have a property that is one of 'properties', 'elements', 'type', (none): ${JSON.stringify(isPermittedChangeMatches)} - ${JSON.stringify(permittedChangesValue)}`);
                }

                // evaluate the combinations of original and changed values
                if (
                    isPermittedChangeArray
                    && isKeyInChanged
                    && originalValueForMergeType === "array"
                    && changedValueType === "array"
                ) {
                    // The change is permitted and an array, original and changed have the key and both are arrays.
                    // For an array, the merge logic is to replace the original array with the changed array.
                    // The whole array is replaced because there is no current way to distinguish what from the original should be kept.
                    // TODO: Consider how to replace each element in the array instead of the whole array.
                    //       Replacing the whole array prevents use of constraints in components in the array elements.
                    const newPermittedChanges = requirePermittedChangesSchemaObject(permittedChangesValueObj?.['elements']);
                    result[key] = (changedValue as unknown[]).map((changedElement: unknown, index: number) => {
                        if (newPermittedChanges.type === 'object' || Object.keys(newPermittedChanges).length === 0) {
                            return changedElement;
                        }
                        // Evaluate the element in the array.
                        const guessedType = guessType(changedElement);
                        if (guessedType === "object") {
                            // For an object, evaluate it as a component value.
                            // NOTE: The 'original' element does not include elementTemplate default values,
                            //       because that default is for new entries, not existing entries.
                            const originalElement = {};
                            const newPath = [...currentPath, key, index];
                            const keyChanges = relevantChanges?.filter(i => arrayStartsWithArray(newPath, i?.path));
                            sails.log.verbose(`mergeRecordMetadataPermitted - array`, {
                                originalElement: originalElement,
                                changedElement: changedElement,
                                newPermittedChanges: newPermittedChanges,
                                keyChanges: keyChanges,
                                newPath: newPath,
                            });
                            return this.mergeRecordMetadataPermitted(originalElement, changedElement as object, newPermittedChanges, keyChanges, newPath as FormRecordConsistencyChangePath);
                        } else {
                            // For anything that's not an object, there's nothing else to do, return it.
                            return changedElement;
                        }
                    });

                } else if (
                    isPermittedChangeObject
                    && isKeyInChanged
                    && originalValueForMergeType === "object"
                    && changedValueType === "object"
                ) {
                    // The change is permitted and an object, original and changed have the key and both are objects.
                    // Evaluate the properties of the object.
                    const newPermittedChanges = permittedChangesValue as Record<string, unknown>;
                    const newPath = [...currentPath, key];
                    const keyChanges = relevantChanges?.filter(i => arrayStartsWithArray(newPath, i?.path));
                    result[key] = this.mergeRecordMetadataPermitted(originalValueForMerge as object, changedValue as object, newPermittedChanges, keyChanges, newPath as FormRecordConsistencyChangePath);

                } else if (isKeyInPermittedChange && isKeyInChanged) {
                    // The change is permitted and the key is in the changed.
                    // Replace the original value with the changed value.
                    result[key] = changedValue;

                } else if (isKeyInOriginal && originalValue !== undefined) {
                    // The key is in the original, so keep the key & value.
                    // Keep the original value.
                    result[key] = originalValue;
                }
            }

            /*
            sails.log.verbose(`mergeRecordPermitted currentPath ${currentPath}: ${JSON.stringify({
                original: original,
                changed: changed,
                permittedChanges: permittedChanges,
                changes: changes,
                result: result,
            })}`);
             */

            return result;
        }

        /**
         * Convert the form config into the matching data model with defaults.
         * @param item The top-level form config.
         * @param formMode The form mode.
         * @param reusableFormDefs The reusable form definitions.
         */
        public async buildDataModelDefaultForFormConfig(
            item: FormConfigFrame, formMode: FormModesConfig, reusableFormDefs?: ReusableFormDefinitions
        ): Promise<Record<string, unknown>> {
            const constructor = new ConstructFormConfigVisitor(this.logger);
            const constructed = await constructor.start({data: item, formMode, reusableFormDefs});

            const visitor = new DataValueFormConfigVisitor(this.logger);
            return await visitor.start({form: constructed});
        }

        /**
         * Build the metadata contract of an already filtered client form without repeating view transforms.
         * Serialized outlines retain the existing model-value normalization.
         * @param item The effective client form config.
         * @param formMode The form mode.
         * @param reusableFormDefs The reusable form definitions.
         */
        public async buildSchemaForClientFormConfig(
            item: FormConfigFrame, formMode: FormModesConfig, reusableFormDefs?: ReusableFormDefinitions
        ): Promise<Record<string, unknown>> {
            // The client visitor has already pruned and transformed constructed forms.
            // Reconstructing them would apply mode transforms a second time after constraints were removed.
            if (typeof (item as Partial<FormConfigOutline>).accept === 'function') {
                return new JsonTypeDefSchemaFormConfigVisitor(this.logger).start({ form: item as FormConfigOutline });
            }
            return this.buildSchemaForFormConfig(this.stripModelValuesFromFormConfig(item), formMode, reusableFormDefs);
        }

        /** Convert an authored form outline into a schema describing its data model. */
        public async buildSchemaForFormConfig(
            item: FormConfigFrame, formMode: FormModesConfig, reusableFormDefs?: ReusableFormDefinitions, forFormSave = false
        ): Promise<Record<string, unknown>> {
            const constructor = new ConstructFormConfigVisitor(this.logger);
            const constructed = await constructor.start({data: item, formMode, reusableFormDefs});

            const visitor = new JsonTypeDefSchemaFormConfigVisitor(this.logger);
            return await visitor.start({form: constructed, forFormSave});
        }

        public buildEditSaveSchema(item: FormConfigFrame, reusableFormDefs?: ReusableFormDefinitions): Promise<Record<string, unknown>> {
            return this.buildSchemaForFormConfig(this.stripModelValuesFromFormConfig(item), 'edit', reusableFormDefs, true);
        }

        /**
         * Compare two data items.
         * @param original The first item, used as the 'original' for the comparison.
         * @param changed The second item, used as the 'changes' for the comparison.
         * @param path The current path of the original.
         */
        public compareRecords(
            original: unknown,
            changed: unknown,
            path?: FormRecordConsistencyChangePath
        ): FormRecordConsistencyChange[] {
            return diffRecordValues(original, changed, path);
        }

        // TODO: implement this
        // /**
        //  * Use the changes to an original record to create a form config to display the changes.
        //  *
        //  * Form config is only for 'view' mode.
        //  *
        //  * @param original The original record data.
        //  * @param changes The changes to the original record data.
        //  */
        // public async buildFormConfigForChanges(
        //     original: { redboxOid: string, [key: string]: unknown },
        //     changes: FormRecordConsistencyChange[],
        // ): Promise<FormConfigFrame> {
        //     // TODO: Use the record and form config and/or changes between the record and form config
        //     //  to build a new form config that displays only the changes.
        //     //return {};
        //     throw new Error("Not implemented");
        // }

        // TODO: implement this
        // /**
        //  * Validate a record's structure matches the form config associated with the recordtype.
        //  *
        //  * @param record The record data, including the record type.
        //  * @param context The context for the user providing the record.
        //  */
        // public async validateRecordSchema(record: BasicRedboxRecord): Promise<FormRecordConsistencyChange[]> {
        //     /*
        //     // get the record's form name
        //     const formName = record?.metaMetadata?.['form'];
        //     // the validation will be done on all values present in the data model, so use the form config with all fields included
        //     const isEditMode = true;
        //     // get the record's form config
        //     const formConfig = await firstValueFrom(FormsService.getFormByName(formName, isEditMode));
        //     // get the schema from the form config
        //     const schema = this.buildSchemaForFormConfig(formConfig);
        //     // TODO: Match the schema to the record and return any differences.
        //     return [];
        //     */
        //     throw new Error("Not implemented");
        // }

        /**
         * Validate a record's data model values using the validators specified in the form config.
         *
         * @param record The record data, including the record type.
         * @param enabledValidationGroups The validation groups to enable.
         * @param reusableFormDefs The reusable form definitions.
         */
        public async validateRecordValuesForFormConfig(
            record: BasicRedboxRecord,
            enabledValidationGroups?: string[],
            reusableFormDefs?: ReusableFormDefinitions
        ): Promise<FormValidatorSummaryErrors[]> {
            // get the record's form name
            const formName = record?.metaMetadata?.['form'];

            // the validation will be done on all values present in the data model,
            // so use the form config with all fields included
            const formMode = "edit";
            const isEditMode = formMode === "edit";

            const defaultBrandId = String(BrandingService.getDefault()?.id ?? '');
            const brandId = String(record?.metaMetadata?.['brandId'] ?? defaultBrandId);
            // get the record's form config
            const formRecord = await firstValueFrom(FormsService.getFormByName(String(formName ?? ""), isEditMode, brandId));
            const formConfig = formRecord?.configuration;
            if (!formConfig) {
                throw new Error(`Form configuration not found for form: ${formName}`);
            }

            // Get the validator definitions from the sails config, so the definitions can be overwritten.
            const validatorDefinitions = sails.config.validators.definitions;

            const constructor = new ConstructFormConfigVisitor(this.logger);
            const constructed = await constructor.start({
              data: formConfig,
              formMode,
              reusableFormDefs,
              record: record?.metadata ?? {}
            });

            const visitor = new ValidatorFormConfigVisitor(this.logger);
            return visitor.start({
              form: constructed,
              enabledValidationGroups: enabledValidationGroups ?? ["all"],
              validatorDefinitions,
            });
        }

        /**
         * Remove hydrated client-side model values before re-running construct/schema visitors.
         * Client form config includes runtime `model.config.value`, but construct only accepts
         * author-time defaults in `model.config.defaultValue`.
         */
        private stripModelValuesFromFormConfig(item: FormConfigFrame): FormConfigFrame {
            const result = _.cloneDeep(item) as unknown as Record<string, unknown>;

            const stripComponent = (component: Record<string, unknown>) => {
                const model = component?.model as Record<string, unknown> | undefined;
                const modelConfig = model?.config as Record<string, unknown> | undefined;
                if (modelConfig && Object.prototype.hasOwnProperty.call(modelConfig, 'value')) {
                    delete modelConfig.value;
                }

                const componentConfig = (component?.component as Record<string, unknown> | undefined)?.config as
                  | Record<string, unknown>
                  | undefined;
                if (!componentConfig) {
                    return;
                }

                const nestedArrays = ['componentDefinitions', 'tabs', 'panels', 'headerActions', 'detailFields'];
                nestedArrays.forEach(key => {
                    const nested = componentConfig[key];
                    if (Array.isArray(nested)) {
                        nested.forEach(item => stripComponent(item as Record<string, unknown>));
                    }
                });

                const detailFieldsByValue = componentConfig.detailFieldsByValue;
                if (_.isPlainObject(detailFieldsByValue)) {
                    for (const fields of Object.values(detailFieldsByValue as Record<string, unknown>)) {
                        if (Array.isArray(fields)) {
                            fields.forEach(field => stripComponent(field as Record<string, unknown>));
                        }
                    }
                }

                const elementTemplate = componentConfig.elementTemplate;
                if (_.isPlainObject(elementTemplate)) {
                    stripComponent(elementTemplate as Record<string, unknown>);
                }
            };

            const componentDefinitions = result.componentDefinitions;
            if (Array.isArray(componentDefinitions)) {
                componentDefinitions.forEach(item => stripComponent(item as Record<string, unknown>));
            }

            return result as unknown as FormConfigFrame;
        }

        /**
         * Extract the templates that need to be compiled from the form config.
         * This method extracts the raw uncompiled templates.
         * The templates are compiled by the TemplateService.buildClientMapping.
         * @param item The form config.
         * @param formMode The form mode.
         * @param userRoles The current user's roles.
         * @param recordMetadata The record metadata.
         * @param reusableFormDefs The reusable form definitions.
         */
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
            const form = await FormsService.buildClientFormConfig(item, formMode, userRoles, recordMetadata,
              reusableFormDefs, branding, undefined, recordAccessContext, false, false, { existingRecordPresentation });
            // The client carrier strips behaviour templates; compile their raw definitions.
            form.behaviours = _.cloneDeep(item.behaviours);
            filterSelectorGates(form, formMode, userRoles ?? []);
            return await new TemplateFormConfigVisitor(this.logger).start({ form });
          }
          const constructor = new ConstructFormConfigVisitor(this.logger);
          const constructedForm = await constructor.start({ data: item, reusableFormDefs, formMode, record: recordMetadata });
          const vocabVisitor = new VocabInlineFormConfigVisitor(this.logger);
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
          filterSelectorGates(form, formMode, userRoles ?? []);

          const visitor = new TemplateFormConfigVisitor(this.logger);
          return await visitor.start({form});
        }

        /**
         * Extract the keys and entries from an object or array.
         * @param item Extract keys and values from this item.
         * @private
         */
        private toKeysEntries(item: unknown): {
            entries: [string | number, unknown][],
            keys: (string | number)[]
        } {
            const guessedType = guessType(item);
            if (guessedType === "object") {
                const entries = Object.entries(item as Record<string, unknown>);
                return {entries: entries, keys: entries.map(i => i[0])};
            } else if (guessedType === "array") {
                const entries: [string | number, unknown][] = (item as Array<unknown>).map((value, index) => [index, value]);
                return {entries: entries, keys: entries.map(i => i[0])};
            } else {
                return {entries: [], keys: []};
            }
        }

        /**
         * Check whether a 'check' array starts with a 'base' array.
         * @param base The shorter array.
         * @param check The longer array.
         * @private
         */
        private arrayStartsWithArray(base: unknown[], check: unknown[]) {
            return base?.every((value, index) => check?.length > index && check?.[index] == value);
        }
    }
}

declare global {
    let FormRecordConsistencyService: Services.FormRecordConsistency;
}
