import { handlebarsCompile } from '@researchdatabox/sails-ng-common';
import { safeField, renderTemplate as convertTemplate } from '@researchdatabox/redbox-core/dist/loader/LegacyTemplate';
import { get, set, template } from 'lodash';
import { Blocked } from './bootstrap';
import type { Runtime } from './convert';
import { Config, dictionary, object, visitValues } from './static-config';

export function renderTemplate(source: string, options: Parameters<typeof convertTemplate>[1] = {}) {
  try {
    return convertTemplate(source, options);
  } catch {
    throw new Blocked(options.email ? 'STRICT_EMAIL_REVIEW' : 'LEGACY_TEMPLATE_REVIEW');
  }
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
      (key === 'workflow' && path.slice(2, 5).join('.') === 'config.dashboard.table') ||
      ['dashboardtype', 'dashboardview', 'adminDashboard'].includes(key) ||
      (key === 'brandingConfigurationDefaults' && path[0] === 'dashboardTableConfig');
    if (email || (dashboard && ['template', 'renderItemTemplate', 'evaluateRulesTemplate'].includes(field)))
      set(config, path, renderTemplate(value, { email, plain: email || path.includes('queryFilters') }));
  });
  return config;
}

export function checkMappings(core: Runtime, queries: Config, forms: Record<string, unknown>) {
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
    // Inspect the converted component config consumed by TypeaheadDataService.
    visitValues(forms as Config, (_, component) => {
      if (!object(component) || component.class !== 'TypeaheadInputComponent' || !object(component.config)) return;
      const fields = component.config;
      if (fields.sourceType !== 'namedQuery' || fields.queryId !== id) return;
      for (const path of [fields.labelField ?? 'label', fields.valueField ?? 'value'])
        if (typeof path !== 'string' || !safeField(path) || get(row, path.split('.')) !== 'sample') throw invalid();
    });
    for (const key of Object.keys(mapping))
      if (!row || get(row, key.split('.')) !== 'sample' || (key.includes('.') && Object.hasOwn(row, key)))
        throw invalid();
  }
}

// DashboardComponent.buildRowImports exposes selected staged-record fields.
// Build metadata from the stage's form independently of the requested paths.
export function checkDashboardRow(source: string, type: string, stage: string, paths: (string | undefined)[]) {
  const metadata = dictionary();
  for (const path of paths) if (path && safeField(path)) set(metadata, path, 'Sample field');
  const context = {
    metadata, recordType: type, packageType: type, metaMetadata: { type, createdOn: '2025-01-01', lastSaveDate: '2025-01-02' },
    workflow: { stage, stageLabel: stage }, dateCreated: '2025-01-01', dateModified: '2025-01-02',
    oid: 'sample-id', title: 'Sample title', dashboardTitle: 'Sample title', hasEditAccess: true,
    branding: 'default', portal: 'default', rootContext: '/default/default', baseUrl: 'https://example.org',
  };
  const safe = renderTemplate(source);
  if (safe !== source || !handlebarsCompile(safe, { strict: true })(context).trim())
    throw new Blocked('DASHBOARD_PARITY');
}
