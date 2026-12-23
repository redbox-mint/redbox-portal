import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type * as TS from 'typescript';
import type { Command } from 'commander';

type Counts = Record<string, number>;
const counts = (): Counts => Object.create(null);
function add(target: Counts, key: string, n = 1) {
  target[key] = (target[key] ?? 0) + n;
}
function merge(target: Counts, source: Counts) {
  for (const [key, n] of Object.entries(source)) add(target, key, n);
}

// Snapshot of the v4 visitor's built-in class/compClass mappings. Never load hook mappings.
const mapped = new Map<string, string[]>([
  ['RelatedObjectDataField', ['', 'RelatedObjectDataField', 'RelatedObjectDataComponent']],
  ['Container', ['', 'TextBlockComponent', 'GenericGroupComponent']],
  ['TextArea', ['', 'TextAreaComponent']],
  ['MarkdownTextArea', ['', 'MarkdownTextAreaComponent']],
  ['TabOrAccordionContainer', ['', 'TabOrAccordionContainerComponent']],
  ['ButtonBarContainer', ['', 'ButtonBarContainerComponent']],
  ['TextField', ['']],
  ['HiddenValue', ['HiddenValueComponent']],
  ['LinkValueComponent', ['']],
  ['HtmlRaw', ['HtmlRawComponent']],
  ['RepeatableContainer', ['', 'RepeatableTextfieldComponent', 'RepeatableGroupComponent', 'RepeatableVocabComponent']],
  ['RepeatableContributor', ['RepeatableContributorComponent']],
  ['RepeatableVocab', ['', 'RepeatableVocabComponent']],
  ['SelectionField', ['DropdownFieldComponent', 'SelectionFieldComponent']],
  ['VocabField', ['', 'VocabFieldComponent']],
  ['DateTime', ['']],
  ['SaveButton', ['']],
  ['TabNavButton', ['']],
  ['AnchorOrButton', ['']],
  ['CancelButton', ['']],
  ['TabContentContainer', ['']],
  ['ContributorField', ['']],
  ['ANDSVocab', ['', 'ANDSVocabComponent']],
  ['RelatedObjectSelector', ['', 'RelatedObjectSelectorComponent']],
  ['MapField', ['', 'MapComponent']],
  ['RelatedFileUpload', ['', 'RelatedFileUploadComponent', 'RelatedFileComponent']],
  ['DataLocation', ['', 'DataLocationComponent']],
  ['PDFList', ['', 'PDFListComponent']],
  ['PublishDataLocationSelector', ['', 'PublishDataLocationSelectorComponent']],
  ['RecordMetadataRetriever', ['', 'RecordMetadataRetrieverComponent']],
  ['PublishDataLocationRefresh', ['', 'PublishDataLocationRefreshComponent']],
  ['WorkspaceSelectorField', ['', 'WorkspaceSelectorComponent']],
  ['WorkspaceSelectorComponent', ['', 'WorkspaceSelectorComponent']],
]);
const standard = {
  class: new Set([...mapped.keys(), ...Array.from(mapped.values()).flat(),
    'SaveButtonComponent', 'WorkspaceSelectorFieldComponent', 'Spacer', 'EventHandler', 'Toggle', 'TreeSelector', 'NotInFormField',
    'RecordPermissionsField', 'AsynchField', 'ActionButton', 'PageTitle', 'ParameterRetriever']),
  action: new Set(['setVisibility', 'setProp', 'updateVisibility', 'setRequired',
    'setRequiredIfDependenciesHaveValue', 'setRequiredAndClearValueOnFalse', 'runTemplate',
    'utilityService.runTemplate', 'utilityService.getPropertyFromObject', 'publishValueLoaded',
    'publishMetadata', 'recordSelected']),
  event: new Set(['onValueUpdate', 'onValueLoaded', 'relatedObjectSelected', 'onChange']),
  service: new Set(['utilityService'])
};

function labels(redact: boolean) {
  const ids = { class: new Map(), action: new Map(), event: new Map(), service: new Map() };
  return (kind: keyof typeof standard, value: string) => {
    if (!redact || standard[kind].has(value)) return value;
    const map = ids[kind];
    if (!map.has(value)) map.set(value, map.size + 1);
    return 'custom_' + kind + '_#' + map.get(value);
  };
}

interface ModuleInfo {
  hash: string;
  patterns: Counts;
  imports: Set<string>;
  registrations: Map<string, string | undefined>;
  mutations: Map<string | undefined, Set<string>>;
  inline: number;
}

function inspect(ts: typeof TS, file: string, source: Buffer, label: ReturnType<typeof labels>,
                 issue: (code: string) => void): ModuleInfo {
  const ast = ts.createSourceFile(file, source.toString(), ts.ScriptTarget.Latest, true);
  const patterns = counts();
  const imports = new Set<string>();
  const registrations = new Map<string, string | undefined>();
  const mutations = new Map<string | undefined, Set<string>>();
  const bindings = new Map<string, TS.Expression>();
  let inline = 0;
  const result = () => ({ hash: createHash('sha256').update(source).digest('hex'), patterns, imports, registrations, mutations, inline });
  if ((ast as TS.SourceFile & { parseDiagnostics: TS.Diagnostic[] }).parseDiagnostics.length) {
    issue('parse');
    return result();
  }
  function key(node: TS.Node) {
    return ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)
      ? ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name) ? node.name.text : '' : '';
  }
  function dependency(node: TS.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      const arg = node.arguments[0];
      return arg && ts.isStringLiteralLike(arg) ? arg.text : '';
    }
  }
  // Resolve simple aliases and cloneDeep(require(...)) without evaluating either.
  function register(node: TS.Node, target: string | undefined, seen = new Set<TS.Node>()) {
    if (seen.has(node)) return;
    seen.add(node);
    const ref = dependency(node);
    if (ref) registrations.set(ref, target);
    else if (ts.isIdentifier(node) && bindings.has(node.text)) register(bindings.get(node.text)!, target, seen);
    else if (ts.isCallExpression(node)) node.arguments.forEach(arg => register(arg, target, seen));
    else if (ts.isObjectLiteralExpression(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) inline++;
  }
  function formTarget(node: TS.Expression) {
    let nested = false;
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const base = node.expression;
      if (ts.isPropertyAccessExpression(base) && base.name.text === 'forms') {
        const target = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
        return { target, nested };
      }
      nested = true;
      node = base;
    }
  }
  function mutation(target: string | undefined, values: readonly TS.Expression[]) {
    const refs = new Set<string>();
    const seen = new Set<TS.Node>();
    function collect(node: TS.Node) {
      if (seen.has(node)) return;
      seen.add(node);
      const ref = dependency(node);
      if (ref?.startsWith('.')) refs.add(ref);
      else if (ts.isIdentifier(node) && bindings.has(node.text)) collect(bindings.get(node.text)!);
      else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) collect(node.expression);
      else if (ts.isCallExpression(node)) node.arguments.forEach(collect);
      else ts.forEachChild(node, collect);
    }
    values.forEach(collect);
    if (!refs.size) return;
    if (!target) issue('dynamicMutationTarget');
    if (!mutations.has(target)) mutations.set(target, new Set());
    for (const ref of refs) mutations.get(target)!.add(ref);
  }
  function visit(node: TS.Node) {
    const ref = dependency(node);
    if (ref === '') issue('dynamicRequire');
    if (ref?.startsWith('.')) imports.add(ref);
    if (ts.isCallExpression(node) && /^index\.[jt]s$/.test(file) && ts.isPropertyAccessExpression(node.expression)
        && ['merge', 'assign', 'push', 'unshift', 'splice', 'set', 'mergeHookConfig'].includes(node.expression.name.text)) {
      add(patterns, 'indexMutationCalls');
      const dest = formTarget(node.expression.expression);
      if (dest) mutation(dest.target, node.arguments);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const lhs = node.left.getText(ast);
      if (lhs === 'module.exports.form' && ts.isPropertyAccessExpression(node.right)) inline++;
      if (/^index\.[jt]s$/.test(file) && !/^module\.exports$/.test(lhs)) add(patterns, 'indexAssignments');
      const dest = formTarget(node.left);
      if (dest && !dest.nested) register(node.right, dest.target);
      if (dest?.nested && /^index\.[jt]s$/.test(file)) mutation(dest.target, [node.right]);
    }
    if (ts.isPropertyAssignment(node)) {
      const name = key(node);
      const value = node.initializer;
      const literal = ts.isStringLiteralLike(value) ? value.text : undefined;
      if (['subscribe', 'publish', 'disabledExpression', 'visibilityCriteria'].includes(name)) add(patterns, name);
      if (name === 'forms' && ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) {
          if (key(p).startsWith('_')) continue;
          if (ts.isPropertyAssignment(p)) register(p.initializer, key(p));
          if (ts.isShorthandPropertyAssignment(p)) register(p.name, key(p));
        }
      }
      if (name === 'publish' && ts.isObjectLiteralExpression(value)) {
        for (const event of value.properties) {
          if (key(event) !== 'fields') add(patterns, 'publishEvent.' + label('event', key(event)));
          if (key(event) === 'fields') add(patterns, 'publish.fields');
          else if (ts.isPropertyAssignment(event) && ts.isObjectLiteralExpression(event.initializer)
              && event.initializer.properties.some(p => key(p) === 'fields')) add(patterns, 'publish.fields');
        }
      }
      if (name === 'subscribe' && ts.isObjectLiteralExpression(value)) {
        for (const src of value.properties) {
          if (ts.isPropertyAssignment(src) && ts.isObjectLiteralExpression(src.initializer)) {
            for (const event of src.initializer.properties) add(patterns, 'event.' + label('event', key(event)));
          }
        }
      }
      if (name === 'service' && literal) add(patterns, 'service.' + label('service', literal));
      if (name === 'action' && !literal) add(patterns, 'dynamicAction');
      if (name === 'action' && literal) {
        add(patterns, 'action.' + label('action', literal));
        if (literal.includes('.')) add(patterns, 'service.' + label('service', literal.split('.')[0]));
        if (literal.startsWith('setRequired')) add(patterns, 'setRequired*');
        if (standard.action.has(literal) && literal.endsWith('runTemplate')) add(patterns, 'runTemplate');
      }
      if (name === 'compClass' && literal) add(patterns, 'compClass.' + label('class', literal));
      if (name === 'class' && literal) {
        const id = label('class', literal);
        add(patterns, 'class.' + id);
        const comp = ts.isObjectLiteralExpression(node.parent) && node.parent.properties.find(p => key(p) === 'compClass');
        const component = comp && ts.isPropertyAssignment(comp) && ts.isStringLiteralLike(comp.initializer)
          ? comp.initializer.text : '';
        if (!mapped.get(literal)?.includes(component)) add(patterns, 'unmapped.' + id);
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const statement of ast.statements) {
    if (ts.isVariableStatement(statement)) for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) bindings.set(decl.name.text, decl.initializer);
    }
  }
  visit(ast);
  return result();
}

const excluded = new Set(['node_modules', 'dist', 'coverage', 'build', 'test', 'tests']);
const script = /\.[cm]?[jt]s$/;
const formFile = /(?:^|\/)(?:[\w-]+-)?form-config\//;

export function audit(roots: string[], redact = false) {
  const ts: typeof TS = require('typescript');
  const label = labels(redact);
  const inventory = counts(), errors = counts(), unique = counts(), expanded = counts();
  const details: string[] = [];
  const hashes = new Set<string>();
  const report = { inventory, unique, expanded, errors, ...(redact ? {} : { details }) };
  for (const root of [...new Set(roots.map(r => path.resolve(r)))].sort()) {
    const modules = new Map<string, ModuleInfo>();
    const issue = (file: string, code: string) => {
      add(errors, code);
      if (!redact) details.push(code + ' ' + path.join(root, file));
    };
    function walk(dir: string) {
      let entries: string[];
      try { entries = fs.readdirSync(path.join(root, dir)).sort(); }
      catch { issue(dir, 'load'); return; }
      for (const entry of entries) {
        if (entry.startsWith('.') || excluded.has(entry)) continue;
        const file = dir ? dir + '/' + entry : entry;
        const absolute = path.join(root, file);
        try {
          const stat = fs.lstatSync(absolute);
          if (stat.isDirectory()) { walk(file); continue; }
          if (!stat.isFile()) continue;
          if (file.startsWith('views/')) add(inventory, 'views');
          if (file.endsWith('.scss')) add(inventory, 'scss');
          if (!script.test(file) && !/\.(ejs|html|hbs|txt|tpl|scss|json|lodash|md)$/.test(file)) continue;
          if (/lock\.json$/.test(file)) continue;
          const source = fs.readFileSync(absolute);
          if (file === 'package.json') {
            add(inventory, 'packages');
            try {
              const pkg = JSON.parse(source.toString());
              for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
                add(inventory, section, Object.keys(pkg[section] ?? {}).length);
              }
            } catch { issue(file, 'packageParse'); }
          }
          for (const marker of ['<%', '${']) if (source.includes(marker)) add(inventory, 'templates.' + marker);
          if (!script.test(file) || file.endsWith('.d.ts')) continue;
          if (/^config\/[^/]+\.js$/.test(file)) add(inventory, 'legacyConfig');
          if (/^api\/controllers\//.test(file)) add(inventory, 'controllers');
          if (/^api\/services\//.test(file)) {
            add(inventory, 'services');
            add(inventory, 'service.' + label('service', path.basename(file, path.extname(file))));
          }
          const info = inspect(ts, file, source, label, code => issue(file, code));
          modules.set(file, info);
          if (/^index\.[jt]s$/.test(file)) {
            add(inventory, 'indexes');
            add(inventory, 'indexAssignments', info.patterns.indexAssignments ?? 0);
            add(inventory, 'indexMutationCalls', info.patterns.indexMutationCalls ?? 0);
          }
        } catch { issue(file, 'load'); }
      }
    }
    walk('');
    add(inventory, 'hooks');
    const forms = new Set<string>();
    const edges = new Map<string, string[]>();
    const targets = new Map<string, string>();
    const mutations: [string | undefined, string][] = [];
    const candidates = new Set<string>();
    for (const [file, info] of modules) {
      if (formFile.test(file)) candidates.add(file);
      if (info.inline && (formFile.test(file) || /^(config\/forms?|index)\.[jt]s$/.test(file))) forms.add(file);
      const children: string[] = [];
      edges.set(file, children);
      for (const ref of info.imports) {
        const base = path.posix.join(path.posix.dirname(file), ref);
        const child = ['', '.js', '.ts', '.cjs', '.mjs', '/index.js', '/index.ts']
          .map(ext => base + ext).find(name => modules.has(name));
        if (!child) {
          if (!ref.endsWith('.json')) issue(file + ' -> ' + ref, 'unresolved');
          continue;
        }
        let fragment = false;
        for (const [target, refs] of info.mutations) {
          if (refs.has(ref)) {
            mutations.push([target, child]);
            fragment = true;
          }
        }
        const target = info.registrations.get(ref);
        if (target) targets.set(target, child);
        if (!info.registrations.has(ref) && !fragment) children.push(child);
        if (info.registrations.has(ref) || (/^config\/forms?\.[jt]s$/.test(file)
            && !info.inline && !info.registrations.size && formFile.test(child))) forms.add(child);
      }
    }
    // External and computed targets have no local root. Traverse their union once.
    const unattached = new Set<string>();
    for (const [target, child] of mutations) {
      const form = target && targets.get(target);
      if (form) edges.get(form)!.push(child);
      else unattached.add(child);
    }
    const usage = new Map<string, number>();
    function expand(pending: string[], seen = new Set<string>()) {
      while (pending.length) {
        const file = pending.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        candidates.add(file);
        usage.set(file, (usage.get(file) ?? 0) + 1);
        merge(expanded, modules.get(file)!.patterns);
        pending.push(...edges.get(file)!);
      }
    }
    for (const form of forms) expand([form]);
    expand([...unattached], new Set(usage.keys()));
    add(inventory, 'registeredFormModules', forms.size);
    for (const file of candidates) {
      const info = modules.get(file)!;
      const role = forms.has(file) ? 'registered' : !usage.has(file) ? 'unreferenced'
        : usage.get(file)! > 1 ? 'sharedFragments' : 'fragments';
      add(inventory, role);
      if (!redact) details.push(role + ' ' + path.join(root, file));
      if (hashes.has(info.hash)) { add(inventory, 'duplicateFiles'); continue; }
      hashes.add(info.hash);
      merge(unique, info.patterns);
    }
  }
  inventory.uniqueFiles = hashes.size;
  return report;
}

function markdown(report: ReturnType<typeof audit>) {
  const lines = ['# ReDBox migration audit'];
  for (const [section, values] of Object.entries(report)) {
    lines.push('', '## ' + section, '');
    if (Array.isArray(values)) lines.push(...values.map(v => '- ' + v));
    else for (const [name, count] of Object.entries(values)) lines.push('- ' + name + ': ' + count);
  }
  return lines.join('\n') + '\n';
}

export function registerAudit(program: Command) {
  const command = program.command('migrate-audit [hooks...]')
    .description('Statically inventory legacy hooks and their form dependencies')
    .option('--redact', 'Return only allowlisted labels and anonymous counters')
    .option('--output-json <path>', 'Write a JSON report')
    .option('--output-md <path>', 'Write a Markdown report')
    .action((hooks: string[], options) => {
      try {
        const globals = program.opts();
        // Check every occurrence before Commander can hide a swallowed flag behind a later value.
        const args = process.argv.slice(2);
        const paths = ['--root', '--core-types-root', '--angular-root', '--output-json', '--output-md'];
        for (const [i, arg] of args.entries()) {
          if (arg === '--') break;
          if (paths.some(flag => arg === flag ? args[i + 1]?.startsWith('--') : arg.startsWith(flag + '=--'))) {
            command.error('Invalid migration audit arguments.');
          }
        }
        const report = audit(hooks.length ? hooks : [globals.root ?? '.'], options.redact);
        if (globals.dryRun) {
          if (options.outputJson) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
          if (options.outputMd || !options.outputJson) process.stdout.write(markdown(report));
          return;
        }
        if (options.outputJson) fs.writeFileSync(options.outputJson, JSON.stringify(report, null, 2) + '\n');
        if (options.outputMd) fs.writeFileSync(options.outputMd, markdown(report));
        if (!options.outputJson && !options.outputMd) process.stdout.write(markdown(report));
      } catch {
        console.error('Migration audit failed. Check input and output permissions.');
        process.exitCode = 1;
      }
    });
  if (process.argv.includes('--redact')) {
    const writeErr = () => process.stderr.write('Invalid migration audit arguments.\n');
    program.configureOutput({ writeErr });
    command.configureOutput({ writeErr });
  }
}
