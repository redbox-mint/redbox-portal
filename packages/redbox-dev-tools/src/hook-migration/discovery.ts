import { LegacyFormGraph } from '@researchdatabox/redbox-core/dist/visitor/migration-contracts';
import { legacyPaths } from './legacy-fields';
import { stockLabel } from './seed-inventory';
import { serviceProvider } from './service-names';
import { credentialComment, credentialSink, publicMethods } from './port-checks';
import { exportScopes } from './export-scopes';
import { resolveLocal } from './local-module';
import { checkArrayEntries } from './array-entries';
import { resolveTypeaheadSourceType, legacyLookupId } from '@researchdatabox/redbox-core/dist/visitor/legacy-lookup';
import * as ts from 'typescript';
import { toPath } from 'lodash';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ConfigPath, configPaths, configReaders, destructuredLeaves, writesOf } from './writes';
import { literalText, memberPath, resolveLiteral } from './bindings';
import { checkRegistryReferences, fieldLinks } from './references';
import { isBuiltin } from 'node:module';
import { Input, hash, readJson } from './files';
import { inspect, labels, formGraph, ModuleInfo } from './scanner';
import { Config, Value, credentialUrl, credentialPath, providerCredential, urlLiteral, dictionary, literals, mergeV4, object, visitValues } from './static-config';
import { findForbiddenHookDeps } from '../hook-dependencies';
import { isExactVersion } from '../templates/hook-archetype';

export interface Finding { informational?: boolean; file: string; code: string; line: number; subject?: string; scope?: string[] }
export type Report = (file: string, code: string, line?: number, subject?: string, scope?: string[]) => void;
export interface Contribution {
  file: string;
  line: number;
  endLine: number;
  group: string;
  subject: string;
  target?: string;
  registration?: string;
  paths?: string[][];
  replacedPaths?: string[][];
  dependencies: string[];
}

const coreRoot = path.dirname(require.resolve('@researchdatabox/redbox-core'));
export const registryVersion: string = readJson(path.join(coreRoot, '../package.json')).version;
export function registryKeys() {
  // Read the installed CLI's Config export without bootstrapping the core runtime.
  const source = fs.readFileSync(path.join(coreRoot, 'config/index.js'), 'utf8');
  const ast = ts.createSourceFile('config.js', source, ts.ScriptTarget.Latest, true);
  for (const stmt of ast.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) continue;
    const { left, right } = stmt.expression;
    if (left.getText() === 'exports.Config' && ts.isObjectLiteralExpression(right)) {
      return right.properties.map(p => p.name!.getText().replace(/^['"]|['"]$/g, ''));
    }
  }
  throw Error('Cannot identify installed core Config keys');
}

const inDirectory = (file: string, dir: string) => file.startsWith(dir + '/');

function groupFor(file: string, directories: string[]) {
  if (directories.some(dir => inDirectory(file, dir))) return file.startsWith('form-config/') ? 'forms' : 'config';
  if (/^(?:readme|licen[sc]e|changelog|changes|notice|authors|contributing|code_of_conduct|security)(?:[-_][\w-]+)?(?:\.(?:md|markdown|txt|rst|adoc))?$/i.test(file)) return 'repository';
  if (/^\.(?:gitignore|gitattributes|npmignore|editorconfig|dockerignore|prettierignore|eslintignore)$/.test(file)) return 'repository';
  if (/^(test|tests|support)\//.test(file)) return 'development';
  if (/classification|question-tree/i.test(file)) return 'classification';
  if (/form-config\//.test(file)) return 'forms';
  if (/^config\//.test(file)) return 'config';
  if (/^(assets|views|locales|language-defaults|bootstrap-data)\//.test(file)) return file.split('/')[0];
  if (/^(api|typescript)\/|^index\./.test(file)) return 'code';
  if (/package.*json$|Dockerfile|compose|^\./.test(file)) return 'packaging';
  return 'unclassified';
}

// Registry paths in v4. The v5 target differs for named queries and reports.
// BrandingService reads persisted BrandingConfig rows, not config.branding.
export const keyedRegistries = [
  'recordtype', 'workflow', 'dashboardtype', 'dashboardview', 'workspacetype',
  'adminDashboard', 'brandingConfigurationDefaults.dashboardTableConfig.recordTypes',
  'brandingConfigurationDefaults.dashboardTableConfig.views',
  'action', 'namedQuery', 'reports', 'jsonld.contexts', 'vocab.nonAnds',
  'vocab.queries', 'vocab.external', 'vocab.services',
] as const;
type Registry = typeof keyedRegistries[number];
export const registryRoots = new Set(keyedRegistries.map(name => name.split('.')[0]));

// A workflow, record type or form is registered by ID. Other configuration
// can share an output module as long as its written paths do not overlap.
function exportPaths(key: string, value: Value) {
  if (object(value) && (key === 'forms' || keyedRegistries.some(name => name === key))) {
    return Object.keys(value).filter(id => !id.startsWith('_')).map(id => key === 'forms' ? ['form', 'forms', id] : [key, id]);
  }
  const nested = keyedRegistries.filter(name => name.startsWith(key + '.')).map(name => name.split('.').slice(1));
  if (key === 'form') nested.push(['forms']);
  const paths: string[][] = [];
  visitValues(value, (parts, child) => {
    const registry = nested.find(prefix => parts.length > prefix.length && prefix.every((part, i) => parts[i] === part));
    if (registry) {
      if (parts.length === registry.length + 1) paths.push([key, ...parts]);
    } else if (!object(child) && !parts.some(part => /^\d+$/.test(part))) {
      if (!parts.some(p => p.startsWith('_'))) paths.push([key, ...parts]);
    }
  });
  return paths;
}

// v4.6.1 service signatures. WorkflowStepsService normally receives a
// record model, so a nonliteral owner must stay unresolved.
type ServiceLookup = { kind: 'form' | Registry | 'starting' | 'stage' | 'branding'; index: number; stage?: number };
const serviceLookups = new Map<string, ServiceLookup>([
  ['formsservice.getFormByName', { kind: 'form', index: 0 }],
  ['formsservice.getForm', { kind: 'form', index: 1 }],
  ['formsservice.getFormByStartingWorkflowStep', { kind: 'starting', index: 1 }],
  ['dashboardtypesservice.get', { kind: 'dashboardtype', index: 1 }],
  ['workspacetypesservice.getOne', { kind: 'workspacetype', index: 1 }],
  ['namedqueryservice.getNamedQueryConfig', { kind: 'namedQuery', index: 1 }],
  ['reportsservice.get', { kind: 'reports', index: 1 }],
  ['reportsservice.getResults', { kind: 'reports', index: 1 }],
  ['reportsservice.getCSVResult', { kind: 'reports', index: 1 }],
  ['vocabservice.findRecords', { kind: 'vocab.queries', index: 0 }],
  ['vocabservice.findInExternalService', { kind: 'vocab.external', index: 0 }],
  ['vocabservice.getVocab', { kind: 'vocab.nonAnds', index: 0 }],
  ['brandingservice.getBrand', { kind: 'branding', index: 0 }],
  ['recordtypesservice.get', { kind: 'recordtype', index: 1 }],
  ['workflowstepsservice.get', { kind: 'stage', index: 0, stage: 1 }],
  ['workflowstepsservice.getFirst', { kind: 'starting', index: 0 }],
  ['workflowstepsservice.getAllForRecordType', { kind: 'workflow', index: 0 }],
]);

// Consume only calls identified by the same traversal that determines merge
// order. Comments are trivia and only leading string statements are directives.
function staticEntryPoint(ast: ts.SourceFile, merges: Set<ts.CallExpression>) {
  if ((ast as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length) return false;
  let prologue = true, exported = false, merged = false;
  for (const statement of ast.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (!ts.isExpressionStatement(statement)) return false;
    const expression = statement.expression;
    if (prologue && ts.isStringLiteral(expression)) continue;
    prologue = false;
    if (!exported && ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(expression.left) && !expression.left.questionDotToken &&
        ts.isIdentifier(expression.left.expression) && expression.left.expression.text === 'module' &&
        expression.left.name.text === 'exports' && ts.isObjectLiteralExpression(expression.right) &&
        !expression.right.properties.length) {
      exported = true;
    } else if (!merged && ts.isCallExpression(expression) && merges.has(expression)) {
      merged = true;
    } else return false;
  }
  return true;
}

const satisfies: (version: string, range: string) => boolean = require('semver/functions/satisfies');
export function supportsNode(range: unknown, versions: string[]) {
  return typeof range === 'string' && !!range.trim() && versions.length > 0 &&
    versions.every(version => satisfies(version, range));
}

export function discover(root: string, inputs: Input[], report: Report, base = false, nodeVersions: string[] = [], deploymentFiles = new Set<string>()) {
  const files = new Set(inputs.filter(i => i.hash).map(i => i.file));
  const emptyHash = hash('');
  const placeholders = new Set(inputs.filter(input => input.hash === emptyHash).map(input => input.file));
  const modules = new Map<string, ModuleInfo>();
  const contributions: Contribution[] = [];
  const label = labels(false);
  const packages = new Set<string>();
  const dependencies: { file: string; section: string; name: string; version?: string }[] = [];
  if (base && files.has('package.json')) {
    const pkg = readJson(path.join(root, 'package.json'));
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(pkg[section] ?? {})) packages.add(name);
    }
  }
  for (const file of files) {
    if (base && !/^(config|form-config)\//.test(file)) continue;
    // Keep fingerprints and import resolution, but an empty marker contributes
    // nothing regardless of which hook directory contains it.
    if (path.basename(file).startsWith('.') && !fs.readFileSync(path.join(root, file), 'utf8').trim())
      placeholders.add(file);
    if (placeholders.has(file) && file.endsWith('.json') && !file.endsWith('package.json')) continue;
    if (/(^|\/)package.json$/.test(file)) {
      const pkg = readJson(path.join(root, file));
      for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
          if (file === 'package.json') packages.add(name);
          const version = typeof spec === 'string' && isExactVersion(spec) ? spec : undefined;
          dependencies.push({ file, section, name, version });
          if (!version) report(file, 'VERSION_REQUIRED', 1, name);
          if (/^(?:request|node-sass|gulp|grunt)$/.test(name)) report(file, 'OBSOLETE_DEPENDENCY', 1, name);
          if (/(redbox|sails)-hook-/.test(name)) report(file, 'COMPANION_REVIEW', 1, name);
        }
      }
      for (const dep of findForbiddenHookDeps(pkg)) report(file, 'SHARED_DEPENDENCY', 1, dep);
      if (pkg.engines?.node !== undefined && !supportsNode(pkg.engines.node, nodeVersions)) report(file, 'NODE_VERSION_REVIEW');
      for (const name of Object.keys(pkg.scripts ?? {})) report(file, 'SCRIPT_REVIEW', 1, name);
    }
    if (/\.[cm]?[jt]s$/.test(file)) {
      modules.set(file, inspect(ts, file, fs.readFileSync(path.join(root, file)), label, code => report(file, code)));
    } else if (/\.ya?ml$/i.test(file)) {
      const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (credentialUrl(line)) report(file, 'SECRET_REVIEW', index + 1);
        // Compose accepts both KEY: value mappings and quoted or bare - KEY=value lists.
        const assignment = /^\s*(?:-\s*)?["']?([\w.-]+)["']?\s*[:=]\s*(.*)$/.exec(line);
        if (!assignment) return;
        const value = assignment[2].replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim();
        if (credentialPath(assignment[1].split('__'), value) && !/^\$(?:[\w]+|\{[\w]+\})$/.test(value)) report(file, 'SECRET_REVIEW', index + 1);
      });
    } else if (/\.sh$|Dockerfile|\.json$/.test(file)) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      if (!file.endsWith('.json') && credentialUrl(source)) report(file, 'SECRET_REVIEW');
      for (const match of source.matchAll(/(?:^|\s)((?:@[\w.-]+\/)?(?:redbox|sails)-hook-[\w.-]+)/gm)) {
        report(file, 'COMPANION_REVIEW', 1, match[1]);
      }
      if (file.endsWith('.json')) {
        try {
          visitValues(JSON.parse(source), (keys, value) => {
            if (!stockLabel(file, keys, value) && (credentialPath(keys, value) || credentialUrl(value))) report(file, 'SECRET_REVIEW');
          });
        } catch { report(file, 'parse'); }
      } else for (const match of source.matchAll(/([\w.-]+)["']?\s*[:=]\s*["']?([^\s"']+)/g)) {
        if (credentialPath([match[1]], match[2])) { report(file, 'SECRET_REVIEW'); break; }
      }
    }
  }
  // Exact extensionless CommonJS files also need the normal AST checks.
  for (const [file, info] of modules) for (const ref of info.imports) {
    const child = resolveLocal(files, file, ref, root);
    if (child && !path.extname(child) && !modules.has(child))
      modules.set(child, inspect(ts, child, fs.readFileSync(path.join(root, child)), label, code => report(child, code)));
  }
  // An ordinary call on a provider is not a write through its import binding.
  // Check only the receiver's own import; arguments can still carry config.
  const surfaces = new Map<string, string[]>();
  function providerCall(node: ts.Node, ref: string, child: string) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) ||
        !/^(?:typescript\/)?api\/(?:services|controllers(?:\/webservice)?)\/\w+\.(?:js|ts)$/.test(child)) return false;
    const receiver = resolveLiteral(node.expression.expression);
    const required = ts.isCallExpression(receiver) && receiver.expression.getText() === 'require' &&
      receiver.arguments.length === 1 && literalText(receiver.arguments[0]) === ref;
    const imported = ts.isIdentifier(receiver) && node.getSourceFile().statements.some(statement => {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
          statement.moduleSpecifier.text !== ref || !statement.importClause || statement.importClause.isTypeOnly) return false;
      const { name, namedBindings } = statement.importClause;
      return name?.text === receiver.text || (!!namedBindings && ts.isNamespaceImport(namedBindings) &&
        namedBindings.name.text === receiver.text);
    });
    if (!required && !imported) return false;
    const ast = modules.get(child)?.ast;
    if (!ast) return false;
    if (!surfaces.has(child)) surfaces.set(child, publicMethods(ast) ?? []);
    return surfaces.get(child)!.includes(node.expression.name.text);
  }
  const resolved = new Map<string, Set<string>>();
  const consumers = new Map<ts.SourceFile, ReturnType<typeof exportScopes>>();
  function scopes(node: ts.Node) {
    if (!base) return undefined;
    const ast = node.getSourceFile();
    if (!consumers.has(ast)) consumers.set(ast, exportScopes(ast));
    return consumers.get(ast)!(node);
  }
  const load = literals(root, files, modules, report, resolved, scopes);
  const entryFile = base ? undefined : (readJson(path.join(root, 'package.json')).main ?? 'index.js').replace(/^\.\//, '');
  const lookups: { file: string; line: number; kind: ServiceLookup['kind']; id?: string; stage?: string }[] = [];
  const accesses: { file: string; line: number; path: ConfigPath; write?: boolean; scope?: string[] }[] = [];
  const imports = new Map<string, Set<string>>();
  const importScopes = new Map<string, (string[] | undefined)[]>();
  const defaults = base ? ['config'] : ['form-config', 'config'];
  const directories: string[] = [];
  let explicitMerge = false;
  const staticMerges = new Set<ts.CallExpression>();
  const config = dictionary();
  const keys = new Set(registryKeys());
  const order: string[] = [];
  const layers: Config[] = [];
  const environment = new Map<string, Config>();

  // Resolve the entry's merge directories before classifying any file,
  // including directories that sort before the entry.
  const unclassified = new Set<string>();
  const ordered = entryFile ? [entryFile, ...[...files].filter(file => file !== entryFile)] : files;
  for (const file of ordered) {
    if (base && !/^(config|form-config)\//.test(file)) continue;
    if (placeholders.has(file) && file !== entryFile) continue;
    const group = file === entryFile ? 'code' : deploymentFiles.has(file) ? 'packaging' : groupFor(file, explicitMerge ? directories : defaults);
    if (group === 'unclassified') unclassified.add(file);
    const info = modules.get(file);
    const refs = new Set<string>();
    const uses = new Map<string, (string[] | undefined)[]>();
    const portalMerges = new Set<string>();
    const before = contributions.length;
    function add(subject: string, line = 1, endLine = line, target?: string, registration?: string) {
      contributions.push({ file, group, subject, line, endLine, target, registration, dependencies: [] });
    }
    if (file.startsWith('views/emailTemplates/')) add('email template');
    if (/^(?:assets\/)?locales\//.test(file)) add('legacy translation');
    if (/^(branded-config|api\/responses)\/|\.component\.ts$/.test(file)) report(file, 'UNSUPPORTED_INPUT');
    if (info) {
      const { ast } = info;
      const lineAt = (pos: number) => ast.getLineAndCharacterOfPosition(pos).line + 1;
      // The read-only v4 base contributes effective settings only. Its comments never ship.
      const comment = base ? undefined : credentialComment(ast);
      if (comment !== undefined) report(file, 'SECRET_REVIEW', lineAt(comment));
      const entry = file === entryFile;
      for (const write of writesOf(ast)) {
        const line = lineAt(write.node.getStart());
        for (const ref of write.imports) {
          const child = ref.startsWith('.') && resolveLocal(files, file, ref, root);
          if (child && !write.argumentImports?.has(ref) && providerCall(write.node, ref, child)) continue;
          if (child) for (const scope of scopes(write.node) ?? [undefined]) report(file, 'DYNAMIC_WRITE', line, child, scope);
        }
        for (const path of write.config) for (const scope of scopes(write.node) ?? [undefined])
          accesses.push({ file, line, path, write: true, scope });
      }
      function dependency(root: ts.Expression, line: number) {
        for (const path of configPaths(root)) if (path.length) for (const scope of scopes(root) ?? [undefined])
          accesses.push({ file, line, path, scope });
      }
      function visit(node: ts.Node) {
        const line = lineAt(node.getStart());
        const end = lineAt(node.end);
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) refs.add(node.moduleSpecifier.text);
        }
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText();
          const first = node.arguments[0];
          if (configReaders.has(callee) && first && node.arguments[1]) dependency(node, line);
          if ((callee === 'require' || callee === 'import') && first) {
            const ref = literalText(first);
            if (ref) {
              refs.add(ref);
              if (base) uses.set(ref, [...(uses.get(ref) ?? []), ...(scopes(node) ?? [undefined])]);
            }
          }
          const parts = memberPath(node.expression);
          const method = parts.at(-1);
          const service = parts.at(-2)?.toLowerCase();
          const rule = serviceLookups.get(service + '.' + method);
          if (rule) {
            const arg = node.arguments[rule.index];
            const step = rule.stage === undefined ? undefined : node.arguments[rule.stage];
            lookups.push({ file, line, kind: rule.kind, id: arg && literalText(arg), stage: step && literalText(step) });
          } else if (service === 'formsservice' || service === 'workflowstepsservice' ||
              ['getFormByName', 'getFormByStartingWorkflowStep'].includes(method ?? '') ||
              (parts[0] === 'sails' && parts[1] === 'services' && parts.includes(undefined)) ||
              node.arguments.some(arg => {
                const path = memberPath(arg).join('.').toLowerCase();
                return /^(?:sails|sails\.services|(?:sails\.services\.)?(?:formsservice|workflowstepsservice))$/.test(path);
              })) {
            lookups.push({ file, line, kind: 'form' });
          }
          if (entry) {
            const action = method && /^[a-zA-Z0-9_]+$/.test(method) ? method : 'dynamic';
            add('call.' + action, line, end);
            if (action === 'mergeHookConfig') {
              // mergeHookConfig(hookName, configMap, config_dirs, branded_dirs, dontMergeFields)
              const call = node.expression;
              if (ts.isPropertyAccessExpression(call) || ts.isElementAccessExpression(call)) {
                const receiver = resolveLiteral(call.expression);
                if (ts.isCallExpression(receiver) && receiver.expression.getText() === 'require' && receiver.arguments[0]) {
                  const ref = literalText(receiver.arguments[0]);
                  if (ref && /^(?:\.\.\/)+api\/services\/ConfigService(?:\.js)?$/.test(ref) &&
                      path.posix.join(path.posix.dirname(file), ref).startsWith('../')) portalMerges.add(ref);
                }
              }
              explicitMerge = true;
              const arg = node.arguments[2] && resolveLiteral(node.arguments[2]);
              if (!arg || arg.getText() === 'undefined') directories.push(...defaults);
              else {
                const dirs = ts.isArrayLiteralExpression(arg) && !writesOf(ast).some(write => write.arrays.has(arg))
                  ? arg.elements.map(e => literalText(e)?.replace(/^\.\//, '').replace(/\/$/, '')) : undefined;
                if (dirs && dirs.every((d): d is string => !!d && /^[\w-]+(?:\/[\w-]+)*$/.test(d))) directories.push(...dirs);
                else report(file, 'MERGE_ORDER_UNKNOWN', line);
              }
              // v4.6.1 defaults the map to sails.config. Custom branding and
              // merge policies, aliases and executable arguments need review.
              const map = node.arguments[1];
              const staticMap = !map || (ts.isIdentifier(map) && map.text === 'undefined') ||
                (ts.isPropertyAccessExpression(map) && !map.questionDotToken && ts.isIdentifier(map.expression) &&
                 map.expression.text === 'sails' && map.name.text === 'config');
              if (ts.isPropertyAccessExpression(call) && !call.questionDotToken && !node.questionDotToken &&
                  ts.isIdentifier(call.expression) && call.expression.text === 'ConfigService' &&
                  first && ts.isStringLiteralLike(first) && /^[\w@./-]+$/.test(first.text) && staticMap &&
                  node.arguments.length <= 3 && (!arg || (ts.isIdentifier(arg) && arg.text === 'undefined') ||
                    (ts.isArrayLiteralExpression(arg) && arg.elements.every(ts.isStringLiteralLike)))) staticMerges.add(node);
              if (node.arguments[4]) report(file, 'CUSTOM_MERGE_REVIEW', line);
            }
            if (action === 'after') {
              const event = first && resolveLiteral(first);
              const events = event && ts.isArrayLiteralExpression(event) ? [...event.elements] : event ? [event] : [];
              const names = events.map(literalText).filter(e => e && /^[\w:.-]+$/.test(e));
              report(file, 'RUNTIME_DEPENDENCY', line, names.join(', ') || undefined);
            }
          }
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
          if (entry) add('assignment', line, end);
        }
        if (credentialSink(node) || credentialUrl(urlLiteral(node))) report(file, 'SECRET_REVIEW', line);
        if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isMethodDeclaration(node)) {
          const name = ts.isComputedPropertyName(node.name) ? literalText(node.name.expression) : node.name.getText().replace(/^['"]|['"]$/g, '');
          if (entry && name === 'localFormName') {
            const value = ts.isPropertyAssignment(node) ? node.initializer : ts.isShorthandPropertyAssignment(node) ? node.name : undefined;
            lookups.push({ file, line, kind: 'form', id: value && literalText(value) });
          }
          if (entry && name && ['configure', 'initialize', 'defaults', 'routes'].includes(name)) add(name, line, end);
        }
        if (ts.isIdentifier(node) && destructuredLeaves(ast).has(node)) dependency(node, line);
        if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
            !((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node)) {
          const parent = node.parent;
          if (!(ts.isCallExpression(parent) && parent.arguments[0] === node && parent.arguments[1] &&
              configReaders.has(parent.expression.getText()))) dependency(node, line);
        }
        if (entry && ts.isStatement(node) && !ts.isBlock(node) && !ts.isExpressionStatement(node)) {
          add(ts.SyntaxKind[node.kind], line, end);
          report(file, 'ENTRY_REVIEW', line);
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
      for (const ref of refs) {
        if (ref.startsWith('.')) {
          const child = resolveLocal(files, file, ref, root);
          if (child) {
            if (base) {
              const edge = JSON.stringify([file, child]);
              importScopes.set(edge, [...(importScopes.get(edge) ?? []), ...(uses.get(ref) ?? [undefined])]);
            }
            info.imports.add(ref);
            const children = imports.get(file) ?? new Set<string>();
            children.add(child);
            imports.set(file, children);
          } else if (!portalMerges.has(ref)) for (const scope of uses.get(ref) ?? [undefined])
            report(file, 'UNRESOLVED_IMPORT', 1, /^[\w./-]+$/.test(ref) ? ref : undefined, scope);
        } else if (!isBuiltin(ref) && !packages.has(ref.split('/').slice(0, ref.startsWith('@') ? 2 : 1).join('/'))) {
          for (const scope of uses.get(ref) ?? [undefined])
            report(file, 'UNDECLARED_IMPORT', 1, /^[\w@./-]+$/.test(ref) ? ref : undefined, scope);
        }
      }
    }
    if (before === contributions.length) add(group);
    for (const item of contributions.slice(before)) item.dependencies = [...refs].filter(r => /^[\w@./-]+$/.test(r));
  }
  if (!explicitMerge) directories.push(...defaults);
  for (const file of files) {
    if (!/^config\/(local|env\/.+)\.(?:[cm]?js|json)$/.test(file)) continue;
    if (placeholders.has(file)) continue;
    const value = load(file);
    if (object(value)) environment.set(file, value);
  }
  for (const dir of directories) {
    // inventory() already visits sorted directory entries depth first, as walkDirSync did in v4.
    for (const file of files) {
      if (!inDirectory(file, dir)) continue;
      if (base && (/^config\/(?:env|locales)\//.test(file) || environment.has(file) ||
          !/\.(?:js|json)$/.test(file) || file.split('/').some(part => part.startsWith('.')))) continue;
      if (placeholders.has(file)) continue;
      order.push(file);
      const info = modules.get(file);
      if (!info && !file.endsWith('.json')) { report(file, 'UNSUPPORTED_CONFIG'); continue; }
      const exported = load(file);
      if (!object(exported) || (!Object.keys(exported).length && !load.complete.has(file))) {
        report(file, 'DYNAMIC_EXPORT');
        continue;
      }
      if (!Object.keys(exported).length) continue;
      const replacements = new Map<string, string[][]>();
      const consumed = mergeV4(config, exported, parts => {
        const paths = replacements.get(parts[0]) ?? [];
        paths.push(parts);
        replacements.set(parts[0], paths);
      }, { partial: !base });
      for (const key of Object.keys(exported)) {
        const valid = keys.has(key) && !['form', 'datastores', 'bootstrap'].includes(key);
        const forms = key === 'form' || key === 'forms';
        if (!valid && !forms && !base && key !== 'reports') report(file, 'NON_CORE_KEY', 1, key);
        if (key === 'form' && object(exported.form)) {
          const form = exported.form;
          for (const name of Object.keys(form)) {
            if (name === 'forms') continue;
            const entries = form[name];
            const validKey = (value: Value) => typeof value === 'string' && !!value &&
              !['__proto__', 'prototype', 'constructor'].includes(value);
            if (name === '_dontMerge' && form === consumed.custom &&
                (Array.isArray(entries) ? entries : [entries]).every(value => validKey(value) &&
                  replacements.get(key)?.some(path => path.at(-1) === value))) continue;
            if (name === '_delete' && form === consumed.deletion && Array.isArray(entries) &&
                entries.every(value => {
                  const parts = typeof value === 'string' ? toPath(value) : Array.isArray(value) ? value : [];
                  return parts[0] === 'forms' && parts.every(part => validKey(part) || (typeof part === 'number' && Number.isSafeInteger(part)));
                })) continue;
            report(file, 'FORM_DEFAULTS_REVIEW');
          }
        }
        const target = forms ? 'src/form-config/index.ts' : valid ? 'src/config/' + key + '.ts' : undefined;
        const paths = exportPaths(key, exported[key]);
        if (registryRoots.has(key)) for (const replaced of replacements.get(key) ?? []) {
          const registry = keyedRegistries.find(name => name.split('.').every((part, i) => replaced[i] === part));
          if (!registry) continue;
          const scope = replaced.slice(0, registry.split('.').length + 1);
          if (!paths.some(parts => scope.every((part, i) => parts[i] === part))) paths.push(scope);
        }
        const entry = contributions.find(c => c.file === file)!;
        contributions.push({ ...entry, group: 'config', subject: key, endLine: info ? info.ast.getLineAndCharacterOfPosition(info.ast.end).line + 1 : 1,
          paths, replacedPaths: replacements.get(key), target, registration: forms ? 'FormConfigExports' : valid ? 'registerRedboxConfig' : undefined });
      }
      visitValues(exported, (parts, value) => {
        if (credentialPath(parts, value) || credentialUrl(value) ||
            (parts[0] === 'vocab' && parts[1] === 'external' && parts.length === 3 && providerCredential(value))) report(file, 'SECRET_REVIEW');
        if (['recordValidation.mode', 'enforceFormWritePolicy', 'appmode.refreshConfiguredDefinitions'].some(key => parts.join('.').endsWith(key))) {
          report(file, 'POLICY_CHOICE', 1, parts.join('.'), base ? parts : undefined);
        }
        if (value === undefined) report(file, 'DYNAMIC_VALUE', 1, parts.join('.'), parts);
        if (['_delete', '_dontMerge'].includes(parts.at(-1)!)) report(file, 'MERGE_DIRECTIVE', 1, parts.join('.'), base ? parts : undefined);
      });
      layers.push(exported);
    }
  }
  const roots = new Set<string>(order);
  if (entryFile) roots.add(entryFile);
  const graph = formGraph(modules, () => {}, roots, (file, ref) => resolveLocal(files, file, ref, root));
  const production = new Set<string>();
  // Sails loads API modules independently of the hook's main entry.
  const pending = [...roots, ...[...modules.keys()].filter(file => /^(?:typescript\/)?api\//.test(file))];
  while (pending.length) {
    const file = pending.pop()!;
    if (production.has(file)) continue;
    production.add(file);
    const ast = modules.get(file)?.ast;
    if (ast) for (const write of writesOf(ast)) {
      if (write.fields && !load.localAssignments.has(write.node))
        for (const scope of scopes(write.node) ?? [undefined])
          report(file, 'FORM_TARGET_UNKNOWN', ast.getLineAndCharacterOfPosition(write.node.getStart()).line + 1, undefined, scope);
    }
    pending.push(...(imports.get(file) ?? []));
  }
  // JSON and forwarded exports may have no registration syntax in this module.
  for (const file of order) {
    const exported = load(file);
    if (!object(exported)) continue;
    const forms = object(exported.form) ? exported.form.forms : exported.forms;
    if (object(forms)) for (const id of Object.keys(forms)) {
      if (!id.startsWith('_') && !graph.targets.has(id)) graph.targets.set(id, new Set([file]));
    }
  }
  // Only literal dependencies reached from a merge root are covered.
  // Scanned imports also include dead branches and unrelated code.
  const loaded = new Set(order);
  for (const file of loaded) for (const child of resolved.get(file) ?? []) loaded.add(child);
  const configDependencies = [...loaded].filter(file => !order.includes(file));
  for (const file of unclassified) if (!loaded.has(file)) report(file, 'UNCLASSIFIED_FILE');
  // Inspect the entire decoded export, including fields the importer never reads.
  // JSON is already checked in the literal loader.
  for (const file of configDependencies) {
    if (file.endsWith('.json')) continue;
    visitValues(load(file), (keys, value) => {
      if (credentialPath(keys, value) || credentialUrl(value)) report(file, 'SECRET_REVIEW');
    });
  }
  const entryAst = entryFile && modules.get(entryFile)?.ast;
  const staticEntry = !!entryAst && staticEntryPoint(entryAst, staticMerges);
  return { staticEntry, placeholders, configDependencies, accesses, lookups, contributions, dependencies, config, order, graph, layers, environment, imports, importScopes, entryFile, production };
}

export function fieldsOf(config: Config) {
  const fields: { form: string; pointer?: string; path?: string; component?: string; shape: string; validators: string[];
    lookup?: { source: string; id?: string; labelField?: string; valueField?: string };
    recordType?: string; references?: ReturnType<typeof fieldLinks>;
    activeValidators?: Record<string, string[]>; requiredIfHasValue?: string[]; targetStep?: string;
    options?: string; mapping: string }[] = [];
  const forms = object(config.form) ? config.form.forms : config.forms;
  function walk(form: string, controls: Value, graph: LegacyFormGraph, paths: ReturnType<typeof legacyPaths>, parent = '') {
    if (!Array.isArray(controls)) return;
    for (const [index, field] of controls.entries()) {
      const pointer = parent + '/fields/' + index;
      const legacy = graph.fields.get(pointer);
      const entry = paths.get(pointer);
      if (!object(field)) {
        fields.push({ form, shape: 'unknown', validators: [], mapping: 'pending' });
        continue;
      }
      const definition = object(field.definition) ? field.definition : field;
      const name = definition.name ?? definition.path ?? definition.fieldName;
      const component = typeof field.class === 'string' ? field.class : undefined;
      const validators = definition.validators ?? definition.validation ?? field.validators;
      const rules = Array.isArray(validators) ? validators.map(v => typeof v === 'string' ? v : object(v) && typeof v.name === 'string' ? v.name : 'pending')
        : object(validators) ? Object.keys(validators) : [];
      if (definition.required === true && !rules.includes('required')) rules.push('required');
      const references = fieldLinks(definition);
      const tree = ['ANDSVocab', 'TreeSelector'].includes(component ?? '') ||
        ['ANDSVocabComponent', 'TreeSelectorComponent'].includes(String(field.compClass ?? ''));
      const typeahead = component === 'VocabField' || field.compClass === 'VocabFieldComponent' ||
        ['sourceType', 'vocabQueryId', 'queryId', 'vocabRef', 'vocabId', 'provider', 'serviceId'].some(key => Object.hasOwn(definition, key));
      const source = tree ? 'vocabulary' : typeahead ? resolveTypeaheadSourceType(definition) : 'static';
      const lookupId = legacyLookupId(definition, source);
      const lookup = source !== 'static'
        ? { source, id: lookupId && !credentialUrl(lookupId) ? lookupId : undefined,
          labelField: source === 'namedQuery' ? [definition.titleFieldName, definition.stringLabelToField,
            Array.isArray(definition.titleFieldArr) && definition.titleFieldArr[0]]
            .map(v => typeof v === 'string' ? v.trim() : '').find(Boolean) || 'label' : typeof definition.labelField === 'string' ? definition.labelField : undefined,
          valueField: source === 'namedQuery' ? String(definition.valueFieldName ?? definition.valueField ?? 'value').trim() || 'value'
            : typeof definition.valueField === 'string' ? definition.valueField : undefined } : undefined;
      fields.push({ form, lookup, recordType: references.recordType, references: Object.keys(references).length ? references : undefined,
        pointer, path: entry && !entry.presentation && (legacy?.rowTemplate || typeof name === 'string') ? entry.source.join('.') || undefined : undefined, component,
        shape: legacy?.shape ?? 'unknown',
        validators: rules,
        activeValidators: object(definition.activeValidators) ? Object.fromEntries(
          Object.entries(definition.activeValidators).map(([scope, names]) => [scope,
            Array.isArray(names) ? names.map(name => typeof name === 'string' ? name : 'pending') : ['pending']])) : undefined,
        requiredIfHasValue: Array.isArray(definition.requiredIfHasValue)
          ? definition.requiredIfHasValue.map(name => typeof name === 'string' ? name : 'pending') : undefined,
        targetStep: typeof definition.targetStep === 'string' ? definition.targetStep : undefined,
        options: Array.isArray(definition.options) ? hash(JSON.stringify(definition.options)) : undefined, mapping: 'pending' });
      // Event mappings also have a fields property, but contain binding names.
      walk(form, definition.fields ?? field.fields, graph, paths, pointer + '/definition');
    }
  }
  if (object(forms)) for (const [form, definition] of Object.entries(forms)) {
    if (object(definition)) {
      const graph = new LegacyFormGraph(definition);
      walk(form, definition.fields, graph, legacyPaths(graph));
    }
  }
  return fields;
}

// The pristine v5 portal provides only these two forms. Other registries
// must be complete after layering the hook over a matching portal snapshot.
export const builtInForms = new Set(['generated-view-only', 'party-1.0-draft']);

function checkDefinitions(config: Config, owned: Config, report: Report) {
  const hasStrings = (v: Config, names: string[]) => names.every(name => typeof v[name] === 'string' && v[name] !== '');
  const complete: Record<string, (v: Config) => boolean> = {
    recordtype: v => hasStrings(v, ['packageType']),
    workspacetype: v => hasStrings(v, ['name', 'label', 'subtitle', 'description', 'logo']),
    dashboardtype: v => object(v.formatRules) && object(v.formatRules.filterBy) &&
      (Array.isArray(v.formatRules.filterWorkflowStepsBy) || object(v.formatRules.queryFilters) || object(v.tableConfig)),
    dashboardview: v => hasStrings(v, ['name', 'titleLabelKey', 'dashboardType', 'sourceRecordType']) &&
      Array.isArray(v.steps) && v.steps.length > 0,
    forms: v => Array.isArray(v.fields),
  };
  for (const [registry, check] of Object.entries(complete)) {
    const definitions = registry === 'forms' && object(owned.form) ? owned.form.forms : owned[registry];
    const merged = registry === 'forms' && object(config.form) ? config.form.forms : config[registry];
    if (!object(definitions)) continue;
    for (const id of Object.keys(definitions)) {
      if (id.startsWith('_') || (registry === 'forms' && builtInForms.has(id))) continue;
      const definition = object(merged) && merged[id];
      const scope = registry === 'forms' ? ['form', 'forms', id] : [registry, id];
      if (!object(definition) || !check(definition)) report('config', 'MISSING_V4_DEFINITION', 1, id, scope);
      if (registry === 'recordtype' && (!object(config.workflow) || !config.workflow[id])) {
        report('config', 'MISSING_V4_WORKFLOW', 1, id, scope);
      }
    }
  }
  if (object(owned.workflow)) for (const id of Object.keys(owned.workflow)) {
    if (id.startsWith('_')) continue;
    const stages = object(config.workflow) && config.workflow[id];
    const entries = stages && typeof stages === 'object' ? Object.entries(stages).filter(([key]) => !key.startsWith('_')) : [];
    const starting = entries.filter(([, stage]) => object(stage) && stage.starting === true).length;
    if (!entries.length) report('config', 'MISSING_V4_WORKFLOW', 1, id, ['workflow', id]);
    else if (starting > 1) report('config', 'MULTIPLE_V4_STARTING_STEPS', 1, id, ['workflow', id]);
    else if (!starting &&
        !entries.every(([, stage]) => object(stage) && stage.consolidated === true)) {
      report('config', 'MISSING_V4_STARTING_STEP', 1, id, ['workflow', id]);
    }
    for (const [name, stage] of entries) {
      const step = object(stage) && object(stage.config) ? stage.config : stage;
      const completeStage = object(step) && typeof step.form === 'string' && step.form.length > 0 &&
        (Array.isArray(stages) ? typeof step.name === 'string' :
          object(step.workflow) && hasStrings(step.workflow, ['stage', 'stageLabel']) &&
          object(step.authorization) && Array.isArray(step.authorization.viewRoles) && Array.isArray(step.authorization.editRoles));
      if (!completeStage) {
        report('config', 'MISSING_V4_DEFINITION', 1, id + '.' + name, ['workflow', id, name]);
      }
    }
  }
}

// Mirror PopulateExportedMethods for both TypeScript and compiled core classes.
// Calls to other services inside a method do not add to the public interface.
function serviceMethods(file: string) {
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const methods = new Set<string>();
  const decorated = new Set<string>();
  const classes: (ts.ClassDeclaration | ts.ClassExpression)[] = [];
  const populate = (expr: ts.Expression) => memberPath(expr).at(-1) === 'PopulateExportedMethods';
  function visit(node: ts.Node) {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) classes.push(node);
    if (ts.isCallExpression(node) && node.expression.getText() === '__decorate') {
      const [list, target] = node.arguments;
      if (list && target && ts.isArrayLiteralExpression(list) && list.elements.some(populate)) decorated.add(target.getText());
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const cls of classes) {
    const automatic = (cls.name && decorated.has(cls.name.text)) || ts.getDecorators(cls)?.some(d => populate(d.expression));
    for (const member of cls.members) {
      if (ts.isPropertyDeclaration(member) && member.name.getText() === '_exportedMethods' &&
          member.initializer && ts.isArrayLiteralExpression(member.initializer)) {
        for (const item of member.initializer.elements) if (ts.isStringLiteralLike(item)) methods.add(item.text);
      }
      if (automatic && ts.isMethodDeclaration(member) && member.body &&
          !member.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword) &&
          (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)) && !member.name.text.startsWith('_')) {
        methods.add(member.name.text);
      }
    }
  }
  return methods;
}

export function checkReferences(config: Config, target: string, destinations: Input[], report: Report, owned: Config, edge?: import('./references').RegistryEdge, providers: import('./code').Provider[] = []) {
  const methods = new Map<string, Set<string>>();
  checkDefinitions(config, owned, report);
  checkArrayEntries(config, report);
  checkRegistryReferences(config, builtInForms, report, edge);
  visitValues(config, (keys, value) => {
    if (typeof value !== 'string') return;
    const key = keys.at(-1)!;
    if (key !== 'function' && key !== 'fnName') return;
    // Agenda uses _.get(sails.services, job.fnName), with no prefix or case normalization.
    const job = key === 'fnName' ? toPath(value) : undefined;
    if (job && (job.length !== 2 || job[0] !== job[0].toLowerCase())) {
      report('config', 'MISSING_JOB', 1, /^[\w$.]+$/.test(value) ? value : keys.join('.'), keys);
      return;
    }
    const match = job ? [value, ...job] : /(?:^|\.)([\w$]+)\.([\w$]+)$/.exec(value);
    if (!match) { report('config', 'DYNAMIC_REFERENCE', 1, keys.join('.'), keys); return; }
    const [, service, method] = match;
    const identity = service.toLowerCase();
    if (value.startsWith('sails.services.') && value !== 'sails.services.' + identity + '.' + method) {
      report('config', 'MISSING_TRIGGER', 1, service + '.' + method, keys);
      return;
    }
    const bare = !job && !value.startsWith('sails.services.');
    const provider = serviceProvider(providers, service, bare);
    if (provider) {
      if ((bare && value !== service + '.' + method) || !provider.methods.includes(method))
        report('config', key === 'function' ? 'MISSING_TRIGGER' : 'MISSING_JOB', 1, service + '.' + method, keys);
      return;
    }
    if (providers.some(p => p.kind === 'Services' && p.name.toLowerCase() === identity)) {
      report('config', key === 'function' ? 'MISSING_TRIGGER' : 'MISSING_JOB', 1, service + '.' + method, keys);
      return;
    }
    const local = destinations.find(i => i.hash && i.file.toLowerCase() === 'src/api/services/' + identity + '.ts');
    const registered = fs.readdirSync(path.join(coreRoot, 'services')).find(name => name.toLowerCase() === identity + '.js');
    if ((!local && !registered) || (bare &&
        (local ? path.basename(local.file, '.ts') : registered?.slice(0, -3)) !== service)) {
      report('config', key === 'function' ? 'MISSING_TRIGGER' : 'MISSING_JOB', 1, service + '.' + method, keys);
      return;
    }
    const file = local ? path.join(target, local.file) : path.join(coreRoot, 'services', registered!);
    if (!methods.has(file)) methods.set(file, serviceMethods(file));
    if (!methods.get(file)!.has(method)) {
      report('config', key === 'function' ? 'MISSING_TRIGGER' : 'MISSING_JOB', 1, service + '.' + method, keys);
    }
  });
}
