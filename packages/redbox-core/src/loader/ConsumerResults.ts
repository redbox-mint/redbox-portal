import { compareCells, validateConsumer, type ReportPair } from './ConsumerOutput';
import { legacyQuery } from './V4NamedQuery';
import { cloneDeep, get, isEqual, isPlainObject, unset } from 'lodash';
import type { Collection, Db, Document } from 'mongodb';
import type { UpgradeRule } from './ReviewedUpgrade';
import { auditPaths } from './ConsumerPaths';

// Only this error type may pass through the migration's redaction boundary.
export class ConsumerDifference extends Error {
  constructor(reason: string, path?: string, oldCount?: number, newCount?: number) {
    super(
      newCount === undefined
        ? 'CONSUMER_REVIEW ' + reason
        : 'CONSUMER_REVIEW ' + reason + ' on ' + path + ' (v4 ' + oldCount + ', v5 ' + newCount + ')'
    );
  }
}

const fieldPath = /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/;

function checkOperator(path: string, op: unknown) {
  if (!fieldPath.test(path)) throw new ConsumerDifference('unsupported query path');
  if (op === 'contains') throw new ConsumerDifference('contains on ' + path + ' is case-insensitive in v5');
  if (op === 'startsWith' || op === 'endsWith')
    throw new ConsumerDifference(op + ' on ' + path + ' has no native v5 translation');
  if (typeof op !== 'string' || !['>=', '<=', '>', '<', '!='].includes(op))
    throw new ConsumerDifference('unsupported query operator on ' + path);
}

function checkCriteria(criteria: Document) {
  if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria))
    throw new ConsumerDifference('unsupported query criteria');
  for (const [path, value] of Object.entries(criteria)) {
    if (['$and', '$or', 'and', 'or'].includes(path)) {
      if (!Array.isArray(value) || !value.length) throw new ConsumerDifference('invalid logical criteria');
      for (const branch of value) checkCriteria(branch);
      continue;
    }
    if (!fieldPath.test(path)) throw new ConsumerDifference('unsupported query path or operator');
    if (value === null || typeof value !== 'object') continue;
    if (Array.isArray(value) || !Object.keys(value).length)
      throw new ConsumerDifference('unsupported criterion on ' + path);
    for (const [operator, operand] of Object.entries(value)) {
      checkOperator(path, operator);
      if (operand === null || typeof operand === 'object')
        throw new ConsumerDifference('unsupported operand on ' + path);
    }
  }
}

export function checkQueryDefinition(row: Document) {
  const read = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);
  checkSemantics(read(row.queryParams || {}));
  checkCriteria(read(row.mongoQuery ?? {}));
  const sort = read(row.sort || []);
  if (!Array.isArray(sort)) throw new ConsumerDifference('unsupported query sort');
  for (const entry of sort) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.keys(entry).length)
      throw new ConsumerDifference('unsupported query sort');
    for (const [field, direction] of Object.entries(entry))
      if (!fieldPath.test(field) || (direction !== 'ASC' && direction !== 'DESC'))
        throw new ConsumerDifference('unsupported sort field or direction');
  }
}

// Compare the pinned Waterline adapter in V4NamedQuery with v5's
// setParamsInQuery and toNativeMongoCriteria before looking for witnesses.
export function checkSemantics(parameters: Document) {
  for (const p of Object.values(parameters)) {
    if (typeof p.path !== 'string' || !fieldPath.test(p.path)) throw Error();
    const block = (cause: string) => {
      throw new ConsumerDifference(cause);
    };
    const op = p.queryType;
    if (op !== undefined && op !== '') checkOperator(p.path, op);
    if (p.type === 'date') block('date on ' + p.path + ' compares instants in v5');
    if (p.type !== 'string') block('parameter coercion on ' + p.path + ' requires review');
    if (!p.required && p.whenUndefined === 'defaultValue' && (!op || p.defaultValue == null))
      block('default or null handling differs on ' + p.path);
    if (!p.required && !['ignore', 'defaultValue'].includes(p.whenUndefined))
      block('missing value handling requires review on ' + p.path);
  }
}

const DAY = 86400000;
// Both adapters compare these string parameters lexicographically. Shift
// the local calendar date, retaining the exact offset and fractional precision.
// Converting to UTC could move a boundary inside the stored string range.
export function dateValue(value: string) {
  // v4.6.1 angular-legacy/shared/form/field-simple.ts DateTime.formatValue
  // delegates to Moment with configurable valueFormat (default YYYY-MM-DD).
  // Accept local minute/second precision as well as Moment's zoned output.
  const iso =
    /^(\d{4}-\d{2}-\d{2})([T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(
      value
    );
  if (!iso || !Number.isFinite(Date.parse(iso[1]))) return;
  const time = Date.parse(iso[1]);
  const format = (t: number) => {
    const date = new Date(t).toISOString();
    if (date[0] === '+' || date[0] === '-') throw Error('CONSUMER_REVIEW');
    return date.slice(0, 10) + (iso[2] ?? '');
  };
  if (format(time) !== value) return;
  return { time, format };
}

// Under Mongo simple collation a proper prefix precedes the first
// nonempty string and any extension follows the last, even for Unicode.
export function textRangeBound(operator: string, first: string, last: string) {
  if (operator === '>') return Array.from(first).slice(0, -1).join('');
  if (operator === '<') return last + '~';
  return operator === '>=' ? first : last;
}

// Use evenly spaced indexes into the mixed-radix product. This includes
// both endpoints and avoids exhausting the budget on the last axis.
export function* parameterGrid(axes: Map<string, (string | undefined)[]>) {
  const size = [...axes.values()].reduce((n, axis) => n * BigInt(axis.length), 1n);
  const count = size > 32n ? 32n : size;
  for (let i = 0n; i < count; i++) {
    let index = count === 1n ? 0n : (i * (size - 1n)) / (count - 1n);
    const entries: [string, string][] = [];
    for (const [name, axis] of axes) {
      const value = axis[Number(index % BigInt(axis.length))];
      index /= BigInt(axis.length);
      if (value !== undefined) entries.push([name, value]);
    }
    yield Object.fromEntries(entries);
  }
}

// Begin with the unbound query. Operator objects here are static, even
// when a synthetic parameter will use the same field. Omit the synthetic
// operator at binding time and clear only scalar placeholders it replaces.
export function coverageInputs(config: Document, params: Document, ranges: Set<string>) {
  const criteria = cloneDeep(config.mongoQuery);
  const definitions = cloneDeep(config.queryParams);
  const values = { ...params };
  const exposed = [...ranges].filter(key => params[key] !== undefined);
  for (const key of exposed) {
    const { path } = definitions[key];
    if (!isPlainObject(get(criteria, path))) unset(criteria, path);
    delete definitions[key];
    delete values[key];
  }
  return { criteria, definitions, values, exposed };
}

// Compare pre-write documents to live results. Keep a stable
// tie breaker for pagination, including queries without a configured sort.
export async function verifyResults(
  storage: Db,
  table: string,
  query: Document,
  original: Document,
  reports: ReportPair[],
  rules: UpgradeRule[],
  originals: Collection
) {
  const { Services, readNamedQueryConfig } = require('../services/NamedQueryService');
  const { Services: reportServices } = require('../services/ReportsService');
  const service = new Services.NamedQueryService();
  const records = storage.collection(table);
  service.getModel = () => ({ native: (cb: Function) => cb(null, records) });
  service.updateChronicle = () => {};
  for (const row of [original, query]) checkQueryDefinition(row);
  for (const rule of rules) validateConsumer(query, original, rule);
  // Optional fields can occur on different rows, pages or parameter combinations.
  // Even a context without moves needs at least one matching record.
  const uncovered = new Map(rules.map(rule => [rule, new Set(rule.moves.map(move => move.target))]));
  const config = readNamedQueryConfig(query);
  const legacy = await legacyQuery(records, originals, original);
  const priorSort = typeof original.sort === 'string' ? JSON.parse(original.sort || '[]') : original.sort;
  const brand = { id: String(query.branding) };

  for (const { moves } of rules)
    for (const { source, target } of moves) {
      if (rules.some(r => !r.moves.some(m => m.source === source && m.target === target))) {
        // A single stored path cannot address different keys across contexts.
        auditPaths(query, target);
        for (const report of reports) auditPaths(report.after, target);
        if (source === 'title' || query.titleMetadataKey === target) throw Error();
      }
    }
  const stable = (sort: Document[] = []) =>
    sort.some(s => Object.hasOwn(s, 'redboxOid')) ? sort : [...sort, { redboxOid: 'ASC' }];
  async function compare(bound: Document, selected?: ReportPair, direction?: string) {
    const renderer = new reportServices.Reports();
    // Conversion sets the legacy dateRange parameter name in place.
    const report = selected ? renderer.convertLegacyReport(cloneDeep(selected.after)) : undefined;
    const differences = new Map<string, number>();
    let valueMismatch = false;
    renderer.getReportModel = () => ({ findOne: () => ({ exec: (cb: Function) => cb(null, cloneDeep(report)) }) });
    const perform = (input: Document, params: Document, b: Document, start: number, size: number) =>
      service.performNamedQueryFromConfig({ ...input, sort: stable(input.sort) }, params, b, start, size);
    renderer.getNamedQueryService = () => ({
      getNamedQueryConfig: async () => config,
      performNamedQueryFromConfig: perform,
    });
    const requestValues = { ...bound };
    for (const filter of report?.filter ?? []) {
      if (filter.type === 'date-range' && filter.database) {
        requestValues[filter.paramName + '_fromDate'] = bound[filter.database.fromProperty];
        requestValues[filter.paramName + '_toDate'] = bound[filter.database.toProperty];
      }
    }
    const req = {
      param: (key: string) =>
        key === 'sortField' ? 'title' : key === 'sortDirection' ? direction : requestValues[key],
    };
    const params = report ? renderer.buildNamedQueryParamMap(req, cloneDeep(report)) : bound;
    const title = report?.columns.some((c: Document) => c.property === 'title' && !c.hide && !c.multivalue);
    const order = title ? [{ 'metadata.title': direction!.toUpperCase() }] : priorSort;
    // Independently count the eligible rows with the range predicates
    // removed. Matching v4 and v5 omissions must not pass verification.
    let expected: Document | undefined;
    let remaining = 0;
    if (bound === full && ranges.size) {
      const { criteria, definitions, values, exposed } = coverageInputs(config, params, ranges);
      service.setParamsInQuery(criteria, definitions, values);
      const fixed = service.toNativeMongoCriteria(service.flattenDeepTargetCriteria(criteria), definitions);
      const populated = exposed.map(key => ({ [config.queryParams[key].path]: { $exists: true, $nin: [null, ''] } }));
      expected = { $and: [eligible, fixed, ...populated] };
      remaining = await records.countDocuments(expected);
    }
    let offset = 0;
    do {
      const baseline = await legacy(params, brand, offset, 100, stable(order));
      const page = report
        ? await renderer.getResults(brand, report.name, req, offset, 100)
        : await perform(config, params, brand, offset, 100);
      const total = report ? page.total : page.summary.numFound;
      const mismatch = (reason: string): never => {
        throw new ConsumerDifference(reason, 'redboxOid', baseline.summary.numFound, total);
      };
      if (total !== baseline.summary.numFound || page.records.length !== baseline.records.length)
        mismatch('result count');
      if (expected && page.records.length) {
        const ids = page.records.map((r: Document) => r.oid);
        remaining -= await records.countDocuments({ ...expected, redboxOid: { $in: ids } });
      }
      if (!report && !Object.keys(bound).length && !isEqual(query.sort, original.sort) && total < 2)
        throw Error('CONSUMER_REVIEW');
      // Fetch at most one page of raw rows for context coverage and checks
      // on unprojected metadata. Never constrain the compared queries by OID.
      const projected = Object.keys(config.resultObjectMapping).length > 0;
      const raw = new Map<string, Document>();
      if (!report && (!projected || uncovered.size)) {
        for await (const doc of records.find({
          'metaMetadata.brandId': brand.id,
          redboxOid: { $in: page.records.map((r: Document) => r.oid) },
        }))
          raw.set(doc.redboxOid, doc);
      }
      for (const [i, row] of page.records.entries()) {
        const before = baseline.records[i];
        if (!row.oid || before.oid !== row.oid) mismatch('membership or order');
        if (before.title !== row.title || (projected && !isEqual(before.metadata, row.metadata))) valueMismatch = true;
        if (!report) {
          const doc = raw.get(row.oid);
          if (!projected && (!doc || !isEqual(doc.metadata, row.metadata))) throw Error('CONSUMER_REVIEW');
          for (const [rule, fields] of uncovered) {
            const [type, stage, form] = rule.to;
            if (doc?.metaMetadata.type !== type || doc.workflow.stage !== stage || doc.metaMetadata.form !== form)
              continue;
            for (const field of fields)
              if (doc.metadata[field] != null && doc.metadata[field] !== '') fields.delete(field);
            if (!fields.size) uncovered.delete(rule);
          }
        }
        // A direct named query may return rows outside every linked
        // report's default window. Only render rows selected by this report.
        if (selected) compareCells(renderer, selected, before, row, differences);
        offset++;
      }
      if (offset === total) break;
      if (!page.records.length || offset > total) throw Error();
    } while (true);
    if (remaining !== 0) throw new ConsumerDifference('incomplete date range');
    if (differences.size)
      throw new ConsumerDifference(Array.from(differences, ([key, count]) => key + ' count ' + count).join(', '));
    if (valueMismatch) throw Error('CONSUMER_REVIEW');
  }
  async function verifySet(bound: Document) {
    await compare(bound);
    for (const report of reports) for (const direction of ['asc', 'desc']) await compare(bound, report, direction);
  }
  const params = Object.entries(config.queryParams as Document);
  const eligible = {
    'metaMetadata.brandId': brand.id,
    $or: rules.map(({ to }) => ({
      'metaMetadata.type': to[0],
      'workflow.stage': to[1],
      'metaMetadata.form': to[2],
    })),
  };
  const axes = new Map<string, (string | undefined)[]>();
  const full: Document = {};
  // Coverage is selected by operators, never by successful date parsing.
  const ranges = new Set(params.filter(([, p]) => ['>', '>=', '<', '<='].includes(p.queryType)).map(([key]) => key));
  const dateFilters = new Set<string>();
  const textFilters = new Set<string>();
  for (const { after } of reports) {
    const normalized = new reportServices.Reports().convertLegacyReport(cloneDeep(after));
    for (const filter of normalized.filter) {
      if (filter.type === 'date-range' && filter.database) {
        dateFilters.add(filter.database.fromProperty);
        dateFilters.add(filter.database.toProperty);
      } else if (filter.type === 'text') textFilters.add(filter.paramName);
    }
  }
  const checkedDates = new Set<string>();
  for (const [key, p] of params) {
    const axis = new Set<string | undefined>();
    if (!p.required) axis.add(undefined);
    if (typeof p.defaultValue === 'string') axis.add(p.defaultValue);
    const path = '$' + p.path;
    const match = { $match: { $and: [eligible, { [p.path]: { $exists: true, $nin: [null, ''] } }] } };
    const options = { allowDiskUse: true, collation: { locale: 'simple' } };
    const span = await records
      .aggregate([match, { $group: { _id: null, first: { $min: path }, last: { $max: path } } }], options)
      .next();
    if (span) {
      if (typeof span.first !== 'string' || typeof span.last !== 'string') throw Error('CONSUMER_REVIEW');
      const first = dateValue(span.first);
      const last = dateValue(span.last);
      const lower = ['>', '>='].includes(p.queryType);
      const edge = lower ? span.first : span.last;
      // v4 stores both date and text parameters as strings. Operator
      // strictness and the number of bounds say nothing about their type.
      const dateRange =
        ranges.has(key) &&
        (dateFilters.has(key) ||
          (!textFilters.has(key) &&
            (first ||
              last ||
              dateValue(String(p.defaultValue ?? '')) ||
              /(?:^|\.)(?:date\w*|createdOn|modifiedOn|\w+Date(?:Time)?)$/.test(p.path))));
      if (dateRange) {
        if (!first || !last) throw new ConsumerDifference('unsupported date range format');
        if (!checkedDates.has(p.path)) {
          for await (const row of records.aggregate([match, { $project: { _id: 0, value: path } }], options))
            if (typeof row.value !== 'string' || !dateValue(row.value))
              throw new ConsumerDifference('unsupported date range format');
          checkedDates.add(p.path);
        }
        const boundary = lower ? first : last;
        const pad = lower ? -DAY : DAY;
        full[key] = boundary.format(boundary.time + pad);
        if (lower ? full[key] >= edge : full[key] <= edge) throw Error('CONSUMER_REVIEW');
        axis.add(full[key]);
        axis.add(first.format((first.time + last.time) / 2));
        const opposite = lower ? last : first;
        axis.add(opposite.format(opposite.time + pad));
      } else if (ranges.has(key)) {
        full[key] = textRangeBound(p.queryType, span.first, span.last);
        axis.add(full[key]);
      } else if (p.required || p.whenUndefined !== 'ignore') full[key] = edge;
      axis.add(span.first);
      axis.add(span.last);
      const terms = records.aggregate(
        [match, { $group: { _id: path } }, { $sort: { _id: 1 } }, { $limit: 8 }],
        options
      );
      for await (const { _id: value } of terms) {
        if (typeof value !== 'string') throw Error('CONSUMER_REVIEW');
        axis.add(value);
        if (!dateValue(value)) {
          const chars = Array.from(value);
          axis.add(chars.slice(0, Math.ceil(chars.length / 2)).join(''));
          axis.add(chars.slice(Math.floor(chars.length / 3)).join(''));
          axis.add(value.toUpperCase());
          axis.add(value.toLowerCase());
        }
      }
    }
    if (!axis.size) throw Error('CONSUMER_REVIEW');
    axes.set(key, [...axis]);
  }
  const seen = new Set<string>();
  for (const bound of [full, ...parameterGrid(axes)]) {
    const signature = JSON.stringify(bound);
    if (seen.has(signature)) continue;
    seen.add(signature);
    await verifySet(bound);
  }
  if (uncovered.size) throw Error('CONSUMER_REVIEW');
}
