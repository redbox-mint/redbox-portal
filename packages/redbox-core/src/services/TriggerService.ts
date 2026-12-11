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
import { normalizeCalendarDate } from '../CalendarDate';
import { RBValidationError, type RBValidationProblemKind } from '../model/RBValidationError';
import { IntegrationAuditAction, IntegrationAuditName } from '../model/storage/IntegrationAuditModel';
import { BrandingModel } from '../model/storage/BrandingModel';
import { RecordModel } from '../model/storage/RecordModel';
import { Services as services } from '../CoreService';
import { PopulateExportedMethods } from '../decorator/PopulateExportedMethods.decorator';
import { momentShim as moment } from '../shims/momentShim';
import numeral from 'numeral';
import { createRecordMetadataDelta } from '../RecordsService';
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

function extractRelatedOid(record: unknown, paths: string[]): { oid: string; path: string } | undefined {
  for (const fieldPath of paths) {
    const candidate = nonBlankString(_.get(record, fieldPath));
    if (candidate) {
      return { oid: candidate, path: fieldPath };
    }
  }
  return undefined;
}

function ensureChildLinkEntry(
  parent: unknown,
  path: string[],
  childOid: string
): { entries: unknown[]; changed: boolean } | undefined {
  // Only create missing fields. A nested setter would otherwise replace a scalar ancestor.
  let list: unknown = parent;
  for (const part of path) {
    if (!list || typeof list !== 'object') return undefined;
    if (!Object.hasOwn(list, part)) {
      list = [];
      break;
    }
    list = Reflect.get(list, part);
  }
  if (!Array.isArray(list)) return undefined;
  let matched = false;
  let changed = false;
  const next = list.map(entry => {
    if (typeof entry === 'string') {
      if (entry.trim() === childOid) {
        matched = true;
        changed = true;
        return { id: childOid };
      }
      return entry;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>;
      if (nonBlankString(obj.id) === childOid) {
        matched = true;
        return entry;
      }
      if (nonBlankString(obj.oid) === childOid) {
        matched = true;
        changed = true;
        return { ...obj, id: childOid };
      }
    }
    return entry;
  });

  if (!matched) {
    next.push({ id: childOid });
    changed = true;
  }

  return { entries: changed ? next : list, changed };
}

async function matchingSavedRecord(
  oid: string,
  record: Record<string, unknown>,
  unavailableErrorLanguageCode = '@record-unavailable'
): Promise<RecordModel> {
  const saved = await RecordsService.getMeta(oid);
  const savedBrandId = nonBlankString(_.get(saved, 'metaMetadata.brandId'));
  const recordBrandId = nonBlankString(_.get(record, 'metaMetadata.brandId'));
  const savedType = nonBlankString(_.get(saved, 'metaMetadata.type'));
  const recordType = nonBlankString(_.get(record, 'metaMetadata.type'));

  if (
    saved?.redboxOid !== oid ||
    (record.redboxOid !== undefined && record.redboxOid !== oid) ||
    !savedBrandId || savedBrandId !== recordBrandId ||
    !savedType || savedType !== recordType
  ) {
    const detail = translateKey(unavailableErrorLanguageCode);
    throw new RBValidationError({
      message: detail,
      problemKind: 'processing',
      displayErrors: [
        {
          code: 'record-unavailable',
          title: unavailableErrorLanguageCode.startsWith('@')
            ? unavailableErrorLanguageCode
            : '@record-save-pre-save-processing-failed',
          detail,
        },
      ],
    });
  }
  return saved;
}

function wasInternalMutationPersisted(response: unknown): boolean {
  if (!response || typeof response !== 'object') return false;
  const res = response as { wasPersisted?: () => unknown; applicationState?: unknown; success?: unknown };
  if (typeof res.wasPersisted === 'function') {
    return Boolean(res.wasPersisted());
  }
  if (typeof res.applicationState === 'string') {
    return res.applicationState === 'applied';
  }
  return res.success === true;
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
  ) => Observable<unknown> | Promise<unknown>;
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
            return hookDef.hookFn(oid, record, hookDef.hookOpt ?? {}, user, response, context);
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
      // Allow a certain user to edit
      const userWithPermissionToEdit = _.get(options, 'userWithPermissionToEdit', '') as string;
      const roleEditPermission = _.get(options, 'roleEditPermission', '') as string;

      if (user.username != userWithPermissionToEdit && !this.userHasRoleEditPermission(user, roleEditPermission)) {
        const previousRecord = await RecordsService.getMeta(oid);
        for (const fieldDBName of fieldDBNames) {
          const previousData = _.get(previousRecord, fieldDBName);

          if (previousData != null && String(previousData).trim() != '') {
            _.set(record, fieldDBName, previousData);
            this.updateChronicle({ triggerRecordOid: oid, triggerRestoredField: fieldDBName });
          }
        }
      }

      return record;
    }

    private userHasRoleEditPermission(user: { roles?: Array<{ name: string }> }, roleEditPermission: string) {
      for (const role of user.roles ?? []) {
        if (role.name === roleEditPermission) {
          return true;
        }
      }
      return false;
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
      const evaluate = function (element: Record<string, unknown>, fieldName: string) {
        let value = String(_.get(element, fieldName, ''));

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
          _.set(element, fieldName, value);
        }

        return true;
      };

      // get the data
      const data = _.get(record, fieldDBName);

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
          for (const row of data as Array<Record<string, unknown>>) {
            if (!evaluate(row, arrayObjFieldDBName)) {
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
            _.set(record as Record<string, unknown>, fieldDBName, cleaned);
          }
        }
      } else {
        if (!evaluate(record as Record<string, unknown>, fieldDBName)) {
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
          let value = '';
          if (_.isString(element) && fieldName == '') {
            value = element;
          } else if (fieldName != '') {
            value = _.get(element, fieldName);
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
            _.set(element, fieldName, value);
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
          const data = _.get(record, 'metadata.' + fieldName);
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
      if (this.metTriggerCondition(relatedOid, relatedRecord as Record<string, unknown>, options) === 'true') {
        const templates = (_.get(options, 'templates', []) ?? []) as Array<Record<string, unknown>>;
        this.updateChronicle({ triggerRelatedRecordOid: relatedOid, triggerTemplateCount: templates.length });

        const pathToRelatedOid = String(_.get(options, 'pathToRelatedOid', ''));
        const innerPathToRelatedOid = String(_.get(options, 'innerPathToRelatedOid', ''));
        const runPreSaveTriggers = Boolean(_.get(options, 'runPreSaveTriggers', false));
        const runPostSaveTriggers = Boolean(_.get(options, 'runPostSaveTriggers', false));
        const parseObject = Boolean(_.get(options, 'parseObject', false));
        const oidStringOrArray = _.get(relatedRecord, pathToRelatedOid, '');
        let record: RecordLike | null = null;
        const oidList: string[] = [];

        if (!_.isArray(oidStringOrArray) && _.isString(oidStringOrArray)) {
          oidList.push(oidStringOrArray);
        } else if (_.isArray(oidStringOrArray)) {
          if (innerPathToRelatedOid != '') {
            for (const oidObj of oidStringOrArray) {
              const tmpOid = _.get(oidObj, innerPathToRelatedOid, '');
              if (tmpOid != '' && _.isString(tmpOid)) {
                oidList.push(tmpOid);
              }
            }
          } else {
            for (const oid of oidStringOrArray) {
              if (_.isString(oid)) {
                oidList.push(oid);
              }
            }
          }
        }

        if (!_.isEmpty(oidList)) {
          for (const oid of oidList) {
            let templateIndex: number | undefined;
            let phase: 'lookup' | 'template' | 'brand' | 'save' = 'lookup';
            let saveOutcome: string | undefined;
            try {
              record = await RecordsService.getMeta(oid);
              if (_.isObject(record)) {
                const previousMetadata = _.cloneDeep(_.get(record, 'metadata', {}));
                phase = 'template';
                _.each(templates, (templateConfig: Record<string, unknown>, index: number) => {
                  templateIndex = index;
                  const imports = _.extend(
                    {
                      moment: moment,
                      numeral: numeral,
                    },
                    this
                  );
                  const templateImportsData = {
                    imports: imports,
                  };
                  const templateData = {
                    oid: oid,
                    record: record,
                    user: user,
                    options: options,
                  };
                  const templateValue = templateConfig.template;
                  let templateFn: ((data: Record<string, unknown>) => string) | null = null;
                  if (_.isString(templateValue)) {
                    templateFn = _.template(templateValue, { imports: templateImportsData });
                  } else if (_.isFunction(templateValue)) {
                    templateFn = templateValue as (data: Record<string, unknown>) => string;
                  }
                  if (!templateFn) {
                    throw new Error('Template is not a string or function');
                  }
                  const data = templateFn(templateData as Record<string, unknown>);
                  const fieldPath = String(_.get(templateConfig, 'field', ''));
                  if (parseObject) {
                    const obj = JSON.parse(data);
                    _.set(record as Record<string, unknown>, fieldPath, obj);
                  } else {
                    _.set(record as Record<string, unknown>, fieldPath, data);
                  }
                });
                templateIndex = undefined;
                phase = 'brand';
                const brandId = _.get(record, 'metaMetadata.brandId', '') as string;
                if (_.isEmpty(brandId)) {
                  throw new RBValidationError({
                    message: 'Brand id not found for related record',
                    displayErrors: [{ title: 'Processing failed', meta: { oid: oid, relatedOid: relatedOid } }],
                  });
                }
                const brand: BrandingModel = BrandingService.getBrandById(brandId);

                phase = 'save';
                const response = await RecordsService.updateMetaInternal({
                  actor: { kind: 'service', id: 'TriggerService.runTemplatesOnRelatedRecord' },
                  authorization: { kind: 'service' },
                  mutationClass: 'full-record',
                  brand,
                  oid,
                  record,
                  user,
                  triggerPreSaveTriggers: runPreSaveTriggers,
                  triggerPostSaveTriggers: runPostSaveTriggers,
                  metadata: createRecordMetadataDelta(previousMetadata, _.get(record, 'metadata', {})),
                  metadataMode: 'pre-applied',
                });
                saveOutcome = response.outcome;
                if (!response.wasPersisted()) {
                  throw new Error('Related record was not persisted');
                }
                if (response.outcome === 'saved-with-warnings') {
                  this.updateChronicle(
                    {
                      triggerRelatedRecordOid: oid,
                      triggerTemplateOutcome: 'saved-with-warnings',
                      triggerSaveRequestId: response.requestId,
                    },
                    [],
                    'warn'
                  );
                }
              } else {
                this.updateChronicle({ triggerTemplateOutcome: 'record-missing' });
              }
            } catch (cause) {
              // Template source and exception excerpts can contain private record or user values.
              const error = new RBValidationError({
                message:
                  phase === 'template'
                    ? `Failed to run one of the string templates for oid ${oid} relatedOid ${relatedOid}`
                    : `Failed to process related record for oid ${oid} relatedOid ${relatedOid} during ${phase}`,
                displayErrors: [{ title: 'Processing failed', meta: { oid: oid, relatedOid: relatedOid } }],
              });
              this.updateChronicle(
                {
                  triggerRelatedRecordOid: oid,
                  triggerTemplateSourceOid: relatedOid,
                  triggerTemplateOutcome: 'failed',
                  triggerTemplatePhase: phase,
                  triggerTemplateIndex: templateIndex,
                  triggerTemplateErrorType: cause instanceof Error ? cause.constructor.name : typeof cause,
                  triggerTemplateSaveOutcome: saveOutcome,
                },
                [error]
              );
              throw error;
            }
          }
        } else {
          this.updateChronicle({ triggerTemplateOutcome: 'no-related-records' });
        }
      }
      return relatedRecord;
    }

    /**
     * Pre-save trigger that verifies the caller has edit access on a same-brand
     * related/parent record referenced by one of `options.parentOidPaths`.
     */
    public async requireRelatedRecordEditAccess(
      _oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike
    ) {
      const parentOidPaths = normalizeStringList(_.get(options, 'parentOidPaths'));
      const paths = parentOidPaths.length > 0 ? parentOidPaths : ['metadata.parentOid'];
      const allowedTypes = normalizeStringList(_.get(options, 'parentRecordType'));
      const requireParent = String(_.get(options, 'requireParent', true)) !== 'false';
      const errorLanguageCode =
        nonBlankString(_.get(options, 'errorLanguageCode')) ?? '@related-record-edit-access-denied';
      const errorCode = nonBlankString(_.get(options, 'errorCode')) ?? 'parent-access';
      const errorPointer = nonBlankString(_.get(options, 'errorPointer')) ?? toJsonPointer(paths[0]);

      const failAccess = (): never => {
        const detail = translateKey(errorLanguageCode);
        throw new RBValidationError({
          message: detail,
          problemKind: 'authorization',
          displayErrors: [
            {
              code: errorCode,
              title: errorLanguageCode.startsWith('@') ? errorLanguageCode : '@record-save-authorization-failed',
              detail,
              source: { pointer: errorPointer },
            },
          ],
        });
      };

      const found = extractRelatedOid(record, paths);
      if (!found) {
        if (requireParent) {
          failAccess();
        }
        return record;
      }

      const brandId = nonBlankString(_.get(record, 'metaMetadata.brandId'));
      const brand = brandId ? BrandingService.getBrandById(brandId) : undefined;
      const parent = await RecordsService.getMeta(found.oid);
      const parentType = nonBlankString(_.get(parent, 'metaMetadata.type'));
      const parentBrandId = nonBlankString(_.get(parent, 'metaMetadata.brandId'));
      const roles = Array.isArray(user?.roles) ? user.roles : [];

      if (
        !brand ||
        !user ||
        !parent ||
        parentBrandId !== brand.id ||
        (allowedTypes.length > 0 && (!parentType || !allowedTypes.includes(parentType))) ||
        !RecordsService.hasEditAccess(brand, user, roles, parent)
      ) {
        failAccess();
      }

      return record;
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
      // Only pre hooks receive the coordinator's operation context, even when an OID is already allocated.
      if (context) {
        throw invalidHookConfiguration('Use TriggerService.linkChildToParentRecord in hooks.onCreate.post.');
      }
      const childOid = nonBlankString(oid);
      const parentOidPaths = normalizeStringList(_.get(options, 'parentOidPaths'));
      const paths = parentOidPaths.length > 0 ? parentOidPaths : ['metadata.parentOid'];
      const found = extractRelatedOid(record, paths);
      const brandId = nonBlankString(_.get(record, 'metaMetadata.brandId'));
      if (!childOid || !found || !brandId) {
        return record;
      }

      const parentOid = found.oid;
      const allowedTypes = normalizeStringList(_.get(options, 'parentRecordType'));
      const parentArrayPath = _.toPath(nonBlankString(options.parentArrayPath) ?? 'metadata.workspaces');
      const invalidTarget = 'Parent reverse-link field is not an array or has an invalid path';

      const recordLinkFailure = (reason: unknown, details?: Record<string, unknown>): void => {
        sails?.log?.warn?.(
          `TriggerService.linkChildToParentRecord: failed to link ${childOid} to parent ${parentOid}`,
          details ?? reason
        );
        const auditService =
          sails.services?.integrationauditservice ??
          (typeof IntegrationAuditService === 'undefined' ? undefined : IntegrationAuditService);
        if (isLinkAuditService(auditService)) {
          try {
            const ctx = auditService.startAudit(childOid, IntegrationAuditAction.relatedRecordLink, {
              brandId,
              integrationName: IntegrationAuditName.triggerService,
              requestSummary: { parentOid, childOid, brandId },
            });
            auditService.failAudit(ctx, reason instanceof Error ? reason : new Error(String(reason)), {
              responseSummary: { parentOid, childOid, brandId, ...details },
            });
          } catch (auditError) {
            sails?.log?.warn?.(
              `TriggerService.linkChildToParentRecord: failed to record audit for ${childOid} and parent ${parentOid}`,
              auditError
            );
          }
        }
      };

      const brand = BrandingService.getBrandById(brandId);
      if (!brand) {
        recordLinkFailure('Brand not found for parent reverse link');
        return record;
      }

      const isValidParent = (candidate: unknown): boolean => {
        if (!candidate || typeof candidate !== 'object') return false;
        const candidateBrandId = nonBlankString(_.get(candidate, 'metaMetadata.brandId'));
        const candidateType = nonBlankString(_.get(candidate, 'metaMetadata.type'));
        if (candidateBrandId !== brandId) return false;
        if (allowedTypes.length > 0 && (!candidateType || !allowedTypes.includes(candidateType))) return false;
        return true;
      };

      const roles = Array.isArray(user?.roles) ? user.roles : [];

      try {
        const parent = await RecordsService.getMeta(parentOid);
        if (!isValidParent(parent)) {
          recordLinkFailure('Parent record unavailable for reverse link');
          return record;
        }
        if (!user || !RecordsService.hasEditAccess(brand, user, roles, parent)) {
          recordLinkFailure('Initiating user no longer has edit access on parent record');
          return record;
        }

        const preCheck = ensureChildLinkEntry(parent, parentArrayPath, childOid);
        if (!preCheck) {
          recordLinkFailure(invalidTarget);
          return record;
        }
        if (!preCheck.changed) {
          return record;
        }

        if (typeof RecordsService.mutateMetaInternal !== 'function') {
          recordLinkFailure('RecordsService.mutateMetaInternal is unavailable');
          return record;
        }

        // Detached delivery may outlive the child's original assignment.
        const child = await RecordsService.getMeta(childOid);
        if (
          child?.redboxOid !== childOid ||
          child.metaMetadata?.brandId !== brandId ||
          extractRelatedOid(child, paths)?.oid !== parentOid
        ) {
          recordLinkFailure('Child record unavailable or no longer linked to this parent');
          return record;
        }

        let abortReason: 'noop' | 'unauthorized' | 'invalid-parent' | 'invalid-target' | undefined;
        const response = await RecordsService.mutateMetaInternal({
          actor: { kind: 'service', id: 'TriggerService.linkChildToParentRecord' },
          authorization: { kind: 'service' },
          oid: parentOid,
          brand,
          retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
          mutate: current => {
            abortReason = undefined;
            if (!isValidParent(current)) {
              abortReason = 'invalid-parent';
              throw new Error('TriggerService.linkChildToParentRecord:abort-invalid-parent');
            }
            if (!user || !RecordsService.hasEditAccess(brand, user, roles, current)) {
              abortReason = 'unauthorized';
              throw new Error('TriggerService.linkChildToParentRecord:abort-unauthorized');
            }
            const link = ensureChildLinkEntry(current, parentArrayPath, childOid);
            if (!link) {
              abortReason = 'invalid-target';
              throw new Error(invalidTarget);
            }
            if (!link.changed) {
              abortReason = 'noop';
              throw new Error('TriggerService.linkChildToParentRecord:abort-noop');
            }
            const next = _.cloneDeep(current) as Record<string, unknown>;
            _.set(next, parentArrayPath, link.entries);
            return next;
          },
          triggerPreSaveTriggers: false,
          triggerPostSaveTriggers: false,
        });

        if (abortReason === 'noop') return record;
        if (abortReason === 'invalid-target') {
          recordLinkFailure(invalidTarget);
          return record;
        }
        if (abortReason === 'unauthorized') {
          recordLinkFailure('Initiating user no longer has edit access on parent record');
          return record;
        }
        if (abortReason === 'invalid-parent') {
          recordLinkFailure('Parent record unavailable on retry');
          return record;
        }
        if (!wasInternalMutationPersisted(response)) {
          recordLinkFailure(
            response?.message || 'Parent reverse-link mutation was not persisted',
            {
              outcome: response?.outcome,
              problems: response?.problems,
            }
          );
        }
      } catch (error) {
        recordLinkFailure(error);
      }
      return record;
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

      for (const fieldPath of fields) {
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
      const parentOidPaths = normalizeStringList(_.get(options, 'parentOidPaths'));
      const paths = parentOidPaths.length > 0 ? parentOidPaths : ['metadata.parentOid'];
      const allowedTypes = normalizeStringList(_.get(options, 'parentRecordType'));
      const requiredAccess = Object.hasOwn(options, 'requiredAccess') ? options.requiredAccess : 'view';
      if (requiredAccess !== 'view' && requiredAccess !== 'edit') {
        throw invalidHookConfiguration('hydrateFromRelatedRecord: requiredAccess must be "view" or "edit".');
      }
      const requireParent = String(_.get(options, 'requireParent', true)) !== 'false';
      const errorLanguageCode =
        nonBlankString(_.get(options, 'errorLanguageCode')) ?? '@related-record-access-denied';
      const errorCode = nonBlankString(_.get(options, 'errorCode')) ?? 'parent-access';
      const errorPointer = nonBlankString(_.get(options, 'errorPointer')) ?? toJsonPointer(paths[0]);
      const mappings = (_.get(options, 'mappings', []) ?? []) as Array<{
        to?: string;
        from?: string | string[];
        value?: unknown;
        template?: string;
        trim?: boolean;
      }>;

      const failAccess = (): never => {
        const detail = translateKey(errorLanguageCode);
        throw new RBValidationError({
          message: detail,
          problemKind: 'authorization',
          displayErrors: [
            {
              code: errorCode,
              title: errorLanguageCode.startsWith('@') ? errorLanguageCode : '@record-save-authorization-failed',
              detail,
              source: { pointer: errorPointer },
            },
          ],
        });
      };

      const found = extractRelatedOid(record, paths);
      if (!found) {
        if (requireParent) {
          failAccess();
        }
        return record;
      }

      const brandId = nonBlankString(_.get(record, 'metaMetadata.brandId'));
      const brand = brandId ? BrandingService.getBrandById(brandId) : undefined;
      const parent = await RecordsService.getMeta(found.oid);
      const parentBrandId = nonBlankString(_.get(parent, 'metaMetadata.brandId'));
      const parentType = nonBlankString(_.get(parent, 'metaMetadata.type'));
      const roles = Array.isArray(user?.roles) ? user.roles : [];
      const hasAccess =
        Boolean(brand && user && parent) &&
        (requiredAccess === 'edit'
          ? RecordsService.hasEditAccess(brand!, user!, roles, parent)
          : RecordsService.hasViewAccess(brand!, user!, roles, parent));

      if (
        !brand ||
        !user ||
        !parent ||
        parentBrandId !== brand.id ||
        (allowedTypes.length > 0 && (!parentType || !allowedTypes.includes(parentType))) ||
        !hasAccess
      ) {
        failAccess();
      }

      const configuredPortal = nonBlankString(_.get(sails?.config, 'auth.defaultPortal')) ?? 'rdmp';
      for (const mapping of mappings) {
        const targetPath = nonBlankString(mapping?.to);
        if (!targetPath) continue;

        if (typeof mapping.template === 'string') {
          const compiled = _.template(mapping.template, {
            imports: {
              _,
              encodeURIComponent,
            },
          });
          const rendered = compiled({
            oid,
            record,
            parent,
            parentOid: found.oid,
            brand,
            defaultPortal: configuredPortal,
          });
          _.set(record as Record<string, unknown>, targetPath, rendered);
        } else if (mapping.from !== undefined) {
          const sourcePaths = normalizeStringList(mapping.from);
          let resolved: unknown;
          for (const sourcePath of sourcePaths) {
            const raw = _.get(parent, sourcePath);
            if (mapping.trim) {
              const trimmed = nonBlankString(raw);
              if (trimmed !== undefined) {
                resolved = trimmed;
                break;
              }
            } else if (raw !== undefined) {
              resolved = structuredClone(raw);
              break;
            }
          }
          _.set(record as Record<string, unknown>, targetPath, mapping.trim ? (resolved ?? '') : resolved);
        } else if (Object.hasOwn(mapping, 'value')) {
          _.set(record as Record<string, unknown>, targetPath, structuredClone(mapping.value));
        }
      }

      return record;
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
        for (const [path, value] of Object.entries(patch)) _.set(record, path, value);
      }
      for (const path of options.unset ?? []) _.unset(record, path);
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
        const value: unknown = _.get(record, path);
        if (value == null || value === '') continue;
        const day = normalizeCalendarDate(value);
        if (!day) throw this.fieldGuardError(options.errorCode, path);
        _.set(record, path, day);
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
    public async validateRelatedRecordAccess(oid: string, record: RecordLike, options: {
      field: string;
      recordType: string;
      requiredErrorCode: string;
      errorCode: string;
      skipIfUnchanged?: boolean;
    }, user: UserLike) {
      const readOid = (source: unknown): string => {
        const value: unknown = _.get(source, options.field);
        const candidate = _.isPlainObject(value) ? _.get(value, 'oid') ?? _.get(value, 'redboxOid') : value;
        return typeof candidate === 'string' ? candidate.trim() : '';
      };
      const relatedOid = readOid(record);
      if (!relatedOid) throw this.fieldGuardError(options.requiredErrorCode, options.field);
      const original = options.skipIfUnchanged && oid ? await RecordsService.getMeta(oid) : undefined;
      if (original && relatedOid === readOid(original)) return record;

      const brandId = _.get(original ?? record, 'metaMetadata.brandId');
      const brand = typeof brandId === 'string' ? BrandingService.getBrandById(brandId) : undefined;
      const related = await RecordsService.getMeta(relatedOid);
      if (!brand || !related || related.metaMetadata?.brandId !== brand.id ||
          related.metaMetadata.type !== options.recordType ||
          !RecordsService.hasViewAccess(brand, user, user?.roles ?? [], related)) {
        throw this.fieldGuardError(options.errorCode, options.field, 'authorization');
      }
      return record;
    }

  }
}

declare global {
  let TriggerService: Services.Trigger;
}
