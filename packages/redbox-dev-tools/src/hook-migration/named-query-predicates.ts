import { createRequire } from 'node:module';
import { escapeRegExp, get, isEqual, isObject, merge, set, toInteger, toNumber } from 'lodash';
import { checkRecordOperand } from './named-query-subset';
import { Blocked } from './bootstrap';
import type { Runtime } from './convert';
import { Config, dictionary, lookup, object } from './static-config';

type Service = InstanceType<Runtime['NamedQueryService']['Services']['NamedQueryService']>;
const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
const instant = Date.UTC(2025, 0, 15, 12);

// Port of v4.6.1 typescript/api/services/NamedQueryService.setParamsInQuery.
// Only interpolate the static paths accepted by namedQueries. Never compile
// hook-provided lodash templates or execute the snapshot's service.
function legacyPredicate(query: Config, params: Config, sample: Config) {
  const predicate = structuredClone(query);
  for (const [name, raw] of Object.entries(params)) {
    const param = raw as Config;
    const path = param.path as string;
    let value = sample[name];
    if (value == null && param.required === true) throw new Error();
    if (param.template) {
      if (typeof param.template !== 'string') throw new Error();
      const context = { value, queryParams: params, paramMap: sample };
      value = param.template.includes('<%') ? param.template.replace(/<%=\s*([\w.]+)\s*%>/g,
        (_, key: string) => String(lookup(context, key.split('.')) ?? '')) : lookup(context, param.template.split('.'));
    }
    if (param.type === 'number') value = toNumber(value);
    const operator = param.queryType;
    if (typeof operator === 'string' && operator && (param.type === 'string' || param.type === 'date')) {
      if (value === undefined && param.whenUndefined === 'defaultValue') value = param.defaultValue;
      if (param.type === 'date' && param.format === 'days')
        value = load('moment').utc(instant).add(toInteger(value), 'days').toISOString();
      if (param.type === 'date' || value != null || param.whenUndefined !== 'ignore') value = { [operator]: value };
    }
    if (value == null && param.whenUndefined === 'ignore') delete predicate[path];
    else {
      const previous = get(predicate, path);
      if (isObject(previous) && isObject(value)) merge(value, previous);
      set(predicate, path, value);
    }
  }
  return predicate;
}

// Waterline normalize-constraint and sails-mongo 2.1.2 build-mongo-where-clause.
// Keep implicit conjunctions as one dictionary, like the native v5 builder.
// Unsupported modifiers must not silently become literal document matches.
const operators = new Map(Object.entries({
  '<': '$lt', '<=': '$lte', '>': '$gt', '>=': '$gte', '!=': '$ne', in: '$in', nin: '$nin',
  lessThan: '$lt', lessThanOrEqual: '$lte', greaterThan: '$gt', greaterThanOrEqual: '$gte',
  not: '$ne', '!': '$ne', '!==': '$ne',
}));

function waterlineFilter(predicate: Config): Config {
  const filter = dictionary();
  for (const [field, criterion] of Object.entries(predicate)) {
    if (['$or', '$and', '$nor'].includes(field)) {
      if (!Array.isArray(criterion) || !criterion.every(object)) throw new Error();
      filter[field] = criterion.map(waterlineFilter);
    } else if (field === 'or' || field === 'and') {
      if (!Array.isArray(criterion) || !criterion.every(object)) throw new Error();
      filter['$' + field] = criterion.map(waterlineFilter);
    } else if (Array.isArray(criterion)) filter[field] = { $in: criterion };
    else if (!object(criterion)) {
      checkRecordOperand(field, criterion);
      filter[field] = criterion;
    }
    else {
      const constraint = dictionary();
      for (const [operator, operand] of Object.entries(criterion)) {
        if (Array.isArray(operand)) operand.forEach(item => checkRecordOperand(field, item));
        else checkRecordOperand(field, operand);
        if (['startsWith', 'endsWith', 'contains', 'like'].includes(operator)) {
          if (typeof operand !== 'string') throw new Error();
          const escaped = escapeRegExp(operand);
          const pattern = operator === 'like' ? escaped.replace(/(^|[^\\])%/g, '$1.*').replace(/\\%/g, '%')
            : (operator === 'startsWith' ? '' : '.*') + escaped + (operator === 'endsWith' ? '' : '.*');
          constraint.$regex = '^' + pattern + '$';
          continue;
        }
        const native = operator.startsWith('$') ? operator : operators.get(operator);
        if (!native || (['$in', '$nin'].includes(native) && !Array.isArray(operand))) throw new Error();
        constraint[native === '$ne' && Array.isArray(operand) ? '$nin' : native] = operand;
      }
      filter[field] = constraint;
    }
  }
  return filter;
}

// v5 expresses date bounds as comparisons between converted instants. Extract
// the actual field, operator and literal so UTC bounds compare across formats.
function comparableFilter(native: Config): Config {
  if (!Array.isArray(native.$and) || lookup(native.$and[1], ['$expr']) === undefined) return native;
  const [filter, expr] = native.$and;
  const comparisons = lookup(expr, ['$expr', '$and']);
  if (native.$and.length !== 2 || !object(filter) || !Array.isArray(comparisons)) throw new Error();
  for (const comparison of comparisons) {
    const field = lookup(comparison, ['$let', 'vars', 'stored', '$convert', 'input']);
    const bound = lookup(comparison, ['$let', 'vars', 'bound', '$convert', 'input', '$literal']);
    const condition = lookup(comparison, ['$let', 'in', '$and', '2']);
    if (typeof field !== 'string' || !field.startsWith('$') || !object(condition)) throw new Error();
    const [op] = Object.keys(condition);
    if (!isEqual(condition[op], ['$$stored', '$$bound'])) throw new Error();
    const path = field.slice(1);
    if (op === '$eq') filter[path] = bound;
    else {
      const constraints = filter[path] ?? dictionary();
      if (!object(constraints)) throw new Error();
      constraints[op] = bound;
      filter[path] = constraints;
    }
  }
  return filter;
}

export function checkQueryPredicates(service: Service, legacy: Config, registered: Config) {
  const params = legacy.queryParams ?? {};
  const supplied = dictionary();
  const optional: string[] = [];
  if (!object(params) && !(Array.isArray(params) && !params.length)) throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Legacy and native predicates must agree for supplied and omitted parameters');
  for (const [name, param] of Object.entries(params)) {
    if (!object(param) || typeof param.path !== 'string' || !param.path)
      throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Legacy and native predicates must agree for supplied and omitted parameters');
    supplied[name] = param.type === 'boolean' ? 'true' : param.type === 'object' ? '{}' : '2025';
    if (!param.required) optional.push(name);
  }
  // The synchronous service calls DateTime.local(). Restore its own Luxon
  // instance even on validation failure. Moment receives the same UTC instant.
  const { Settings } = load('luxon');
  const { now, defaultZone } = Settings;
  try {
    Settings.now = () => instant;
    Settings.defaultZone = 'utc';
    const cases = [[], ...optional.map(key => [key])];
    if (optional.length > 1) cases.push(optional);
    for (const omitted of cases) {
      const sample = { ...supplied };
      for (const key of omitted) delete sample[key];
      const expected = legacyPredicate((legacy.mongoQuery ?? {}) as Config, params as Config, sample);
      const definitions = (registered.queryParams ?? {}) as unknown as Parameters<Service['setParamsInQuery']>[1];
      const actual = service.setParamsInQuery(
        structuredClone(registered.mongoQuery ?? {}) as Record<string, unknown>,
        definitions, sample
      );
      if (!isEqual(actual, expected)) throw new Error();
      // Only record queries bypass Waterline in the v5 execution path.
      if (registered.collectionName === 'record') {
        const flattened = service['flattenDeepTargetCriteria'](actual);
        const native = service['toNativeMongoCriteria'](flattened, definitions);
        if (!isEqual(waterlineFilter(expected), comparableFilter(native as Config))) throw new Error();
      }
    }
  } catch (error) {
    if (error instanceof Blocked) throw error;
    throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Legacy and native predicates must agree for supplied and omitted parameters');
  } finally {
    Settings.now = now;
    Settings.defaultZone = defaultZone;
  }
}
