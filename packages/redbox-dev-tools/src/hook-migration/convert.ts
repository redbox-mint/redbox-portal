import { legacyQueryCollection } from '@researchdatabox/redbox-core/dist/loader/ConsumerImpact';
import { migrationSource, upgradeFile } from './upgrade';
import { recordEvidence } from './records';
import { summaryFields } from './legacy-fields';
import { themeFile } from './theme';
import { presentationConfig } from './renderers';
import { serviceProvider } from './service-names';
import { policyLookup, routeContracts } from './routes';
import { registrations, withProviders } from './registrations';
import { imageSettings, omitImageLeaves } from './environment';
import { normalizeQuery } from './named-query-subset';
import { checkQueryPredicates } from './named-query-predicates';
import { verifySmtp } from './smtp';
import { mongoStorageMethods } from './storage-services';
import { unsupportedVocab } from './lookup-review';
import { migrationTargets, schemaList } from './targets';
import { Blocked, verifyBootstrap } from './bootstrap';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { cloneDeep, merge, isEqual, isPlainObject, set } from 'lodash';
import type { MigratedWorkflowForm, MigrationOverrides } from '@researchdatabox/redbox-core';
import { assertJsonSafe } from '../commands/form-config';
import { migrateHookDependencyContract } from '../hook-dependencies';
import { hash, json, readJson } from './files';
import { planMigration } from './plan';
import { brandedSettings, configDestinations, configMoves } from './config-moves';
import { seeds } from './seed-inventory';
import {
  Config,
  Value,
  dictionary,
  hasFormSubstitutions,
  legacyTemplate,
  lookup,
  object,
  visitValues,
  credentialUrl,
  credentialPath,
  providerCredential,
} from './static-config';

export type Review = ReturnType<typeof planMigration>;
export type Runtime = typeof import('@researchdatabox/redbox-core');
export { Blocked };

const informational = ['FORM_RETAINED', 'POLICY_CHOICE', 'V4_DEPENDENCY', 'MERGE_DIRECTIVE', 'SHARED_DEPENDENCY'];

export function blockers(review: Review, scoped: boolean | 'presentation') {
  return applyBlockers(review, scoped).issues;
}

export function applyBlockers({ plan, contributionFindings, choices, production, deploymentFiles, presentation }: Review, scoped: boolean | 'presentation') {
  const contributions = new Set<string>();
  const independent = new Set(
    plan.contributions
      .filter(
        c =>
          !production.has(c.file) &&
          (scoped !== 'presentation' || ['development', 'repository'].includes(c.group)) &&
          ['development', 'assets', 'views', 'locales', 'language-defaults', 'repository'].includes(c.group)
      )
      .map(c => c.file)
  );
  const active = new Set(plan.findings
    .filter(
      f =>
        !f.informational &&
        !informational.includes(f.code) &&
        !(scoped && independent.has(f.file) && !f.scope && !['SECRET_REVIEW', 'UNSAFE_SOURCE', 'DESTINATION_CONFLICT'].includes(f.code))
    ));
  const issues = [...active].map(f =>
      f.code === 'FORM_SUBSTITUTION_REVIEW' ? substitutionReview(f.subject ?? f.file) : f.code + ' ' + f.file + (f.code === 'ENV_REVIEW' && f.subject ? ' ' + f.subject : '')
    );
  const covered = new Set([
    ...presentation.sources,
    ...plan.providers.map(p => p.file),
    ...plan.mergeOrder,
    ...plan.configDependencies,
    ...plan.registrations.flatMap(r => r.dependencies),
    'package.json',
    '.nvmrc',
    'package-lock.json',
  ]);
  for (const c of plan.contributions) {
    if (contributionFindings.get(c.id)?.some(f => active.has(f))) contributions.add(c.id);
    if (covered.has(c.file) || (c.group === 'packaging' && deploymentFiles.has(c.file))) continue;
    if (
      c.group === 'code' &&
      ['assignment', 'call.mergeHookConfig', 'code'].includes(c.subject) &&
      !/^(api|typescript)\//.test(c.file)
    )
      continue;
    if (scoped && independent.has(c.file)) continue;
    contributions.add(c.id);
    issues.push('UNSUPPORTED_' + c.group.toUpperCase() + ' ' + c.file);
  }
  for (const { id, choice } of choices)
    if (choice.action !== 'drop-form' && !plan.providers.some(p => p.manual === id)) {
      contributions.add(id);
      issues.push('MANUAL_DECISION_REVIEW');
    }
  if (plan.unresolvedRegistrations.length) issues.push('UNRESOLVED_FORMS');
  if (plan.operations.some(o => o.action === 'conflict')) issues.push('FILE_CONFLICT');
  if (plan.dependencies.some(d => d.section !== 'dependencies' || d.file !== 'package.json'))
    issues.push('DEPENDENCY_REVIEW');
  return { issues: [...new Set(issues)], contributions };
}

export function effectiveConfig(core: Runtime, config: Config) {
  const result: Record<string, any> = { ...core.Config };
  for (const [key, value] of Object.entries(config)) {
    if (!object(value) || !Object.hasOwn(core.Config, key)) throw new Blocked('CONFIG_REVIEW ' + key);
    // generateConfigShims uses Config.<key> || {} for every hook merge.
    // Disabled defaults such as session are false until a hook supplies settings.
    result[key] = core.mergeRedboxConfig(key, result[key] || {}, value);
  }
  return result;
}

function substitutionReview(id: string) {
  return 'FORM_SUBSTITUTION_REVIEW ' + id + ' requires manual presentation review in H4. See decisions.md.';
}

export async function verifyForms(
  core: Runtime,
  forms: Record<string, MigratedWorkflowForm['form']>,
  merged: Record<string, any>,
  bootstrap: Review['bootstrapSeeds']
) {
  const { consoleLogger } = require('@researchdatabox/sails-ng-common');
  const offline = core.buildOfflineLookupInventory(
    merged.vocab ?? {},
    [
      ...Object.keys(seeds.vocabularies),
      ...bootstrap.slugs,
      ...(merged.vocab?.bootstrapRvaImports === false ? [] : seeds.rvaRefs),
    ],
    {
      namedQueries: merged.namedQuery?.queries,
      bootstrapDefinitions: { ...seeds.namedQueries, ...bootstrap.namedQueries },
    }
  );
  for (const [id, form] of Object.entries(forms)) {
    try {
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
  // v4.6.1 stock queries use record and user. Only normalize their
  // unambiguous plural aliases. Other models must resolve by exact identity.
  for (const query of Object.values(queries)) {
    if (!object(query)) throw new Blocked('INVALID_NAMED_QUERY');
    if (typeof query.collectionName === 'string') query.collectionName = legacyQueryCollection(query.collectionName);
  }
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
  for (const query of Object.values(queries)) {
    service ??= new core.NamedQueryService.Services.NamedQueryService();
    normalizeQuery(service, query as Config);
  }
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
    const paths = configDestinations(target, () => {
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
    for (const dest of paths) {
      if (lookup(config, dest) !== undefined) throw new Blocked('CONFIG_MOVE_CONFLICT ' + source);
      for (let i = 1; i < dest.length; i++) {
        const parent = lookup(config, dest.slice(0, i));
        if (parent !== undefined && !object(parent)) throw new Blocked('CONFIG_MOVE_CONFLICT ' + source);
      }
    }
    const parent = lookup(config, parts.slice(0, -1)) as Config;
    delete parent[parts.at(-1)!];
    if (root === 'policies' && !Object.keys(parent).length && object(config.policies))
      delete config.policies[property];
    for (const dest of paths) set(config, dest, value);
  }
}

// Resolve literal directive paths after relocation. v5 consumes _dontMerge
// on the immediate parent. Never replace an ancestor to remove a descendant.
function* replacements(review: Review) {
  for (const item of review.plan.contributions)
    for (const parts of item.replacedPaths ?? []) {
      const [root, property, ...tail] = parts;
      if (root === 'form' || root === 'forms') continue;
      if (root === 'agendaQueue' && property === 'jobs') {
        if (tail.length) throw new Blocked('CORE_DEFAULT_REVIEW agendaQueue.jobs');
        // Only a real replacement list can be projected by worker name.
        // An absent list would silently reactivate every core worker.
        if (!Array.isArray(lookup(review.effective, parts))) throw new Blocked('CORE_DEFAULT_REVIEW agendaQueue.jobs');
        continue;
      }
      // migrationTargets checks the complete replacement by identity.
      if (schemaList(parts)) continue;
      if (!property || root === 'namedQuery' || (root === 'solr' && parts.includes('schema')))
        throw new Blocked('CONFIG_MOVE_REVIEW ' + root);
      let destination = parts;
      for (const [source, target] of Object.entries(configMoves)) {
        const prefix = source.split('.');
        if (!prefix.slice(0, parts.length).every((key, index) => key === parts[index])) continue;
        if (typeof target !== 'string' || prefix.length > parts.length)
          throw new Blocked('CONFIG_MOVE_REVIEW ' + source);
        destination = [...target.split('.'), ...parts.slice(prefix.length)];
        break;
      }
      yield { parts, destination };
    }
}

function requiresPortalUpgrade(plan: Review['plan']) {
  return !!(plan.live || plan.upgrade || plan.recordDecisions.some(d => d.action === 'move'));
}

function configOf(review: Review, core: Runtime) {
  const owned = migrationTargets(review, core);
  omitImageLeaves(owned, review.imageEnv);
  const config = dictionary();
  visitValues(owned, (keys, value) => {
    if (['_delete', '_dontMerge'].includes(keys.at(-1)!) || value === undefined) throw new Blocked('UNRESOLVED_MERGE');
  });
  for (const [key, value] of Object.entries(owned)) {
    if (key === 'form' || key === 'forms' || key === 'reports') continue;
    if (!object(value) || !Object.hasOwn(core.Config, key)) throw new Blocked('CONFIG_REVIEW ' + key);
    config[key] = key === 'namedQuery' ? namedQueries(core, value) : presentationConfig(key, value);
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
  if (requiresPortalUpgrade(review.plan)) {
    const mode = config.appmode ?? {};
    if (!object(mode)) throw new Blocked('PORTAL_SETTINGS_REVIEW');
    const required = { portalUpgrade: true, bootstrapAlways: false, refreshConfiguredDefinitions: true };
    for (const [key, value] of Object.entries(required)) {
      if (Object.hasOwn(mode, key) && mode[key] !== value) throw new Blocked('PORTAL_SETTINGS_REVIEW ' + key);
    }
    config.appmode = { ...mode, ...required };
  }
  alignPolicyAliases(core, config.policies);
  for (const { destination } of replacements(review)) {
    const before = lookup(core.Config as unknown as Config, destination);
    if (before === undefined) continue;
    const value = lookup(config, destination);
    if (value === undefined) throw new Blocked('CORE_DEFAULT_REVIEW ' + destination.join('.'));
    // Branding arrays are replaced natively by mergeRedboxConfig.
    if (destination[0] === 'brandingConfigurationDefaults' && Array.isArray(value)) continue;
    const parent = lookup(config, destination.slice(0, -1));
    if (!object(parent)) throw new Blocked('CONFIG_MOVE_REVIEW ' + destination.join('.'));
    const previous = Array.isArray(parent._dontMerge) ? parent._dontMerge : [];
    parent._dontMerge = [...new Set([...previous, destination.at(-1)!])];
  }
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
function withConfig<T>(config: Record<string, unknown>, read: () => T, models?: Record<string, unknown>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
  const lodash = Object.getOwnPropertyDescriptor(globalThis, '_');
  try {
    // NamedQueryService.resolveBrandScope uses Sails' global Lodash binding.
    if (models) Object.defineProperty(globalThis, '_', { configurable: true, value: require('lodash') });
    Object.defineProperty(globalThis, 'sails', {
      configurable: true,
      writable: true,
      value: { config, models, log: { warn() {} } },
    });
    return read();
  } finally {
    if (models) {
      if (lodash) Object.defineProperty(globalThis, '_', lodash);
      else Reflect.deleteProperty(globalThis, '_');
    }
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

// A v4 directive can replace an entire ancestor in v5. Check that no
// default registry key or array entry disappeared beneath that ancestor.
function checkDefaults(before: unknown, after: unknown, path: string) {
  if (Array.isArray(before)) {
    if (
      !Array.isArray(after) ||
      before.some(entry => entry !== '' && !after.some(candidate => isEqual(entry, candidate)))
    )
      throw new Blocked('CORE_DEFAULT_REVIEW ' + path);
  } else if (isPlainObject(before)) {
    if (!isPlainObject(after)) throw new Blocked('CORE_DEFAULT_REVIEW ' + path);
    for (const [name, value] of Object.entries(before as Record<string, unknown>)) {
      const child = path + '.' + name;
      if (!after || typeof after !== 'object' || !Object.hasOwn(after, name))
        throw new Blocked('CORE_DEFAULT_REVIEW ' + child);
      checkDefaults(value, Reflect.get(after, name), child);
    }
  }
}

function verifySolrSchemas(core: Runtime, cores: Config) {
  const service = new core.SolrSearchService.Services.SolrSearchService();
  if (!object(cores)) throw new Blocked('SOLR_SCHEMA_REVIEW');
  for (const [id, definition] of Object.entries(cores)) {
    const schema = object(definition) && definition.schema;
    if (!object(schema)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + id);
    // An empty live schema makes the service send every configured rule.
    // It may append ACL and initialization fields after the configured list.
    let request: Config;
    try {
      request = Reflect.get(service, 'getMissingSchemaDefinitions').call(service, id, definition, {});
    } catch {
      throw new Blocked('SOLR_SCHEMA_REVIEW ' + id);
    }
    for (const [key, entries] of Object.entries(schema)) {
      const sent = request[key];
      if (!Array.isArray(entries)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + id + '.' + key);
      if (entries.length && (!Array.isArray(sent) || !isEqual(sent.slice(0, entries.length), entries)))
        throw new Blocked('SOLR_SCHEMA_REVIEW ' + id + '.' + key);
    }
    for (const key of ['add-field', 'add-dynamic-field']) {
      const entries = schema[key];
      if (entries === undefined) continue;
      const names = new Set<string>();
      if (!Array.isArray(entries)) throw new Blocked('SOLR_SCHEMA_REVIEW ' + id + '.' + key);
      for (const entry of entries) {
        const name = object(entry) && entry.name;
        if (typeof name !== 'string' || !name.trim() || names.has(name))
          throw new Blocked('SOLR_SCHEMA_REVIEW ' + id + '.' + key);
        names.add(name);
      }
    }
    try {
      Reflect.get(service, 'assertExactAclSchema').call(service, {
        fields: request['add-field'],
        copyFields: request['add-copy-field'],
        fieldTypes: [{ name: 'string', class: 'solr.StrField' }],
      });
    } catch {
      throw new Blocked('BOOTSTRAP_REVIEW solr.schema');
    }
  }
}

// Compare the loader's result with the v4 definitions at their runtime read paths.
// Run this both before publication and against the compiled hook's registrations.
// Direct sails.services lookups use lowercase registration keys. Only the
// vocabulary reader also accepts mixed-case service names.
function verifyProviders(core: Runtime, config: Config, merged: Config) {
  function check(path: string[], methods: unknown[], fold = false) {
    const name = lookup(merged, path);
    try {
      if (typeof name !== 'string') throw Error();
      const id = fold ? name.trim().toLowerCase() : name;
      if (id === 'mongostorageservice') {
        if (!methods.every(method => typeof method === 'string' && mongoStorageMethods.has(method))) throw Error();
        return;
      }
      const registry = core.ServiceExports;
      const key = Object.keys(registry).find(key => key.toLowerCase() === id);
      if (!key) throw Error();
      const provider = Reflect.get(registry, key);
      for (const method of methods)
        if (typeof method !== 'string' || !Object.hasOwn(provider, method) || typeof provider[method] !== 'function')
          throw Error();
    } catch {
      throw new Blocked('MISSING_SERVICE ' + path.join('.'));
    }
  }
  for (const [name, methods] of Object.entries({
    'record.datastreamService': ['listDatastreams', 'updateDatastream', 'addDatastream', 'removeDatastream'],
    'storage.serviceName': ['getMeta', 'create', 'updateMeta'],
    'queue.serviceName': ['now', 'schedule'],
    'search.serviceName': ['index', 'searchAdvanced'],
  })) {
    const path = name.split('.');
    if (lookup(config, path) !== undefined) check(path, methods);
  }
  for (const [path, service, method] of [
    [['action'], 'service', 'method'],
    [['crontab', 'crons'], 'service', 'method'],
    [['vocab', 'services'], 'serviceName', 'methodName'],
  ] as const) {
    const entries = lookup(config, [...path]);
    if (!entries || typeof entries !== 'object') continue;
    for (const id of Object.keys(entries)) {
      if (id === '_dontMerge') continue;
      check([...path, id, service], [lookup(merged, [...path, id, method])], service === 'serviceName');
    }
  }
}

// Sails buildPolicyMap expands controller dictionaries and lowercases flat
// identities. Retain the literal path for comparison with the emitted config.
const controllerId = (name: string) => name.replace(/Controller$/, '').toLowerCase();

function* policyEntries(policies: Config) {
  for (const [key, value] of Object.entries(policies)) {
    if (key === '_dontMerge') continue;
    if (!object(value)) {
      yield { target: key.toLowerCase(), path: [key], chain: value };
      continue;
    }
    for (const [action, chain] of Object.entries(value)) {
      if (action === '_dontMerge') continue;
      yield { target: controllerId(key) + '/' + action.toLowerCase(), path: [key, action], chain };
    }
  }
}

function alignPolicyAliases(core: Runtime, policies: Value) {
  if (!object(policies)) return;
  const selected = new Map<string, Value>();
  for (const { target, chain } of policyEntries(policies)) {
    if (selected.has(target) && !isEqual(selected.get(target), chain))
      throw new Blocked('CONFIG_MOVE_CONFLICT policies.' + target);
    selected.set(target, chain);
  }
  // Sails expands stock dictionaries over identically named flat rules.
  // Keep both keys in sync, including shorter chains that lodash would refill.
  for (const { target, path, chain } of policyEntries(core.Config.policies as Config)) {
    if (!selected.has(target)) continue;
    const value = selected.get(target);
    const parent = path.length === 1 ? policies : (policies[path[0]] ??= dictionary());
    if (!object(parent)) throw new Blocked('CONFIG_MOVE_CONFLICT policies.' + target);
    const key = path.at(-1)!;
    parent[key] = structuredClone(value);
    if (Array.isArray(chain) && Array.isArray(value) && value.length < chain.length) {
      const previous = Array.isArray(parent._dontMerge) ? parent._dontMerge : [];
      parent._dontMerge = [...new Set([...previous, key])];
    }
  }
}

// Sails buildPolicyMap expands dictionaries over flat entries, then excludes
// more specific targets from each wildcard. Resolve the winning chain per
// action without importing Sails or running middleware in the packaged CLI.
function policyMap(policies: Config) {
  const expanded = new Map(Object.entries(policies));
  for (const [key, value] of Object.entries(policies)) {
    if (object(value)) {
      for (const [action, chain] of Object.entries(value))
        expanded.set(controllerId(key) + '/' + action.toLowerCase(), chain);
      expanded.delete(key);
    } else if (key !== key.toLowerCase()) {
      expanded.set(key.toLowerCase(), expanded.get(key));
      expanded.delete(key);
    }
  }
  return expanded;
}

function matchesPolicy(target: string, id: string) {
  return target === '*' || target === id || (target.endsWith('/*') &&
    (id === target.slice(0, -2) || id.startsWith(target.slice(0, -1))));
}

function actionChain(map: Map<string, Value>, id: string) {
  if (map.has(id)) return map.get(id);
  let winner = '*';
  for (const target of map.keys())
    if (target.length > winner.length && matchesPolicy(target, id)) winner = target;
  return map.get(winner);
}

function retainsRestrictions(before: Value, after: Value) {
  const chain = (value: Value) => (Array.isArray(value) ? value : [value])
    .map(item => typeof item === 'string' ? item.toLowerCase() : item);
  const required = chain(before), actual = chain(after);
  if (actual.length === 1 && actual[0] === false) return true;
  if (required.length === 1 && required[0] === true) return true;
  // Additional middleware is allowed, but every legacy check must still
  // run in order. In particular a deny cannot become an authentication check.
  let start = 0;
  return required.every(item => {
    if (typeof item !== 'string') return false;
    const index = actual.indexOf(item, start);
    start = index + 1;
    return index >= 0;
  });
}

function verifyPolicyTargets(core: Runtime, policies: Value, merged: Config, legacy: Value) {
  if (!object(policies) || !object(merged.policies)) return;
  const routes = new Set<string>();
  for (const route of Object.values(merged.routes ?? {})) {
    if (typeof route === 'string') routes.add(route.replace('Controller', '').replace(/\./g, '/').toLowerCase());
    else if (object(route) && typeof route.action === 'string') {
      const prefix = typeof route.controller === 'string' ? controllerId(route.controller) + '/' : '';
      routes.add(prefix + route.action.toLowerCase());
    }
  }
  const hasPolicy = policyLookup(core);
  const effective = [...policyEntries(merged.policies)];
  for (const { target, path, chain } of policyEntries(policies)) {
    const routed = target === '*' || [...routes].some(id => {
      if (!matchesPolicy(target, id)) return false;
      const last = id.lastIndexOf('/');
      if (last < 1) return false;
      const owner = id.slice(0, last);
      const web = owner.startsWith('webservice/');
      const registry = web ? core.WebserviceControllerExports : core.ControllerExports;
      const name = web ? owner.slice('webservice/'.length) : owner;
      const key = Object.keys(registry).find(candidate => controllerId(candidate) === name);
      const provider = key && registry[key];
      return !!provider && Object.keys(provider).some(method =>
        method.toLowerCase() === id.slice(last + 1) && typeof Reflect.get(provider, method) === 'function');
    });
    if (!routed) throw new Blocked('UNRESOLVED_POLICY_TARGET ' + target);
    const entries = Array.isArray(chain) ? chain : [chain];
    for (const policy of entries) {
      if (typeof policy === 'boolean' && entries.length === 1) continue;
      if (!hasPolicy(policy))
        throw new Blocked('UNRESOLVED_POLICY ' + target);
    }
    if (!isEqual(lookup(merged.policies, path), chain) ||
        effective.some(rule => rule.target === target && !isEqual(rule.chain, chain)))
      throw new Blocked('CONFIG_PARITY policies.' + path.join('.'));
  }
  if (!object(legacy)) throw new Blocked('POLICY_PARITY');
  const before = policyMap(legacy);
  const after = policyMap(merged.policies);
  const selected = [...policyEntries(policies)].map(rule => rule.target);
  for (const id of routes) {
    if (!selected.some(target => matchesPolicy(target, id))) continue;
    const source = id === 'formvocabulary/getrecords' && before.has('vocab/getrecords') ? 'vocab/getrecords' : id;
    if (!retainsRestrictions(actionChain(before, source), actionChain(after, id)))
      throw new Blocked('POLICY_PARITY ' + id);
  }
}

// Sails checks both directions of the middleware/order contract in configure.
// Use core's installed hook without initializing Express or running middleware.
// configure mutates paths and middleware, so give it a private config.
function verifyHttp(http: Runtime['Config']['http']) {
  const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
  const sails = { hooks: {}, config: {}, log: { debug() {} } };
  const hook = load('sails/lib/hooks/http')(sails);
  sails.hooks = { http: hook };
  sails.config = { ...cloneDeep(hook.defaults), appPath: process.cwd(), http: cloneDeep(http) };
  try {
    hook.configure();
  } catch (error) {
    // Sails errors can contain arbitrary values from legacy configuration.
    const field = error instanceof Error && error.message.includes('http.middleware.order') ? 'http.middleware.order' : 'http';
    throw new Blocked('HTTP_CONFIG_REVIEW ' + field);
  }
}

export function verifyConfig(core: Runtime, review: Review, config: Config) {
  const merged = effectiveConfig(core, config);
  routeContracts(core, config, review.plan.providers);
  if (review.imageEnv?.length) {
    // v5 applies deployment settings after the generated hook. Include both
    // sides of each move in parity checks without publishing env in hook JS.
    const { overrides, effective } = imageSettings(review.dockerStarter, review.imageEnv, merged);
    Object.assign(merged, effective);
    if (overrides.routes) throw new Blocked('UNRESOLVED_ROUTE');
    if (overrides.auth?.defaultBrand && overrides.auth.defaultBrand !== 'default') throw new Blocked('BRAND_AUTH_REVIEW');
    config = merge({}, config, overrides);
  }
  if (requiresPortalUpgrade(review.plan) && (merged.appmode.portalUpgrade !== true ||
      merged.appmode.refreshConfiguredDefinitions !== true || merged.appmode.bootstrapAlways !== false)) {
    throw new Blocked('PORTAL_SETTINGS_REVIEW');
  }
  if (lookup(config, ['record', 'maxUploadSize']) !== undefined || lookup(config, ['record', 'attachments', 'maxChunkSize']) !== undefined) {
    const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
    const { TusStorageManagerDataStore } = load('./storage/TusStorageManagerDataStore');
    try {
      new TusStorageManagerDataStore({
        maxSize: merged.record.maxUploadSize, maxChunkSize: merged.record.attachments?.maxChunkSize,
        prefix: 'migration', disk: {},
      });
    } catch { throw new Blocked('TUS_LIMIT_REVIEW'); }
  }
  // A service in the scaffold (notably ExampleService) is not a runtime
  // provider. Check the merged registry, including verified hook exports.
  visitValues(config, (keys, value) => {
    const key = keys.at(-1);
    if (key !== 'function' && key !== 'fnName') return;
    const match = typeof value === 'string' && /^(?:sails\.services\.)?([\w$]+)\.([\w$]+)$/.exec(value);
    if (!match) throw new Blocked('DYNAMIC_REFERENCE');
    const bare = key === 'function' && !String(value).startsWith('sails.services.');
    const providers = review.plan.providers;
    const local = serviceProvider(providers, match[1], bare);
    const name = local?.name ?? Object.keys(core.ServiceExports).find(n =>
      n.toLowerCase() === match[1].toLowerCase() && !providers.some(p => p.kind === 'Services' && p.name === n));
    try {
      if (!name) throw Error();
      // RecordsService evaluates bare globals verbatim. Agenda and explicit
      // sails.services references instead use the lowercase Sails identity.
      const owner = local ? (bare || key === 'fnName' ? match[1] : 'sails.services.' + match[1]) : key === 'fnName' ? name.toLowerCase()
        : String(value).startsWith('sails.services.') ? 'sails.services.' + name.toLowerCase() : name;
      if (value !== owner + '.' + match[2]) throw Error();
      const service = Reflect.get(core.ServiceExports, name);
      if (!Object.hasOwn(service, match[2]) || typeof service[match[2]] !== 'function') throw Error();
    } catch {
      throw new Blocked(key === 'fnName' ? 'MISSING_JOB' : 'MISSING_TRIGGER');
    }
  });
  const unsupported = unsupportedVocab(config)[0] ?? unsupportedVocab(review.owned)[0];
  if (unsupported) throw new Blocked('NO_V5_READER vocab.' + unsupported);
  if (object(config.http)) verifyHttp(merged.http);
  verifyProviders(core, config, merged);
  verifySmtp(review.owned, review.effective, merged);
  verifyPolicyTargets(core, config.policies, merged, review.effective.policies);
  if (object(review.owned.policies) && !object(config.policies)) throw new Blocked('CONFIG_PARITY policies');
  // Check the replay directly, even if an entry went missing from the
  // projection. v5 keys workers by inherited name, not array position.
  const jobPath = ['agendaQueue', 'jobs'];
  const replay = lookup(review.effective, jobPath);
  if (Array.isArray(replay)) {
    for (const index of review.touchedArrays.get(JSON.stringify(jobPath)) ?? []) {
      const entry = replay[index];
      if (entry === undefined) continue; // A later replacement removed it.
      if (!object(entry) || typeof entry.name !== 'string') throw new Blocked('INVALID_JOB_NAME');
      const { name, ...definition } = entry;
      if (!matchesLeaves(merged.agendaQueue?.jobs?.[name.trim()], definition))
        throw new Blocked('CONFIG_PARITY agendaQueue.jobs.' + name);
    }
  }
  // The v5 mapper evaluates only JSONata or Handlebars. A legacy src
  // survives deep merge but is ignored even when an engine is inherited.
  visitValues(lookup(config, ['raid', 'mapping']), keys => {
    if (keys.length === 3 && keys[2] === 'src') throw new Blocked('RAID_MAPPING_REVIEW ' + keys.join('.'));
  });
  visitValues(config.recordtype, (keys, value) => {
    if (!keys.includes('hooks') || keys.slice(-4).join('.') !== 'options.request.mint.fields') return;
    const trigger = lookup(config.recordtype, [...keys.slice(0, -4), 'function']);
    if (typeof trigger !== 'string' || !/(?:^|\.)raidservice\.mintTrigger$/i.test(trigger)) return;
    // Strings fall through to mappingProfile, recordType or dmp in v5.
    if (!object(value)) throw new Blocked('RAID_PROFILE_REVIEW ' + keys[0]);
    if (Object.values(value).some(field => object(field) && Object.hasOwn(field, 'src')))
      throw new Blocked('RAID_MAPPING_REVIEW ' + keys[0]);
  });
  for (const [legacy, reader] of Object.entries(brandedSettings)) {
    if (review.defaults.has(legacy)) continue;
    if ([legacy, reader].some(key => Object.hasOwn(config, key) || Object.hasOwn(review.owned, key)))
      throw new Blocked('APPCONFIG_REVIEW ' + legacy + ' -> brandingConfigurationDefaults.' + reader);
  }
  if (config.solr) verifySolrSchemas(core, merged.solr.cores);
  // A record type can rely on stages inherited from the portal snapshot.
  // Without those stages in v5 its forms would silently become unreachable.
  for (const id of Object.keys(config.recordtype ?? {})) {
    const stages = lookup(review.effective, ['workflow', id]);
    if (object(stages) && Object.keys(stages).some(stage => !merged.workflow?.[id]?.[stage]))
      throw new Blocked('MISSING_WORKFLOW_STAGE ' + id);
  }
  // Even without a directive a scalar or null can replace a keyed registry.
  visitValues(config, (keys, value) => {
    // Policy chains are checked exactly above, including scalar overrides.
    if (keys.length < 2 || object(value) || keys[0] === 'policies') return;
    const before = lookup(core.Config as unknown as Config, keys);
    if (isPlainObject(before) || Array.isArray(before)) {
      const after = lookup(merged, keys);
      if (Array.isArray(before) ? !Array.isArray(after) : !object(after))
        throw new Blocked('CORE_DEFAULT_REVIEW ' + keys.join('.'));
      if (Array.isArray(before) && keys[0] === 'brandingConfigurationDefaults' && !review.defaults.has(keys[1]))
        checkDefaults(before, after, keys.join('.'));
    }
  });
  for (const { parts, destination } of replacements(review)) {
    const actual = lookup(merged, destination);
    const wanted = lookup(review.effective, parts);
    if (wanted === undefined && actual !== undefined) throw new Blocked('CORE_DEFAULT_REVIEW ' + destination.join('.'));
    if (!Object.hasOwn(config, parts[0])) continue;
    checkDefaults(lookup(core.Config as unknown as Config, destination), actual, destination.join('.'));
    if (!isEqual(actual, wanted)) throw new Blocked('CONFIG_PARITY ' + destination.join('.'));
  }
  const targets = migrationTargets(review, core);
  if (object(targets.static_assets)) {
    for (const key of Object.keys(targets.static_assets))
      if (lookup(config, ['static_assets', key]) === undefined) throw new Blocked('CONFIG_PARITY static_assets.' + key);
  }
  const projected = dictionary();
  // Auth and named queries have dedicated read-path checks below.
  for (const key of new Set(Object.keys(configMoves).map(path => path.split('.')[0])))
    if (key !== 'auth' && key !== 'namedQuery' && object(config[key])) projected[key] = structuredClone(targets[key]);
  if (object(review.owned.storage)) projected.storage = structuredClone(targets.storage);
  moveSettings(projected, review, core);
  if (object(review.owned.record)) {
    const fields = lookup(targets, ['record', 'customFields']);
    if (object(fields)) verifyContext(core, merged, fields);
    const stage = lookup(review.owned, ['record', 'attachments', 'stageDir']);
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
    if (typeof targets[key] === 'string') {
      if (merged[key] !== targets[key]) throw new Blocked('CONFIG_PARITY ' + key);
      continue;
    }
    const original = (projected[key] ?? targets[key] ?? {}) as Config;
    const expected = key === 'namedQuery' ? namedQueries(core, original, merged.namedQuery.queries) : presentationConfig(key, original);
    const replace = lookup(config, [key, '_dontMerge']);
    if (Array.isArray(replace))
      for (const name of replace) {
        if (typeof name !== 'string') throw new Blocked('INVALID_REPLACEMENT');
        if (key !== 'policies') checkDefaults(lookup(core.Config as unknown as Config, [key, name]), merged[key][name], key + '.' + name);
      }
    for (const [name, value] of Object.entries(expected)) {
      const replacing = Array.isArray(replace) && replace.includes(name);
      let actual = merged[key][name];
      let wanted: unknown = value;
      if (key === 'auth' && name === 'default') {
        actual = withConfig(merged, () => new core.ConfigService.Services.Config().getBrand('default', 'auth'));
        visitValues(value, (parts, child) => {
          if (Array.isArray(child) && !isEqual(lookup(actual, parts), child))
            throw new Blocked('CONFIG_PARITY auth.default');
        });
      } else if (key === 'recordtype' && object(value)) {
        for (const field of ['id', '_id', 'name', 'key', 'branding', 'workflowSteps', 'refreshManaged', 'createdAt', 'updatedAt'])
          if (Object.hasOwn(value, field)) throw new Blocked('NO_V5_READER recordtype.' + name + '.' + field);
        if (value.searchCore !== undefined && typeof value.searchCore !== 'string')
          throw new Blocked('CONFIG_REVIEW recordtype.' + name + '.searchCore');
      } else if (key === 'workflow') {
        if (object(value)) for (const stage of Object.values(value)) {
          if (object(stage) && Object.keys(stage).some(field => !['config', 'starting', 'hidden'].includes(field)))
            throw new Blocked('NO_V5_READER workflow.' + name);
        }
        if (
          !object(value) ||
          !isEqual(actual, value) ||
          Object.values(value).filter(step => object(step) && step.starting === true).length !== 1
        )
          throw new Blocked('WORKFLOW_START_OR_ACCESS_REVIEW ' + name);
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
        if (actual?.collectionName !== value.collectionName) throw new Blocked('CONFIG_PARITY namedQuery.' + name);
        if (!isEqual(actual, value))
          throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Registered query differs from the normalized definition');
        const legacy = original[name];
        // Bootstrap uses resolveBrandScope, which also rejects registered
        // models lacking the branding attribute. Never infer scope from a name.
        const models = Object.fromEntries(Object.values(core.WaterlineModels).map(model => [model.identity, model]));
        try {
          withConfig(
            merged,
            () => {
              const service = new core.NamedQueryService.Services.NamedQueryService();
              const scope = service.resolveBrandScope(actual.collectionName);
              // v4 omitted the brand filter for an absent or empty path. v5
              // always scopes the query, including role-based user queries.
              if (scope.type !== 'field' || scope.fieldPath !== value.brandIdFieldPath)
                throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Legacy brand filter differs from the v5 collection scope');
              // FormVocabularyService supplies null for absent user properties.
              // v4 rejected null for required parameters. v5 only rejects undefined.
              for (const alias of Object.values(merged.vocab?.queries ?? {}) as Config[]) {
                if (lookup(alias, ['databaseQuery', 'queryName']) !== name || !Array.isArray(alias.userQueryFields)) continue;
                for (const binding of alias.userQueryFields) {
                  if (object(binding) && typeof binding.property === 'string' && actual.queryParams?.[binding.property]?.required)
                    throw new Blocked('NAMED_QUERY_PARAMETER_REVIEW Required user field can resolve to null');
                }
              }
              if (object(legacy)) checkQueryPredicates(service, legacy, actual);
              for (const filter of actual.relatedRecordFilters ?? [])
                if (filter.collectionName !== undefined) service.resolveBrandScope(filter.collectionName);
            },
            models
          );
        } catch (error) {
          if (error instanceof Blocked) throw error;
          throw new Blocked('NAMED_QUERY_COLLECTION_REVIEW ' + name);
        }
      } else if (key === 'agendaQueue' && name === 'jobs') {
        const base = jobsByName(core.Config.agendaQueue.jobs ?? {});
        const workers = jobsByName(value);
        const legacy = jobsByName(lookup(review.effective, ['agendaQueue', 'jobs']));
        const replaced = review.plan.contributions.some(item =>
          item.replacedPaths?.some(parts => parts.length === 2 && parts[0] === 'agendaQueue' && parts[1] === 'jobs')
        );
        // v4 replacement removes omitted options and schedules. Compare
        // whole worker definitions, preserving only unrelated v5 workers.
        // Positional patches may still inherit additional v5 defaults.
        if (!object(actual)) throw new Blocked('CONFIG_PARITY agendaQueue.jobs');
        if (review.baseJobs !== undefined)
          for (const id of Object.keys(jobsByName(review.baseJobs)))
            if (!Object.hasOwn(legacy, id) && Object.hasOwn(actual, id))
              throw new Blocked('CORE_DEFAULT_REVIEW agendaQueue.jobs.' + id);
        for (const [id, worker] of Object.entries(workers))
          if (!(replaced ? isEqual(actual[id], worker) : matchesLeaves(actual[id], worker)))
            throw new Blocked('CONFIG_PARITY agendaQueue.jobs.' + id);
        for (const [id, worker] of Object.entries(base))
          if (!Object.hasOwn(workers, id) && !isEqual(actual[id], worker))
            throw new Blocked('CORE_DEFAULT_REVIEW agendaQueue.jobs.' + id);
        if (Object.keys(actual).some(id => !Object.hasOwn(workers, id) && !Object.hasOwn(base, id)))
          throw new Blocked('CONFIG_PARITY agendaQueue.jobs');
        // A positional edit in v4 can rename a job. The v5 keyed merge
        // can leave its old schedule active, or add a schedule to a job
        // which was never scheduled in v4. Preserve only v5-only defaults.
        const expectedSchedules = Object.assign(dictionary(), base, legacy);
        const schedules = (jobs: Config) =>
          Object.fromEntries(
            Object.entries(jobs)
              .filter(([, job]) => object(job) && job.schedule != null)
              .map(([id, job]) => [id, lookup(job, ['schedule'])])
          );
        if (!isEqual(schedules(actual), schedules(expectedSchedules))) throw new Blocked('JOB_SCHEDULE_REVIEW');
        continue;
      } else if (key === 'auth' && name === 'rules') {
        // Check the emitted hook rules here. Bootstrap
        // checks effective access after v5 adds its own grants.
        actual = lookup(config, ['auth', 'rules']);
        if (!Array.isArray(value) || !Array.isArray(merged.auth.rules)) throw new Blocked('AUTH_RULE_REVIEW');
      }
      const exact = replacing || (key === 'auth' && name === 'rules');
      if (!(exact ? isEqual(actual, wanted) : matchesLeaves(actual, wanted)))
        throw new Blocked('CONFIG_PARITY ' + key + '.' + name);
    }
  }
  const ineffective = review.ineffectiveDirectives.find(parts => !schemaList(parts));
  if (ineffective) throw new Blocked('INEFFECTIVE_DIRECTIVE ' + ineffective.join('.'));
  return merged;
}

export async function convert(review: Review) {
  const { plan, effective } = review;
  const core = withProviders(require('@researchdatabox/redbox-core'), plan.providers);
  const common = require('@researchdatabox/sails-ng-common');
  const records = new Set(
    Object.values(common)
      .filter((v): v is Function => typeof v === 'function' && v.prototype)
      .map(v => v.prototype)
  );
  const { config, merged } = configOf(review, core);
  const files = new Map<string, string | Buffer>(review.codeSources);
  for (const [file, bytes] of review.presentation.files) {
    if (file.startsWith('bootstrap-data/namedqueries/')) {
      const name = path.basename(file, '.json');
      const query = namedQueries(core, { [name]: JSON.parse(String(bytes)) })[name];
      review.bootstrapSeeds.namedQueries[path.basename(file)] = query;
      files.set(file, json(query));
    } else files.set(file, bytes);
  }
  if (plan.operations.some(op => op.file === 'Dockerfile' && op.action === 'replace'))
    files.set('Dockerfile', imageSettings(review.dockerStarter, review.imageEnv, merged).dockerfile);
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
    if (hasFormSubstitutions(raw, effective)) throw new Blocked(substitutionReview(id));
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
    if (raw.attachmentFields !== undefined) {
      if (!Array.isArray(raw.attachmentFields) || !raw.attachmentFields.every(field => typeof field === 'string'))
        throw new Blocked('FORM_ATTACHMENT_REVIEW ' + id);
      form.attachmentFields = [...raw.attachmentFields];
    }
    for (const key of ['customAngularApp', 'requiredFieldIndicator', 'messages']) {
      const setting = lookup(review.hookConfig, ['form', 'forms', id, key]) ?? lookup(review.hookConfig, ['forms', id, key]);
      if (object(setting) ? Object.values(setting).some(Boolean) : setting)
        throw new Blocked('NO_V5_READER form.' + id + '.' + key);
    }
    form.name = id;
    const variable = 'form' + forms.size;
    imports.push('import ' + variable + " from './" + id + "';");
    entries.push(JSON.stringify(id) + ': ' + variable);
    forms.set(id, { form, graph: visitor.graph, overrides });
  }
  for (const { form: id, field } of plan.readOnlyFields ?? []) {
    const entry = forms.get(id);
    if (!entry || Object.hasOwn(entry.form.metadataWritePolicy ?? {}, field))
      throw new Blocked('WRITE_POLICY_REVIEW');
    entry.form.metadataWritePolicy = { ...entry.form.metadataWritePolicy, [field]: { readOnly: true } };
  }
  // Linking mutates both the source button and the destination operations.
  // Start each workflow with pristine forms and retain every graph for review.
  const linked = new Map<string, (MigratedWorkflowForm & { overrides: MigrationOverrides })[]>();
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
      return [cloneDeep(member)];
    });
    if (!merged.recordtype?.[owner]) throw new Blocked('MISSING_RECORDTYPE ' + owner);
    try {
      core.linkMigrationWorkflow(members, steps, merged.recordtype?.[owner]?.recordValidation?.operations ?? {});
    } catch {
      throw new Blocked('WORKFLOW_LINK ' + owner);
    }
    for (const member of members) {
      const id = member.form.name!;
      const variants = linked.get(id) ?? [];
      if (variants.length && !isEqual(variants[0].form, member.form)) throw new Blocked('SHARED_WORKFLOW_FORM ' + id);
      variants.push(member);
      linked.set(id, variants);
    }
  }
  const summary = [];
  const emitted: Record<string, MigratedWorkflowForm['form']> = Object.create(null);
  for (const [id, original] of forms) {
    const variants = linked.get(id) ?? [original];
    const { form, graph } = variants[0];
    const reports = variants.map(v => core.migrationReport(v.graph, v.overrides, true));
    const rules = reports[0].rules.map(({ id, status, weakensValidation }) => ({ id, status, weakensValidation }));
    const gap = reports
      .flatMap(r => r.rules)
      .find(r => r.weakensValidation || r.status === 'unsupported' || r.status === 'best-effort');
    if (gap) throw new Blocked('RULE_REVIEW ' + id + ' ' + gap.id);
    assertJsonSafe(form, records);
    emitted[id] = JSON.parse(json(form));
    if (hasFormSubstitutions(emitted[id] as unknown as Config, effective)) throw new Blocked(substitutionReview(id));
    const source = core.emitMigration(emitted[id], true);
    files.set('src/form-config/' + id + '.ts', source);
    summary.push({
      id,
      hash: hash(source),
      rules,
      warnings: [...new Set(reports.flatMap(r => r.warnings.map(w => w.id)))],
      fields: summaryFields(graph, review.presentation.files),
    });
  }
  if (forms.size) files.set('src/form-config/_helpers.ts', core.migrationHelperSource);
  visitValues({ config, forms: emitted } as unknown as Config, (keys, value) => {
    if (legacyTemplate(keys.slice(1), value)) throw new Blocked('LEGACY_TEMPLATE_REVIEW');
    if (
      credentialUrl(value) ||
      (keys.length === 4 && keys[1] === 'vocab' && keys[2] === 'external' && providerCredential(value)) ||
      credentialPath(keys, value) ||
      keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))
    ) {
      throw new Blocked('UNSAFE_CONFIGURATION');
    }
  });
  // Match the generated registry, including aliases that have no local
  // module. Only generated source needs the legacy template/secret scan.
  const registry: typeof emitted = Object.create(null);
  for (const { id, core: alias } of plan.registrations) registry[id] = alias ? core.FormConfigExports[id] : emitted[id];
  await verifyForms(core, registry, merged, review.bootstrapSeeds);
  await verifyBootstrap(core, review, config, merged, registry);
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
    // JSON.stringify normally turns -0 into 0. Node 24 supports raw JSON numbers.
    const source = JSON.stringify(
      config[key],
      (_, value) => (Object.is(value, -0) ? Reflect.get(JSON, 'rawJSON')('-0') : value),
      2
    );
    files.set('src/config/' + key + '.ts', 'export default ' + source + annotation + ';\n');
    return 'import config' + i + " from './config/" + key + "';";
  });
  const code = registrations(plan.providers, plan.identity.name);
  let upgradeName: string | undefined;
  if (plan.upgrade || plan.recordDecisions.some(d => d.action === 'move')) {
    const evidence = await recordEvidence(core, plan, summary, registry, merged, undefined, true);
    if (evidence.unresolved) throw new Blocked('RECORD_REVIEW');
    const upgrade = migrationSource(plan, evidence.rules);
    upgradeName = upgrade.name;
    files.set(upgradeFile, upgrade.source);
    header.push("import { recordMigration } from './migrations/records';");
  }
  if (review.presentation.theme) {
    files.set(themeFile, review.presentation.theme.source);
    header.push("import { MigrationExports as branding } from './migrations/branding';");
    code.tests.push(
      '    assert.equal(hook.registerRedboxMigrations()[0].name, ' +
        JSON.stringify(review.presentation.theme.name) +
        ');'
    );
  }
  if (review.presentation.theme || upgradeName) {
    code.flags.hasMigrations = true;
    code.declarations.push(
      'const MigrationExports = [' +
        (review.presentation.theme ? '...branding,' : '') +
        (upgradeName ? 'recordMigration' : '') +
        '];',
      'const registerRedboxMigrations = () => MigrationExports;'
    );
    code.extra.push('MigrationExports', 'registerRedboxMigrations');
  }
  const apiRoutes = routeContracts(core, config, plan.providers);
  if (apiRoutes.length) {
    code.flags.hasApiRoutes = true;
    code.options.push('registerHookApiRoutes: () => ' + JSON.stringify(apiRoutes));
    code.tests.push('    assert.deepEqual(hook.registerHookApiRoutes(), ' + JSON.stringify(apiRoutes) + ');');
  }
  const hasForms = entries.length > 0;
  if (hasForms) code.extra.unshift('FormConfigExports');
  const hasConfig = configKeys.length > 0;
  if (hasForms) header.push("import { FormConfigExports } from './form-config';");
  files.set(
    'src/index.ts',
    [
      "import { defineRedboxHook } from '@researchdatabox/redbox-core';",
      ...header,
      ...code.declarations,
      'module.exports = defineRedboxHook({',
      ...code.options.map(option => '  ' + option + ','),
      ...(hasConfig
        ? [
            '  registerRedboxConfig: () => ({ ' +
              configKeys.map((k, i) => JSON.stringify(k) + ': config' + i).join(', ') +
              ' }),',
          ]
        : []),
      ...(hasForms
        ? ['  registerRedboxFormConfigs: () => FormConfigExports,']
        : []),
      ...(code.extra.length ? ['  additionalExports: { ' + code.extra.join(', ') + ' },'] : []),
      '});',
      '',
    ].join('\n')
  );
  const pkg = readJson(path.join(plan.to, 'package.json'));
  pkg.sails = { isHook: true, hookName: plan.identity.hookName, hasConfig, hasFormConfigs: hasForms, ...code.flags };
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
        ...code.tests,
        ...(!integration && upgradeName ? [
          "    const upgrade = require('../../dist/migrations/records.js');",
          "    for (const {before,after} of upgrade.fixtures) assert.deepEqual(upgrade.transforms.get(before.metaMetadata.type)(before),after);",
        ] : []),
        ...(integration
          ? [
              ...[...review.presentation.files.keys()].filter(file => !file.startsWith('support/')).flatMap(file =>
                [file, ...(file.startsWith('assets/') ? ['.tmp/public/' + file.slice(7)] : [])].map(name =>
                  '    assert.ok(require("node:fs").existsSync(require("node:path").resolve(' + JSON.stringify(name) + ')));')),
              ...plan.registrations.map(
                r => "    assert.ok(require(process.cwd() + '/api/form-config').forms[" + JSON.stringify(r.id) + ']);'
              ),
              ...plan.configRegistrations
                .filter(
                  r => ['workflow', 'recordtype'].includes(r.registry) && lookup(review.owned, r.scope) !== undefined
                )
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
  return { files, summary, config, emitted: registry, apiRoutes, upgradeName };
}
