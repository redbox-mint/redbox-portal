import * as Handlebars from 'handlebars';
import { get, set, template } from 'lodash';
import { Blocked } from './bootstrap';
import type { Runtime } from './convert';
import { Config, dictionary, object, visitValues } from './static-config';

function safeField(field: string) {
  return field
    .split('.')
    .every(part => /^[a-zA-Z_]\w*$/.test(part) && !['__proto__', 'constructor', 'prototype', 'this'].includes(part));
}

// Never pass legacy expressions to a JS evaluator. Only path interpolation
// survives this grammar, including when the input already contains Handlebars.
export function renderTemplate(source: string, email = false, exposed?: string[]) {
  const sample = dictionary();
  const pattern = /<%=\s*([\w.]+)\s*%>|\{\{\s*([\w.]+)\s*\}\}/g;
  const review = () => new Blocked(email ? 'STRICT_EMAIL_REVIEW' : 'LEGACY_TEMPLATE_REVIEW');
  if (/<%|%>|\$\{|\{\{|\}\}|\{\{\{/.test(source.replace(pattern, '')) || /\{\{\{|\}\}\}/.test(source)) throw review();
  const converted = source.replace(pattern, (_, legacy, current) => {
    let field = String(legacy ?? current);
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
    set(sample, field, 'sample');
    return '{{' + field + '}}';
  });
  try {
    const result = Handlebars.compile(converted, { strict: true })(sample);
    if (result !== converted.replace(pattern, 'sample')) throw review();
  } catch {
    throw review();
  }
  return converted;
}

export function presentationConfig(key: string, input: Config) {
  const config = structuredClone(input);
  visitValues(config, (path, value) => {
    if (typeof value !== 'string') return;
    const field = path.at(-1)!;
    if (key === 'recordtype' && path[1] === 'workflowGuards' && field === 'condition') {
      const selector = /^<%=\s*((?:record|metadata|user)(?:\.\w+)+|today)\s*%>$/.exec(value)?.[1];
      if (selector && safeField(selector)) {
        if (template(value)(set(dictionary(), selector, 'true')) !== 'true')
          throw new Blocked('WORKFLOW_CONDITION_REVIEW');
      } else if (/<%|\$\{|\{\{/.test(value)) throw new Blocked('WORKFLOW_CONDITION_REVIEW');
    }
    const email = key === 'emailnotification' && field === 'subject';
    const dashboard =
      ['dashboardtype', 'dashboardview', 'adminDashboard'].includes(key) ||
      (key === 'brandingConfigurationDefaults' && path[0] === 'dashboardTableConfig');
    if (email || (dashboard && ['template', 'renderItemTemplate', 'evaluateRulesTemplate'].includes(field)))
      set(config, path, renderTemplate(value, email));
  });
  return config;
}

export function checkMappings(core: Runtime, queries: Config) {
  for (const [id, query] of Object.entries(queries)) {
    if (!object(query) || !object(query.resultObjectMapping)) continue;
    const record = dictionary();
    const mapping = query.resultObjectMapping;
    const invalid = () => new Blocked('VOCAB_MAPPING_REVIEW ' + id);
    for (const [key, template] of Object.entries(mapping)) {
      if (
        !safeField(key) ||
        typeof template !== 'string' ||
        Object.keys(mapping).some(other => other.startsWith(key + '.'))
      )
        throw invalid();
      const field = /^<%=\s*(record\.[\w.]+)\s*%>$/.exec(template)?.[1] ?? template;
      if (!field.startsWith('record.') || !safeField(field)) throw invalid();
      set(record, field.slice(7), 'sample');
    }
    const service = new core.FormVocabularyService.Services.FormVocabulary();
    const [row] = service.getResultObjectMappings({ records: [record] }, query as never);
    for (const key of Object.keys(mapping))
      if (!row || get(row, key.split('.')) !== 'sample' || (key.includes('.') && Object.hasOwn(row, key)))
        throw invalid();
  }
}
