import { cloneDeep } from 'lodash';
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
  const prior = readNamedQueryConfig(original);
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
    const oldParams = cloneDeep(prior.queryParams);
    const oldCriteria = cloneDeep(prior.mongoQuery);
    service.setParamsInQuery(oldCriteria, oldParams, params);
    oldCriteria['metaMetadata.brandId'] = brand.id;
    const filter = service.toNativeMongoCriteria(service.flattenDeepTargetCriteria(oldCriteria), oldParams);
    const title = report?.columns.some((c: Document) => c.property === 'title' && !c.hide && !c.multivalue);
    const order = title ? [{ 'metadata.title': direction!.toUpperCase() }] : prior.sort;
    const sort = Object.fromEntries(
      stable(order).flatMap(entry => Object.entries(entry).map(([k, v]) => [k, v === 'DESC' ? -1 : 1]))
    );
    const baseline = records.aggregate(
      [
        { $match: { 'metaMetadata.brandId': brand.id } },

        // Preserve the entire live document for untouched rows. Every changed
        // row was checked for a before image during the record scan.
        { $replaceWith: { current: '$$ROOT' } },
        { $lookup: { from: originals.collectionName, localField: 'current._id', foreignField: '_id', as: 'prior' } },
        { $replaceWith: { $ifNull: [{ $first: '$prior' }, '$current'] } },
        { $match: filter },
        { $sort: sort },
        { $project: { redboxOid: 1 } },
      ],
      { allowDiskUse: true }
    );
    try {
      let offset = 0;
      do {
        const page = report
          ? await renderer.getResults(brand, report.name, req, offset, 100)
          : await perform(config, {}, brand, offset, 100);
        const total = report ? page.total : page.summary.numFound;
        for (const row of page.records) {
          const expected = await baseline.next();
          if (!expected || !row.oid || expected.redboxOid !== row.oid) throw Error();
          offset++;
        }
        if (offset === total) break;
        if (!page.records.length || offset > total) throw Error();
      } while (true);
      if (await baseline.hasNext()) throw Error();
    } finally {
      await baseline.close();
    }
  }
  await compare();
  for (const report of reports) for (const direction of ['asc', 'desc']) await compare(report, direction);
}
