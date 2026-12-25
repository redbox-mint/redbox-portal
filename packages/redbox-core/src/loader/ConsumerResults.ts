import { legacyQuery } from './V4NamedQuery';
import { cloneDeep, isEqual } from 'lodash';
import type { Collection, Db, Document } from 'mongodb';
import type { UpgradeRule } from './ReviewedUpgrade';
import { auditPaths } from './ConsumerPaths';

// Only this error type may pass through the migration's redaction boundary.
export class ConsumerDifference extends Error {
  constructor(reason: string, path: string, oldCount: number, newCount: number) {
    super('CONSUMER_REVIEW ' + reason + ' on ' + path + ' (v4 ' + oldCount + ', v5 ' + newCount + ')');
  }
}

type Pair = { before: Document; row: Document };

// Compare pre-write documents to live results. Keep a stable
// tie breaker for pagination, including queries without a configured sort.
export async function verifyResults(
  storage: Db,
  table: string,
  query: Document,
  original: Document,
  reports: Document[],
  rules: UpgradeRule[],
  originals: Collection
) {
  const { Services, readNamedQueryConfig } = require('../services/NamedQueryService');
  const { Services: reportServices } = require('../services/ReportsService');
  const service = new Services.NamedQueryService();
  const records = storage.collection(table);
  service.getModel = () => ({ native: (cb: Function) => cb(null, records) });
  service.updateChronicle = () => {};
  const config = readNamedQueryConfig(query);
  const legacy = await legacyQuery(records, originals, original);
  const priorSort = typeof original.sort === 'string' ? JSON.parse(original.sort || '[]') : original.sort;
  const brand = { id: String(query.branding) };

  for (const { moves } of rules)
    for (const { source, target } of moves) {
      if (rules.some(r => !r.moves.some(m => m.source === source && m.target === target))) {
        // A single stored path cannot address different keys across contexts.
        auditPaths(query, target);
        for (const report of reports) auditPaths(report, target);
        if (source === 'title' || query.titleMetadataKey === target) throw Error();
      }
    }
  const stable = (sort: Document[] = []) =>
    sort.some(s => Object.hasOwn(s, 'redboxOid')) ? sort : [...sort, { redboxOid: 'ASC' }];
  const oldParams: Document =
    typeof original.queryParams === 'string' ? JSON.parse(original.queryParams) : original.queryParams;
  async function compare(bound: Document, sampleOid?: string, report?: Document, direction?: string) {
    let pair: Pair | undefined;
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
      for (const [i, row] of page.records.entries()) {
        const before = baseline.records[i];
        if (!row.oid || before.oid !== row.oid) mismatch('membership or order');
        if (before.title !== row.title) throw Error('CONSUMER_REVIEW');
        if (row.oid === sampleOid) pair = { before, row };
        if (Object.keys(config.resultObjectMapping).length && !isEqual(before.metadata, row.metadata)) throw Error();
        offset++;
      }
      if (offset === total) break;
      if (!page.records.length || offset > total) throw Error();
    } while (true);
    return pair;
  }
  async function verifySet(bound: Document, sampleOid?: string) {
    const pair = await compare(bound, sampleOid);
    for (const report of reports)
      for (const direction of ['asc', 'desc']) await compare(bound, undefined, report, direction);
    return pair;
  }
  await verifySet({});
  // Probe the distinct search terms in the restored contexts, including
  // shorter terms whose case differs from a substring of another title.
  for (const [key, param] of Object.entries(config.queryParams as Document)) {
    const search = param.queryType === 'contains';
    if (!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(param.path)) throw Error();
    const populated = { [param.path]: { $exists: true, $nin: [null, ''] } };
    const terms = records.aggregate(
      [
        {
          $match: {
            $and: [
              {
                'metaMetadata.brandId': brand.id,
                $or: rules.map(({ to }) => ({
                  'metaMetadata.type': to[0],
                  'workflow.stage': to[1],
                  'metaMetadata.form': to[2],
                })),
              },
              populated,
            ],
          },
        },
        ...(search ? [] : [{ $sort: { _id: 1 } }, { $limit: 1 }]),
        { $group: { _id: '$' + param.path } },
      ],
      { allowDiskUse: true, collation: { locale: 'simple' } }
    );
    for await (const term of terms) {
      let value = term._id;
      if (!['string', 'number', 'boolean'].includes(typeof value)) throw Error();
      if (param.type === 'date' && param.format === 'days') {
        const delta = Date.parse(value) - Date.now();
        if (!Number.isFinite(delta)) throw Error();
        value = String(Math.ceil(delta / 86400000));
      }
      await verifySet({ [key]: value });
    }
  }
  return verifySet;
}
