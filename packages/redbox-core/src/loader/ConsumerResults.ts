import { compareCells, validateConsumer, type ReportPair } from './ConsumerOutput';
import { legacyQuery } from './V4NamedQuery';
import { cloneDeep, isEqual } from 'lodash';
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
  for (const rule of rules) validateConsumer(query, original, rule);
  const uncovered = new Set(rules);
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
  const oldParams: Document =
    typeof original.queryParams === 'string' ? JSON.parse(original.queryParams) : original.queryParams;
  async function compare(bound: Document, selected?: ReportPair, direction?: string) {
    const report = selected?.after;
    const differences = new Map<string, number>();
    let valueMismatch = false;
    const renderer = new reportServices.Reports();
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
    let offset = 0;
    do {
      const baseline = await legacy(params, brand, offset, 100, stable(order));
      const page = report
        ? await renderer.getResults(brand, report.name, req, offset, 100)
        : await perform(config, params, brand, offset, 100);
      const total = report ? page.total : page.summary.numFound;
      const mismatch = (reason: string): never => {
        const filters = Object.entries(oldParams ?? {}).filter(
          ([k, p]) => p.queryType === 'contains' && (params[k] ?? p.defaultValue)
        );
        const path = filters.length === 1 ? filters[0][1].path : undefined;
        const valid = typeof path === 'string' && /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(path);
        throw new ConsumerDifference(
          valid && total > baseline.summary.numFound ? 'case sensitivity of contains' : reason,
          valid ? path : 'redboxOid',
          baseline.summary.numFound,
          total
        );
      };
      if (total !== baseline.summary.numFound || page.records.length !== baseline.records.length)
        mismatch('result count');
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
          for (const rule of uncovered) {
            const [type, stage, form] = rule.to;
            if (
              doc?.metaMetadata.type === type &&
              doc.workflow.stage === stage &&
              doc.metaMetadata.form === form &&
              rule.moves.every(move => doc.metadata[move.target] != null && doc.metadata[move.target] !== '')
            )
              uncovered.delete(rule);
          }
        }
        for (const pair of selected ? [selected] : reports) compareCells(renderer, pair, before, row, differences);
        offset++;
      }
      if (offset === total) break;
      if (!page.records.length || offset > total) throw Error();
    } while (true);
    if (differences.size)
      throw new ConsumerDifference(Array.from(differences, ([key, count]) => key + ' count ' + count).join(', '));
    if (valueMismatch) throw Error('CONSUMER_REVIEW');
  }
  async function verifySet(bound: Document) {
    await compare(bound);
    for (const report of reports) for (const direction of ['asc', 'desc']) await compare(bound, report, direction);
  }
  const params = Object.entries(config.queryParams as Document);
  for (const [, param] of params) if (!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(param.path)) throw Error();
  const eligible = {
    'metaMetadata.brandId': brand.id,
    $or: rules.map(({ to }) => ({
      'metaMetadata.type': to[0],
      'workflow.stage': to[1],
      'metaMetadata.form': to[2],
    })),
  };
  const required = params.filter(([, param]) => param.required === true);
  const isBound = (p: Document) => ['>', '>=', '<', '<='].includes(p.queryType);
  const equalities = required.filter(([, p]) => !isBound(p));
  const limits = required.filter(([, p]) => isBound(p));
  const populated = (p: Document) => ({ [p.path]: { $exists: true, $nin: [null, ''] } });
  const options = { allowDiskUse: true, collation: { locale: 'simple' } };
  function binding(p: Document, value: any, pad = 0) {
    if (p.type === 'date' && p.format === 'days') {
      const days = (Date.parse(value) - Date.now()) / 86400000;
      if (!Number.isFinite(days)) throw Error();
      return String((p.queryType.startsWith('>') ? Math.floor(days) : Math.ceil(days)) + pad);
    }
    if (typeof value === 'number') return value + pad;
    if (pad) {
      const date = new Date(value);
      if (date.toISOString() !== value) throw Error('CONSUMER_REVIEW');
      return new Date(date.getTime() + pad).toISOString();
    }
    if (typeof value !== 'string' && typeof value !== 'boolean') throw Error();
    return value;
  }

  // Keep the broadest interval first. Narrow one endpoint at a time so
  // independent filters never collapse the only probe to an empty interval.
  const full: Document = {};
  const slices: Document[] = [];
  for (const [key, p] of limits) {
    const path = '$' + p.path;
    const span = await records
      .aggregate(
        [
          { $match: { $and: [eligible, populated(p)] } },
          { $group: { _id: null, first: { $min: path }, last: { $max: path } } },
        ],
        options
      )
      .next();
    if (!span) throw Error('CONSUMER_REVIEW');
    const lower = p.queryType.startsWith('>');
    const pad = p.queryType === '>' ? -1 : p.queryType === '<' ? 1 : 0;
    full[key] = binding(p, lower ? span.first : span.last, pad);
    if (span.first === span.last) continue;
    slices.push({ [key]: binding(p, lower ? span.last : span.first, pad) });
    // Probe a prefix or suffix as well as the boundary bucket.
    const first = Date.parse(span.first);
    const last = Date.parse(span.last);
    if (typeof span.first === 'string' && last - first > 1) {
      const middle = new Date(Math.floor((first + last) / 2)).toISOString();
      slices.push({ [key]: binding(p, middle, pad) });
    }
  }
  async function probe(base: Document) {
    await verifySet(base);
    for (const [key, p] of params) {
      if (p.required === true) continue;
      // A term from an early row can match a later one. Never derive the
      // required interval from the row that supplied this optional term.
      const terms = records.aggregate(
        [
          { $match: { $and: [eligible, populated(p)] } },
          ...(p.queryType === 'contains' ? [] : [{ $sort: { _id: 1 } }, { $limit: 1 }]),
          { $group: { _id: '$' + p.path } },
        ],
        options
      );
      for await (const term of terms) await verifySet({ ...base, [key]: binding(p, term._id) });
    }
  }
  async function ranges(bound: Document) {
    await probe({ ...bound, ...full });
    for (const slice of slices) await probe({ ...bound, ...full, ...slice });
  }
  if (!equalities.length) await ranges({});
  else {
    const tuples = records.aggregate(
      [
        { $match: { ...eligible, $and: equalities.map(([, p]) => populated(p)) } },
        { $group: { _id: equalities.map(([, p]) => '$' + p.path) } },
      ],
      options
    );
    for await (const tuple of tuples)
      await ranges(Object.fromEntries(equalities.map(([key, p], i) => [key, binding(p, tuple._id[i])])));
  }
  if (uncovered.size) throw Error('CONSUMER_REVIEW');
}
