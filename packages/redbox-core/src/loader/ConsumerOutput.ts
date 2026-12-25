import { escapeExpression } from 'handlebars';
import { get, isEqual, set } from 'lodash';
import { DateTime } from 'luxon';
import type { Db, Document } from 'mongodb';
import { renderTemplate, safeField } from './LegacyTemplate';
import type { ConsumerPatch } from './ReviewedUpgrade';

const date = /^\$\{\s*DateTime\.fromISO\(data\.(lastSaveDate|dateCreated)\)\.toFormat\('dd\/MM\/yyyy hh:mm a'\)\s*\}$/;
const path = /\$\{\s*(?:data\.([\w.]+)|_\.get\(data,\s*'([\w.]+)',\s*''\))\s*\}/g;
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('CONSUMER_REVIEW');
}

// Only the stock date expression and literal property lookups are supported.
// Never evaluate persisted JavaScript, even when computing the v4 baseline.
export function reportTemplate(input: string, plain: boolean) {
  const match = date.exec(input);
  if (match) return '{{formatDate ' + match[1] + ' "dd/MM/yyyy hh:mm a"}}';
  return renderTemplate(
    input.replace(path, (_, direct, lookup) => '<%= ' + (direct ?? lookup) + ' %>'),
    { plain }
  );
}

function legacy(input: string, row: Document, display = false) {
  const match = date.exec(input);
  if (match) return DateTime.fromISO(row[match[1]]).toFormat('dd/MM/yyyy hh:mm a');
  const value = (field: string) => {
    check(safeField(field));
    const text = String(get(row, field) ?? '');
    return display ? escapeExpression(text) : text;
  };
  return input.replace(
    /\$\{\s*(?:data\.([\w.]+)|_\.get\(data,\s*'([\w.]+)',\s*''\))\s*\}|<%=\s*([\w.]+)\s*%>|\{\{\{?\s*([\w.]+)\s*\}\}\}?/g,
    (_, direct, lookup, lodash, current) => value(direct ?? lookup ?? lodash ?? current)
  );
}

export function parsed(value: unknown): Document {
  return typeof value === 'string' ? JSON.parse(value) : (value ?? {});
}

export async function verifyConsumerOutput(
  storage: Db,
  table: string,
  query: Document,
  original: Document,
  reports: { before: Document; after: Document }[],
  patch: ConsumerPatch
) {
  check(
    query.source !== 'graphql' &&
      query.collectionName === 'record' &&
      !query.expandRelations &&
      !query.relatedRecordFilters?.length &&
      !query.graphql
  );
  const { Services, readNamedQueryConfig } = require('../services/NamedQueryService');
  const { Services: reportServices } = require('../services/ReportsService');
  const records = storage.collection(table);
  const service = new Services.NamedQueryService();
  // Migrations run before bootstrap. Bind the real query service to this target datastore only.
  service.getModel = () => ({ native: (callback: Function) => callback(null, records) });
  service.updateChronicle = () => {};
  const renderer = new reportServices.Reports();
  const brand = { id: String(query.branding) };
  const { source, target } = patch;
  const criteria = parsed(query.mongoQuery);
  check(!Object.hasOwn(criteria, 'redboxOid'));
  const type = criteria['metaMetadata.type'];
  const parameters = Object.entries(parsed(query.queryParams));
  for (const [, param] of parameters) check(!param.template && param.path !== 'metadata.' + source);
  for (const template of Object.values(parsed(query.resultObjectMapping))) {
    check(typeof template === 'string');
    renderTemplate(template, { plain: true });
  }
  const config = readNamedQueryConfig(query);
  // Bind moved-field parameters from populated records. Let the real service
  // decide eligibility, including default parameters and workflow restrictions.
  const candidates = records
    .find({
      ...(typeof type === 'string' ? { 'metaMetadata.type': type } : {}),
      'metaMetadata.brandId': brand.id,
      ['metadata.' + target]: { $exists: true, $nin: [null, ''] },
    })
    .sort({ _id: 1 })
    .batchSize(100);
  let sample: Document | undefined;
  let row: Document | undefined;
  for await (const candidate of candidates) {
    if (!candidate.redboxOid) continue;
    const params = Object.fromEntries(
      parameters
        .filter(([, param]) => param.path === 'metadata.' + target)
        .map(([key]) => [key, candidate.metadata[target]])
    );
    const mongoQuery = { ...config.mongoQuery, redboxOid: candidate.redboxOid };
    const result = await service.performNamedQueryFromConfig({ ...config, mongoQuery }, params, brand, 0, 1);
    row = result.records.find((r: Document) => r.oid === candidate.redboxOid);
    if (row) {
      sample = candidate;
      break;
    }
  }
  check(sample && row);
  const metadata = { ...sample.metadata, [source]: sample.metadata[target] };
  delete metadata[target];
  const record = { ...sample, metadata };
  const mapping = parsed(original.resultObjectMapping);
  const mapped: Document = {};
  for (const [key, template] of Object.entries(mapping)) {
    check(safeField(key) && typeof template === 'string');
    renderTemplate(template, { plain: true });
    // After an interrupted run the mapping column may already be converted.
    const input = template.replaceAll('record.metadata.' + target, 'record.metadata.' + source);
    set(mapped, key, input.startsWith('record.') ? get({ record }, input) : legacy(input, { record }));
  }
  const before = {
    ...row,
    title: metadata.title ?? sample.name ?? sample.title ?? '',
    metadata: Object.keys(mapping).length ? mapped : metadata,
  };
  check(isEqual(row.metadata, Object.keys(mapping).length ? mapped : sample.metadata));
  check(before.title === row.title);
  const options = { brandingAndPortalUrl: 'https://example.invalid' };
  const titleReport = { columns: [{ property: 'title' }] };
  check(renderer.getDataRows(titleReport, [row], options)[0][0] === before.title);
  for (const report of reports) {
    const expected = report.before.columns.map((column: Document) => {
      const template = column.exportTemplate || column.template;
      return template ? legacy(template, { ...before, optTemplateData: options }) : get(before, column.property);
    });
    for (const [index, column] of report.before.columns.entries()) {
      if (column.template) {
        const display = renderer.getColValue(row, report.after.columns[index], options, undefined, true);
        check(display === legacy(column.template, { ...before, optTemplateData: options }, true));
      }
    }
    const [actual] = renderer.getDataRows(report.after, [row], options);
    check(isEqual(actual, expected));
  }
}
