import domPurify = require('dompurify');
import { auditPaths, moveSort } from './ConsumerPaths';
import { get, isEqual, set, template as lodashTemplate } from 'lodash';
import { DateTime } from 'luxon';
import type { Db, Document } from 'mongodb';
import { renderTemplate, safeField } from './LegacyTemplate';
import { runV4Report, type Compiler } from './V4ReportRenderer';
import type { ConsumerPatch, UpgradeRule } from './ReviewedUpgrade';

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('CONSUMER_REVIEW');
}

type Move = Pick<ConsumerPatch, 'source' | 'target'>;

// In a v4 report, data is the row itself. Parse literal paths only.
export function reportPath(expression: string, move?: Move) {
  const lookup = /^_\.get\(\s*data\s*,\s*(['"])([\w.]+)\1(?:\s*,\s*(?:''|""))?\s*\)$/.exec(expression);
  const field = lookup?.[2] ?? expression.replace(/^data\./, '');
  if (!safeField(field)) throw Error('LEGACY_TEMPLATE_REVIEW');
  const parts = field.split('.');
  if (move && parts[0] === 'metadata' && parts[1] === move.source) parts[1] = move.target;
  return parts.join('.');
}

function interpolate(input: string, value: (field: string, expression: string) => string, move?: Move) {
  return input.replace(
    /\$\{\s*([^{}]+?)\s*\}|<%=\s*([^%]+?)\s*%>|\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g,
    (_, direct, lodash, raw, current) => {
      const expression = direct ?? lodash ?? raw ?? current;
      return value(reportPath(expression, move), expression);
    }
  );
}

// Accept only the two stock Luxon formats. Never evaluate stored JavaScript.
function reportDate(input: string, move?: Move) {
  const match = /^\$\{\s*DateTime\.fromISO\((.+)\)\.toFormat\('(dd\/MM\/yyyy(?: hh:mm a)?)'\)\s*\}$/.exec(input);
  return match && { field: reportPath(match[1], move), format: match[2] };
}

export function reportTemplate(input: string, plain: boolean, move?: Move) {
  const date = reportDate(input, move);
  if (date) return '{{formatDate ' + date.field + ' "' + date.format + '"}}';
  if (!plain && input.includes('{{{')) throw Error('LEGACY_TEMPLATE_REVIEW');
  return renderTemplate(
    interpolate(input, field => '<%= ' + field + ' %>', move),
    { plain }
  );
}

// The pinned renderers supply their actual data imports. Compile only generated
// lookups with lodash, never a persisted expression. Literal markup stays literal.
const compileV4: Compiler = (input, display) => {
  reportTemplate(input, !display);
  const date = reportDate(input);
  const code = date
    ? `<%= DateTime.fromISO(get(data, "${date.field}")).toFormat("${date.format}") %>`
    : interpolate(input, (field, expression) => {
        const lookup =
          input.includes('{{') || expression.startsWith('_.get(') ? `get(data, "${field}")` : 'data.' + field;
        return '<%= ' + lookup + ' %>';
      });
  return ({ imports: { data } }) =>
    lodashTemplate(code, {
      imports: { data, DateTime, get },
      interpolate: /<%=([\s\S]+?)%>/g,
      escape: null,
      evaluate: null,
    });
};

let purifier: ReturnType<typeof domPurify> | undefined;

export function sameDisplay(left: unknown, right: unknown) {
  if (isEqual(left, right)) return true;
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (!purifier) {
    const { JSDOM } = require('jsdom') as typeof import('jsdom');
    purifier = domPurify(new JSDOM('').window);
  }
  const clean = (html: string) => purifier!.sanitize(html, { RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true } });
  return clean(left)?.isEqualNode(clean(right)) ?? false;
}

export function renderV4Report(report: Document, row: Document, options: Document) {
  return runV4Report(report, row, options, compileV4);
}

export function originalMapping(input: string, { source, target }: Move) {
  return input.replace(/(?<![\w.])record\.metadata\.([\w-]+)/g, (match, key) =>
    key === target ? 'record.metadata.' + source : match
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
  rule: UpgradeRule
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
  const [patch] = rule.moves;
  const source = patch?.source;
  const target = patch?.target;
  if (patch) auditPaths(query, source);
  const criteria = parsed(query.mongoQuery);
  check(!Object.hasOwn(criteria, 'redboxOid'));
  const [type, stage, form] = rule.to;
  const parameters = Object.entries(parsed(query.queryParams));
  for (const [, param] of parameters) check(!param.template && param.path !== 'metadata.' + source);
  for (const template of Object.values(parsed(query.resultObjectMapping))) {
    check(typeof template === 'string');
    check(!/<%|\$\{/.test(template));
    renderTemplate(template, { plain: true });
  }
  const config = readNamedQueryConfig(query);
  if (!isEqual(query.sort, original.sort)) {
    check(isEqual(moveSort(original.sort, patch), query.sort));
    const oldSort = parsed(original.sort);
    check(Array.isArray(oldSort));
    // Break ties identically on both sides. Reconstruct the v4 key in a
    // read-only Mongo aggregation over the exact rows the new query returned.
    const tie = oldSort.some(entry => Object.hasOwn(entry, 'redboxOid')) ? [] : [{ redboxOid: 'ASC' }];
    const ordered = await service.performNamedQueryFromConfig(
      { ...config, sort: [...config.sort, ...tie] },
      {},
      brand,
      0,
      32
    );
    const ids = ordered.records.map((r: Document) => r.oid);
    check(ids.length >= 2);
    const sort = Object.fromEntries(
      [...oldSort, ...tie].flatMap(entry =>
        Object.entries(entry).map(([key, direction]) => [key, direction === 'DESC' ? -1 : 1])
      )
    );
    const baseline = await records
      .aggregate([
        { $match: { 'metaMetadata.brandId': brand.id, redboxOid: { $in: ids } } },
        { $set: { ['metadata.' + source]: '$metadata.' + target } },
        { $sort: sort },
        { $project: { redboxOid: 1 } },
      ])
      .toArray();
    check(
      isEqual(
        ids,
        baseline.map(item => item.redboxOid)
      )
    );
  }
  // Bind moved-field parameters from populated records. Let the real service
  // decide eligibility, including default parameters and workflow restrictions.
  const candidates = records
    .find({
      'metaMetadata.type': type,
      'workflow.stage': stage,
      'metaMetadata.form': form,
      'metaMetadata.brandId': brand.id,
      ...(patch ? { ['metadata.' + target]: { $exists: true, $nin: [null, ''] } } : {}),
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
  const metadata = { ...sample.metadata };
  for (const move of rule.moves) {
    if (Object.hasOwn(metadata, move.target)) {
      metadata[move.source] = metadata[move.target];
      delete metadata[move.target];
    }
  }
  const record = { ...sample, metadata };
  const mapping = parsed(original.resultObjectMapping);
  const mapped: Document = {};
  for (const [key, template] of Object.entries(mapping)) {
    check(safeField(key) && typeof template === 'string');
    renderTemplate(template, { plain: true });
    // After an interrupted run the mapping column may already be converted.
    const input = rule.moves.reduce((text, move) => originalMapping(text, move), template);
    set(
      mapped,
      key,
      input.startsWith('record.')
        ? get({ record }, input)
        : interpolate(input, field => String(get({ record }, field) ?? ''))
    );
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
    // On resume a previously checked column may already use the v5 helper.
    const columns = report.before.columns.map((column: Document) => {
      const copy = { ...column };
      for (const key of ['template', 'exportTemplate']) {
        if (copy[key])
          copy[key] = copy[key].replace(
            /^\{\{formatDate ([\w.]+) "(dd\/MM\/yyyy(?: hh:mm a)?)"\}\}$/,
            "${DateTime.fromISO(data.$1).toFormat('$2')}"
          );
      }
      return copy;
    });
    const expected = renderV4Report(
      { ...report.before, columns },
      report.before.columns === report.after.columns ? row : before,
      options
    );
    for (const [index, column] of report.after.columns.entries()) {
      check(sameDisplay(renderer.getColValue(row, column, options, undefined, true), expected.display[index]));
    }
    const [actual] = renderer.getDataRows(report.after, [row], options);
    check(isEqual(actual, expected.csv));
  }
}
