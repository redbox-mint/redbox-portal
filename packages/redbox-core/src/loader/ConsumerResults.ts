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
  for (const [, param] of params)
    if (!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(param.path)) throw Error();
  const required = params.filter(([, param]) => param.required === true);
  if (!required.length) await verifySet({});
  // Bind required filters together from a single matching row. Independent
  // samples can create impossible combinations and silently compare empty pages.
  const probes = params.filter(([, param]) => param.required !== true).map(entry => [...required, entry]);
  if (required.length) probes.unshift(required);
  for (const fields of probes) {
    const terms = records.aggregate(
      [
        {
          $match: {
            'metaMetadata.brandId': brand.id,
            $or: rules.map(({ to }) => ({
              'metaMetadata.type': to[0],
              'workflow.stage': to[1],
              'metaMetadata.form': to[2],
            })),
            $and: fields.map(([, param]) => ({ [param.path]: { $exists: true, $nin: [null, ''] } })),
          },
        },
        ...(required.length || fields[0][1].queryType === 'contains' ? [] : [{ $sort: { _id: 1 } }, { $limit: 1 }]),
        { $group: { _id: fields.map(([, param]) => '$' + param.path) } },
      ],
      { allowDiskUse: true, collation: { locale: 'simple' } }
    );
    for await (const term of terms) {
      const bound = fields.map(([key, param], index) => {
        let value = term._id[index];
        if (!['string', 'number', 'boolean'].includes(typeof value)) throw Error();
        if (param.type === 'date' && param.format === 'days') {
          const delta = Date.parse(value) - Date.now();
          if (!Number.isFinite(delta)) throw Error();
          value = String(Math.ceil(delta / 86400000));
        }
        return [key, value];
      });
      await verifySet(Object.fromEntries(bound));
    }
  }
  if (uncovered.size) throw Error('CONSUMER_REVIEW');
}
