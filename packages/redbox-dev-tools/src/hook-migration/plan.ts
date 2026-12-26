import { sailsPath } from './sails-path';
import { safeFieldKey } from './legacy-fields';
import { validFormId, upgradeFile, upgradeSchema } from './upgrade';
import { inventoryScript, liveEvidence, portalGuidance } from './live-inventory';
import { resources } from './presentation';
import { appDefaults } from './app-defaults';
import { planCode } from './code';
import { environmentInputs, legacyEnvironment, omitImageLeaves } from './environment';
import { registryGraph } from './registry-graph';
import { projectTargets } from './targets';
import { Blocked } from './bootstrap';
import { solr } from '@researchdatabox/redbox-core/dist/config/solr.config';
import { storage as storageDefaults } from '@researchdatabox/redbox-core/dist/config/storage.config';
import { configDestinations, configMoves } from './config-moves';
import { examples, loadManifest, registryFiles } from './manifest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isEqual, merge, toPath } from 'lodash';
import { z } from 'zod';
import { builtInForms, checkReferences, Contribution, discover, fieldsOf, Finding, keyedRegistries, registryRoots, registryKeys, registryVersion, Report, supportsNode } from './discovery';
import { checkArrayOverlays } from './array-overlays';
import { stockRegistries } from './stock-registries';
import { stockArrays } from './stock-arrays';
import { seeds } from './seed-inventory';
import { reviewLookups, seedTarget, unsupportedVocab } from './lookup-review';
import { fieldReferences, hasStage, transitionForms } from './references';
import { hash, inventory, json, readJson, safePath, separate } from './files';
import { Config, arrayIndex, comparison, dictionary, hasFormSubstitutions, lookup, mergeV4, object, providerCredential, visitValues } from './static-config';
import { implicitHookName, isExactVersion, renderArchetype, resolveHookVersions, starterFile, starterHashes } from '../templates/hook-archetype';

export interface PlanOptions {
  from: string; to: string; out: string; v4Base?: string; v4BaseVersion?: string; envNames?: string; liveInventory?: string; decisions?: string;
}

const decision = z.strictObject({
  id: z.string(), evidence: z.string().regex(/^[a-f0-9]{64}$/),
  choice: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('map'), key: z.string() }),
    z.strictObject({ action: z.literal('select'), source: z.string() }),
    z.strictObject({ action: z.literal('manual'), target: z.string() }),
    z.strictObject({ action: z.literal('drop-form'), reason: z.string().trim().min(1) }),
    z.strictObject({ action: z.literal('exclude'), reason: z.string().trim().min(1) }),
  ]),
});
const schema = z.strictObject({ version: z.literal(1), decisions: z.array(decision), upgrade: upgradeSchema.optional(),
  readOnlyFields: z.array(z.strictObject({ form: z.string().refine(validFormId), field: z.string().refine(safeFieldKey) })).optional(),
  records: z.array(z.strictObject({ evidence: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(['move','validate','manual']) })).optional() });
const empty = { version: 1, decisions: [] };

function hook(root: string) {
  const pkg = readJson(path.join(root, 'package.json'));
  if (pkg?.sails?.isHook !== true || typeof pkg.name !== 'string' || !pkg.name ||
      (pkg.sails.hookName !== undefined && typeof pkg.sails.hookName !== 'string')) throw Error('Invalid hook package');
  return pkg;
}

// v4 portal package.json can carry the application version (2.1.0) across releases.
function portalRelease(root: string, snapshot?: string): string | undefined {
  if (snapshot && !isExactVersion(snapshot)) throw Error('Invalid snapshot version');
  const git = safePath(path.join(root, '.git'));
  if (fs.existsSync(git)) {
    const result = spawnSync('git', ['--no-optional-locks', '-C', root, 'tag', '--points-at', 'HEAD'], {
      encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    const tags = new Set(result.stdout?.split(/\r?\n/).map(tag => tag.replace(/^v/, '')).filter(isExactVersion));
    if (tags.size === 1) {
      const [release] = tags;
      if (snapshot && release !== snapshot) throw Error('Snapshot version disagrees with Git tag');
      return release;
    }
    return snapshot;
  }
  const version = snapshot ?? readJson(path.join(root, 'package.json')).version;
  return typeof version === 'string' && version.startsWith('4.') && isExactVersion(version) ? version : undefined;
}

function portalImage(dockerfile: string) {
  const versions = new Set<string>();
  for (const line of dockerfile.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const image = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(line)?.[1];
    if (!image || !/redbox/i.test(image)) continue;
    const tag = /:v?([\d]+\.[\d]+\.[\d]+(?:-[\w.-]+)?)(?:@sha256:[a-f0-9]+)?$/i.exec(image)?.[1];
    if (!tag) return undefined;
    versions.add(tag);
  }
  return versions.size === 1 ? [...versions][0] : undefined;
}

function overlaps(a: string[], b: string[]) {
  return a.slice(0, Math.min(a.length, b.length)).every((part, i) => part === b[i]);
}

function dependenciesOf(file: string, imports: Map<string, Set<string>>) {
  const seen = new Set<string>();
  const pending = [file];
  while (pending.length) {
    const next = pending.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    pending.push(...(imports.get(next) ?? []));
  }
  return seen;
}

function collisions(items: Contribution[]) {
  const groups = new Map<string, Set<string>>();
  const byTarget = new Map<string, Contribution[]>();
  for (const item of items) {
    if (!item.target) continue;
    const siblings = byTarget.get(item.target) ?? [];
    for (const sibling of siblings) {
      if (item.file === sibling.file) continue;
      for (const left of item.paths ?? []) for (const right of sibling.paths ?? []) {
        if (!overlaps(left, right)) continue;
        const id = JSON.stringify(left.length <= right.length ? left : right);
        const files = groups.get(id) ?? new Set<string>();
        files.add(item.file);
        files.add(sibling.file);
        groups.set(id, files);
      }
    }
    siblings.push(item);
    byTarget.set(item.target, siblings);
  }
  return groups;
}

export function planMigration(options: PlanOptions) {
  const from = safePath(options.from), to = safePath(options.to), out = safePath(options.out);
  const base = options.v4Base && safePath(options.v4Base);
  if (!base && options.v4BaseVersion) throw Error('--v4-base-version requires --v4-base');
  const roots = [from, to, ...(base ? [base] : [])];
  separate(...roots, out);
  const decisionPath = safePath(options.decisions ?? path.join(out, 'decisions.json'));
  const envPath = options.envNames && safePath(options.envNames);
  const livePath = options.liveInventory && safePath(options.liveInventory);
  const outputs = ['live-inventory.js', 'plan.json', 'plan.md', 'decisions.schema.json', 'decisions.md', 'manifest.json', 'summary.json', 'journal.json'].map(name => path.join(out, name));
  separate(...roots, decisionPath, ...(livePath ? [livePath] : []), ...outputs, ...(envPath ? [envPath] : []));
  const manifest = loadManifest(out, from, to);
  const overridesRoot = safePath(path.join(out, 'overrides'));
  const overrides = fs.existsSync(overridesRoot) ? inventory(overridesRoot) : [];
  const source = hook(from), target = hook(to);
  const inputs = inventory(from), destinations = inventory(to, new Set(['.npmrc']));
  if (source.name !== target.name || !inputs.some(i => i.hash && i.file === (source.main ?? 'index.js').replace(/^\.\//, ''))
      || target.main !== 'dist/index.js' || !destinations.some(i => i.hash && (i.file === 'src/index.ts' || i.file === starterFile))) throw Error('Hook identity or layout mismatch');
  const coreVersion = target.devDependencies?.['@researchdatabox/redbox-core'];
  if (!coreVersion || !isExactVersion(coreVersion)) throw Error('Expected exact target core version');
  const versions = resolveHookVersions(coreVersion);
  const findings: Finding[] = [];
  const report: Report = (file, code, line = 1, subject, scope) => findings.push({ file, code, line, subject, scope });
  if (target.devDependencies?.['@researchdatabox/redbox-dev-tools'] !== versions.redboxDevToolsVersion) report('package.json', 'TEMPLATE_VERSION_UNKNOWN');
  if (registryVersion !== coreVersion) report('package.json', 'CORE_REGISTRY_VERSION_MISMATCH');
  const hookName = source.sails.hookName || implicitHookName(source.name);
  if (hookName !== (target.sails.hookName || implicitHookName(target.name))) report('package.json', 'HOOK_NAME_CHANGE');
  const scaffold = renderArchetype({ cwd: to, packageName: target.name, hookName: target.sails.hookName,
    description: target.description, coreVersion });
  const expected = starterHashes(scaffold);
  const devNode = scaffold.get('.nvmrc')!.toString().trim().replace(/^v/, '');
  const nodeVersions = [devNode, seeds.portalNode];
  if (inputs.some(i => i.file === '.nvmrc' && i.hash)) {
    const version = fs.readFileSync(path.join(from, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
    // An exact scaffold pin selects the development toolchain. A declared
    // range must also permit the Node runtime inside the portal image.
    if (version !== devNode && !supportsNode(version, nodeVersions)) report('.nvmrc', 'NODE_VERSION_REVIEW');
  }
  if (inputs.some(i => i.file === 'package-lock.json' && i.hash)) {
    // npm install in the new scaffold resolves its own pinned dependencies.
    // Only a dependency-free lock matching the old manifest is disposable.
    const lock = readJson(path.join(from, 'package-lock.json'));
    const root = lock?.packages?.[''];
    const empty = (value: unknown) => value === undefined ||
      (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
    const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
    const matches = (item: typeof source) => item?.name === source.name && item.version === source.version &&
      sections.every(key => empty(item[key]));
    if (!matches(lock) || !sections.every(key => empty(source[key])) ||
        !(lock.lockfileVersion === 1 && !lock.packages ||
          ([2, 3].includes(lock.lockfileVersion) && matches(root) && Object.keys(lock.packages).length === 1)))
      report('package-lock.json', 'LOCKFILE_REVIEW');
  }
  const recorded = destinations.some(i => i.file === starterFile && i.hash) ? readJson(path.join(to, starterFile)) : undefined;
  const { assignments: imageEnv, developmentFiles, deploymentFiles } = environmentInputs(from, inputs, report);
  const data = discover(from, inputs, report, false, nodeVersions, deploymentFiles);
  const exists = fs.existsSync(decisionPath);
  if (!exists && options.decisions) throw Error('Missing decisions file');
  const parsed = schema.safeParse(exists ? readJson(decisionPath) : empty);
  if (!parsed.success) throw Error('Invalid decisions file');
  const ports = destinations.filter(i => i.hash && i.file.startsWith('src/ports/'));
  const records = parsed.data.records ?? [];
  if (new Set(records.map(item => item.evidence)).size !== records.length) throw Error('Duplicate record decision');
  const code = planCode(from, to, inputs, data.contributions, report, parsed.data.decisions.filter(({choice}) =>
    choice.action === 'manual' && ports.some(p => p.file === choice.target)), data.entryFile!, hookName);
  const accesses = [...data.accesses];
  const retainForms = !data.staticEntry || !Object.keys(data.config).length || data.graph.targets.size > 0 ||
    data.lookups.length > 0 || ['form', 'forms', 'recordtype', 'workflow', 'workspacetype', 'routes'].some(key => Object.hasOwn(data.config, key));
  let snapshot: typeof data | undefined;
  const effective = dictionary();
  // A replacement can shadow an environment value even when the resulting
  // object no longer contains that descendant. Preserve the owning export.
  const replacements = data.contributions.flatMap(item => item.replacedPaths ?? []);
  const replaced = (keys: string[]) => replacements.some(path => path.length <= keys.length && overlaps(path, keys));
  const overridesToCheck: { file: string; keys: string[] }[] = [];
  const movedPaths: { source: string[]; destination: string[] }[] = [];
  function checkOverride(file: string, keys: string[]) {
    if (!keys.length) return;
    const matches = (path: string[]) => path.length <= keys.length &&
      path.every((part, i) => part.toLowerCase() === keys[i].toLowerCase());
    const replacement = replacements.find(matches);
    let scope = replacement && [...replacement, ...keys.slice(replacement.length)];
    if (!scope) {
      visitValues(data.config, (parts, value) => {
        if (matches(parts) && (parts.length === keys.length || value === null || typeof value !== 'object')) {
          scope = [...parts, ...keys.slice(parts.length)];
        }
      });
    }
    // Retain the v4 scope for contribution attribution, but report the
    // actual deployment path. An override of a parent replaces its subtree.
    for (const { source, destination } of movedPaths) {
      const length = Math.min(destination.length, keys.length);
      if (!matches(destination.slice(0, length))) continue;
      const subject = [...destination.slice(0, length), ...keys.slice(length)].join('.');
      report(file, 'OVERRIDE_FLIPPED', 1, subject, source);
      return;
    }
    if (scope) report(file, 'OVERRIDE_FLIPPED', 1, scope.join('.'), scope);
  }
  const formDependencies = new Map<string, Set<string>>();
  const inheritedProviders = new Map<string, string[]>();
  function collectFormDependencies(source: typeof data, prefix: string) {
    for (const [id, providers] of source.graph.targets) {
      if (prefix) {
        const scope = ['form', 'forms', id];
        if (replaced(scope)) continue;
        const local = lookup(data.config, scope) ?? lookup(data.config, ['forms', id]);
        if (local !== undefined) {
          // A replacement fields array leaves sibling metadata in place.
          // Retain the original provider if any of its leaves survive.
          const original = lookup(source.config, scope) ?? lookup(source.config, ['forms', id]);
          let inherited = false;
          visitValues(original, (keys, value) => {
            if (inherited || !keys.length || (value && typeof value === 'object' && Object.keys(value).length)) return;
            if (replaced([...scope, ...keys])) return;
            if (keys[0] === 'fields' && object(local) && Object.hasOwn(local, 'fields')) return;
            if (lookup(local, keys) === undefined) inherited = true;
          });
          if (!inherited) continue;
        }
        inheritedProviders.set(id, [...providers].map(file => prefix + file));
      }
      const files = formDependencies.get(id) ?? new Set<string>();
      for (const provider of providers) {
        for (const dependency of dependenciesOf(provider, source.imports)) files.add(prefix + dependency);
      }
      formDependencies.set(id, files);
    }
  }
  collectFormDependencies(data, '');
  const registrySources: Contribution[] = [];
  let baseHash: string | undefined;
  let baseVersion: string | undefined;
  // Scope belongs to the source, regardless of which scanner reported it.
  // A deployment input also loaded by the hook retains production severity.
  const developmentOnly = new Set(developmentFiles.filter(file =>
    !data.production.has(file) && !data.configDependencies.includes(file)));
  for (const file of developmentOnly) report(file, 'NON_PRODUCTION_ENV');
  for (const { file, name } of imageEnv) overridesToCheck.push({ file, keys: sailsPath(name,seeds.direct) });
  const imageSettings = imageEnv.map(({ file, name }) => ({ file, name }));
  const imageHash = hash(json(imageEnv));
  const docker = inputs.find(i => i.file === 'Dockerfile' && i.hash);
  const image = docker && portalImage(fs.readFileSync(path.join(from, docker.file), 'utf8'));
  if (base) {
    const baseInputs = inventory(base);
    baseHash = hash(json(baseInputs));
    baseVersion = portalRelease(base, options.v4BaseVersion);
    if (!baseVersion || !/^4\./.test(baseVersion) || image !== baseVersion) report('Dockerfile', image && baseVersion ? 'BASE_VERSION_MISMATCH' : 'BASE_VERSION_UNKNOWN');
    const legacy = discover(base, baseInputs, (file, code, line, subject, scope) => report('base/' + file, code, line, subject, scope), true);
    snapshot = legacy;
    accesses.push(...legacy.accesses.map(a => ({ ...a, file: 'base/' + a.file })));
    if (image === baseVersion && baseVersion?.startsWith('4.')) {
      collectFormDependencies(legacy, 'base/');
      for (const item of legacy.contributions) {
        if (registryRoots.has(item.subject)) {
          registrySources.push({ ...item, file: 'base/' + item.file });
        }
      }
      mergeV4(effective, legacy.config);
      for (const [file, override] of legacy.environment) {
        visitValues(override, (keys, value) => {
          if (value && typeof value === 'object') return;
          overridesToCheck.push({ file: 'base/' + file, keys });
        });
      }
    }
  }
  const envNames = envPath ? fs.readFileSync(envPath, 'utf8').split(/\s+/).filter(Boolean) : [];
  for (const name of envNames) {
    if (!/^sails_[\w@.-]+$/i.test(name) || !sailsPath(name,seeds.direct).length) throw Error('Expected sails_* names only, without values');
    overridesToCheck.push({ file: 'config', keys: sailsPath(name,seeds.direct) });
  }
  // Replacing the entire registry also affects IDs omitted from the hook.
  for (const registry of keyedRegistries) {
    const path = registry.split('.');
    const definitions = lookup(effective, path);
    if (!object(definitions)) continue;
    for (const item of data.contributions) {
      if (!item.replacedPaths?.some(parts => parts.length <= path.length && overlaps(parts, path))) continue;
      for (const id of Object.keys(definitions)) {
        const scope = [...path, id];
        if (!item.paths?.some(parts => parts.length >= scope.length && overlaps(parts, scope))) item.paths?.push(scope);
      }
    }
  }
  // A whole sub-key replacement (notably fields) still merges the rest
  // of a stock definition. Require the original ID before replaying layers.
  for (const [registry, ids] of Object.entries(stockRegistries)) {
    const path = registry.split('.');
    for (const id of ids) {
      const scope = [...path, id];
      const local = lookup(data.config, scope) ?? (registry === 'form.forms' ? lookup(data.config, ['forms', id]) : undefined);
      const scopes = registry === 'form.forms' ? [scope, ['forms', id]] : [scope];
      const patched = scopes.some(entry => replacements.some(parts => parts.length > entry.length && overlaps(parts, entry)));
      if ((local === undefined && !patched) || scopes.some(replaced)) continue;
      const original = lookup(effective, scope) ?? (registry === 'form.forms' ? lookup(effective, ['forms', id]) : undefined);
      if (!original || typeof original !== 'object') report('config', 'MISSING_V4_STOCK_BASE', 1, id, scope);
    }
  }
  // A matching snapshot supplies the original arrays. Paths absent from
  // that snapshot are additions, even when the parent registry ID exists.
  if (!baseVersion?.startsWith('4.') || image !== baseVersion) {
    checkArrayOverlays(data.config, image, replacements, report);
  }
  // Deployment overrides precede hook layers in v4.
  const deployment = legacyEnvironment(imageEnv);
  mergeV4(effective, deployment);
  // Capture the matching v4 snapshot before mergeV4 applies hook edits by index.
  const baseSolr = structuredClone(effective.solr);
  const baseJobs = structuredClone(lookup(effective, ['agendaQueue', 'jobs']));
  const baseRules = structuredClone(lookup(effective, ['auth', 'rules']));
  // Replay the individual files against the base. Directives have already been consumed in data.config.
  const directives: string[][] = [];
  for (const layer of data.layers) mergeV4(effective, layer, (parts, explicit) => {
    if (explicit) directives.push(parts);
  }, { missingIndex: parts => report('config', 'MISSING_V4_DEFINITION', 1, parts.join('.'), parts) });
  // Independent of the hook-only merge: retain the indices mentioned in
  // any source layer for parity checks against the final v4 replay.
  const touchedArrays = new Map<string, Set<number>>();
  for (const layer of data.layers) visitValues(layer, (parts, patch) => {
    if ((!object(patch) && !Array.isArray(patch)) || !Array.isArray(lookup(effective, parts))) return;
    const key = JSON.stringify(parts);
    const indices = touchedArrays.get(key) ?? new Set<number>();
    for (const index of Object.keys(patch)) if (arrayIndex(index)) indices.add(Number(index));
    touchedArrays.set(key, indices);
  });
  // Compare the result of the complete replay, including later layers that
  // might silently restore a deleted value. Implicit fields merges are not
  // explicit directives and can legitimately repeat the stock fields.
  const ineffectiveDirectives = directives.filter(parts =>
    isEqual(lookup(snapshot?.config, parts), lookup(effective, parts)));
  // Core aliases are registered separately from Config. Omitting a hook
  // export cannot remove one, even when a parent registry was deleted.
  for (const id of builtInForms) {
    const original = lookup(snapshot?.config, ['form', 'forms', id]) ?? lookup(snapshot?.config, ['forms', id]);
    if (original !== undefined && lookup(effective, ['form', 'forms', id]) === undefined &&
        lookup(effective, ['forms', id]) === undefined) report('config', 'CORE_DEFAULT_REVIEW', 1, id);
  }
  // An endpoint and its options can come from different merged layers.
  const providers = lookup(effective, ['vocab','external']);
  if (object(providers)) for (const [id, provider] of Object.entries(providers))
    if (providerCredential(provider)) report('config', 'SECRET_REVIEW', 1, undefined, ['vocab','external',id]);
  const required = new Map<string, string[]>();
  let unresolvedFormRead = findings.some(f => data.production.has(f.file) &&
    ['FORM_TARGET_UNKNOWN', 'dynamicRequire', 'parse'].includes(f.code));
  for (const access of accesses) {
    const { file, line } = access;
    const keys: string[] = [];
    let dynamic = false;
    for (const part of access.path) {
      if (part === undefined) { dynamic = true; break; }
      if (typeof part === 'string') keys.push(part);
      else {
        const parent = lookup(effective, keys);
        if (parent && typeof parent === 'object' && Object.hasOwn(parent, part.lodash)) keys.push(part.lodash);
        else keys.push(...toPath(part.lodash));
      }
    }
    if (data.production.has(file) && (dynamic || access.write) &&
        (!keys.length || keys[0] === 'form' || keys[0] === 'forms' || keys[0] === 'workflow')) unresolvedFormRead = true;
    if (access.write) {
      report(file, 'DYNAMIC_WRITE', line, undefined, access.scope ?? keys.slice(0, 1));
      continue;
    }
    const form = keys[0] === 'form' && keys[1] === 'forms' ? keys[2] : keys[0] === 'forms' ? keys[1] : undefined;
    if (data.production.has(file)) {
      if (form) required.set(form, []);
      const registry = keys[0] === 'forms' || (keys[0] === 'form' && keys[1] === 'forms');
      if (registry && (!form || dynamic || lookup(effective, keys) === undefined)) unresolvedFormRead = true;
    }
    if (dynamic) { report(file, 'DYNAMIC_V4_DEPENDENCY', line, undefined, access.scope); continue; }
    const subject = keys.map((key, i) => /^[\w$-]+$/.test(key) ? (i ? '.' : '') + key : '[' + JSON.stringify(key) + ']').join('');
    report(file, 'V4_DEPENDENCY', line, subject, access.scope);
    if (lookup(effective, keys) === undefined) report(file, 'MISSING_V4_DEPENDENCY', line, subject, access.scope);
  }
  // A directive can be the only mention of an inherited workflow. Its ID
  // disappears from the merged hook layer, but still owns the affected forms.
  // v5 starts with empty record type and workflow registries. Validate all
  // retained definitions, including ones mentioned only by the portal.
  const ownedWorkflows = Object.assign(dictionary(), effective.workflow, data.config.workflow);
  const recordTypes = Object.assign(dictionary(), effective.recordtype, data.config.recordtype);
  for (const item of data.contributions) {
    for (const [registry, id] of item.paths ?? []) {
      if (registry === 'workflow' && id && !Object.hasOwn(ownedWorkflows, id)) ownedWorkflows[id] = dictionary();
    }
  }
  const inventoryFields = fieldsOf(effective);
  const graph = registryGraph(imageEnv.length ? merge({}, deployment, data.config) : data.config, effective, inventoryFields, replacements);
  checkReferences(effective, to, destinations, report, { ...effective, ...data.config, recordtype: recordTypes, workflow: ownedWorkflows }, graph.reference, code.providers);
  // Seed the graph from the final replay. The scanner also records forms
  // deleted by later layers, which are evidence rather than active roots.
  const localForms = lookup(data.config, ['form', 'forms']) ?? data.config.forms;
  graph.includeForms([...Object.keys(localForms ?? {}), ...required.keys()]);
  for (const id of graph.ids('form')) required.set(id, []);

  const owners = new Map<string, Set<string>>();
  function own(form: string, owner: string) {
    const types = owners.get(form) ?? new Set<string>();
    types.add(owner);
    owners.set(form, types);
  }
  const ownedTypes = new Set(graph.ids('recordtype'));
  for (const registry of [recordTypes, ownedWorkflows]) {
    if ((!data.staticEntry || !Object.keys(data.config).length) && object(registry)) for (const name of Object.keys(registry)) ownedTypes.add(name);
  }
  const workflowSteps = new Map<string, string[]>();
  visitValues(effective.workflow, (keys, value) => {
    if (typeof value !== 'string' || !['form', 'formId', 'formName'].includes(keys.at(-1)!)) return;
    if (ownedTypes.has(keys[0]) || data.graph.targets.has(value)) required.set(value, []);
    own(value, keys[0]);
    const steps = workflowSteps.get(value) ?? [];
    steps.push(keys.slice(0, -1).join('.'));
    workflowSteps.set(value, steps);
  });
  for (const id of inheritedProviders.keys()) {
    if (!required.has(id) && (!retainForms || owners.has(id))) inheritedProviders.delete(id);
  }
  const transitions = new Map<string, Set<string>>();
  transitionForms(effective, (owner, form, path) => {
    if (!ownedTypes.has(owner)) return;
    own(form, owner);
    const forms = transitions.get(owner) ?? new Set<string>();
    forms.add(form);
    transitions.set(owner, forms);
    const steps = required.get(form) ?? [];
    steps.push(path.slice(0, -1).join('.'));
    required.set(form, steps);
  });
  const effectiveForms = object(effective.form) ? effective.form.forms : effective.forms;
  function requireForm(file: string, line: number, id: string) {
    if (!required.has(id)) required.set(id, []);
    if (!builtInForms.has(id) && !object(lookup(effectiveForms, [id]))) report(file, 'MISSING_V4_FORM', line, id);
  }
  // WorkspaceTypesService.create persists definition.name, whereas the
  // remaining config-backed services use the entry key as their identity.
  const definitionsByRegistry = keyedRegistries.flatMap(registry => {
    const path = registry.split('.');
    const definitions = lookup(effective, path);
    if (!object(definitions)) return [];
    return Object.entries(definitions).filter(([id]) => !id.startsWith('_')).map(([id, definition]) => {
      const name = registry === 'workspacetype' ? lookup(definition, ['name']) : id;
      return { registry, path, id, name, definition };
    });
  });
  for (const { file, line, kind, id, stage } of data.lookups) {
    if (!data.production.has(file)) continue;
    if (!id || (kind === 'stage' && !stage)) {
      unresolvedFormRead = true;
      report(file, 'FORM_TARGET_UNKNOWN', line);
      continue;
    }
    if (kind === 'form') {
      requireForm(file, line, id);
      continue;
    }
    if (kind === 'branding') {
      if (id !== 'default') report(file, 'BRANDING_DATA_REVIEW', line, id);
      continue;
    }
    if (kind !== 'starting' && kind !== 'stage' && kind !== 'workflow') {
      if (!definitionsByRegistry.some(entry => entry.registry === kind && entry.name === id && entry.definition != null)) {
        // VocabService.getVocab falls back to an external endpoint.
        const code = kind === 'vocab.nonAnds' ? 'EXTERNAL_VOCAB_REVIEW' : 'MISSING_V4_' + kind.replace('.', '_').toUpperCase();
        report(file, code, line, id);
      }
      continue;
    }
    if (!object(lookup(effective.recordtype, [id]))) report(file, 'MISSING_V4_RECORDTYPE', line, id);
    const workflow = lookup(effective.workflow, [id]);
    const steps = workflow && typeof workflow === 'object' ? Object.entries(workflow).filter(([name, step]) =>
      object(step) && (kind === 'starting' ? step.starting === true :
        kind === 'stage' ? (Array.isArray(workflow) ? step.name : name) === stage : true)) : [];
    if (!steps.length || (kind === 'starting' && steps.length !== 1)) {
      unresolvedFormRead = true;
      const code = kind === 'stage' ? 'MISSING_V4_STAGE' : kind === 'workflow' ? 'MISSING_V4_WORKFLOW'
        : steps.length ? 'MULTIPLE_V4_STARTING_STEPS' : 'MISSING_V4_STARTING_STEP';
      report(file, code, line, stage ?? id);
      continue;
    }
    for (const [, step] of steps) {
      const form = lookup(step, ['config', 'form']) ?? lookup(step, ['form']);
      if (typeof form === 'string' && form) requireForm(file, line, form);
      else {
        unresolvedFormRead = true;
        report(file, 'FORM_TARGET_UNKNOWN', line, id);
      }
    }
  }
  visitValues(data.config.routes, (keys, value) => {
    if (keys.length === 3 && keys[1] === 'locals' && keys[2] === 'localFormName' && typeof value === 'string' &&
        !required.has(value)) required.set(value, []);
  });
  const defaultForm = lookup(data.config, ['form', 'defaultForm']);
  if (typeof defaultForm === 'string' && !required.has(defaultForm)) required.set(defaultForm, []);
  // Follow only structural field links reachable from a selected form.
  // Set iteration visits newly added IDs once, including cyclic references.
  const links = new Map<string, Set<string>>();
  for (const field of inventoryFields) {
    for (const [key, id] of Object.entries(field.references ?? {})) {
      if (fieldReferences[key as keyof typeof fieldReferences] !== 'form') continue;
      const targets = links.get(field.form) ?? new Set<string>();
      targets.add(id);
      links.set(field.form, targets);
    }
  }
  const selected = new Set([...data.graph.targets.keys(), ...required.keys()]);
  const dropped = new Set<string>();
  function includeLinkedForms() {
    for (const id of selected) for (const target of links.get(id) ?? []) {
      selected.add(target);
      if (!required.has(target)) required.set(target, []);
    }
  }
  includeLinkedForms();
  // Contribution evidence survives publication. The reviewed plan separately
  // binds the original destination state and the external ownership manifest.
  const destinationHash = hash(json(destinations));
  const live = livePath ? liveEvidence(livePath, baseVersion || image || undefined) : undefined;
  const readOnlyFields = parsed.data.readOnlyFields;
  const fingerprint = hash(json({ readOnlyFields, liveDigest: live?.digest, versions, registryVersion, seeds, stockArrays, stockRegistries, inputs, ...(ports.length ? {ports} : {}), overrides, baseHash, baseVersion, envNames, imageHash }));
  // Missing references are not evidence that an inherited form is unused.
  // Keep a separate, fingerprinted decision for each inherited ID and the
  // starter placeholder, independent of source contribution exclusions.
  const stockDraft = 'default-1.0-draft';
  const inheritedIds = new Set([...inheritedProviders.keys(), stockDraft]);
  const retention = [...inheritedIds].map(form => ({
    form, id: hash(json(['retain-form', form])).slice(0, 20),
    evidence: hash(json([fingerprint, 'retain-form', form])), referenced: selected.has(form),
  }));
  for (const item of retention) {
    const choice = parsed.data.decisions.find(d => d.id === item.id);
    if (choice?.choice.action === 'drop-form' && choice.evidence === item.evidence) {
      if (item.referenced || unresolvedFormRead || [...links.values()].some(ids => ids.has(item.form))) {
        report('config', 'FORM_DROP_REVIEW', 1, item.form);
      } else {
        dropped.add(item.form);
        continue;
      }
    }
    if (item.referenced) continue;
    if (inheritedProviders.has(item.form)) {
      selected.add(item.form);
      if (!object(lookup(effectiveForms, [item.form]))) {
        required.set(item.form, []);
        report('config', 'MISSING_V4_FORM', 1, item.form, ['form', 'forms', item.form]);
        continue;
      }
    }
    report('config', 'FORM_RETAINED', 1, item.form);
  }
  includeLinkedForms();
  for (const id of selected) {
    const steps = workflowSteps.get(id);
    if (steps) required.set(id, [...steps, ...(required.get(id) ?? [])]);
  }
  const registrations = [];
  const unresolvedRegistrations: { id: string; files: string[]; steps: string[] }[] = [];
  for (const id of selected) {
    const files = [...(data.graph.targets.get(id) ?? [])];
    const inherited = inheritedProviders.get(id) ?? [];
    const core = builtInForms.has(id);
    // The graph records candidates before merge. A later _delete can remove
    // a previously registered form, while a dynamic export remains unresolved.
    const present = object(effectiveForms) && Object.hasOwn(effectiveForms, id);
    if (!present && !required.has(id) && !core) continue;
    const definition = object(effectiveForms) ? effectiveForms[id] : undefined;
    if (hasFormSubstitutions(definition, effective))
      report(files[0] ?? inherited[0] ?? 'config', 'FORM_SUBSTITUTION_REVIEW', 1, id, ['form', 'forms', id]);
    if (!core && (!object(definition) || !Array.isArray(definition.fields))) {
      unresolvedRegistrations.push({ id, files: [...inherited, ...files], steps: required.get(id) ?? [] });
      continue;
    }
    registrations.push({ id, files: [...inherited, ...files], core,
      dependencies: [...(formDependencies.get(id) ?? [])], steps: required.get(id) ?? [] });
  }
  // Contexts are optional lookups keyed by the current record's form.
  // Only a reachable, unresolved form can invalidate a context mapping.
  const contexts = lookup(effective, ['jsonld', 'contexts']);
  if (object(contexts) && lookup(effective, ['jsonld', 'addJsonLdContext']) !== false) {
    for (const { id } of unresolvedRegistrations) {
      if (Object.hasOwn(contexts, id)) report('config', 'MISSING_V4_FORM', 1, id, ['jsonld', 'contexts', id]);
    }
  }
  const registeredIds = new Set(registrations.map(r => r.id));
  const fields = inventoryFields.filter(field => registeredIds.has(field.form));
  for (const { code, scope } of [...findings]) {
    if (code !== 'MISSING_V4_DEFINITION' || scope?.[0] !== 'form' || scope[1] !== 'forms' || scope[3] !== 'fields') continue;
    for (const owner of owners.get(scope[2]) ?? []) {
      report('config', code, 1, scope[2], ['workflow', owner]);
      report('config', code, 1, scope[2], ['recordtype', owner]);
    }
  }
  graph.includeForms(registeredIds);
  const requiredTypes = new Set(graph.ids('recordtype'));
  const owned = graph.definitions();
  for (const key of unsupportedVocab(owned, replacements))
    report('config', 'NO_V5_READER', 1, 'vocab.' + key, ['vocab', key]);
  let moduleProjection = owned;
  if (overridesToCheck.length || findings.some(f => f.file.startsWith('base/') && f.scope)) {
    // Use the same projection as conversion. Containers do not claim
    // unrelated siblings. Explicit replacements still own their subtree.
    let projected: Config = {};
    try {
      projected = projectTargets({ owned, effective, touchedArrays, baseSolr }, { solr } as unknown as Config);
      omitImageLeaves(projected, imageEnv);
      moduleProjection = projected;
    } catch (error) {
      if (!(error instanceof Blocked)) throw error;
      report('config', error.message.split(' ')[0]);
    }
    const disk = lookup(owned, ['storage', 'stagingDisk']) ?? storageDefaults.stagingDisk ?? 'staging';
    const stagingDisk = () => typeof disk === 'string' ? disk : 'staging';
    for (const [key, target] of Object.entries(configMoves)) {
      if (!target) continue;
      const source = key.split('.');
      const patch = lookup(projected, source);
      for (const destination of configDestinations(target, stagingDisk)) {
        if (patch !== undefined) visitValues(patch, (tail, value) => {
          if (value !== null && typeof value === 'object') return;
          movedPaths.push({ source: [...source, ...tail], destination: [...destination, ...tail] });
        });
        for (const path of replacements) {
          if (!overlaps(source, path)) continue;
          movedPaths.push({ source: path, destination: [...destination, ...path.slice(source.length)] });
        }
      }
      if (key === 'record.attachments.stageDir' && patch !== undefined) {
        for (const destination of [['storage', 'stagingDisk'], ['storage', 'primaryDisk'],
          ['storage', 'disks', stagingDisk(), 'driver'], ['record', 'attachments', 'store']])
          movedPaths.push({ source, destination });
      }
    }
    // Include inherited leaves that the converter emits. Jobs become a
    // registry keyed by name, with the name omitted from the definition.
    const jobs = ['agendaQueue', 'jobs'];
    const positional = Array.isArray(lookup(projected, jobs));
    if (positional) for (const index of touchedArrays.get(JSON.stringify(jobs)) ?? []) {
      const source = [...jobs, String(index)];
      const job = lookup(effective, source);
      if (!object(job) || typeof job.name !== 'string') continue;
      const { name, ...definition } = job;
      visitValues(definition, (tail, value) => {
        if (value !== null && typeof value === 'object') return;
        movedPaths.push({ source, destination: [...jobs, name.trim(), ...tail] });
      });
    }
    visitValues(projected, (parts, value) => {
      if (value !== null && typeof value === 'object') return;
      if (positional && overlaps(parts, jobs)) return;
      movedPaths.push({ source: parts, destination: parts });
    });
    for (const { file, keys } of overridesToCheck) checkOverride(file, keys);
  }
  for (const id of requiredTypes) for (const registry of ['recordtype', 'workflow']) {
    if (lookup(effective, [registry, id]) === undefined)
      report('config', 'MISSING_V4_' + registry.toUpperCase(), 1, id, [registry, id]);
  }
  for (const id of graph.ids('workspacetype')) if (!object(lookup(effective, ['workspacetype', id])))
    report('config', 'MISSING_V4_WORKSPACETYPE', 1, id, ['recordtype', id]);
  const presentation = resources(from, data.contributions, effective, owned, report, source.name);
  const defaults = appDefaults(owned, effective, data.contributions, findings, report);
  const bootstrapSeeds = reviewLookups(effective, fields, owners, from, inputs.filter(input => !data.placeholders.has(input.file)), report, to, destinations.filter(d => !manifest?.files[d.file]));
  const collisionsWithSeeds = bootstrapSeeds.collisions;
  for (const { form, targetStep, references } of fields) {
    for (const [key, id] of Object.entries(references ?? {})) {
      const registry = fieldReferences[key as keyof typeof fieldReferences];
      const present = registry === 'recordtype' ? object(lookup(effective.recordtype, [id]))
        : builtInForms.has(id) || object(lookup(effectiveForms, [id]));
      if (present) continue;
      const code = 'MISSING_V4_' + registry.toUpperCase();
      report('config', code, 1, id, ['form', 'forms', form]);
      for (const owner of owners.get(form) ?? []) {
        report('config', code, 1, id, ['workflow', owner]);
        report('config', code, 1, id, ['recordtype', owner]);
      }
    }
    if (!targetStep) continue;
    const workflows = owners.get(form);
    if (!workflows?.size) {
      report('config', 'MISSING_V4_WORKFLOW', 1, form, ['form', 'forms', form]);
      continue;
    }
    for (const owner of workflows) {
      if (hasStage(lookup(effective, ['workflow', owner]), targetStep)) continue;
      for (const scope of [['form', 'forms', form], ['workflow', owner], ['recordtype', owner]]) {
        report('config', 'MISSING_V4_STAGE', 1, targetStep, scope);
      }
    }
  }
  // One proposal per effective ID. Keep the ordered source layers together
  // so a partial hook override cannot replace the inherited definition.
  registrySources.push(...data.contributions);
  const configCandidates = [];
  for (const { registry, path, id, name } of definitionsByRegistry) {
    const scope = [...path, id];
    const files = registrySources.filter(item => item.paths?.some(parts => overlaps(parts, scope))).map(item => item.file);
    const counterpart = registry === 'recordtype' ? 'workflow' : registry === 'workflow' ? 'recordtype' : undefined;
    const forms = new Set(counterpart ? [...owners].filter(([, types]) => types.has(id)).map(([form]) => form) : []);
    for (const form of forms) for (const dep of links.get(form) ?? []) forms.add(dep);
    const consumers = data.lookups.filter(call => data.production.has(call.file) && call.id === name &&
      (call.kind === registry || (counterpart && ['starting', 'stage', 'workflow'].includes(call.kind))))
      .map(({ file, line, kind }) => ({ file, line, kind }));
    // ReportsService.bootstrapData reads JSON files. There is no reports config shim.
    const seed = seedTarget(registry, id, bootstrapSeeds.destination);
    if (seed && (lookup(owned, scope) !== undefined || consumers.length)) {
      report('config', 'BOOTSTRAP_SEED_COLLISION', 1, seed, scope);
      collisionsWithSeeds.add(seed);
    }
    const bootstrap = registry === 'reports' || !!seed;
    const target = seed ?? (bootstrap ? 'bootstrap-data/reports/' + id + '.json' : 'src/config/' + path[0] + '.ts');
    const targetPath = bootstrap ? [] : registry === 'namedQuery' ? [...configMoves.namedQuery.split('.'), id] : scope;
    configCandidates.push({ registry, id, scope, target, targetPath, files, consumers, forms: [...forms], counterpart,
      registration: bootstrap ? 'bootstrapData' : 'registerRedboxConfig', inherited: files.some(file => file.startsWith('base/')) });
  }
  for (const item of data.contributions) {
    if (item.subject !== 'namedQuery' && item.subject !== 'reports') continue;
    const matches = configCandidates.filter(c => c.registry === item.subject && c.files.includes(item.file));
    if (matches.length && matches.every(c => c.registration === 'bootstrapData')) {
      item.registration = 'bootstrapData';
      item.target = undefined; // Individual JSON destinations are listed per ID.
    }
  }
  const targets = new Set(data.contributions.map(c => c.target).filter((t): t is string => !!t));
  const upgrade = parsed.data.upgrade;
  if (upgrade || records.some(d=>d.action==='move')) targets.add(upgradeFile);
  if (live || upgrade || records.some(d => d.action === 'move')) targets.add('src/config/appmode.ts');
  for (const file of presentation.files.keys()) targets.add(file);
  for (const port of ports) targets.delete(port.file);
  for (const key of new Set([...registryRoots, ...Object.keys(deployment)]))
    if (key !== 'reports' && !Object.hasOwn(data.config, key) && object(moduleProjection[key])) targets.add('src/config/' + key + '.ts');
  for (const [sourcePath, destinations] of Object.entries(configMoves)) {
    const parts = sourcePath.split('.');
    if (!destinations || !object(data.config[parts[0]]) || lookup(data.config, parts) === undefined) continue;
    for (const dest of typeof destinations === 'string' ? [destinations] : destinations)
      if (dest.split('.')[0] !== parts[0]) targets.add('src/config/' + dest.split('.')[0] + '.ts');
  }
  // The standard registry imports the example draft. Always update both sides
  // together, even when all required forms were inherited from the v4 portal.
  const registryFile = 'src/form-config/index.ts';
  const draftFile = 'src/form-config/default-1.0-draft.ts';
  targets.add(registryFile);
  if (required.has(stockDraft) || registeredIds.has(stockDraft)) targets.add(draftFile);
  const generated = manifest?.files ?? {};
  if (imageEnv.length || generated.Dockerfile) targets.add('Dockerfile');
  for (const file of registryFiles) targets.add(file);
  for (const { id, core } of registrations) {
    if (!validFormId(id)) {
      report('config', 'INVALID_FORM_ID');
    } else if (!core) targets.add('src/form-config/' + id + '.ts');
  }
  if (registrations.some(r => !r.core)) targets.add('src/form-config/_helpers.ts');
  if (new Set([...targets].map(t => t.toLowerCase())).size !== targets.size) report('config', 'DESTINATION_CONFLICT');
  for (const override of overrides) {
    if (override.excluded || !registrations.some(r => !r.core && override.file === r.id + '.json')) throw Error('Invalid form override path');
  }
  const trustedVersion = target.devDependencies?.['@researchdatabox/redbox-dev-tools'] === versions.redboxDevToolsVersion &&
    (!recorded || (recorded.redboxDevToolsVersion === versions.redboxDevToolsVersion && recorded.redboxCoreVersion === coreVersion));
  // Classify source diagnostics before checking similarly named destination files.
  for (const finding of findings) {
    if (developmentOnly.has(finding.file)) finding.informational = true;
  }
  const operations = destinations.map(item => {
    if (Object.hasOwn(generated, item.file)) {
      const previous = generated[item.file];
      const changed = !previous || previous.hash !== item.hash || previous.mode !== item.mode;
      if (changed) report(item.file, 'EDITED_OUTPUT');
      return { file: item.file, action: changed ? 'conflict' : targets.has(item.file) ? 'replace' : 'remove', group: 'config' };
    }
    const starter = Object.hasOwn(expected, item.file);
    const modified = starter && (!trustedVersion || expected[item.file] !== item.hash || (recorded && recorded.files?.[item.file] !== expected[item.file]));
    const example = examples.includes(item.file) ||
      (item.file === draftFile && dropped.has(stockDraft));
    const registration = registryFiles.includes(item.file);
    if (modified) report(item.file, 'MODIFIED_STARTER');
    if (item.excluded === 'symlink or special file') report(item.file, 'UNSAFE_DESTINATION');
    if (!starter && targets.has(item.file)) report(item.file, 'DESTINATION_CONFLICT');
    const action = item.excluded === 'symlink or special file' || modified || (!starter && targets.has(item.file)) ? 'conflict'
      : example && starter && !targets.has(item.file) ? 'remove' : registration || targets.has(item.file) ? 'replace' : 'unchanged';
    return { file: item.file, action, group: item.file.split('/')[0] };
  });
  for (const file of new Set([...targets, ...Object.keys(expected), ...Object.keys(generated)])) {
    if (destinations.some(i => i.file === file)) continue;
    if (generated[file] === null && !targets.has(file)) continue;
    if (generated[file] || (Object.hasOwn(expected, file) && generated[file] !== null)) {
      report(file, 'MISSING_STARTER');
      operations.push({ file, action: 'conflict', group: file.split('/')[0] });
      continue;
    }
    const conflict = destinations.some(i => file.startsWith(i.file + '/') ||
      i.file.normalize('NFC').toLowerCase() === file.normalize('NFC').toLowerCase());
    if (conflict) report(file, 'DESTINATION_CONFLICT');
    operations.push({ file, action: conflict ? 'conflict' : 'create', group: file.startsWith('src/form-config/') ? 'forms' : 'config' });
  }
  for (const file of collisionsWithSeeds) {
    const existing = operations.find(op => op.file === file);
    if (existing) existing.action = 'conflict';
    else operations.push({ file, action: 'conflict', group: 'bootstrap-data' });
  }
  const registryOp = operations.find(o => o.file === registryFile);
  const draftOp = operations.find(o => o.file === draftFile);
  if (draftOp?.action === 'unchanged' && unresolvedFormRead) {
    report(draftFile, 'FORM_TARGET_UNKNOWN');
    draftOp.action = 'conflict';
  }
  if (draftOp && registryOp && (registryOp.action === 'conflict' || draftOp.action === 'conflict')) {
    draftOp.action = registryOp.action = 'conflict';
    report(registryFile, 'FORM_REGISTRY_CONFLICT');
  }
  for (const operation of operations) if (operation.action !== 'unchanged') operation.group = 'config';
  const competitors = collisions(data.contributions);
  for (const id of competitors.keys()) {
    const scope: string[] = JSON.parse(id);
    report('config', 'COLLISION_REVIEW', 1, scope.join('.'), scope);
  }
  const occurrences = new Map<string, number>();
  const affects = new Map<string, (finding: Finding) => boolean>();
  const contributions = data.contributions.map((item, order) => {
    const identity = json([item.file, item.subject]);
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    const id = hash(identity + occurrence).slice(0, 20);
    const related = dependenciesOf(item.file, data.imports);
    const includeForm = (id: string) => {
      const reachable = new Set([id]);
      for (const form of reachable) {
        for (const target of links.get(form) ?? []) reachable.add(target);
        for (const dep of formDependencies.get(form) ?? []) related.add(dep);
      }
    };
    for (const [root, id, form] of item.paths ?? []) {
      if (root === 'form' && id === 'forms') includeForm(form);
      if (root === 'workflow' || root === 'recordtype') {
        for (const target of transitions.get(id) ?? []) includeForm(target);
        visitValues(lookup(effective, ['workflow', id]), (keys, value) => {
          if (typeof value === 'string' && ['form', 'formId', 'formName'].includes(keys.at(-1)!)) includeForm(value);
        });
      }
    }
    const matches = (f: Finding) => {
      if (f.informational) return false;
      if (f.scope) {
        if (f.code === 'DYNAMIC_WRITE') {
          if (!data.production.has(f.file)) return false;
          if (!f.scope.length) return !!item.registration;
          if (['form', 'forms'].includes(f.scope[0])) return ['form', 'forms', 'workflow', 'recordtype'].includes(item.subject);
        }
        if (f.code === 'OVERRIDE_FLIPPED' && item.replacedPaths?.some(parts => overlaps(parts, f.scope!))) return true;
        return !!item.paths?.some(parts => overlaps(parts, f.scope!));
      }
      if (f.file === item.file || f.file === item.target) return true;
      if (!item.registration) return false;
      if (f.code.startsWith('BASE_')) return true;
      if (f.code === 'DYNAMIC_WRITE' && data.production.has(f.file)) {
        if (f.subject && related.has(f.subject)) return true;
        if (!f.subject && f.file === data.entryFile) return true;
      }
      if (f.file === data.entryFile && ['CUSTOM_MERGE_REVIEW', 'MERGE_ORDER_UNKNOWN'].includes(f.code)) return true;
      if (f.code === 'FORM_TARGET_UNKNOWN') {
        if (f.file === data.entryFile) return ['form', 'forms', 'workflow'].includes(item.subject);
        return related.has(f.file);
      }
      return related.has(f.file) && /^(?:DYNAMIC_|MISSING_|UNRESOLVED_|UNDECLARED_IMPORT|UNSUPPORTED_CONFIG|parse|dynamicRequire|SECRET_REVIEW)/.test(f.code);
    };
    affects.set(id, matches);
    const reasons = findings.filter(matches).map(f => f.code);
    return { ...item, id, order, evidence: hash(json([fingerprint, item.group === 'code' ? { ...item, target: undefined, registration: undefined } : item])), reasons: [...new Set(reasons)],
      action: reasons.length ? 'review' : item.target ? 'propose' : 'manual review',
      check: item.registration ? 'Compare effective registration with v4' : 'Verify retained behaviour' };
  });
  const configRegistrations = configCandidates.map(candidate => {
    const { id, counterpart, files, target } = candidate;
    const reasons = new Set<string>();
    if (candidate.registry === 'reports' && !presentation.files.has(target)) reasons.add('REPORT_BOOTSTRAP_REVIEW');
    for (const finding of findings) {
      if (finding.informational) continue;
      const scope = finding.scope;
      if (scope && (overlaps(scope, candidate.scope) || (counterpart && scope[0] === counterpart && scope[1] === id))) reasons.add(finding.code);
      if (!scope && files.includes(finding.file) && /^(DYNAMIC_|MISSING_|SECRET_REVIEW|UNRESOLVED_|MERGE_DIRECTIVE)/.test(finding.code)) reasons.add(finding.code);
    }
    for (const item of contributions) {
      if (item.paths?.some(parts => overlaps(parts, candidate.scope))) {
        // Stock evidence is per ID and was checked against its scope above.
        for (const reason of item.reasons) if (reason !== 'MISSING_V4_STOCK_BASE') reasons.add(reason);
      }
    }
    if (operations.some(op => op.file === target && op.action === 'conflict')) reasons.add('DESTINATION_CONFLICT');
    return { ...candidate, action: reasons.size ? 'review' : 'propose', reasons: [...reasons] };
  });
  const seen = new Set<string>();
  const registry = registryKeys().filter(k => !['form', 'datastores', 'bootstrap'].includes(k));
  const winners = new Map<string, string>();
  const decisions = parsed.data.decisions.map(({ id, evidence, choice }) => {
    if (choice.action === 'drop-form') {
      const retained = retention.find(r => r.id === id);
      if (!retained || seen.has(id)) throw Error('Unknown or duplicate form decision');
      seen.add(id);
      const stale = retained.evidence !== evidence;
      if (stale) report('config', 'STALE_DECISION', 1, retained.form);
      return { id, action: choice.action, stale, review: !stale && !dropped.has(retained.form) };
    }
    const item = contributions.find(c => c.id === id);
    if (!item || seen.has(id)) throw Error('Unknown or duplicate contribution');
    seen.add(id);
    if ((choice.action === 'map' && (item.group !== 'config' || !registry.includes(choice.key))) ||
        (choice.action === 'manual' && !destinations.some(i => !i.excluded && i.hash && i.file === choice.target))) {
      throw Error('Decision does not match inventory');
    }
    if (choice.action === 'select') {
      const groups = [...competitors].filter(([key, files]) => files.has(item.file) && files.has(choice.source) &&
        item.paths?.some(parts => overlaps(parts, JSON.parse(key))));
      if (!groups.length) throw Error('No matching collision');
      for (const [key] of groups) {
        if (winners.has(key) && winners.get(key) !== choice.source) throw Error('Contradictory collision decisions');
        winners.set(key, choice.source);
      }
    }
    const stale = item.evidence !== evidence;
    if (stale) report(item.file, 'STALE_DECISION', item.line);
    return { id, action: choice.action, stale };
  });
  const initializer = code.providers.find(p => p.kind === 'Initialize');
  if (initializer) {
    for (const finding of findings) if (finding.file === data.entryFile &&
        (finding.code === 'ENTRY_REVIEW' || (finding.code === 'RUNTIME_DEPENDENCY' && finding.subject === initializer.events?.join(', ')))) finding.informational = true;
  } else if (!data.staticEntry) report(data.entryFile!, 'UNSUPPORTED_ENTRY');
  if (!/^[\w@./-]+$/.test(hookName)) report('package.json', 'INVALID_HOOK_NAME');
  for (const input of inputs) if (input.excluded === 'symlink or special file') report(input.file, 'UNSAFE_SOURCE');
  // Keep snapshot evidence in the report. Only providers of selected
  // definitions, their imports and relevant environment overrides block.
  const baseDependencies = new Set<string>();
  const registryPaths = keyedRegistries.map(key => key.split('.'));
  const entryScope = (scope: string[]) => {
    const registry = registryPaths.find(parts => scope.length > parts.length && overlaps(parts, scope));
    return registry && scope.slice(0, registry.length + 1);
  };
  const relevant = (scope: string[]) => {
    if (!scope.length) return true;
    if (scope[0] === 'form' && scope[1] === 'forms') return selected.has(scope[2]);
    if (scope[0] === 'forms') return selected.has(scope[1]);
    if (['recordtype','workflow'].includes(scope[0]) && scope[1]) return requiredTypes.has(scope[1]);
    if (replacements.some(path => overlaps(path, scope))) return true;
    if (lookup(owned, scope) !== undefined) return true;
    const entry = entryScope(scope);
    return !!entry && lookup(owned, entry) !== undefined;
  };
  const selectedScope = (scope: string[]) => relevant(scope) || directives.some(path => overlaps(path, scope)) ||
    movedPaths.some(({ source, destination }) => overlaps(source, scope) || overlaps(destination, scope));
  const inheritedImports = new Set<string>();
  for (const registration of registrations) for (const file of registration.dependencies) baseDependencies.add(file);
  if (snapshot) for (const item of snapshot.contributions) {
    if (!item.paths?.some(selectedScope) && !Object.hasOwn(owned, item.subject)) continue;
    baseDependencies.add('base/' + item.file);
    for (const child of snapshot.imports.get(item.file) ?? []) {
      const uses = snapshot.importScopes.get(JSON.stringify([item.file, child]));
      if (uses && !uses.some(scope => !scope || selectedScope(scope))) continue;
      // A helper's exports are relative to its consumer, not the config root.
      for (const file of dependenciesOf(child, snapshot.imports)) inheritedImports.add('base/' + file);
    }
  }
  for (const finding of findings) {
    if (finding.code === 'OVERRIDE_FLIPPED') continue;
    // A snapshot file can supply both a selected setting and unrelated
    // dynamic defaults. Check the replay and projection at path granularity.
    if (finding.file.startsWith('base/') && finding.scope && finding.code !== 'SECRET_REVIEW') {
      if (!inheritedImports.has(finding.file) && !selectedScope(finding.scope)) finding.informational = true;
      continue;
    }
    if (finding.scope && (finding.file === 'config' || finding.file.startsWith('base/'))) {
      const entry = entryScope(finding.scope);
      const parent = entry && lookup(snapshot?.config, entry.slice(0, -1));
      if (entry && object(parent) && Object.hasOwn(parent, entry.at(-1)!) && !relevant(entry))
        finding.informational = true;
      const [root, profile, group, field] = finding.scope;
      if (root === 'dashboardtype' && graph.ids('profile').includes(profile) && !graph.ids('dashboardtype').includes(profile) &&
          group === 'formatRules' && ['queryFilters', 'hideWorkflowStepTitleForRecordType'].includes(field) &&
          finding.code === 'MISSING_V4_RECORDTYPE' && finding.subject && !requiredTypes.has(finding.subject))
        finding.informational = true;
    }
    // File-level matches include untouched sibling defaults. Conversion
    // checks the projected values and emitted forms before publication.
    if (finding.code === 'SECRET_REVIEW' && (finding.file.startsWith('base/') ||
        (finding.file === 'config' && finding.scope && !relevant(finding.scope)))) finding.informational = true;
    if (finding.file.startsWith('base/') && !baseDependencies.has(finding.file) && !inheritedImports.has(finding.file) &&
        !Object.hasOwn(owned, path.basename(finding.file, path.extname(finding.file)))) finding.informational = true;
    if (finding.file === 'config' && finding.scope && !relevant(finding.scope) &&
        lookup(effective, [finding.scope[0]]) !== undefined && !Object.hasOwn(data.config, finding.scope[0]))
      finding.informational = true;
  }
  // Hash ownership, excluding the back-reference to the preceding plan.
  const manifestHash = hash(json(manifest ? { ...manifest, planHash: undefined } : null));
  const plan = { version: 2, destinationHash, decisionPath, envPath, livePath, live, snapshot: options.v4BaseVersion, overrides,
    manifestHash, registryVersion, identity: { name: source.name, hookName }, ...versions, from, to, out, base, baseHash, baseVersion, envNames, imageSettings, fingerprint,
    readOnlyFields, upgrade, recordDecisions: records, providers: code.providers, decisionHash: hash(json(parsed.data)), decisions, inputs, destinations, contributions, operations,
    findings, fields, retention, registrations, configRegistrations, unresolvedRegistrations, dependencies: data.dependencies, mergeOrder: data.order, configDependencies: data.configDependencies,
    knownConfig: comparison(effective), status: { hook: 'untested', data: 'untested', readiness: 'untested' } };
  const markdown = ['# Static hook migration plan', live ? 'Live inventory ' + live.capturedAt + ' ' + live.issues.join(' ') : 'Live inventory untested.', '', 'Hook, data and readiness checks remain untested.',
    ...portalGuidance,
    ...(live ? [JSON.stringify(live.portal)] : []),
    'Review base dependencies and secrets first, then resolve config, form and runtime findings.',
    'The config group publishes configuration, forms, presentation resources, package metadata and registrations together.',
    'Check existing Report, NamedQuery, I18nEntry, EmailTemplate, AppConfig and branding rows separately. Seed files do not replace persisted edits.',
    ...[...defaults.keys()].map(key => '- ' + key + ' → brandingConfigurationDefaults (fresh defaults only)'),
    ...(presentation.theme ? ['- Branding migration ' + presentation.theme.name + ' creates a missing default brand and preserves existing colours.'] : []),
    'Custom code, runtime comparisons, existing records and operational readiness remain unverified.',
    ...findings.map(f => '- ' + (f.informational && developmentOnly.has(f.file) ? '[development] ' : f.informational && f.file === data.entryFile ? '[manual] ' : f.informational ? '[stock only] ' : '') + f.code + ' ' + f.file + ':' + f.line + ' ' + (f.subject ?? '')),
    '## Code registrations', ...code.providers.map(p => '- ' + p.kind + ' ' + p.file + ' → ' + p.target + (p.manual ? ' (manual)' : '')),
    '## Image settings', ...imageSettings.map(item => '- ' + item.file + ' ' + item.name),
    '## Proposed files', ...operations.map(o => '- ' + o.group + ' ' + o.action + ' ' + o.file),
    '## Contributions', ...contributions.map(c => '- ' + c.id + ' ' + c.file + ':' + c.line + ' ' + c.subject + ' ' + c.action + ' ' + (c.registration ?? '')),
    '## Configuration registrations', ...configRegistrations.map(r =>
      '- ' + r.action + ' ' + r.registry + ' ' + r.id + ' → ' + r.target + ' from ' + r.files.join(', ')),
    '## Registered forms', ...registrations.map(r => '- ' + r.id + ' ' + r.dependencies.join(', ') + ' ' + r.steps.join(', ')),
    '## Unresolved form registrations', ...unresolvedRegistrations.map(r => '- ' + r.id + ' ' + r.steps.join(', ')),
    '## Pending field mappings', ...fields.map(f => '- ' + f.form + ' ' + (f.path ?? 'unknown') + ' ' + f.shape),
    'Edit decisions.json and rerun migrate-hook plan with the same arguments. Then run redbox-dev-tools migrate-hook apply --plan ' + JSON.stringify(path.join(out, 'plan.json')), ''].join('\n');
  const guide = ['# Review decisions', 'Copy the contribution id and evidence from plan.json. Choose one action.',
    'Use map with a core key, select with a competing source path, manual with an existing target path, or exclude with a reason.',
    'Inherited forms and the starter draft are retained by default. To drop an unused form, copy its retention id and evidence from plan.json and set choice.action to drop-form with a reason.',
    'FORM_DROP_REVIEW keeps the form registered. Resolve pending production lookups before requesting removal.',
    'For CODE_PORT_REQUIRED, create a reviewed default export under src/ports/, re-plan and use the new contribution id and evidence with a manual choice. See the README for supported exports.',
    'For RXJS_PROMISE_REVIEW, review firstValueFrom versus lastValueFrom. For WATERLINE_REVIEW, port query completion and mutation results explicitly.',
    'Other mapping, collision and exclusion decisions require a reviewed static replacement.',
    'Optional upgrade requires fingerprint, contexts with from/to [type, step, form] and consumers with before/after SHA-256. See the migration guide.',
    'For changed fields, add a top-level records array. Copy evidence from the shape report and choose action move, validate or manual.',
    'Only proven scalar moves and validation of narrowed fields run offline. Manual work remains blocked.',
    'Decisions cannot waive verification. Recheck stale evidence before resubmitting.',
    'For field rules use overrides/<formId>.json in the migrate-form-config format.',
    'EDIT_ACCESS blocks publication. For a reviewed edit-only field, use a version 1 override with editOnly containing its /fields/N path.',
    'EDITED_OUTPUT means the generated hash or mode changed. Preserve your changes and compare a freshly generated sibling.',
    'UNSUPPORTED_ENTRY requires a static snapshot. Never run an unknown entry point to produce a plan.',
    'FORM_SUBSTITUTION_REVIEW requires manual presentation migration in H4. Check links, display conditions, redirects and custom roles using actual client form controls. See the hook migration guide in the dev-tools README.',
    'For FORM_TARGET_UNKNOWN, manually port affected forms and check field order and role access for each step.',
    'For MISSING_V4_STOCK_BASE, supply the matching --v4-base definition or review a complete manual replacement. Replacing fields retains other form properties.',
    'For MISSING_V4_ARRAY_BASE, supply the matching --v4-base array or review a complete manual replacement. Index merges retain omitted options and later entries.',
    'For MISSING_V4_DEPENDENCY, supply a matching --v4-base or identify a complete manual replacement.',
    'For OVERRIDE_FLIPPED, review the deployment override and select the intended value in the manual target.',
    'For BOOTSTRAP_SEED_COLLISION, review a replacement JSON file at the reported bootstrap path. A config override cannot replace a seeded definition.',
    'For STRICT_EMAIL_REVIEW, use display roots and expose only required paths through emailnotification.settings.',
    'For I18N_ALLOWED_CLASSES_REVIEW, review HTML classes against i18n.editor.allowedClasses.',
    'For BRANDING_THEME_REVIEW, isolate editable hex colours in assets/styles/_variables.scss and port other rules to plain CSS.',
    'For BRANDING_NAVIGATION_REVIEW, move menu and home overrides to brandingConfigurationDefaults.',
    'For EJS_OVERRIDE_REVIEW, compare both core layouts, CSP nonces, language, theme and preview CSS, index.bundle.js and system messages.',
    'For APPCONFIG_REVIEW, configure each brand privately. Check pdfgen.token before retiring token patches.',
    'For REPORT_BOOTSTRAP_REVIEW, migrate the report as a JSON definition under bootstrap-data/reports.',
    'For MISSING_TRIGGER, port the service method and verify its exported registration before saving records.',
    'For MODIFIED_STARTER, compare the destination with the scaffold and retain customer changes.',
    'Example decision with a manual target', json({ id: contributions[0].id, evidence: contributions[0].evidence,
      choice: { action: 'manual', target: 'src/index.ts' } }),
    'Available config keys', registry.join(', '), ''].join('\n');
  // Registry proposals retain snapshot diagnostics. Apply and cutover need
  // attribution after all decision and dependency severity adjustments.
  const contributionFindings = new Map(contributions.map(c => [c.id, findings.filter(affects.get(c.id)!)]));
  return { plan, contributionFindings, defaults, presentation, codeSources: code.sources, markdown, imageEnv, deploymentFiles, dockerStarter: scaffold.get('Dockerfile')!.toString(), hookConfig: data.config, production: data.production, bootstrapSeeds, touchedArrays, baseSolr, baseJobs, baseRules, ineffectiveDirectives, effective, owned, choices: parsed.data.decisions, reports: { 'live-inventory.js': inventoryScript(), 'plan.json': json(plan), 'plan.md': markdown,
    'decisions.schema.json': json(z.toJSONSchema(schema)), 'decisions.md': guide, ...(!exists ? { 'decisions.json': json(empty) } : {}) } };
}
