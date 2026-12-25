import { createRequire } from 'node:module';
import { get, isEqual, isObject, merge, set, toInteger, toNumber } from 'lodash';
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

export function checkQueryPredicates(service: Service, legacy: Config, registered: Config) {
  const params = legacy.queryParams ?? {};
  const supplied = dictionary();
  const optional: string[] = [];
  if (!object(params) && !(Array.isArray(params) && !params.length)) throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW');
  for (const [name, param] of Object.entries(params)) {
    if (!object(param) || typeof param.path !== 'string' || !param.path)
      throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW');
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
      const actual = service.setParamsInQuery(
        structuredClone(registered.mongoQuery ?? {}) as Record<string, unknown>,
        (registered.queryParams ?? {}) as unknown as Parameters<Service['setParamsInQuery']>[1], sample
      );
      if (!isEqual(actual, expected)) throw new Error();
    }
  } catch {
    throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW');
  } finally {
    Settings.now = now;
    Settings.defaultZone = defaultZone;
  }
}
