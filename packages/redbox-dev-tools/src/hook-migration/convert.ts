import * as path from 'node:path';
import Handlebars from 'handlebars';
import { isEqual, merge, set, uniqWith } from 'lodash';
import type { MigratedWorkflowForm, MigrationOverrides } from '@researchdatabox/redbox-core';
import { assertJsonSafe } from '../commands/form-config';
import { migrateHookDependencyContract } from '../hook-dependencies';
import { hash, json, readJson } from './files';
import { planMigration } from './plan';
import { configMoves } from './config-moves';
import { seeds } from './seed-inventory';
import { Config, dictionary, lookup, object, visitValues, credentialUrl, credentialPath } from './static-config';

export type Review = ReturnType<typeof planMigration>;
export type Runtime = typeof import('@researchdatabox/redbox-core');
export class Blocked extends Error {}

export function blockers({ plan, choices, production }: Review, scoped: boolean) {
  const independent = new Set(
    plan.contributions
      .filter(
        c =>
          !production.has(c.file) &&
          ['development', 'assets', 'views', 'locales', 'language-defaults'].includes(c.group)
      )
      .map(c => c.file)
  );
  const informational = ['FORM_RETAINED', 'POLICY_CHOICE', 'V4_DEPENDENCY', 'MERGE_DIRECTIVE', 'SHARED_DEPENDENCY'];
  const issues = plan.findings
    .filter(
      f =>
        !informational.includes(f.code) &&
        !(scoped && independent.has(f.file) && !f.scope && !['SECRET_REVIEW', 'UNSAFE_SOURCE'].includes(f.code))
    )
    .map(f => f.code + ' ' + f.file);
  const covered = new Set([
    ...plan.mergeOrder,
    ...plan.registrations.flatMap(r => r.dependencies),
    'package.json',
    'Dockerfile',
  ]);
  for (const c of plan.contributions) {
    if (covered.has(c.file)) continue;
    if (
      c.group === 'code' &&
      ['assignment', 'call.mergeHookConfig', 'code'].includes(c.subject) &&
      !/^(api|typescript)\//.test(c.file)
    )
      continue;
    if (scoped && independent.has(c.file)) continue;
    issues.push('UNSUPPORTED_' + c.group.toUpperCase() + ' ' + c.file);
  }
  for (const { choice } of choices) if (choice.action !== 'drop-form') issues.push('MANUAL_DECISION_REVIEW');
  if (plan.unresolvedRegistrations.length) issues.push('UNRESOLVED_FORMS');
  if (plan.operations.some(o => o.action === 'conflict')) issues.push('FILE_CONFLICT');
  if (plan.dependencies.some(d => d.section !== 'dependencies' || d.file !== 'package.json'))
    issues.push('DEPENDENCY_REVIEW');
  return [...new Set(issues)];
}

export function effectiveConfig(core: Runtime, config: Config) {
  const result: Record<string, any> = { ...core.Config };
  for (const [key, value] of Object.entries(config)) {
    if (!object(value) || !Object.hasOwn(core.Config, key)) throw new Blocked('CONFIG_REVIEW ' + key);
    result[key] = core.mergeRedboxConfig(key, result[key], value);
  }
  return result;
}

const legacyLookup = /@(?:metadata|record)\s*\[/;
const anchorLookup = /\{\{((?:formData|workflow)(?:\.[a-zA-Z_][\w]*)+)\}\}/g;

// ContentComponent's template context exposes formData and workflow. The
// v4 visitor quotes bracketed paths inside concat, which makes them literal.
function migrateAnchors(form: Config) {
  visitValues(form, (_, config) => {
    if (!object(config) || typeof config.template !== 'string' || !object(config.content)) return;
    const href = config.content.href;
    if (typeof href !== 'string' || !legacyLookup.test(href)) return;
    if (
      !href.startsWith('/@branding/@portal/') ||
      /[{}"<>\\]/.test(href) ||
      !config.template.startsWith('<a href="{{concat ')
    )
      throw new Blocked('FORM_LOOKUP_REVIEW');
    const mapped = href
      .replace(/@(branding|portal|oid)\b/g, '{{$1}}')
      .replace(/@(metadata|record)\[([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)\]/g, (_, source, path: string) => {
        if (
          path.split('.').some(k => Object.hasOwn(Object.prototype, k) || k === 'prototype') ||
          (source === 'record' && !path.startsWith('workflow.'))
        )
          throw new Blocked('FORM_LOOKUP_REVIEW');
        return '{{' + (source === 'metadata' ? 'formData.' : '') + path + '}}';
      });
    config.template = config.template.replace(/^<a href="\{\{concat [^{}]+\}\}"/, () => '<a href="' + mapped + '"');
    config.content.href = mapped;
  });
  visitValues(form, (_, value) => {
    if (typeof value === 'string' && legacyLookup.test(value)) throw new Blocked('FORM_LOOKUP_REVIEW');
  });
}

async function verifyAnchors(core: Runtime, form: MigratedWorkflowForm['form'], merged: Record<string, any>) {
  const expected = new Map<string, string>();
  const context = { branding: 'default', portal: 'rdmp', oid: 'record-id', formData: {}, workflow: {} };
  visitValues(form as unknown as Config, (_, config) => {
    if (!object(config) || !object(config.content) || typeof config.content.href !== 'string') return;
    const href = config.content.href;
    if (!href.startsWith('/{{branding}}/{{portal}}/')) return;
    const rendered = href
      .replace(anchorLookup, (_, path: string) => {
        const sample = 'sample-' + path.replaceAll('.', '-');
        set(context, path, sample);
        return sample;
      })
      .replaceAll('{{branding}}', 'default')
      .replaceAll('{{portal}}', 'rdmp')
      .replaceAll('{{oid}}', 'record-id');
    expected.set(href, rendered);
  });
  if (!expected.size) return;
  const service = new core.FormsService.Services.Forms();
  const client = await service.buildClientFormConfig(
    structuredClone(form),
    'view',
    ['Researcher', 'Admin', 'Librarians'],
    context.formData,
    merged.reusableFormDefinitions,
    'default',
    {},
    undefined,
    false,
    true,
    { hydrateVocabulary: false }
  );
  const handlebars = Handlebars.create();
  handlebars.registerHelper('t', (key: string) => key);
  visitValues(client as unknown as Config, (_, config) => {
    if (
      !object(config) ||
      !object(config.content) ||
      typeof config.content.href !== 'string' ||
      typeof config.template !== 'string'
    )
      return;
    const href = config.content.href;
    const wanted = expected.get(href);
    if (!wanted) return;
    const html = handlebars.compile(config.template)({ ...context, content: config.content });
    // Only substitutions are escaped by Handlebars. Probe values are URL-safe,
    // and literal query separators such as '=' must remain unchanged.
    if (!html.includes('href="' + wanted + '"')) throw new Blocked('FORM_LOOKUP_REVIEW');
    expected.delete(href);
  });
  if (expected.size) throw new Blocked('FORM_LOOKUP_REVIEW');
}

export async function verifyForms(
  core: Runtime,
  forms: Record<string, MigratedWorkflowForm['form']>,
  merged: Record<string, any>
) {
  const { consoleLogger } = require('@researchdatabox/sails-ng-common');
  const offline = core.buildOfflineLookupInventory(
    merged.vocab ?? {},
    [...Object.keys(seeds.vocabularies), ...(merged.vocab?.bootstrapRvaImports === false ? [] : seeds.rvaRefs)],
    { namedQueries: merged.namedQuery?.queries, bootstrapDefinitions: seeds.namedQueries }
  );
  for (const [id, form] of Object.entries(forms)) {
    try {
      await verifyAnchors(core, form, merged);
      await core.migrateFormConfigVerify(form, consoleLogger, {
        offline,
        reusableFormDefs: merged.reusableFormDefinitions,
      });
    } catch (error) {
      if (error instanceof Blocked) throw error;
      throw new Blocked('FORM_VERIFICATION ' + id);
    }
  }
}

// Accept only static paths. Never evaluate legacy lodash expressions or helpers.
function namedQueries(core: Runtime, definitions: Config, registered?: Config) {
  const queries = structuredClone(definitions);
  let service: InstanceType<typeof core.NamedQueryService.Services.NamedQueryService> | undefined;
  visitValues(queries, (keys, value) => {
    if (typeof value !== 'string' || !/<%|%>|\$\{|\{\{|\}\}/.test(value)) return;
    const [, group, , property] = keys;
    const result = group === 'resultObjectMapping' && keys.length === 3;
    const parameter = group === 'queryParams' && property === 'template' && keys.length === 4;
    if (!result && !parameter) throw new Blocked('NAMED_QUERY_TEMPLATE_REVIEW');
    const sample = dictionary();
    const pattern = /<%=\s*([\w.]+)\s*%>|\{\{\s*([\w.]+)\s*\}\}/g;
    let count = 0;
    const converted = value.replace(pattern, (_, legacy, current) => {
      const path = String(legacy ?? current);
      const parts = path.split('.');
      if (
        !(result ? parts[0] === 'record' : ['value', 'queryParams', 'paramMap'].includes(parts[0])) ||
        parts.some(
          part => !/^[a-zA-Z_]\w*$/.test(part) || Object.hasOwn(Object.prototype, part) || part === 'prototype'
        )
      )
        throw new Blocked('NAMED_QUERY_TEMPLATE_REVIEW');
      set(sample, parts, 'sample-' + path);
      count++;
      return '{{' + path + '}}';
    });
    if (!count || /<%|%>|\$\{|\{\{|\}\}/.test(value.replace(pattern, '')))
      throw new Blocked('NAMED_QUERY_TEMPLATE_REVIEW');
    const expected = value.replace(pattern, (_, legacy, current) => 'sample-' + (legacy ?? current));
    const template = registered ? lookup(registered, keys) : converted;
    service ??= new core.NamedQueryService.Services.NamedQueryService();
    if (template !== converted || service.runTemplate(template, sample) !== expected)
      throw new Blocked('NAMED_QUERY_TEMPLATE_REVIEW');
    set(queries, keys, converted);
  });
  return queries;
}

function matchesLeaves(actual: unknown, expected: unknown): boolean {
  if (!expected || typeof expected !== 'object') return isEqual(actual, expected);
  if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) return false;
  return Object.entries(expected).every(
    ([key, value]) => Object.hasOwn(actual, key) && matchesLeaves(Reflect.get(actual, key), value)
  );
}

// Only relocate explicit, audited paths. Do not allow a legacy value to
// overwrite an independently supplied v5 value or invalidate a merge directive.
function moveSettings(config: Config, review: Review, core: Runtime) {
  for (const [source, target] of Object.entries(configMoves)) {
    const parts = source.split('.');
    const value = lookup(config, parts);
    if (value === undefined) continue;
    const [root, property] = parts;
    const replace = lookup(config, [root, '_dontMerge']);
    if (Array.isArray(replace) && replace.includes(property)) throw new Blocked('CONFIG_MOVE_REVIEW ' + source);
    if (target === null) {
      if (lookup(review.owned, parts) !== undefined) throw new Blocked('NO_V5_READER ' + source);
      // An unrelated v4 base setting must not be copied into the hook.
    } else {
      if (source === 'views.engine' && value !== 'ejs') throw new Blocked('VIEW_ENGINE_REVIEW');
      if (source === 'record.customFields' && !object(value)) throw new Blocked('CONTEXT_VARIABLE_REVIEW');
      if (source === 'record.attachments.stageDir' && (typeof value !== 'string' || !value.trim()))
        throw new Blocked('UPLOAD_DIRECTORY_REVIEW');
    }
    const destinations = typeof target === 'string' ? [target] : (target ?? []);
    const paths = destinations.map(destination => {
      const dest = destination.split('.').map(part => {
        if (part !== '$stagingDisk') return part;
        const storage = effectiveConfig(core, config.storage ? { storage: config.storage } : {}).storage;
        const name = storage.stagingDisk ?? 'staging';
        if (
          typeof name !== 'string' ||
          !name ||
          ['__proto__', 'constructor', 'prototype', storage.primaryDisk ?? 'primary'].includes(name) ||
          storage.disks?.[name]?.driver !== 'fs'
        )
          throw new Blocked('STAGING_DISK_REVIEW');
        return name;
      });
      if (lookup(config, dest) !== undefined) throw new Blocked('CONFIG_MOVE_CONFLICT ' + source);
      for (let i = 1; i < dest.length; i++) {
        const parent = lookup(config, dest.slice(0, i));
        if (parent !== undefined && !object(parent)) throw new Blocked('CONFIG_MOVE_CONFLICT ' + source);
      }
      return dest;
    });
    const parent = lookup(config, parts.slice(0, -1)) as Config;
    delete parent[parts.at(-1)!];
    for (const dest of paths) set(config, dest, value);
  }
}

function configOf(review: Review, core: Runtime) {
  const { plan, effective, owned } = review;
  const config = dictionary();
  visitValues(effective, (keys, value) => {
    if (['_delete', '_dontMerge'].includes(keys.at(-1)!) || value === undefined) throw new Blocked('UNRESOLVED_MERGE');
  });
  const keys = new Set([...Object.keys(owned), ...plan.configRegistrations.map(c => c.scope[0])]);
  for (const key of keys) {
    if (key === 'form' || key === 'forms') continue;
    const value = effective[key];
    if (!object(value) || !Object.hasOwn(core.Config, key)) throw new Blocked('CONFIG_REVIEW ' + key);
    // Controller/action resolution needs the runtime registry introduced in H3.
    if (key === 'routes' && Object.keys(value).length) throw new Blocked('UNRESOLVED_ROUTE');
    config[key] = key === 'namedQuery' ? namedQueries(core, value) : structuredClone(value);
  }
  // v4 replaces at every depth. Replace the complete, reconstructed sibling
  // at the top level so the loader cannot merge an old array tail back in.
  for (const item of plan.contributions)
    for (const [key, property, ...tail] of item.replacedPaths ?? []) {
      if (key === 'namedQuery') throw new Blocked('NAMED_QUERY_MERGE_REVIEW');
      const changed = [key, property, ...tail].join('.');
      if (
        Object.keys(configMoves).some(
          source => source === changed || source.startsWith(changed + '.') || changed.startsWith(source + '.')
        )
      )
        throw new Blocked('CONFIG_MOVE_REVIEW ' + key);
      const layer = config[key];
      if (!object(layer) || !property) continue;
      if (!Object.hasOwn(layer, property)) {
        if (lookup(core.Config as unknown as Config, [key, property, ...tail]) !== undefined)
          throw new Blocked('DELETE_REVIEW ' + key);
        continue;
      }
      const previous = Array.isArray(layer._dontMerge) ? layer._dontMerge : [];
      layer._dontMerge = [...new Set([...previous, property])];
    }
  // v5 reads bootstrap rules from auth, but resolves login settings through
  // ConfigService.getBrand. Never flatten a tenant-specific override globally.
  const auth = config.auth;
  if (object(auth)) {
    if (
      Object.keys(auth).some(k => !['default', '_dontMerge'].includes(k) && !Object.hasOwn(core.Config.auth, k)) ||
      (auth.defaultBrand !== undefined && auth.defaultBrand !== 'default')
    )
      throw new Blocked('BRAND_AUTH_REVIEW');
    if (Object.hasOwn(auth, 'default') && !object(auth.default)) throw new Blocked('BRAND_AUTH_REVIEW');
  }
  moveSettings(config, review, core);
  // A service in the scaffold (notably ExampleService) is not a runtime
  // provider. Resolve only methods actually exported by the core registry.
  visitValues(config, (keys, value) => {
    const key = keys.at(-1);
    if (key !== 'function' && key !== 'fnName') return;
    const match = typeof value === 'string' && /^(?:sails\.services\.)?([\w$]+)\.([\w$]+)$/.exec(value);
    if (!match) throw new Blocked('DYNAMIC_REFERENCE');
    const name = Object.keys(core.ServiceExports).find(n => n.toLowerCase() === match[1].toLowerCase());
    try {
      if (!name) throw Error();
      const service = Reflect.get(core.ServiceExports, name);
      if (!Object.hasOwn(service, match[2]) || typeof service[match[2]] !== 'function') throw Error();
    } catch {
      throw new Blocked(key === 'fnName' ? 'MISSING_JOB' : 'MISSING_TRIGGER');
    }
  });
  return { config, merged: verifyConfig(core, review, config) };
}

function jobsByName(jobs: unknown): Config {
  const result = dictionary();
  if (!jobs || typeof jobs !== 'object') throw new Blocked('INVALID_JOBS');
  for (const [id, job] of Object.entries(jobs)) {
    if (!object(job)) throw new Blocked('INVALID_JOB');
    const { name, ...definition } = job;
    const key = Array.isArray(jobs) ? typeof name === 'string' && name.trim() : id;
    if (
      !key ||
      !key.trim() ||
      Object.hasOwn(result, key) ||
      Object.hasOwn(Object.prototype, key) ||
      key === 'prototype' ||
      (!Array.isArray(jobs) && name !== undefined && name !== key)
    )
      throw new Blocked('INVALID_JOB_NAME');
    result[key] = definition;
  }
  return result;
}

// getBrand reads the Sails global synchronously. Restore it before returning
// and omit live brandingAware overrides from this offline verification.
function withConfig<T>(config: Record<string, unknown>, read: () => T) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
  try {
    Object.defineProperty(globalThis, 'sails', {
      configurable: true,
      writable: true,
      value: { config, log: { warn() {} } },
    });
    return read();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sails', previous);
    else Reflect.deleteProperty(globalThis, 'sails');
  }
}

// Probe the actual v5 substitution service with distinct request and record
// values. A successful merge alone cannot detect a field read from the wrong source.
function verifyContext(core: Runtime, merged: Record<string, any>, definitions: Config) {
  for (const [id, field] of Object.entries(definitions)) {
    if (!object(field)) throw new Blocked('CONTEXT_VARIABLE_REVIEW');
    const { source, type, field: name, parseUrl, searchParams } = field;
    const marker = 'migration-probe';
    const request = {
      session: {},
      user: {},
      param: (key: string) => (key === name ? sample : ''),
      get: (key: string) => (typeof name === 'string' && key === name.toLowerCase() ? sample : ''),
    };
    const record = {};
    const sample = parseUrl
      ? 'https://migration.invalid/?' + encodeURIComponent(String(searchParams)) + '=' + marker
      : marker;
    let expected = parseUrl && !searchParams ? sample : marker;
    if (name === undefined && (source === 'metadata' || source === 'record') && id === '@' + source) expected = '';
    else if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.split(/[.[\]]/).some(k => ['__proto__', 'constructor', 'prototype'].includes(k))
    )
      throw new Blocked('CONTEXT_VARIABLE_REVIEW');
    else if (source === 'metadata' || source === 'record')
      set(record, source === 'metadata' ? 'metadata.' + name : name, marker);
    else if (source === 'request' && (type === 'user' || type === 'session')) set(request[type], name, sample);
    else if (source !== 'request' || (type !== 'param' && type !== 'header'))
      throw new Blocked('CONTEXT_VARIABLE_REVIEW');
    const values = withConfig(merged, () =>
      core.ContextVariableUtils.evaluateContextVariables(
        request as unknown as Parameters<typeof core.ContextVariableUtils.evaluateContextVariables>[0],
        record
      )
    );
    if (values[id] !== expected) throw new Blocked('CONTEXT_VARIABLE_REVIEW');
  }
}

// Compare the loader's result with the v4 definitions at their runtime read paths.
// Run this both before publication and against the compiled hook's registrations.
export function verifyConfig(core: Runtime, review: Review, config: Config) {
  const merged = effectiveConfig(core, config);
  const projected = dictionary();
  // Auth and named queries have dedicated read-path checks below.
  for (const key of new Set(Object.keys(configMoves).map(path => path.split('.')[0])))
    if (key !== 'auth' && key !== 'namedQuery' && object(config[key]))
      projected[key] = structuredClone(review.effective[key]);
  if (object(review.owned.storage)) projected.storage = structuredClone(review.effective.storage);
  moveSettings(projected, review, core);
  if (object(review.owned.record)) {
    const fields = lookup(review.effective, ['record', 'customFields']);
    if (object(fields)) verifyContext(core, merged, fields);
    const stage = lookup(review.effective, ['record', 'attachments', 'stageDir']);
    if (stage !== undefined) {
      const attachments = merged.record.attachments;
      if ((attachments.store ?? 'file') !== 'file' || attachments.file?.directory !== stage)
        throw new Blocked('UPLOAD_DIRECTORY_REVIEW');
      const disk = withConfig(merged, () =>
        new core.StorageManagerService.Services.StorageManager().getStagingDiskConfig()
      );
      if (disk.driver !== 'fs' || disk.config.root !== stage) throw new Blocked('STAGING_DISK_REVIEW');
    }
  }
  for (const key of Object.keys(config)) {
    const original = (projected[key] ?? review.effective[key] ?? {}) as Config;
    const expected = key === 'namedQuery' ? namedQueries(core, original, merged.namedQuery.queries) : original;
    const replace = lookup(config, [key, '_dontMerge']);
    for (const [name, value] of Object.entries(expected)) {
      const replacing = Array.isArray(replace) && replace.includes(name);
      let actual = merged[key][name];
      let wanted: unknown = value;
      if (key === 'auth' && name === 'default') {
        actual = withConfig(merged, () => new core.ConfigService.Services.Config().getBrand('default', 'auth'));
      } else if (key === 'namedQuery') {
        if (
          !name ||
          name === 'queries' ||
          !object(value) ||
          typeof value.collectionName !== 'string' ||
          !value.collectionName.trim()
        )
          throw new Blocked('INVALID_NAMED_QUERY');
        actual = merged.namedQuery.queries?.[name];
      } else if (key === 'agendaQueue' && name === 'jobs') {
        const base = replacing ? {} : jobsByName(core.Config.agendaQueue.jobs ?? {});
        wanted = merge({}, base, jobsByName(value));
      } else if (key === 'auth' && name === 'rules' && Array.isArray(value) && !replacing) {
        wanted = uniqWith([...(core.Config.auth.rules ?? []), ...value], isEqual);
      }
      const exact = replacing || (key === 'agendaQueue' && name === 'jobs') || (key === 'auth' && name === 'rules');
      if (!(exact ? isEqual(actual, wanted) : matchesLeaves(actual, wanted)))
        throw new Blocked('CONFIG_PARITY ' + key + '.' + name);
    }
  }
  return merged;
}

export async function convert(review: Review) {
  const { plan, effective } = review;
  const core: Runtime = require('@researchdatabox/redbox-core');
  const common = require('@researchdatabox/sails-ng-common');
  const records = new Set(
    Object.values(common)
      .filter((v): v is Function => typeof v === 'function' && v.prototype)
      .map(v => v.prototype)
  );
  const { config, merged } = configOf(review, core);
  const files = new Map<string, string>();
  const forms = new Map<string, MigratedWorkflowForm & { overrides: MigrationOverrides }>();
  const imports: string[] = [],
    entries: string[] = [];
  for (const { id, core: alias } of plan.registrations) {
    if (alias) {
      if (!Object.hasOwn(core.FormConfigExports, id)) throw new Blocked('MISSING_CORE_FORM ' + id);
      if (lookup(effective, ['form', 'forms', id]) || lookup(effective, ['forms', id]))
        throw new Blocked('CORE_FORM_OVERRIDE ' + id);
      entries.push(JSON.stringify(id) + ': CoreForms[' + JSON.stringify(id) + ']');
      continue;
    }
    const raw = lookup(effective, ['form', 'forms', id]) ?? lookup(effective, ['forms', id]);
    if (!object(raw)) throw new Blocked('FORM_REVIEW ' + id);
    const visitor = new core.MigrationV4ToV5FormConfigVisitor(common.consoleLogger);
    const override = plan.overrides.find(i => i.file === id + '.json');
    const parsed = core.MigrationOverridesSchema.safeParse(
      override ? readJson(path.join(plan.out, 'overrides', override.file)) : { version: 1 }
    );
    if (!parsed.success) throw Error('Invalid migration override for ' + id);
    const overrides = parsed.data;
    if (Object.keys(overrides.validationOverrides ?? {}).length) throw new Blocked('MANUAL_VALIDATION ' + id);
    visitor.overrides = overrides;
    const form = await visitor.start({ data: { ...raw, name: id } }).catch(() => {
      if (visitor.accessBlocks.length) throw new Blocked('EDIT_ACCESS ' + id + ' ' + visitor.accessBlocks.join(', '));
      throw new Blocked('FORM_CONVERSION ' + id);
    });
    form.name = id;
    const variable = 'form' + forms.size;
    imports.push('import ' + variable + " from './" + id + "';");
    entries.push(JSON.stringify(id) + ': ' + variable);
    forms.set(id, { form, graph: visitor.graph, overrides });
  }
  const linked = new Set<string>();
  for (const [owner, stages] of Object.entries(merged.workflow ?? {})) {
    if (Array.isArray(stages)) throw new Blocked('WORKFLOW_SHAPE ' + owner);
    const steps = Object.entries(stages as Record<string, any>).map(([key, stage]) => ({
      name: key,
      config: stage.config,
    }));
    if (steps.some(step => !step.config?.form || step.config.workflow?.stage !== step.name))
      throw new Blocked('WORKFLOW_SHAPE ' + owner);
    const members = [...new Set(steps.map(s => s.config.form))].flatMap(id => {
      const member = forms.get(id);
      if (!member) {
        if (!plan.registrations.some(r => r.core && r.id === id)) throw new Blocked('MISSING_WORKFLOW_FORM ' + owner);
        return [];
      }
      if (linked.has(id)) throw new Blocked('SHARED_WORKFLOW_FORM ' + id);
      linked.add(id);
      return [member];
    });
    if (!merged.recordtype?.[owner]) throw new Blocked('MISSING_RECORDTYPE ' + owner);
    try {
      core.linkMigrationWorkflow(members, steps, merged.recordtype?.[owner]?.recordValidation?.operations ?? {});
    } catch {
      throw new Blocked('WORKFLOW_LINK ' + owner);
    }
  }
  const summary = [];
  const emitted: Record<string, MigratedWorkflowForm['form']> = Object.create(null);
  for (const [id, { form, graph, overrides }] of forms) {
    const report = core.migrationReport(graph, overrides, true);
    const rules = report.rules.map(({ id, status, weakensValidation }) => ({ id, status, weakensValidation }));
    const gap = rules.find(r => r.weakensValidation || r.status === 'unsupported' || r.status === 'best-effort');
    if (gap) throw new Blocked('RULE_REVIEW ' + id + ' ' + gap.id);
    assertJsonSafe(form, records);
    emitted[id] = JSON.parse(json(form));
    migrateAnchors(emitted[id] as unknown as Config);
    const source = core.emitMigration(emitted[id], true);
    files.set('src/form-config/' + id + '.ts', source);
    summary.push({
      id,
      hash: hash(source),
      rules,
      warnings: report.warnings.map(w => w.id),
      fields: [...graph.fields.values()].map(({ path, shape, bindings }) => ({ path, shape, bindings })),
    });
  }
  if (forms.size) files.set('src/form-config/_helpers.ts', core.migrationHelperSource);
  await verifyForms(core, emitted, merged);
  visitValues({ config, forms: emitted } as unknown as Config, (keys, value) => {
    if (typeof value === 'string' && value.includes('<%')) throw new Blocked('LEGACY_TEMPLATE_REVIEW');
    if (
      credentialUrl(value) ||
      credentialPath(keys, value) ||
      keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))
    ) {
      throw new Blocked('UNSAFE_CONFIGURATION');
    }
  });
  if (plan.registrations.some(r => r.core))
    imports.push("import { FormConfigExports as CoreForms } from '@researchdatabox/redbox-core';");
  files.set(
    'src/form-config/index.ts',
    [...imports, 'export const FormConfigExports = { ' + entries.join(', ') + ' };', ''].join('\n')
  );
  const configKeys = Object.keys(config);
  const header = configKeys.map((key, i) => {
    const type = key === 'recordtype' ? 'RecordTypeConfig' : key === 'workflow' ? 'WorkflowConfig' : undefined;
    const annotation =
      type && !lookup(config, [key, '_dontMerge']) ? " satisfies import('@researchdatabox/redbox-core')." + type : '';
    files.set('src/config/' + key + '.ts', 'export default ' + json(config[key]).trimEnd() + annotation + ';\n');
    return 'import config' + i + " from './config/" + key + "';";
  });
  const hasForms = entries.length > 0;
  const hasConfig = configKeys.length > 0;
  if (hasForms) header.push("import { FormConfigExports } from './form-config';");
  files.set(
    'src/index.ts',
    [
      "import { defineRedboxHook } from '@researchdatabox/redbox-core';",
      ...header,
      'module.exports = defineRedboxHook({',
      ...(hasConfig
        ? [
            '  registerRedboxConfig: () => ({ ' +
              configKeys.map((k, i) => JSON.stringify(k) + ': config' + i).join(', ') +
              ' }),',
          ]
        : []),
      ...(hasForms
        ? ['  registerRedboxFormConfigs: () => FormConfigExports,', '  additionalExports: { FormConfigExports },']
        : []),
      '});',
      '',
    ].join('\n')
  );
  const pkg = readJson(path.join(plan.to, 'package.json'));
  pkg.sails = { isHook: true, hookName: plan.identity.hookName, hasConfig, hasFormConfigs: hasForms };
  pkg.dependencies = Object.fromEntries(plan.dependencies.map(d => [d.name, d.version]));
  files.set('package.json', json(migrateHookDependencyContract(pkg, plan.redboxCoreVersion)));
  for (const integration of [false, true]) {
    const target = integration ? 'integration/hook-registration' : 'unit/index';
    const specifier = integration ? pkg.name : '../../dist/index.js';
    files.set(
      'test/' + target + '.test.ts',
      [
        '/// <reference types="mocha" />',
        "import { strict as assert } from 'node:assert';",
        "describe('Migrated hook', () => {",
        "  it('registers the reviewed configuration and forms', () => {",
        '    const hook = require(' + JSON.stringify(specifier) + ');',
        '    assert.deepEqual(Object.keys(hook.registerRedboxConfig?.() ?? {}), ' + JSON.stringify(configKeys) + ');',
        '    assert.deepEqual(Object.keys(hook.registerRedboxFormConfigs?.() ?? {}), ' +
          JSON.stringify(plan.registrations.map(r => r.id)) +
          ');',
        ...(integration
          ? [
              ...plan.registrations.map(
                r => "    assert.ok(require(process.cwd() + '/api/form-config').forms[" + JSON.stringify(r.id) + ']);'
              ),
              ...plan.configRegistrations
                .filter(r => ['workflow', 'recordtype'].includes(r.registry))
                .map(
                  r =>
                    '    assert.ok((globalThis as any).sails.config.' + r.registry + '[' + JSON.stringify(r.id) + ']);'
                ),
            ]
          : []),
        '  });',
        '});',
        '',
      ].join('\n')
    );
  }
  return { files, summary, config, emitted };
}
