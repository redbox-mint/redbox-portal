import * as ts from 'typescript';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isBuiltin } from 'node:module';
import { Input, hash, readJson } from './files';
import { inspect, labels, formGraph, ModuleInfo } from './scanner';
import { Config, dictionary, literals, mergeV4, object, resolveLocal, sensitive, visitValues } from './static-config';
import { findForbiddenHookDeps } from '../hook-dependencies';
import { isExactVersion } from '../templates/hook-archetype';

export interface Finding { file: string; code: string; line: number; subject?: string }
export type Report = (file: string, code: string, line?: number, subject?: string) => void;
export interface Contribution {
  file: string;
  line: number;
  endLine: number;
  group: string;
  subject: string;
  target?: string;
  registration?: string;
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

function groupFor(file: string) {
  if (/^(test|tests|support)\//.test(file)) return 'development';
  if (/classification|question-tree/i.test(file)) return 'classification';
  if (/form-config\//.test(file)) return 'forms';
  if (/^config\//.test(file)) return 'config';
  if (/^(assets|views|locales|language-defaults|bootstrap-data)\//.test(file)) return file.split('/')[0];
  if (/^(api|typescript)\/|^index\./.test(file)) return 'code';
  if (/package.*json$|Dockerfile|compose|^\./.test(file)) return 'packaging';
  return 'unclassified';
}

export function discover(root: string, inputs: Input[], report: Report, base = false) {
  const files = new Set(inputs.filter(i => i.hash).map(i => i.file));
  const modules = new Map<string, ModuleInfo>();
  const contributions: Contribution[] = [];
  const label = labels(false);
  const packages = new Set<string>();
  const dependencies: { file: string; section: string; name: string; version?: string }[] = [];
  for (const file of files) {
    if (base && !/^(config|form-config)\//.test(file)) continue;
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
      if (pkg.engines?.node) report(file, 'NODE_VERSION_REVIEW');
      for (const name of Object.keys(pkg.scripts ?? {})) report(file, 'SCRIPT_REVIEW', 1, name);
    }
    if (/\.[cm]?[jt]s$/.test(file)) {
      modules.set(file, inspect(ts, file, fs.readFileSync(path.join(root, file)), label, code => report(file, code)));
    } else if (/\.sh$|Dockerfile|\.json$/.test(file)) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      for (const match of source.matchAll(/(?:^|\s)((?:@[\w.-]+\/)?(?:redbox|sails)-hook-[\w.-]+)/gm)) {
        report(file, 'COMPANION_REVIEW', 1, match[1]);
      }
      if (/["']?(?:api[_-]?key|apiToken|password|client_secret|pass)["']?\s*[:=]/i.test(source)) report(file, 'SECRET_REVIEW');
    }
  }
  const load = literals(modules, report);
  const config = dictionary();
  const keys = new Set(registryKeys());
  const order: string[] = [];
  const layers: Config[] = [];
  const environment = new Map<string, Config>();
  let directories = ['form-config', 'config'];
  for (const file of files) {
    if (base && !/^(config|form-config)\//.test(file)) continue;
    const group = groupFor(file);
    const info = modules.get(file);
    const refs = new Set<string>();
    const before = contributions.length;
    function add(subject: string, line = 1, endLine = line, target?: string, registration?: string) {
      contributions.push({ file, group, subject, line, endLine, target, registration, dependencies: [] });
    }
    if (file === '.nvmrc' && fs.readFileSync(path.join(root, file), 'utf8').trim().replace(/^v/, '').split('.')[0] !== '24') report(file, 'NODE_VERSION_REVIEW');
    if (file.startsWith('views/emailTemplates/')) add('email template');
    if (/^(?:assets\/)?locales\//.test(file)) add('legacy translation');
    if (group === 'unclassified') report(file, 'UNCLASSIFIED_FILE');
    if (/^(branded-config|api\/responses)\/|\.component\.ts$/.test(file)) report(file, 'UNSUPPORTED_INPUT');
    if (info) {
      const { ast } = info;
      const lineAt = (pos: number) => ast.getLineAndCharacterOfPosition(pos).line + 1;
      const entry = /^index\.[cm]?[jt]s$/.test(file);
      function visit(node: ts.Node) {
        const line = lineAt(node.getStart());
        const end = lineAt(node.end);
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) refs.add(node.moduleSpecifier.text);
        }
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText();
          const first = node.arguments[0];
          if ((callee === 'require' || callee === 'import') && first && ts.isStringLiteralLike(first)) refs.add(first.text);
          if (entry && first && /\.(?:set|merge|assign)$/.test(callee) && /\b(forms|fields)\b/.test(first.getText())) {
            report(file, 'FORM_TARGET_UNKNOWN', line);
          }
          if (entry) {
            const action = /([\w$]+)$/.exec(callee)?.[1] ?? 'dynamic';
            add('call.' + action, line, end);
            if (action === 'mergeHookConfig') {
              // mergeHookConfig(hookName, configMap, config_dirs, branded_dirs, dontMergeFields)
              const arg = node.arguments[2];
              if (arg && ts.isArrayLiteralExpression(arg) && arg.elements.every(ts.isStringLiteralLike)) {
                const dirs = arg.elements.filter(ts.isStringLiteralLike).map(dir => dir.text.replace(/^\.\//, '').replace(/\/$/, ''));
                if (dirs.every(d => /^[\w-]+(?:\/[\w-]+)*$/.test(d))) directories = dirs;
                else report(file, 'MERGE_ORDER_UNKNOWN', line);
              } else if (arg && arg.getText() !== 'undefined') report(file, 'MERGE_ORDER_UNKNOWN', line);
              if (node.arguments[4]) report(file, 'CUSTOM_MERGE_REVIEW', line);
            }
            if (action === 'after') {
              const events = first && ts.isArrayLiteralExpression(first) ? [...first.elements] : first ? [first] : [];
              const names = events.filter(ts.isStringLiteralLike).map(e => e.text).filter(e => /^[\w:.-]+$/.test(e));
              report(file, 'RUNTIME_DEPENDENCY', line, names.join(', ') || undefined);
            }
            if (/\b(fields|forms)\b/.test(callee) && /push|splice|unshift|merge|set|assign/.test(action)) {
              report(file, 'FORM_TARGET_UNKNOWN', line);
            }
          }
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const lhs = node.left.getText();
          if (entry) {
            add('assignment', line, end);
            if (/\b(forms|fields)\b/.test(lhs)) report(file, 'FORM_TARGET_UNKNOWN', line);
          }
          if (sensitive.test(lhs.split('.').at(-1)!)) report(file, 'SECRET_REVIEW', line);
        }
        if (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) {
          const name = node.name.getText().replace(/^['"]|['"]$/g, '');
          if (sensitive.test(name)) report(file, 'SECRET_REVIEW', line);
          if (entry && ['configure', 'initialize', 'defaults', 'routes'].includes(name)) add(name, line, end);
        }
        if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'sails.config') {
          let current: ts.Node = node;
          while (ts.isPropertyAccessExpression(current.parent) && current.parent.expression === current) current = current.parent;
          report(file, 'V4_DEPENDENCY', line, current.getText().slice('sails.config.'.length));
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
          const child = resolveLocal(files, file, ref);
          if (child) info.imports.add(ref);
          else report(file, 'UNRESOLVED_IMPORT', 1, /^[\w./-]+$/.test(ref) ? ref : undefined);
        } else if (!isBuiltin(ref) && !packages.has(ref.split('/').slice(0, ref.startsWith('@') ? 2 : 1).join('/'))) {
          report(file, 'UNDECLARED_IMPORT', 1, /^[\w@./-]+$/.test(ref) ? ref : undefined);
        }
      }
    }
    if (before === contributions.length) add(group);
    for (const item of contributions.slice(before)) item.dependencies = [...refs].filter(r => /^[\w@./-]+$/.test(r));
  }
  // Missing imports have already been checked against the full inventory, including JSON.
  const graph = formGraph(modules, () => {});
  for (const file of modules.keys()) {
    if (!/^config\/(local|env\/[^/]+)\.[cm]?js$/.test(file)) continue;
    const value = load(file);
    if (object(value)) environment.set(file, value);
  }
  for (const dir of directories) {
    // inventory() already visits sorted directory entries depth first, as walkDirSync did in v4.
    for (const [file, info] of modules) {
      if (!file.startsWith(dir + '/') || (base && file.startsWith('config/env/'))) continue;
      order.push(file);
      const exported = load(file);
      if (!object(exported) || !Object.keys(exported).length) { report(file, 'DYNAMIC_EXPORT'); continue; }
      for (const key of Object.keys(exported)) {
        const valid = keys.has(key) && !['form', 'datastores', 'bootstrap'].includes(key);
        const forms = key === 'form' || key === 'forms';
        if (!valid && !forms && !base) report(file, 'NON_CORE_KEY', 1, key);
        if (forms && object(exported[key]) && key === 'form' && Object.keys(exported[key]).some(k => k !== 'forms')) {
          report(file, 'FORM_DEFAULTS_REVIEW');
        }
        const target = forms ? 'src/form-config/index.ts' : valid ? 'src/config/' + key + '.ts' : undefined;
        const entry = contributions.find(c => c.file === file)!;
        contributions.push({ ...entry, subject: key, endLine: info.ast.getLineAndCharacterOfPosition(info.ast.end).line + 1,
          target, registration: forms ? 'FormConfigExports' : valid ? 'registerRedboxConfig' : undefined });
      }
      visitValues(exported, (parts, value) => {
        if (['recordValidation.mode', 'enforceFormWritePolicy', 'appmode.refreshConfiguredDefinitions'].some(key => parts.join('.').endsWith(key))) {
          report(file, 'POLICY_CHOICE', 1, parts.join('.'));
        }
        if (value === undefined) report(file, 'DYNAMIC_VALUE', 1, parts.join('.'));
        if (['_delete', '_dontMerge'].includes(parts.at(-1)!)) report(file, 'MERGE_DIRECTIVE', 1, parts.join('.'));
      });
      layers.push(exported);
      mergeV4(config, exported);
    }
  }
  return { contributions, dependencies, config, order, graph, layers, environment };
}

export function fieldsOf(config: Config) {
  const fields: { form: string; path?: string; component?: string; shape: string; validators: string[];
    options?: string; mapping: string }[] = [];
  const forms = object(config.form) ? config.form.forms : config.forms;
  if (object(forms)) for (const [form, definition] of Object.entries(forms)) {
    visitValues(definition, (keys, field) => {
      if (keys.at(-2) !== 'fields') return;
      if (!object(field)) {
        fields.push({ form, shape: 'unknown', validators: [], mapping: 'pending' });
        return;
      }
      const definition = object(field.definition) ? field.definition : field;
      const name = definition.name ?? definition.path ?? definition.fieldName;
      const component = typeof field.class === 'string' ? field.class : undefined;
      const validators = definition.validators ?? definition.validation ?? field.validators;
      const rules = Array.isArray(validators) ? validators.map(v => object(v) && typeof v.name === 'string' ? v.name : 'pending')
        : object(validators) ? Object.keys(validators) : [];
      if (definition.required === true && !rules.includes('required')) rules.push('required');
      fields.push({ form, path: typeof name === 'string' ? name : undefined, component,
        shape: component?.startsWith('Repeatable') ? 'array' : /^(TextField|TextArea)$/.test(component ?? '') ? 'string' : 'unknown',
        validators: rules,
        options: Array.isArray(definition.options) ? hash(JSON.stringify(definition.options)) : undefined, mapping: 'pending' });
    });
  }
  return fields;
}

export function checkReferences(config: Config, target: string, destinations: Input[], report: Report) {
  const forms = object(config.form) ? config.form.forms : config.forms;
  if (object(config.workflow)) for (const id of Object.keys(config.workflow)) {
    if (!object(config.recordtype) || !object(config.recordtype[id])) report('config', 'MISSING_V4_RECORDTYPE', 1, id);
  }
  visitValues(config, (keys, value) => {
    if (typeof value !== 'string') return;
    const key = keys.at(-1)!;
    if (keys[0] === 'workflow' && ['form', 'formId', 'formName'].includes(key) && (!object(forms) || !(value in forms))) {
      report('config', 'MISSING_V4_FORM', 1, value);
    }
    if (key !== 'function' && key !== 'fnName') return;
    const match = /(?:^|\.)([\w$]+)\.([\w$]+)$/.exec(value);
    if (!match) { report('config', 'DYNAMIC_REFERENCE', 1, keys.join('.')); return; }
    const [, service, method] = match;
    const local = destinations.find(i => i.hash && i.file === 'src/api/services/' + service + '.ts');
    const file = local ? path.join(target, local.file) : path.join(coreRoot, 'services', service + '.js');
    const code = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const exported = /_exportedMethods\s*=\s*\[([^\]]*)\]/.exec(code)?.[1] ?? '';
    if (!exported.split(/['"]/).includes(method) && !(code.includes('PopulateExportedMethods') && code.includes(method + '('))) {
      report('config', key === 'function' ? 'MISSING_TRIGGER' : 'MISSING_JOB', 1, service + '.' + method);
    }
  });
}
