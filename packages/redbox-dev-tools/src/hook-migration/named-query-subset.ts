import { isEqual } from 'lodash';
import { Blocked } from './bootstrap';
import type { Runtime } from './convert';
import { Config, Value, object } from './static-config';

type Service = InstanceType<Runtime['NamedQueryService']['Services']['NamedQueryService']>;
const comparisons = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$regex']);
const lists = new Set(['$in', '$nin']);
const logical = new Set(['$and', '$or', '$nor']);
// Record.js attributes from @researchdatabox/sails-hook-redbox-storage-mongo
// 1.4.10 (v4.6.1). JSON deep targets bypass Waterline scalar coercion.
const recordAttributes = new Map(Object.entries({
  redboxOid: 'string', harvestId: 'string', dateCreated: 'string', lastSaveDate: 'string',
  metadata: 'json', metaMetadata: 'json', workflow: 'json', authorization: 'json',
}));

export function checkRecordOperand(path: string, operand: Value) {
  const [root, ...tail] = path.split('.');
  const type = recordAttributes.get(root);
  if (type === 'json') return;
  if (!type || tail.length) review('Unknown v4 record field or invalid deep target');
  if (typeof operand !== type) review('Record filter operand would be coerced by v4 Waterline');
}

function review(reason: string): never {
  throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW ' + reason);
}

function field(path: Value): string {
  if (typeof path !== 'string' || !path.split('.').every(part => /^[a-zA-Z_]\w*$/.test(part) &&
      !Object.hasOwn(Object.prototype, part) && part !== 'prototype') ||
      ['id', '_id', 'or', 'and'].includes(path.split('.')[0]))
    review('Use explicit stored field paths without Waterline identifiers or logical aliases');
  return path;
}

function scalar(value: Value) {
  return value === null || ['number', 'string', 'boolean'].includes(typeof value);
}

function filter(criteria: Value) {
  if (!object(criteria)) review('Expected a Mongo filter object');
  for (const [key, value] of Object.entries(criteria)) {
    if (logical.has(key)) {
      if (!Array.isArray(value) || !value.length) review('Expected nonempty logical filter branches');
      value.forEach(filter);
      continue;
    }
    field(key);
    if (scalar(value)) continue;
    if (!object(value) || !Object.keys(value).length) review('Use explicit Mongo operators instead of array shorthand');
    for (const [op, operand] of Object.entries(value)) {
      if (lists.has(op) && Array.isArray(operand) && operand.every(scalar)) continue;
      if (op === '$options' && typeof value.$regex === 'string' && typeof operand === 'string' && /^[imsx]*$/.test(operand)) continue;
      if (comparisons.has(op) && (op === '$regex' ? typeof operand === 'string' : scalar(operand))) continue;
      review('Unsupported Mongo operator or operand in mongoQuery');
    }
  }
}

// Called only for projected definitions. Unselected snapshot queries remain evidence.
export function normalizeQuery(service: Service, query: Config) {
  const properties = ['source', 'name', 'description', 'collectionName', 'brandIdFieldPath', 'resultObjectMapping',
    'mongoQuery', 'queryParams', 'sort', 'expandRelations', 'relatedRecordFilters'];
  if (Object.keys(query).some(key => !properties.includes(key)) || (query.source && query.source !== 'database') ||
      query.expandRelations || (query.relatedRecordFilters && (!Array.isArray(query.relatedRecordFilters) || query.relatedRecordFilters.length)))
    review('Only standalone database queries are supported');
  if (query.brandIdFieldPath) field(query.brandIdFieldPath);
  if (query.queryParams !== undefined && !object(query.queryParams) &&
      !(Array.isArray(query.queryParams) && !query.queryParams.length)) review('Expected named parameter definitions');
  if (query.resultObjectMapping !== undefined && !object(query.resultObjectMapping)) review('Expected named result mappings');
  if (query.mongoQuery !== undefined) filter(query.mongoQuery);
  for (const param of Object.values(query.queryParams ?? {})) {
    if (!object(param) || typeof param.type !== 'string' || !['string', 'number', 'date'].includes(param.type) ||
        Object.keys(param).some(key => !['type', 'path', 'required', 'queryType', 'whenUndefined', 'template', 'format'].includes(key)))
      review('Unsupported parameter definition or default');
    field(param.path);
    if (param.required !== undefined && typeof param.required !== 'boolean') review('Expected a boolean required flag');
    if (param.whenUndefined !== undefined && param.whenUndefined !== 'ignore') review('Unsupported missing-parameter behavior');
    if (param.template !== undefined && (typeof param.template !== 'string' || !param.template.includes('{{')))
      review('Expected a static parameter interpolation');
    if (param.required !== true && param.whenUndefined !== 'ignore') review('Optional parameters must explicitly set whenUndefined to ignore');
    if (param.queryType !== undefined && (typeof param.queryType !== 'string' || !comparisons.has(param.queryType))) review('Use a supported native Mongo comparison operator');
    if (param.format !== undefined && !['days', 'ISODate'].includes(String(param.format))) review('Unsupported parameter format');
  }
  for (const mapping of Object.values(query.resultObjectMapping ?? {})) {
    if (typeof mapping !== 'string') review('Expected a string result mapping');
    const paths = mapping.includes('{{') ? Array.from(mapping.matchAll(/\{\{([\w.]+)\}\}/g), match => match[1])
      : [mapping];
    for (const path of paths) {
      const [source, root] = field(path).split('.');
      if (source !== 'record' || !root || root === 'id' || root === '_id' || (query.collectionName === 'record' && !recordAttributes.has(root)))
        review('Result mapping must reference a stored field such as record.redboxOid or record.metadata.title');
    }
  }
  if (query.sort === undefined) return;
  if (!Array.isArray(query.sort))
    review('v4.6.1 ignored non-array sorts. Remove sort to preserve the original query order.');
  if (!query.sort.length) return;
  const expected = new Map<string, number>();
  for (const entry of query.sort) {
    const match = typeof entry === 'string' && /^([\w.]+)\s+(ASC|DESC)$/i.exec(entry.trim());
    const pairs = match ? [[match[1], match[2].toUpperCase()]] : object(entry) ? Object.entries(entry) : [];
    if (!pairs.length) review('Expected a field ASC or field DESC sort');
    for (const [key, direction] of pairs) {
      const name = field(key);
      if (expected.has(name) || ![1, -1, 'ASC', 'DESC'].includes(direction as string | number))
        review('Sort fields must be unique with direction ASC, DESC, 1 or -1');
      expected.set(name, direction === 'DESC' || direction === -1 ? -1 : 1);
    }
  }
  // The service accepts direction labels and builds the numeric Mongo sort.
  const sort = Array.from(expected, ([key, direction]) => ({ [key]: direction === 1 ? 'ASC' as const : 'DESC' as const }));
  if (!isEqual(Object.entries(service['toNativeMongoSort'](sort)), [...expected])) review('Native Mongo sort differs');
  query.sort = sort;
}
