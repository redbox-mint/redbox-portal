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

import { Observable, of, from } from 'rxjs';
import { concatMap, last } from 'rxjs/operators';
import { hasFieldEditPermission } from '../records/FieldEditPermission';
import { runRelatedTemplates } from '../records/RelatedRecordTemplates';
import { readParent, validateLink, type LinkOptions } from '../records/RelatedRecordAccess';
import { checkedSavedRecord } from '../records/SavedRecord';
import { normalizeCalendarDate } from '../CalendarDate';
import { RBValidationError, type RBValidationProblemKind } from '../model/RBValidationError';
import { linkChild } from '../records/RelatedRecordLink';
import { RecordModel } from '../model/storage/RecordModel';
import { Services as services } from '../CoreService';
import { PopulateExportedMethods } from '../decorator/PopulateExportedMethods.decorator';
import { momentShim as moment } from '../shims/momentShim';
import numeral from 'numeral';
import type { RecordHookPreContext } from './record-hooks/coordinator';

function toJsonPointer(fieldPath: string): string {
  return (
    '/' +
    _.toPath(fieldPath)
      .map(part => part.replace(/~/g, '~0').replace(/\//g, '~1'))
      .join('/')
  );
}

function nonBlankString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeStringList(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

function translateKey(key: string): string {
  if (typeof TranslationService !== 'undefined' && typeof TranslationService?.t === 'function') {
    return TranslationService.t(key);
  }
  return key;
}

function isLinkAuditService(value: unknown): value is Pick<typeof IntegrationAuditService, 'startAudit' | 'failAudit'> {
  return typeof _.get(value, 'startAudit') === 'function' && typeof _.get(value, 'failAudit') === 'function';
}

function invalidHookConfiguration(message: string): RBValidationError {
  return new RBValidationError({
    message,
    problemKind: 'processing',
    displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
  });
}

async function matchingSavedRecord(
  oid: string,
  record: Record<string, unknown>,
  unavailableErrorLanguageCode = '@record-unavailable'
): Promise<RecordModel> {
  const saved = await RecordsService.getMeta(oid);
  return checkedSavedRecord(oid, record, saved, translateKey, unavailableErrorLanguageCode);
}

export namespace Services {
  type RecordLike = RecordModel | Record<string, unknown>;
  type UserLike = { username?: string; roles?: Array<{ name: string }> } & Record<string, unknown>;
  type HookConfig = { function?: string; options?: Record<string, unknown> };
  type HookFn = (
    oid: string,
    record: RecordLike,
    options: Record<string, unknown>,
    user: UserLike,
    response?: unknown,
    context?: RecordHookPreContext
  ) => Observable<unknown> | Promise<unknown> | RecordLike;
  /**
   * Trigger related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  @PopulateExportedMethods
  export class Trigger extends services.Core.Service {
    /**
     * Used in changing the workflow stages automatically based on configuration.
     *
     * @author <a target='_' href='https://github.com/shilob'>Shilo Banihit</a>
     * @param  oid
     * @param  record
     * @param  options
     * @return
     */
    public transitionWorkflow(oid: string, record: RecordLike, options: Record<string, unknown>) {
      const triggerCondition = String(_.get(options, 'triggerCondition', ''));

      const variables: Record<string, unknown> = {};
      variables['imports'] = record;
      const compiled = _.template(triggerCondition, variables);
      const compileResult = compiled();
      this.updateChronicle({ triggerRecordOid: oid, triggerTransitionConditionMet: compileResult === 'true' });

      if (_.isEqual(compileResult, 'true')) {
        const workflowStageTarget = _.get(
          options,
          'targetWorkflowStageName',
          _.get(record, 'workflow.stage')
        ) as string;
        const workflowStageLabel = _.get(
          options,
          'targetWorkflowStageLabel',
          _.get(record, 'workflow.stageLabel')
        ) as string;

        _.set(record, 'workflow.stage', workflowStageTarget);
        _.set(record, 'workflow.stageLabel', workflowStageLabel);
        // we need to update the form too!!!!
        _.set(record, 'metaMetadata.form', _.get(options, 'targetForm', _.get(record, 'metaMetadata.form')) as string);
      }

      return of(record);
    }

    /**
     *
     * By default, hooks are launched asynch, this method allows for synch running of hooks while not blocking the save request thread.
     * Will work as pre and post hooks.
     *
     *
     * @author <a target='_' href='https://github.com/shilob'>Shilo Banihit</a>
     * @param  oid
     * @param  record
     * @param  options
     * map of:
     *   "hooks" - array, same structure as that of hook option's "pre" and "post" fields
     * @return
     */
    public runHooksSync(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike,
      response?: unknown,
      context?: RecordHookPreContext
    ) {
      const hookFnArray = (_.get(options, 'hooks', []) ?? []) as Array<HookConfig>;
      this.updateChronicle({ triggerRecordOid: oid, triggerHookCount: hookFnArray.length });
      const hookFnDefArray: Array<{ hookFn: HookFn; hookOpt: Record<string, unknown> | undefined }> = [];
      _.each(hookFnArray, hookFnDef => {
        const hookFnStr = _.get(hookFnDef, 'function', null);
        if (!_.isEmpty(hookFnStr) && _.isString(hookFnStr)) {
          const hookFn = eval(hookFnStr);
          const hookOpt = _.get(hookFnDef, 'options');
          if (_.isFunction(hookFn)) {
            hookFnDefArray.push({ hookFn: hookFn, hookOpt: hookOpt });
          } else {
            this.updateChronicle({ triggerHookOutcome: 'invalid-function' }, [
              new Error('Invalid synchronous record hook.'),
            ]);
          }
        } else {
          this.updateChronicle({ triggerHookOutcome: 'missing-function' }, [
            new Error('Missing synchronous record hook name.'),
          ]);
        }
      });
      if (!_.isEmpty(hookFnDefArray)) {
        return from(hookFnDefArray).pipe(
          concatMap(hookDef => {
            const result = hookDef.hookFn(oid, record, hookDef.hookOpt ?? {}, user, response, context);
            return result === record ? of(record) : (result as Observable<unknown> | Promise<unknown>);
          }),
          last()
        );
      } else {
        return of(record);
      }
    }

    public async applyFieldLevelPermissions(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike
    ) {
      // mandatory
      const fieldDBNames = _.get(options, 'fieldDBNames', []) as string[];
      if (!hasFieldEditPermission(user, options)) {
        const previousRecord = await RecordsService.getMeta(oid);
        for (const fieldDBName of fieldDBNames) {
          const path = _.toPath(fieldDBName);
          const previousData = _.get(previousRecord, path);

          if (previousData != null && String(previousData).trim() != '') {
            _.set(record, path, previousData);
            this.updateChronicle({ triggerRecordOid: oid, triggerRestoredField: fieldDBName });
          }
        }
      }

      return record;
    }

    private _matchesTriggerCondition(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike
    ): boolean {
      const invalid = () => invalidHookConfiguration('triggerCondition must render true or false.');
      if (!nonBlankString(options.triggerCondition)) throw invalid();
      let result: string;
      try {
        result = this.metTriggerCondition(oid, record, options, user).trim();
      } catch {
        throw invalid();
      }
      if (result !== 'true' && result !== 'false') throw invalid();
      return result === 'true';
    }

    public async validateFieldUsingRegex(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike
    ) {
      if (Object.hasOwn(options, 'triggerCondition') && !this._matchesTriggerCondition(oid, record, options, user)) {
        return record;
      }

      // mandatory
      const fieldDBName = _.get(options, 'fieldDBName', '') as string;
      const errorLanguageCode = _.get(options, 'errorLanguageCode', '') as string;
      const regexPattern = _.get(options, 'regexPattern', '') as string;

      // optional
      const fieldLanguageCode = _.get(options, 'fieldLanguageCode', '') as string;
      const arrayObjFieldDBName = _.get(options, 'arrayObjFieldDBName', '') as string;
      const emptyErrorLanguageCode = _.get(options, 'emptyErrorLanguageCode', '') as string;

      // trimLeadingAndTrailingSpacesBeforeValidation:
      // Set false by default if not present this option will remove leading and trailing spaces from a none array value
      // then it will modify the value in the record if the regex validation is passed therefore handle with care
      const trimLeadingAndTrailingSpacesBeforeValidation = Boolean(
        _.get(options, 'trimLeadingAndTrailingSpacesBeforeValidation', false)
      );
      const arrayOfStrings = String(_.get(options, 'arrayOfStrings', false)) === 'true';
      const stripBlankEntries = String(_.get(options, 'stripBlankEntries', false)) === 'true';

      // default to true - is only false when set to bool false or string 'false'
      const caseSensitive = String(_.get(options, 'caseSensitive', true)) !== 'false';
      // default to true for backwards compatibility - is only false when set to bool false or string 'false'
      const allowNulls = String(_.get(options, 'allowNulls', true)) !== 'false';

      // re-usable functions
      const textRegex = function (value: string) {
        let flags = '';
        if (!caseSensitive) {
          flags += 'i';
        }
        const re = new RegExp(regexPattern, flags);
        return re.test(value);
      };
      const getError = function (codeOverride?: string) {
        const effectiveErrorCode = codeOverride || errorLanguageCode;
        let displayErrorDetail = translateKey(effectiveErrorCode);
        const displayErrorMeta: Record<string, unknown> = { errorLanguageCode: effectiveErrorCode };
        if (fieldLanguageCode) {
          displayErrorDetail = `${translateKey(fieldLanguageCode)} ${displayErrorDetail}`;
          displayErrorMeta.fieldLanguageCode = fieldLanguageCode;
        }
        return new RBValidationError({
          message: `Failed validating field using regex record ${record} options ${options}`,
          problemKind: 'validation',
          displayErrors: [
            {
              code: 'field-validation',
              title: effectiveErrorCode.startsWith('@')
                ? effectiveErrorCode
                : '@record-save-record-validation-failed',
              detail: displayErrorDetail,
              source: {
                pointer: toJsonPointer(fieldDBName),
              },
              meta: displayErrorMeta,
            },
          ],
        });
      };
      const hasValue = function (data: unknown) {
        return data !== '' && data !== null && data !== undefined;
      };
      const evaluate = function (element: Record<string, unknown>, path: string[]) {
        let value = String(_.get(element, path, ''));

        if (trimLeadingAndTrailingSpacesBeforeValidation) {
          value = _.trim(value);
        }

        if (!hasValue(value) && !allowNulls) {
          return false;
        } else if (!hasValue(value) && allowNulls) {
          // this is ok
        } else if (!textRegex(value)) {
          return false;
        }

        if (trimLeadingAndTrailingSpacesBeforeValidation) {
          _.set(element, path, value);
        }

        return true;
      };

      // get the data
      const fieldPath = _.toPath(fieldDBName);
      const data = _.get(record, fieldPath);

      // early checks
      if (!hasValue(data) && !allowNulls) {
        throw getError(emptyErrorLanguageCode || undefined);
      }
      if (!hasValue(data) && allowNulls) {
        return record;
      }
      if (!_.isArray(data) && (arrayObjFieldDBName || arrayOfStrings)) {
        throw getError(arrayOfStrings ? emptyErrorLanguageCode || undefined : undefined);
      }
      if (_.isArray(data) && !arrayObjFieldDBName && !arrayOfStrings) {
        throw getError();
      }

      // evaluate the record field against the regex
      if (_.isArray(data)) {
        if (arrayObjFieldDBName) {
          const innerPath = _.toPath(arrayObjFieldDBName);
          for (const row of data as Array<Record<string, unknown>>) {
            if (!evaluate(row, innerPath)) {
              throw getError();
            }
          }
        } else {
          const cleaned: Array<string | null | undefined> = [];
          let nonBlankCount = 0;
          for (const entry of data as unknown[]) {
            if (entry === null || entry === undefined) {
              if (stripBlankEntries) {
                continue;
              }
              if (!allowNulls) {
                throw getError();
              }
              cleaned.push(entry);
              continue;
            }
            if (typeof entry !== 'string') {
              throw getError();
            }
            const trimmed = _.trim(entry);
            if (stripBlankEntries && trimmed === '') {
              continue;
            }
            const value = trimLeadingAndTrailingSpacesBeforeValidation ? trimmed : entry;
            if (!hasValue(value)) {
              if (!allowNulls) {
                throw getError();
              }
              cleaned.push(value);
              continue;
            }
            if (!textRegex(value)) {
              throw getError();
            }
            nonBlankCount += 1;
            cleaned.push(value);
          }
          if (nonBlankCount === 0 && !allowNulls) {
            throw getError(emptyErrorLanguageCode || undefined);
          }
          if (stripBlankEntries || trimLeadingAndTrailingSpacesBeforeValidation) {
            _.set(record as Record<string, unknown>, fieldPath, cleaned);
          }
        }
      } else {
        if (!evaluate(record as Record<string, unknown>, fieldPath)) {
          throw getError();
        }
      }

      return record;
    }

    /**
     * Trigger function that will run a lodash template that can be used to validate a record.
     * The trigger expects the template to return an array of error objects of the format:
     *  {
     *   name: 'the field name that is in validation error',
     *   label: 'the human readable label for the field',
     *   error: 'optional error message'
     *  }
     *
     *  An empty array should be returned if no errors are found.
     *
     * @param oid
     * @param record
     * @param options
     * @returns
     */
    public async validateFieldsUsingTemplate(oid: string, record: RecordLike, options: Record<string, unknown>) {
      if (this.metTriggerCondition(oid, record as Record<string, unknown>, options) === 'true') {
        const getErrorMessage = function (errorLanguageCode: string) {
          const baseErrorMessage = TranslationService.t(errorLanguageCode);
          return baseErrorMessage;
        };

        const addError = function (
          errorFieldList: Array<Record<string, unknown>>,
          name: string,
          label: string,
          errorLabel: string
        ) {
          const errorField: Record<string, unknown> = {};
          _.set(errorField, 'name', name);
          _.set(errorField, 'label', getErrorMessage(label));
          const error = getErrorMessage(errorLabel);
          if (error != '') {
            _.set(errorField, 'error', error);
          }
          errorFieldList.push(errorField);
        };

        let template = _.get(options, 'template', '<% return []; %>') as
          | string
          | ((data: Record<string, unknown>) => Array<Record<string, unknown>>);

        const imports = {
          moment: moment,
          numeral: numeral,
          _: _,
          TranslationService: TranslationService,
        };

        const altErrorMessage = _.get(options, 'altErrorMessage', []) as Array<Record<string, unknown>>;

        if (_.isString(template)) {
          const compiledTemplate = _.template(template, { imports });
          options.template = compiledTemplate;
          template = compiledTemplate as unknown as (data: Record<string, unknown>) => Array<Record<string, unknown>>;
        }
        if (!_.isFunction(template)) {
          throw new Error('Template is not a string or function');
        }

        const errorFieldList = template({
          oid: oid,
          record: record,
          options: options,
          addError: addError,
          getErrorMessage: getErrorMessage,
        }) as Array<Record<string, unknown>>;

        const errorMap: {
          altErrorMessage: Array<Record<string, unknown>>;
          errorFieldList: Array<Record<string, unknown>>;
        } = {
          altErrorMessage: altErrorMessage,
          errorFieldList: errorFieldList as Array<Record<string, unknown>>,
        };

        this.updateChronicle({ triggerRecordOid: oid, triggerValidationFailureCount: errorMap.errorFieldList.length });
        if (!_.isEmpty(errorMap.errorFieldList)) {
          throw new RBValidationError({
            message: `Field validation using template failed: errorMap ${JSON.stringify(errorMap)}`,
            displayErrors: [{ title: 'Validation failed', meta: errorMap }],
          });
        }
      }
      return record;
    }

    public async validateFieldMapUsingRegex(oid: string, record: RecordLike, options: Record<string, unknown>) {
      if (this.metTriggerCondition(oid, record as Record<string, unknown>, options) === 'true') {
        // re-usable functions
        const textRegex = function (value: string, regexPattern: string, caseSensitive: boolean) {
          if (regexPattern == '') {
            return true;
          } else {
            let flags = '';
            if (!caseSensitive) {
              flags += 'i';
            }
            const re = new RegExp(regexPattern, flags);
            return re.test(value);
          }
        };
        const getError = function (errorLanguageCode: string) {
          const baseErrorMessage = TranslationService.t(errorLanguageCode);

          return baseErrorMessage;
        };
        const hasValue = function (data: unknown) {
          return data !== '' && data !== null && data !== undefined;
        };
        const evaluate = function (
          element: unknown,
          fieldName: string,
          trim: boolean,
          allowNulls: boolean,
          regexPattern: string,
          caseSensitive: boolean
        ) {
          const path = _.toPath(fieldName);
          let value = '';
          if (_.isString(element) && fieldName == '') {
            value = element;
          } else if (fieldName != '') {
            value = _.get(element, path);
          }

          if (trim) {
            value = _.trim(value);
          }

          if (!hasValue(value) && !allowNulls) {
            return false;
          } else if (!hasValue(value) && allowNulls) {
            // this is ok
          } else if (!textRegex(value, regexPattern, caseSensitive)) {
            return false;
          }

          if (trim && _.isObject(element) && fieldName != '') {
            _.set(element, path, value);
          }

          return true;
        };

        const fieldObjectList = _.get(options, 'fieldObjectList', []) as Array<Record<string, unknown>>;
        const altErrorMessage = _.get(options, 'altErrorMessage', []) as Array<Record<string, unknown>>;
        const errorMap: {
          altErrorMessage: Array<Record<string, unknown>>;
          errorFieldList: Array<Record<string, unknown>>;
        } = {
          altErrorMessage: altErrorMessage,
          errorFieldList: [],
        };

        for (const field of fieldObjectList) {
          const fieldName = String(_.get(field, 'name', ''));
          const fieldLabel = String(_.get(field, 'label', ''));
          const fieldErrorLabel = String(_.get(field, 'errorLabel', ''));
          // get the data
          const data = _.get(record, _.toPath('metadata.' + fieldName));
          // caseSensitive default is true - is only false when set to bool false or string 'false'
          const caseSensitive = String(_.get(field, 'caseSensitive', true)) !== 'false';

          const allowNulls = String(_.get(field, 'allowNulls', true)) !== 'false';

          const trim = Boolean(_.get(field, 'trim', true));
          const regexPattern = String(_.get(field, 'regexPattern', ''));

          // early checks
          if (!hasValue(data) && !allowNulls) {
            const errorField: Record<string, unknown> = {};
            _.set(errorField, 'name', fieldName);
            _.set(errorField, 'label', getError(fieldLabel));
            const error = getError(fieldErrorLabel);
            if (error != '') {
              _.set(errorField, 'error', error);
            }
            errorMap.errorFieldList.push(errorField);

            continue;
          }

          // evaluate the record field against the regex
          if (_.isArray(data)) {
            for (const row of data) {
              const innerFieldName = String(_.get(field, 'arrayObjFieldDBName', ''));
              if (!evaluate(row, innerFieldName, trim, allowNulls, regexPattern, caseSensitive)) {
                const errorField: Record<string, unknown> = {};
                _.set(errorField, 'name', fieldName);
                _.set(errorField, 'label', getError(fieldLabel));
                const error = getError(fieldErrorLabel);
                if (error != '') {
                  _.set(errorField, 'error', error);
                }
                errorMap.errorFieldList.push(errorField);
              }
            }
          } else {
            if (!evaluate(data, '', trim, allowNulls, regexPattern, caseSensitive)) {
              const errorField: Record<string, unknown> = {};
              _.set(errorField, 'name', fieldName);
              _.set(errorField, 'label', getError(fieldLabel));
              const error = getError(fieldErrorLabel);
              if (error != '') {
                _.set(errorField, 'error', error);
              }
              errorMap.errorFieldList.push(errorField);
            }
          }
        }

        this.updateChronicle({ triggerRecordOid: oid, triggerValidationFailureCount: errorMap.errorFieldList.length });
        if (!_.isEmpty(errorMap.errorFieldList)) {
          throw new RBValidationError({
            message: `Field map validation using regex failed: errorMap ${JSON.stringify(errorMap)}`,
            displayErrors: [{ title: 'Validation failed', meta: errorMap }],
          });
        }
      }
      return record;
    }

    public async runTemplatesOnRelatedRecord(
      relatedOid: string,
      relatedRecord: RecordLike,
      options: Record<string, unknown>,
      user: UserLike
    ) {
      if (this.metTriggerCondition(relatedOid, relatedRecord, options) !== 'true') return relatedRecord;
      return runRelatedTemplates({
        get records() { return RecordsService; },
        brand: id => BrandingService.getBrandById(id),
      }, relatedOid, relatedRecord, options, user, this.updateChronicle.bind(this));
    }

    /**
     * Pre-save trigger that verifies the caller has edit access on a same-brand
     * related/parent record referenced by one of `options.parentOidPaths`.
     */
    public async requireRelatedRecordEditAccess(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike
    ) {
      return readParent({
        get records() { return RecordsService; },
        brand: id => BrandingService.getBrandById(id),
        translation: { t: translateKey },
      }, 'requireEdit', oid, record, options, user);
    }

    /**
     * Configure in `hooks.onCreate.post` so the child is persisted before the
     * parent is updated. The parent mutation skips save triggers. Return the
     * unchanged child for callers using `postSync` after primary persistence.
     */
    public async linkChildToParentRecord(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ): Promise<RecordLike> {
      return linkChild({
        get records() { return RecordsService; },
        brand: id => BrandingService.getBrandById(id),
        get log() { return sails.log; },
        get integrationAudit() {
          const audit = sails.services?.integrationauditservice ??
            (typeof IntegrationAuditService === 'undefined' ? undefined : IntegrationAuditService);
          return isLinkAuditService(audit) ? audit : undefined;
        },
      }, oid, record, options, user, context);
    }

    /**
     * Pre-update trigger that restores configured immutable field paths from the
     * saved record (deep-cloning present properties and unsetting absent ones).
     */
    public async preserveSavedFields(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      _user?: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ) {
      if (context?.operation === 'create' || !oid) {
        return record;
      }

      const fields = normalizeStringList(_.get(options, 'fields'));
      const unavailableErrorLanguageCode =
        nonBlankString(_.get(options, 'unavailableErrorLanguageCode')) ?? '@record-unavailable';

      const saved = await matchingSavedRecord(oid, record, unavailableErrorLanguageCode);

      for (const field of fields) {
        const fieldPath = _.toPath(field);
        if (_.has(saved, fieldPath)) {
          _.set(record as Record<string, unknown>, fieldPath, structuredClone(_.get(saved, fieldPath)));
        } else {
          _.unset(record as Record<string, unknown>, fieldPath);
        }
      }

      return record;
    }

    /**
     * Pre-save trigger that hydrates configured fields from a same-brand related
     * record after verifying the caller's access. Omit `requiredAccess` for
     * view access, or specify exactly `view` or `edit`.
     */
    public async hydrateFromRelatedRecord(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike
    ) {
      return readParent({
        get records() { return RecordsService; },
        brand: id => BrandingService.getBrandById(id),
        translation: { t: translateKey },
        get defaultPortal() { return nonBlankString(_.get(sails?.config, 'auth.defaultPortal')); },
      }, 'hydrate', oid, record, options, user);
    }

    /**
     * Apply configured field changes before validation, optionally only when `triggerCondition` evaluates to 'true'.
     * `patch` is a lodash template yielding a JSON object of path → value; it receives the candidate and, with
     * `readSavedRecord`, its verified saved record as `original` (undefined on create).
     * `unset` removes the listed paths.
     */
    public async patchRecordFields(
      oid: string,
      record: RecordLike,
      options: {
        triggerCondition?: string;
        unset?: string[];
        patch?: string;
        readSavedRecord?: boolean;
      },
      user?: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ) {
      if (Object.hasOwn(options, 'triggerCondition') && !this._matchesTriggerCondition(oid, record, options, user)) {
        return record;
      }
      if (options.patch) {
        const original = options.readSavedRecord && oid && context?.operation !== 'create'
          ? await matchingSavedRecord(oid, record)
          : undefined;
        const patch = JSON.parse(_.template(options.patch)({ record, original }));
        for (const [path, value] of Object.entries(patch)) _.set(record, _.toPath(path), value);
      }
      for (const path of options.unset ?? []) _.unset(record, _.toPath(path));
      return record;
    }

    /**
     * Declarative pre-save or pre-transition guard that rejects the operation
     * with an `RBValidationError` when `options.triggerCondition` is met (or
     * unconditionally when omitted).
     */
    public async rejectOperation(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike
    ) {
      if (Object.hasOwn(options, 'triggerCondition') && !this._matchesTriggerCondition(oid, record, options, user)) {
        return record;
      }

      const errorLanguageCode =
        nonBlankString(_.get(options, 'errorLanguageCode')) ?? '@record-operation-rejected';
      const errorCode = nonBlankString(_.get(options, 'errorCode')) ?? 'operation-rejected';
      const problemKind = (nonBlankString(_.get(options, 'problemKind')) ?? 'validation') as RBValidationProblemKind;
      const errorPointer = nonBlankString(_.get(options, 'errorPointer'));
      const detail = translateKey(errorLanguageCode);

      throw new RBValidationError({
        message: detail,
        problemKind,
        displayErrors: [
          {
            code: errorCode,
            title: errorLanguageCode.startsWith('@') ? errorLanguageCode : '@record-save-record-validation-failed',
            detail,
            ...(errorPointer ? { source: { pointer: errorPointer } } : {}),
          },
        ],
      });
    }

    /** Accept date-only values and legacy ISO timestamps, then persist calendar dates. */
    public normalizeDateOnlyFields(_oid: string, record: RecordLike, options: {
      fields: string[];
      errorCode: string;
    }) {
      for (const path of options.fields) {
        const segments = _.toPath(path);
        const value: unknown = _.get(record, segments);
        if (value == null || value === '') continue;
        const day = normalizeCalendarDate(value);
        if (!day) throw this.fieldGuardError(options.errorCode, path);
        _.set(record, segments, day);
      }
      return record;
    }

    private fieldGuardError(code: string, path: string, problemKind: 'validation' | 'authorization' = 'validation') {
      const pointer = '/' + _.toPath(path).map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
      return new RBValidationError({
        problemKind,
        displayErrors: [{ detail: code, code: code.replace(/^@/, ''), source: { pointer } }],
      });
    }

    /** Require a linked record of the configured type to be visible in the same brand. */
    public async validateRelatedRecordAccess(
      oid: string,
      record: RecordLike,
      options: LinkOptions,
      user: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ) {
      return validateLink({
        get records() { return RecordsService; },
        brand: id => BrandingService.getBrandById(id),
        translation: { t: translateKey },
      }, oid, record, options, user, context);
    }

  }
}

declare global {
  let TriggerService: Services.Trigger;
}
