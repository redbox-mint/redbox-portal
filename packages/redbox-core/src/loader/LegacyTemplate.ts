import { handlebarsCompile } from '@researchdatabox/sails-ng-common';
import * as Handlebars from 'handlebars';
import { set } from 'lodash';

export function safeField(field: string) {
  return field
    .split('.')
    .every(part => /^[a-zA-Z_]\w*$/.test(part) && !['__proto__', 'constructor', 'prototype', 'this'].includes(part));
}

// Never pass legacy expressions to a JS evaluator. Only path interpolation
// survives this grammar, including when the input already contains Handlebars.
type RenderOptions = {
  email?: boolean;
  plain?: boolean;
  exposed?: string[];
  curate?: (data: Record<string, unknown>) => Record<string, unknown>;
};

export function renderTemplate(source: string, { email, plain, exposed, curate }: RenderOptions = {}) {
  const sample = Object.create(null);
  const pattern = /<%=\s*([\w.]+)\s*%>|\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g;
  const review = () => new Error(email ? 'STRICT_EMAIL_REVIEW' : 'LEGACY_TEMPLATE_REVIEW');
  if (/<%|%>|\$\{|\{\{|\}\}|\{\{\{/.test(source.replace(pattern, '')) || (!plain && /\{\{\{|\}\}\}/.test(source)))
    throw review();
  const converted = source.replace(pattern, (_, legacy, raw, current) => {
    let field = String(legacy ?? raw ?? current);
    if (!email) field = field.replace(/^data\./, '');
    if (email) field = field.replace(/^sails\.config\./, 'sailsConfig.');
    if (
      !safeField(field) ||
      (email &&
        field.startsWith('portal.') &&
        !['portal.appUrl', 'portal.brandName', 'portal.brandUrl', 'portal.portalName'].includes(field)) ||
      (email && exposed && field.split('.')[0] === 'sailsConfig' && !exposed.includes(field.slice(12)))
    )
      throw review();
    if (email && field.startsWith('record.relatedMetadata')) throw review();
    set(sample, field, "O'Brien & <Smith>");
    if (plain) return '{{{' + field + '}}}';
    return '{{' + field + '}}';
  });
  try {
    const result = handlebarsCompile(converted, { strict: true })(curate ? curate(sample) : sample);
    if (
      result !==
      converted.replace(pattern, plain ? "O'Brien & <Smith>" : Handlebars.escapeExpression("O'Brien & <Smith>"))
    )
      throw review();
  } catch {
    throw review();
  }
  return converted;
}
