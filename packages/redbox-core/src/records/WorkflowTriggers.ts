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
import { linkChild, type LinkAudit, type LinkRecords } from './RelatedRecordLink';
import { runRelatedTemplates } from './RelatedRecordTemplates';
import { readParent, validateLink, type LinkOptions } from './RelatedRecordAccess';
import { checkedSavedRecord } from './SavedRecord';
import { normalizeCalendarDateInZone } from '../CalendarDate';
import { RBValidationError, type RBValidationProblemKind } from '../model/RBValidationError';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordModel } from '../model/storage/RecordModel';
import _ from 'lodash';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { RecordsService } from '../RecordsService';
import { metTriggerCondition } from '../utilities/metTriggerCondition';
import { recordServiceChronicleWithLogger } from '../utilities/serviceChronicle';
import { momentShim as moment } from '../shims/momentShim';
import numeral from 'numeral';
import { hasFieldEditPermission } from './FieldEditPermission';
import {
  RecordHookConfigurationError,
  type RecordHookPreContext,
  validateRecordHookConfiguration,
} from '../services/record-hooks/coordinator';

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

function invalidHookConfiguration(message: string): RBValidationError {
  return new RBValidationError({
    message,
    problemKind: 'processing',
    displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
  });
}

export interface WorkflowTriggersInput {
  chronicle?(info: Record<string, unknown>, errors: unknown[], level: 'debug' | 'info' | 'warn'): void;
  readonly calendarTimeZone?: string;
  dateError?(code: string, path: string): RBValidationError;
  readonly log: ILogger;
  readonly defaultPortal?: string;
  readonly records: LinkRecords & Pick<RecordsService, 'updateMetaInternal'>;
  readonly integrationAudit?: LinkAudit;
  readonly translation: {
    t(key: string, context?: Record<string, unknown>, langCode?: string, brandingName?: string): string;
    tInter(key: string, context?: Record<string, unknown> | null, langCode?: string): string;
  };
  brand(id: string): BrandingModel;
  resolveHook(name: string): unknown;
}

export namespace Services {
  type RecordLike = RecordModel | Record<string, unknown>;
  type UserLike = { username?: string; roles?: Array<{ name: string }> } & Record<string, unknown>;
  type HookFn = (
    oid: string,
    record: RecordLike,
    options: Record<string, unknown>,
    user: UserLike,
    response?: unknown,
    context?: RecordHookPreContext
  ) => Observable<unknown> | Promise<unknown> | RecordLike;

  export class Trigger {
    constructor(protected readonly input: WorkflowTriggersInput) {}
    protected metTriggerCondition = metTriggerCondition;
    protected updateChronicle(
      info: Record<string, unknown>,
      errors: unknown[] = [],
      level: 'debug' | 'info' | 'warn' = 'debug'
    ): void {
      if (this.input.chronicle) return this.input.chronicle(info, errors, level);
      recordServiceChronicleWithLogger(() => this.input.log, info, errors, level);
    }

    public transitionWorkflow(oid: string, record: RecordLike, options: Record<string, unknown>) {
      const triggerCondition = String(_.get(options, 'triggerCondition', ''));

      const compileResult = _.template(triggerCondition, { imports: record })();
      this.updateChronicle({ triggerTransitionConditionMet: compileResult === 'true' });

      if (compileResult === 'true') {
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
        _.set(record, 'metaMetadata.form', _.get(options, 'targetForm', _.get(record, 'metaMetadata.form')) as string);
      }

      return of(record);
    }

    public runHooksSync(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike,
      response?: unknown,
      context?: RecordHookPreContext
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(options, 'hooks');
      if (!descriptor && !('hooks' in options)) return of(record);
      if (!descriptor || !('value' in descriptor) || !Array.isArray(descriptor.value)) {
        throw new RecordHookConfigurationError('Invalid synchronous hook list.');
      }

      // The coordinator checks every declaration, including nested callbacks.
      // Only the direct list participates in this subscription.
      const hooks: Array<{ options?: Record<string, unknown> }> = descriptor.value;
      const bindings = new Map<unknown, (...args: unknown[]) => unknown>();
      validateRecordHookConfiguration({ hooks: { sync: { pre: hooks } } }, ['sync'], hook => {
        // A shared declaration may occur in both the group and a child list.
        const bound = bindings.get(hook);
        if (bound) return bound;
        const operation = this.input.resolveHook(String(_.get(hook, 'function')));
        if (!_.isFunction(operation)) throw new RecordHookConfigurationError('Unregistered synchronous hook.');
        bindings.set(hook, operation);
        return operation;
      });
      const plan = [];
      for (let index = 0; index < hooks.length; index++) {
        const hook = hooks[index];
        const invoke = bindings.get(hook);
        if (!invoke) throw new RecordHookConfigurationError('Missing synchronous hook binding.');
        plan.push({ invoke: invoke as HookFn, options: hook.options });
      }
      this.updateChronicle({ triggerHookCount: plan.length });
      if (!plan.length) return of(record);
      return from(plan).pipe(
        concatMap(({ invoke, options }) => {
          const result = invoke(oid, record, options ?? {}, user, response, context);
          return result === record ? of(record) : (result as Observable<unknown> | Promise<unknown>);
        }),
        last()
      );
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
        const previousRecord = await this.input.records.getMeta(oid);
        for (const fieldDBName of fieldDBNames) {
          const path = _.toPath(fieldDBName);
          const previousData = _.get(previousRecord, path);

          if (previousData != null && String(previousData).trim() != '') {
            _.set(record, path, previousData);
            this.updateChronicle({ triggerRestoredField: true });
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
      const getError = (codeOverride?: string) => {
        const effectiveErrorCode = codeOverride || errorLanguageCode;
        let displayErrorDetail = this.input.translation.t(effectiveErrorCode);
        const displayErrorMeta: Record<string, unknown> = { errorLanguageCode: effectiveErrorCode };
        if (fieldLanguageCode) {
          displayErrorDetail = `${this.input.translation.t(fieldLanguageCode)} ${displayErrorDetail}`;
          displayErrorMeta.fieldLanguageCode = fieldLanguageCode;
        }
        return new RBValidationError({
          message: 'Failed validating field using regex.',
          problemKind: 'validation',
          displayErrors: [
            {
              code: 'field-validation',
              title: effectiveErrorCode.startsWith('@') ? effectiveErrorCode : '@record-save-record-validation-failed',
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

    private addError = (list: Record<string, unknown>[], name: string, label: string, errorLabel: string) => {
      const translatedLabel = this.input.translation.t(label);
      const error = this.input.translation.t(errorLabel);
      list.push({ name, label: translatedLabel, ...(error ? { error } : {}) });
    };

    private checkFields(errorFieldList: unknown[], options: Record<string, unknown>, message = 'Field validation failed.') {
      this.updateChronicle({ triggerValidationFailureCount: errorFieldList.length });
      if (errorFieldList.length) {
        const meta = { errorFieldList, altErrorMessage: _.get(options, 'altErrorMessage', []) };
        throw new RBValidationError({
          message,
          displayErrors: [{ title: 'Validation failed', meta }],
        });
      }
    }

    public async validateFieldsUsingTemplate(oid: string, record: RecordLike, options: Record<string, unknown>) {
      if (this.metTriggerCondition(oid, record as Record<string, unknown>, options) === 'true') {
        const { translation } = this.input;
        const imports = {
          moment,
          numeral,
          _,
          TranslationService: { t: translation.t.bind(translation), tInter: translation.tInter.bind(translation) },
        };
        const source = _.get(options, 'template', '<% return []; %>');
        const template = typeof source === 'string' ? _.template(source, { imports }) : source;
        if (!_.isFunction(template)) throw invalidHookConfiguration('Expected a validation template.');
        const errors: unknown = template({
          oid,
          record,
          options,
          addError: this.addError,
          getErrorMessage: imports.TranslationService.t,
        });
        if (!Array.isArray(errors)) throw invalidHookConfiguration('Validation template must return an array.');
        this.checkFields(errors, options, 'Field validation using template failed.');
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
        const errors: Record<string, unknown>[] = [];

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

          const report = () => this.addError(errors, fieldName, fieldLabel, fieldErrorLabel);
          if (!hasValue(data) && !allowNulls) {
            report();
          } else if (_.isArray(data)) {
            const innerFieldName = String(_.get(field, 'arrayObjFieldDBName', ''));
            for (const row of data) {
              if (!evaluate(row, innerFieldName, trim, allowNulls, regexPattern, caseSensitive)) report();
            }
          } else if (!evaluate(data, '', trim, allowNulls, regexPattern, caseSensitive)) {
            report();
          }
        }
        this.checkFields(errors, options, 'Field map validation using regex failed.');
      }
      return record;
    }

    private async matchingSavedRecord(oid: string, record: RecordLike, unavailableErrorLanguageCode?: string) {
      const saved = await this.input.records.getMeta(oid);
      return checkedSavedRecord(oid, record, saved, key => this.input.translation.t(key), unavailableErrorLanguageCode);
    }

    public async linkChildToParentRecord(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ): Promise<RecordLike> {
      return linkChild(this.input, oid, record, options, user, context);
    }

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

      const saved = await this.matchingSavedRecord(oid, record, unavailableErrorLanguageCode);

      for (const field of fields) {
        const fieldPath = _.toPath(field);
        if (_.has(saved, fieldPath)) {
          _.set(record, fieldPath, structuredClone(_.get(saved, fieldPath)));
        } else {
          _.unset(record, fieldPath);
        }
      }

      return record;
    }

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
          ? await this.matchingSavedRecord(oid, record)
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
      const detail = this.input.translation.t(errorLanguageCode);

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
        const day = normalizeCalendarDateInZone(value, this.input.calendarTimeZone);
        if (!day) {
          if (this.input.dateError) throw this.input.dateError(options.errorCode, path);
          const detail = options.errorCode;
          throw new RBValidationError({
            problemKind: 'validation',
            displayErrors: [{ detail, code: detail.replace(/^@/, ''), source: { pointer: toJsonPointer(path) } }],
          });
        }
        _.set(record, segments, day);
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
      return runRelatedTemplates(this.input, relatedOid, relatedRecord, options, user, this.updateChronicle.bind(this));
    }

    public async requireRelatedRecordEditAccess(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user: UserLike
    ) {
      return readParent(this.input, 'requireEdit', oid, record, options, user);
    }

    public async hydrateFromRelatedRecord(
      oid: string,
      record: RecordLike,
      options: Record<string, unknown>,
      user?: UserLike
    ) {
      return readParent(this.input, 'hydrate', oid, record, options, user);
    }

    public async validateRelatedRecordAccess(
      oid: string,
      record: RecordLike,
      options: LinkOptions,
      user: UserLike,
      _response?: unknown,
      context?: RecordHookPreContext
    ) {
      return validateLink(this.input, oid, record, options, user, context);
    }
  }
}
