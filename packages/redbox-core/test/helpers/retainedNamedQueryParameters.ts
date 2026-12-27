/** Frozen parameter reference from 9e4571eda. No live query service or parameter guard imports. */
import _ from 'lodash';
import { DateTime } from 'luxon';
import { handlebarsCompile } from '@researchdatabox/sails-ng-common';
import { assertNamedQueryPath } from '../../src/persistence/reference/NamedQueryExecution';
import type { NamedQueryParam } from '../../src/config/namedQuery.config';
import { NamedQueryExecutionBudget, NamedQueryAssistanceError } from '../../src/utilities/NamedQueryPreview';
import { NamedQueryPreviewOutputLimitError, renderNamedQueryPreviewTemplate } from '../../src/utilities/NamedQueryPreviewTemplate';

/** Safe refusal for request values that could become Mongo query syntax. */
class NamedQueryParameterError extends Error {
  readonly status = 400;
}

const comparisonAliases = ['>', '>=', '<', '<=', '!=', 'in', 'nin'];
const literalOperandOperators = new Set([
  '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', ...comparisonAliases,
]);
const namedQueryModifiers = new Set([...comparisonAliases, 'contains', 'startsWith', 'endsWith', 'like']);

// Waterline also accepts these aliases on paths that use its criteria directly.
const legacyWaterlineModifiers = new Set([
  'lessThan', 'lessThanOrEqual', 'greaterThan', 'greaterThanOrEqual', 'not', '!', '!==',
]);

function isNamedQueryOperator(key: string): boolean {
  return key.startsWith('$') || namedQueryModifiers.has(key);
}

function assertNamedQueryParameterSafe(
  name: string,
  definition: { readonly type?: string; readonly queryType?: string },
  value: unknown
): void {
  const structured = definition.type === 'object' || definition.type === 'array';
  if (structured && literalOperandOperators.has(definition.queryType ?? '')) return;
  const pending = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const input = pending.pop();
    if (input === null || typeof input !== 'object' || seen.has(input)) continue;
    seen.add(input);
    if (!structured) throw new NamedQueryParameterError(`${name} contains an unsafe query parameter`);
    for (const [key, item] of Object.entries(input)) {
      if (isNamedQueryOperator(key) || legacyWaterlineModifiers.has(key) || key.includes('.')) {
        throw new NamedQueryParameterError(`${name} contains an unsafe query parameter`);
      }
      pending.push(item);
    }
  }
}
const parseSerializedValue = <T>(input: unknown, fallback: T): T => {
  if (typeof input === 'string') {
    if (input.length === 0) {
      return fallback;
    }
    try {
      return JSON.parse(input) as T;
    } catch (_error) {
      return fallback;
    }
  }

  if (input === undefined || input === null) {
    return fallback;
  }

  return input as T;
};

const parseObjectParamValue = (queryParamKey: string, value: unknown): Record<string, unknown> => {
  const parsed = parseSerializedValue<unknown>(value, undefined);
  if (_.isPlainObject(parsed)) {
    return parsed as Record<string, unknown>;
  }
  throw new NamedQueryParameterError(`${queryParamKey} must be a valid JSON object`);
};

const containsOperatorKey = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(containsOperatorKey)
    : _.isPlainObject(value) &&
      Object.entries(value as Record<string, unknown>).some(([key, item]) => key.startsWith('$') || containsOperatorKey(item));
enum DataType {
  Date = 'date',
  Number = 'number',
  String = 'string',
  Boolean = 'boolean',
  Array = 'array',
  Object = 'object',
}

enum NamedQueryWhenUndefinedOptions {
  defaultValue = 'defaultValue',
  ignore = "ignore"
}

enum NamedQueryFormatOptions {
  days = 'days',
  ISODate = 'ISODate'
}

type QueryParameterDefinition = NamedQueryParam;

export class RetainedNamedQueryParameters {
    static parameter(values: NamedQueryParam): NamedQueryParam {
      return { ...values };
    }

    private updateChronicle(_info: unknown, _errors?: unknown[]) {}
    private getMongoQueryValue(mongoQuery: Record<string, unknown>, path: string): unknown {
      return Object.prototype.hasOwnProperty.call(mongoQuery, path) ? mongoQuery[path] : _.get(mongoQuery, path);
    }

    private setMongoQueryValue(mongoQuery: Record<string, unknown>, path: string, value: unknown): void {
      if (path.includes('.')) {
        mongoQuery[path] = value;
      } else {
        _.set(mongoQuery, path, value);
      }
    }

    private unsetMongoQueryValue(mongoQuery: Record<string, unknown>, path: string): void {
      if (Object.prototype.hasOwnProperty.call(mongoQuery, path)) {
        delete mongoQuery[path];
      } else {
        _.unset(mongoQuery, path);
      }
    }

    private unsetIgnoredQueryParameter(mongoQuery: Record<string, unknown>, queryParam: QueryParameterDefinition): void {
      const existing = this.getMongoQueryValue(mongoQuery, queryParam.path);
      if (queryParam.type === DataType.Date && queryParam.queryType && _.isPlainObject(existing)) {
        // Date bounds can share a path. Remove only this parameter's comparison,
        // retaining supplied sibling bounds and unrelated static operators.
        const remaining = _.omit(existing as Record<string, unknown>, queryParam.queryType);
        if (!_.isEmpty(remaining)) {
          this.setMongoQueryValue(mongoQuery, queryParam.path, remaining);
          return;
        }
      }
      this.unsetMongoQueryValue(mongoQuery, queryParam.path);
    }
    setParamsInQuery(mongoQuery: Record<string, unknown>, queryParams: Record<string, QueryParameterDefinition>, paramMap: Record<string, unknown>, budget?: NamedQueryExecutionBudget, literalParameters = false) {
      for (const [name, definition] of Object.entries(queryParams)) {
        try {
          assertNamedQueryPath(definition.path);
        } catch (error) {
          if (budget) throw new NamedQueryAssistanceError('PREVIEW_UNSAFE_QUERY', 422);
          throw error;
        }
        assertNamedQueryParameterSafe(name, definition, paramMap[name]);
      }
      for (const queryParamKey in queryParams) {
        let value = paramMap[queryParamKey];
        const queryParam: QueryParameterDefinition = queryParams[queryParamKey];

        if (_.isUndefined(value) && queryParam.required === true) {
          throw Error(`${queryParamKey} is a required parameter`);
        }

        if (_.isUndefined(value)) {
          if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.ignore) {
            this.unsetIgnoredQueryParameter(mongoQuery, queryParam);
            continue;
          }

          if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.defaultValue) {
            value = queryParam.defaultValue;
          }
        }

        if (queryParam.template !== undefined && !_.isEmpty(queryParam.template)) {
          value = this.runTemplate(queryParam.template, { value: value, queryParams: queryParams, paramMap: paramMap }, budget);
          if (budget?.outputTruncated) return mongoQuery;
        }

        // Validate the evaluated template result, including values selected from
        // undeclared request parameters, before coercion can hide its shape.
        const primitive = (item: unknown): boolean => item == null ||
          ['string', 'number', 'boolean', 'undefined'].includes(typeof item);
        if (literalParameters && !(primitive(value) ||
          (queryParam.type === DataType.Array && Array.isArray(value) && value.every(primitive)))) {
          throw new Error('Relation parameters must be literal values of the declared type');
        }

        if (queryParam.type == DataType.Array) {
          if (!_.isUndefined(value) && !Array.isArray(value)) {
            if (typeof value === 'string') {
              const trimmed = value.trim();
              if (trimmed === '') {
                value = [];
              } else if (trimmed.startsWith('[')) {
                const parsed = parseSerializedValue<unknown[]>(trimmed, [value]);
                value = Array.isArray(parsed) ? parsed : [value];
              } else {
                value = [value];
              }
            } else {
              value = value !== null && value !== '' ? [value] : [];
            }
          }
        }

        if (queryParam.type == DataType.Object && !_.isUndefined(value)) {
          value = parseObjectParamValue(queryParamKey, value);
        }

        // Check decoded operands before scalar coercion or operator wrapping.
        assertNamedQueryParameterSafe(queryParamKey, queryParam, value);
        // Keep rejecting Mongo operator documents even in configured array operands.
        if (Array.isArray(value) && value.some(containsOperatorKey)) {
          throw new NamedQueryParameterError(`${queryParamKey} contains an unsafe query parameter`);
        }

        if (queryParam.type == DataType.Number) {
          if (!_.isUndefined(value) && value !== null && value !== '') {
            value = _.toNumber(value)
          }
        }

        if (queryParam.type == DataType.Boolean) {
          if (!_.isUndefined(value)) {
            if (typeof value === 'string') {
              value = value.toLowerCase() === 'true';
            } else {
              value = Boolean(value);
            }
          }
        }

        if (literalParameters && value != null) {
          const type = queryParam.type || DataType.String;
          const valid = type === DataType.String ? typeof value === 'string' :
            type === DataType.Number ? typeof value === 'number' && Number.isFinite(value) :
            type === DataType.Boolean ? typeof value === 'boolean' :
            type === DataType.Array ? Array.isArray(value) && value.every(primitive) :
            type === DataType.Date ? typeof value === 'string' ||
              (queryParam.format === NamedQueryFormatOptions.days && typeof value === 'number' && Number.isFinite(value)) : false;
          if (!valid) throw new Error('Relation parameters must be literal values of the declared type');
        }

        if (
          queryParam.type != DataType.Date &&
          queryParam.queryType !== undefined && !_.isEmpty(queryParam.queryType)
        ) {
          const query: Record<string, unknown> = {}
          if (value != undefined || (value == undefined && queryParam.whenUndefined != NamedQueryWhenUndefinedOptions.ignore)) {
            query[queryParam.queryType] = value;
            value = query;
          }
        }

        if (queryParam.type == DataType.Date) {
          if (queryParam.queryType !== undefined && !_.isEmpty(queryParam.queryType)) {
            const query: Record<string, unknown> = {};
            if (queryParam.format == NamedQueryFormatOptions.days && !_.isUndefined(value)) {
              let days = _.toInteger(value);
              let nowDateAddOrSubtract = DateTime.local();
              if (days > 0) {
                //Going forward in time X number of days
                nowDateAddOrSubtract = nowDateAddOrSubtract.plus({ days: days });
              } else if (days < 0) {
                //This "additional" step makes the code self explanatory
                days = days * -1;
                //Going backwards in time X number of days
                nowDateAddOrSubtract = nowDateAddOrSubtract.minus({ days: days });
              }
              value = nowDateAddOrSubtract.toISO();
            }

            query[queryParam.queryType] = value;
            value = query;
          }
        }

        if (value == undefined && queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.ignore) {
          this.unsetIgnoredQueryParameter(mongoQuery, queryParam);
        } else {
          const existingValue = this.getMongoQueryValue(mongoQuery, queryParam.path)
          if (_.isPlainObject(existingValue) && _.isPlainObject(value)) {
            _.merge(value, existingValue);
          }
          this.setMongoQueryValue(mongoQuery, queryParam.path, value);
        }
      }
      return mongoQuery;
    }

    runTemplate(templateOrPath: string, variables: Record<string, unknown>, budget?: NamedQueryExecutionBudget): unknown {
      const templateVars = { ...variables };

      if (templateOrPath && templateOrPath.indexOf('{{') != -1) {
        try {
          if (budget) return renderNamedQueryPreviewTemplate(templateOrPath, templateVars, budget.remainingOutputBytes());
          const compiledTemplate = handlebarsCompile(templateOrPath, { noEscape: true });
          return compiledTemplate(templateVars);
        } catch (err) {
          if (budget && (err instanceof NamedQueryPreviewOutputLimitError || err instanceof RangeError)) {
            budget.outputTruncated = true;
            return undefined;
          }
          if (budget) {
            // A helper can include draft or record values in any part of its exception.
            this.updateChronicle({ namedQueryTemplateOutcome: 'failed' });
            throw new NamedQueryAssistanceError('ASSISTANCE_UNAVAILABLE', 500);
          }
          this.updateChronicle({ namedQueryTemplateOutcome: 'failed' }, [err]);
          throw err;
        }
      }
      return _.get(templateVars, templateOrPath);
    }
}
