import { toPath } from 'lodash';
import type { Report } from './discovery';
import { Config, lookup, object, Value, visitValues } from './static-config';

type Reference = {
  path: string;
  registry: 'recordtype' | 'stage' | 'form' | 'dashboardtype' | 'config';
  trigger?: RegExp;
  key?: boolean;
  record?: 'owner' | 'dashboard' | 'view';
};

// Each * consumes one path component, including IDs containing literal dots.
// Some registries use the property name itself as the foreign key.
const references: Reference[] = [
  { path: 'workflow.*', registry: 'recordtype', key: true },
  { path: 'workspacetype.*.name', registry: 'recordtype' },
  { path: 'recordtype.*.relatedTo.*.recordType', registry: 'recordtype' },
  { path: 'recordtype.*.hooks.**.targetWorkflowStageName', registry: 'stage', record: 'owner' },
  { path: 'recordtype.*.hooks.**.options.request.mint.fields', registry: 'config', trigger: /(?:^|\.)raidservice\.mintTrigger$/i },
  { path: 'recordtype.*.hooks.**.targetForm', registry: 'form' },
  { path: 'recordSchema.integrationPins.*.recordType', registry: 'recordtype' },
  { path: 'adminDashboard.*', registry: 'recordtype', key: true },
  // raid.mapping is indexed by mapping profile, which can differ from a record type.
  { path: 'dashboardtype.*.formatRules.sortGroupBy.*.compareFieldValue', registry: 'recordtype' },
  { path: 'workflow.*.*.**.formatRules.sortGroupBy.*.compareFieldValue', registry: 'recordtype' },
  { path: 'dashboardtype.*.formatRules.recordTypeFilterBy', registry: 'recordtype' },
  { path: 'dashboardtype.*.formatRules.queryFilters.*', registry: 'recordtype', key: true },
  { path: 'dashboardtype.*.formatRules.hideWorkflowStepTitleForRecordType.*', registry: 'recordtype' },
  { path: 'dashboardtype.*.formatRules.filterWorkflowStepsBy.*', registry: 'stage', record: 'dashboard' },
  { path: 'dashboardview.*.dashboardType', registry: 'dashboardtype' },
  { path: 'dashboardview.*.sourceRecordType', registry: 'recordtype' },
  { path: 'dashboardview.*.steps.*.sourceRecordType', registry: 'recordtype' },
  { path: 'dashboardview.*.steps.*.baseRecordType', registry: 'recordtype' },
  { path: 'dashboardview.*.steps.*.sourceWorkflowStage', registry: 'stage', record: 'view' },
  { path: 'recordtype.*.workflowGuards.initialStages.*', registry: 'stage', record: 'owner' },
  { path: 'recordtype.*.workflowGuards.saves.*', registry: 'stage', record: 'owner', key: true },
  { path: 'recordtype.*.workflowGuards.transitions.*', registry: 'stage', record: 'owner', key: true },
  { path: 'recordtype.*.workflowGuards.transitions.*.*', registry: 'stage', record: 'owner', key: true },
  { path: 'routes.*.locals.localFormName', registry: 'form' },
  { path: 'form.defaultForm', registry: 'form' },
];
for (const prefix of ['workflow.*.*', 'workflow.*.*.config']) {
  references.push({ path: prefix + '.baseRecordType', registry: 'recordtype' });
  for (const key of ['form', 'formId', 'formName']) references.push({ path: prefix + '.' + key, registry: 'form' });
}

// Field references are read only from structural controls. Event bindings can
// contain similarly named keys that do not select a record type or a form.
export const fieldReferences = {
  recordType: 'recordtype', sourceRecordType: 'recordtype', targetRecordType: 'recordtype',
  form: 'form', formId: 'form', formName: 'form', targetForm: 'form',
} as const;

export function fieldLinks(definition: Config) {
  const links: Partial<Record<keyof typeof fieldReferences, string>> = {};
  for (const key of Object.keys(fieldReferences) as (keyof typeof fieldReferences)[]) {
    const value = definition[key];
    if (typeof value === 'string' && value) links[key] = value;
  }
  return links;
}

const rules = references.map(rule => ({ ...rule, parts: rule.path.split('.') }));

function matches(parts: string[], keys: string[]) {
  const rest = parts.indexOf('**');
  if (rest === -1 && parts.length !== keys.length) return false;
  if (rest >= 0 && keys.length < parts.length - 1) return false;
  return parts.every((part, i) => part === '*' || part === '**' ||
    part === keys[rest >= 0 && i > rest ? keys.length - parts.length + i : i]);
}

export function transitionForms(config: Config, include: (owner: string, form: string, path: string[]) => void) {
  const rule = rules.find(r => r.parts.at(-1) === 'targetForm')!;
  visitValues(config.recordtype, (keys, value) => {
    if (typeof value === 'string' && matches(rule.parts, ['recordtype', ...keys])) include(keys[0], value, keys);
  });
}

export function hasStage(workflow: Value, id: string) {
  return !!workflow && typeof workflow === 'object' && Object.entries(workflow).some(([name, stage]) =>
    object(stage) && (Array.isArray(workflow) ? stage.name === id : name === id));
}

export type RegistryEdge = (keys: string[], registry: string, id: string) => void;

export function checkRegistryReferences(config: Config, builtIns: Set<string>, report: Report, edge?: RegistryEdge) {
  const forms = object(config.form) ? config.form.forms : config.forms;
  visitValues(config, (keys, value) => {
    for (const rule of rules) {
      if (!matches(rule.parts, keys)) continue;
      if (rule.parts.at(-1) === 'compareFieldValue' &&
          lookup(config, [...keys.slice(0, -3), 'groupBy']) !== 'groupedByRecordType') continue;
      // DashboardLegacyConversion uses the page slug for queryFilters, but
      // recordTypeFilterBy (checked separately) for the actual lookup.
      if (rule.path === 'dashboardtype.*.formatRules.queryFilters.*' &&
          typeof lookup(config, keys.slice(0, 3).concat('recordTypeFilterBy')) === 'string') continue;
      const id = rule.key ? keys.at(-1) : value;
      if (typeof id !== 'string' || !id || (rule.key && id.startsWith('_'))) continue;
      if (rule.registry !== 'stage' && rule.registry !== 'config') edge?.(keys, rule.registry, id);
      let exists: boolean;
      switch (rule.registry) {
        case 'config': {
          const trigger = lookup(config, [...keys.slice(0, -4), 'function']);
          if (typeof trigger !== 'string' || !rule.trigger?.test(trigger)) continue;
          const path = Object.hasOwn(config, id) ? [id] : toPath(id);
          if (lookup(config, path) === undefined) report('config', 'MISSING_V4_DEPENDENCY', 1, id, keys);
          continue;
        }
        case 'recordtype':
        case 'dashboardtype':
          exists = object(lookup(config, [rule.registry, id]));
          break;
        case 'form':
          exists = builtIns.has(id) || (object(forms) && object(forms[id]));
          break;
        case 'stage': {
          const type = rule.record === 'owner' ? keys[1]
            : rule.record === 'dashboard' ? lookup(config, keys.slice(0, 3).concat('recordTypeFilterBy'))
            : rule.record === 'view' ? lookup(config, keys.slice(0, -1).concat('sourceRecordType')) ??
              lookup(config, keys.slice(0, 2).concat('sourceRecordType')) : undefined;
          if (typeof type === 'string') edge?.(keys, 'workflow', type);
          else if (object(config.workflow)) for (const [owner, stages] of Object.entries(config.workflow))
            if (hasStage(stages, id)) edge?.(keys, 'workflow', owner);
          exists = typeof type === 'string' ? hasStage(lookup(config, ['workflow', type]), id)
            : object(config.workflow) && Object.values(config.workflow).some(workflow => hasStage(workflow, id));
          break;
        }
      }
      if (!exists) report('config', 'MISSING_V4_' + rule.registry.toUpperCase(), 1, id, keys);
    }
  });
}
