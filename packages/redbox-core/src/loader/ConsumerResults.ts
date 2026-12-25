import { legacyQuery } from './V4NamedQuery';
import { cloneDeep, isEqual } from 'lodash';
import type { Collection, Db, Document } from 'mongodb';
import type { UpgradeRule } from './ReviewedUpgrade';
import { auditPaths } from './ConsumerPaths';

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
  async function compare(report?: Document, direction?: string) {
    const renderer = new reportServices.Reports();
    renderer.getReportModel = () => ({ findOne: () => ({ exec: (cb: Function) => cb(null, cloneDeep(report)) }) });
    const perform = (input: Document, params: Document, b: Document, start: number, size: number) =>
      service.performNamedQueryFromConfig({ ...input, sort: stable(input.sort) }, params, b, start, size);
    renderer.getNamedQueryService = () => ({
      getNamedQueryConfig: async () => config,
      performNamedQueryFromConfig: perform,
    });
    const req = {
      param: (key: string) => (key === 'sortField' ? 'title' : key === 'sortDirection' ? direction : undefined),
    };
    const params = report ? renderer.buildNamedQueryParamMap(req, cloneDeep(report)) : {};
    const title = report?.columns.some((c: Document) => c.property === 'title' && !c.hide && !c.multivalue);
    const order = title ? [{ 'metadata.title': direction!.toUpperCase() }] : priorSort;
    let offset = 0;
    do {
      const baseline = await legacy(params, brand, offset, 100, stable(order));
      const page = report
        ? await renderer.getResults(brand, report.name, req, offset, 100)
        : await perform(config, {}, brand, offset, 100);
      const total = report ? page.total : page.summary.numFound;
      if (total !== baseline.summary.numFound || page.records.length !== baseline.records.length) throw Error();
      for (const [i, row] of page.records.entries()) {
        const before = baseline.records[i];
        if (!row.oid || before.oid !== row.oid || before.title !== row.title) throw Error();
        if (Object.keys(config.resultObjectMapping).length && !isEqual(before.metadata, row.metadata)) throw Error();
        offset++;
      }
      if (offset === total) break;
      if (!page.records.length || offset > total) throw Error();
    } while (true);
  }
  await compare();
  for (const report of reports) for (const direction of ['asc', 'desc']) await compare(report, direction);
}
