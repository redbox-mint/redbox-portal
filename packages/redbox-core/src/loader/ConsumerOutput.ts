import domPurify = require('dompurify');
import { auditPaths, moveSort } from './ConsumerPaths';
import { get, isEqual, template as lodashTemplate } from 'lodash';
import { DateTime } from 'luxon';
import type { Document } from 'mongodb';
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

function displayDifference(left: unknown, right: unknown) {
  if (isEqual(left, right)) return;
  if (typeof left !== 'string' || typeof right !== 'string') return 'value';
  if (!purifier) {
    const { JSDOM } = require('jsdom') as typeof import('jsdom');
    purifier = domPurify(new JSDOM('').window);
  }
  const clean = (html: string) => purifier!.sanitize(html, { RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true } });
  const actual = clean(left),
    expected = clean(right);
  check(actual && expected);
  if (actual.isEqualNode(expected)) return;
  // Identical elements and attributes with different text are value changes.
  for (const fragment of [actual, expected]) {
    const stripText = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) node.removeChild(child);
        else stripText(child);
      }
    };
    stripText(fragment);
  }
  return actual.isEqualNode(expected) ? 'value' : 'markup';
}

export function sameDisplay(left: unknown, right: unknown) {
  return !displayDifference(left, right);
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

export function validateConsumer(query: Document, original: Document, rule: UpgradeRule) {
  check(
    query.source !== 'graphql' &&
      query.collectionName === 'record' &&
      !query.expandRelations &&
      !query.relatedRecordFilters?.length &&
      !query.graphql
  );
  for (const { source } of rule.moves) auditPaths(query, source);
  const criteria = parsed(query.mongoQuery);
  check(!Object.hasOwn(criteria, 'redboxOid'));
  const parameters = Object.entries(parsed(query.queryParams));
  for (const [, param] of parameters) check(!param.template);
  for (const template of Object.values(parsed(query.resultObjectMapping))) {
    check(typeof template === 'string');
    check(!/<%|\$\{/.test(template));
    renderTemplate(template, { plain: true });
  }
  if (!isEqual(query.sort, original.sort)) {
    check(isEqual(moveSort(original.sort, rule.moves), query.sort));
    const oldSort = parsed(original.sort);
    check(Array.isArray(oldSort));
  }
}

export interface ReportPair {
  before: Document;
  after: Document;
}

// RecordTableComponent.getEntryValue applies AdminDateService after the
// server response. Mirror the default English local-time display here only.
// CSV uses the unmodified server row and explicit formats keep their renderer.
function adminDisplay(renderer: Document, row: Document, column: Document, options: Document) {
  if (
    !column.template &&
    !column.format &&
    /(?:^|\.)(?:dateCreated|dateModified|lastSaveDate|dateDeleted|date_object_created|date_object_modified)$/.test(
      column.property
    )
  ) {
    const value = get(row, column.property);
    if (value == null || value === '') return '';
    const date =
      value instanceof Date
        ? DateTime.fromJSDate(value)
        : typeof value === 'number'
          ? DateTime.fromMillis(value)
          : DateTime.fromISO(value);
    return date.isValid ? date.setLocale('en').toFormat('dd/MM/yyyy HH:mm') : String(value);
  }
  return renderer.getColValue(row, column, options, undefined, true);
}

export function compareCells(
  renderer: Document,
  report: ReportPair,
  before: Document,
  row: Document,
  differences: Map<string, number>
) {
  const options = { brandingAndPortalUrl: 'https://example.invalid' };
  const expected = renderV4Report(report.before, before, options);
  const [csv] = renderer.getDataRows(report.after, [row], options);
  check(csv.length === expected.csv.length && report.after.columns.length === expected.display.length);
  for (const [index, column] of report.after.columns.entries()) {
    check(Boolean(column.hide) === Boolean(report.before.columns[index].hide));
    const prior = expected.csv[index];
    const kinds = new Set<string>();
    if (!column.hide) {
      const kind = displayDifference(adminDisplay(renderer, row, column, options), expected.display[index]);
      if (kind) kinds.add(kind);
    }
    if (!isEqual(csv[index], prior))
      kinds.add(typeof prior === 'string' && csv[index] === "'" + prior ? 'CSV escaping' : 'value');
    for (const kind of kinds) {
      const key = 'column ' + (index + 1) + ' ' + kind;
      differences.set(key, (differences.get(key) ?? 0) + 1);
    }
  }
}
