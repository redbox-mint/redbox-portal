import { providerCollisions, collisionCode } from './provider-names';
import { resolveLiteral } from './bindings';
import type { ServiceIdentity } from './commonjs-exports';
import {
  asyncLifecycle,
  defaultExport,
  credentialInCode,
  implemented,
  propertyKey,
  publicMethods,
} from './port-checks';
import * as ts from 'typescript';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Contribution, Report } from './discovery';
import { hash, Input, json } from './files';
import { resolveLocal } from './local-module';
import { credentialPath } from './static-config';

const kinds = {
  services: 'Services',
  controllers: 'Controllers',
  'controllers/webservice': 'WebserviceControllers',
  policies: 'Policies',
  models: 'Models',
} as const;
export type Kind = (typeof kinds)[keyof typeof kinds] | 'Helper' | 'Bootstrap' | 'Initialize';
export type Provider = {
  file: string;
  target: string;
  kind: Kind;
  name: string;
  methods: string[];
  manual?: string;
  serviceIdentity?: ServiceIdentity;
  events?: string[];
};

function diagnostics(ast: ts.SourceFile, report: Report) {
  function visit(node: ts.Node) {
    const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const issue = (code: string) => report(ast.fileName, code, line);
    if (ts.isParameter(node) && !node.type && !node.initializer) issue('STRICT_PARAMETER_REVIEW');
    if (ts.isHeritageClause(node)) issue('CORE_INHERITANCE_REVIEW');
    if (ts.isIdentifier(node) && /^(VocabService|VocabController|sails|AppConfigService)$/.test(node.text))
      issue('PORTAL_GLOBAL_REVIEW');
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === 'toPromise') issue('RXJS_PROMISE_REVIEW');
      if (/^(exec|populate|findOne|findOrCreate|updateOne|fetch)$/.test(node.name.text)) issue('WATERLINE_REVIEW');
      if (node.name.text === 'brandingAware') issue('APP_CONFIG_REVIEW');
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

// Automatic ports are deliberately expression-only. Reprint the AST without
// comments. Never transplant arbitrary module initializers, strings or bodies.
function automatic(ast: ts.SourceFile, provider: Provider, files: Set<string>, enqueue: (file: string) => void) {
  const printer = ts.createPrinter({ removeComments: true });
  const imports: string[] = [];
  const bindings = new Set<string>();
  let value: ts.Expression | undefined;
  for (const statement of ast.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const ref = statement.moduleSpecifier.text;
      const name = statement.importClause?.name?.text;
      if (
        !name ||
        statement.importClause?.namedBindings ||
        statement.importClause?.isTypeOnly ||
        statement.attributes ||
        !/^\.\.?\/[\w./-]+$/.test(ref)
      )
        return;
      const child = resolveLocal(files, provider.file, ref);
      if (!child || !/^typescript\/(?:lib|helpers)\/[\w/-]+\.ts$/.test(child)) return;
      const relative = path.posix.relative(path.posix.dirname(provider.target), 'src/' + child.slice(11, -3));
      imports.push(
        'import ' + name + ' from ' + JSON.stringify(relative.startsWith('.') ? relative : './' + relative) + ';'
      );
      bindings.add(name);
      enqueue(child);
    } else if (!value && ts.isExportAssignment(statement) && !statement.isExportEquals) value = statement.expression;
    else if (
      !value &&
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      statement.expression.left.getText() === 'module.exports'
    )
      value = statement.expression.right;
    else return;
  }
  function method(fn: ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression) {
    if (
      !fn.body ||
      fn.modifiers?.length ||
      fn.typeParameters ||
      (fn.type && !['number', 'boolean', 'string'].includes(fn.type.getText())) ||
      fn.asteriskToken
    )
      return false;
    const locals = new Set<string>();
    for (const arg of fn.parameters) {
      if (
        !ts.isIdentifier(arg.name) ||
        !arg.type ||
        !['number', 'boolean', 'string'].includes(arg.type.getText()) ||
        arg.initializer ||
        arg.modifiers ||
        arg.dotDotDotToken ||
        arg.questionToken
      )
        return false;
      locals.add(arg.name.text);
    }
    function safe(expr: ts.Expression): boolean {
      if (ts.isIdentifier(expr)) return locals.has(expr.text);
      if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(expr.kind))
        return true;
      if (ts.isNumericLiteral(expr)) return /^[0-9]{1,6}$/.test(expr.text);
      if (ts.isBinaryExpression(expr))
        return (
          ['+', '-', '*', '/', '===', '!==', '>', '<'].includes(expr.operatorToken.getText()) &&
          safe(expr.left) &&
          safe(expr.right)
        );
      return (
        ts.isCallExpression(expr) &&
        !expr.typeArguments &&
        !expr.questionDotToken &&
        ts.isIdentifier(expr.expression) &&
        bindings.has(expr.expression.text) &&
        expr.arguments.every(safe)
      );
    }
    if (!ts.isBlock(fn.body)) return safe(fn.body);
    const [first] = fn.body.statements;
    return (
      fn.body.statements.length === 1 && ts.isReturnStatement(first) && !!first.expression && safe(first.expression)
    );
  }
  if (!value) return;
  if (provider.kind === 'Helper') {
    if (!(ts.isArrowFunction(value) || ts.isFunctionExpression(value)) || !method(value)) return;
  } else {
    if (provider.kind !== 'Services' || !ts.isObjectLiteralExpression(value) || !value.properties.length) return;
    for (const prop of value.properties) {
      if (
        !prop.name ||
        !ts.isIdentifier(prop.name) ||
        prop.name.text in Object.prototype ||
        credentialPath([prop.name.text], 1) ||
        provider.methods.includes(prop.name.text)
      )
        return;
      const fn = ts.isPropertyAssignment(prop) ? prop.initializer : prop;
      if (!(ts.isMethodDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !method(fn)) return;
      provider.methods.push(prop.name.text);
    }
  }
  return [...imports, 'export default ' + printer.printNode(ts.EmitHint.Expression, value, ast) + ';', ''].join('\n');
}

function literalIdentity(node: ts.Node | undefined, uncertain?: () => void): ServiceIdentity {
  const result: ServiceIdentity = {};
  if (node && ts.isObjectLiteralExpression(node))
    for (const prop of node.properties) {
      if (!prop.name || (ts.isComputedPropertyName(prop.name) && !ts.isStringLiteralLike(prop.name.expression))) {
        uncertain?.();
        continue;
      }
      const key = propertyKey(prop.name);
      if (key !== 'identity' && key !== 'globalId') continue;
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
        uncertain?.();
        continue;
      }
      const value = resolveLiteral(ts.isPropertyAssignment(prop) ? prop.initializer : prop.name);
      if (ts.isStringLiteralLike(value)) result[key] = value.text;
      else uncertain?.();
    }
  return result;
}

export function planCode(
  from: string,
  to: string,
  inputs: Input[],
  items: Contribution[],
  report: Report,
  choices: { id: string; choice: { action: string; target?: string } }[],
  entry: string,
  hookName: string
) {
  const files = new Set(inputs.filter(i => i.hash).map(i => i.file));
  const sources = new Map<string, string>();
  const providers: Provider[] = [];
  const registered: Provider[] = [];
  const ports: Provider[] = [];
  const pending = new Set([...files].filter(file => /^(?:typescript\/)?api\//.test(file)));
  const ids = new Set<string>();
  for (const file of pending) {
    const match =
      /^(?:typescript\/)?api\/(services|controllers(?:\/webservice)?|policies|models)\/([A-Za-z][\w]*)\.(?:js|ts)$/.exec(
        file
      );
    const helper = /^typescript\/(?:lib|helpers)\/[\w/-]+\.ts$/.test(file);
    if (!match && !helper && file !== 'api/bootstrap.js') continue;
    const kind = match ? kinds[match[1] as keyof typeof kinds] : helper ? 'Helper' : 'Bootstrap';
    const name = match?.[2] ?? path.basename(file, path.extname(file));
    const target = 'src/' + file.replace(/^typescript\//, '').replace(/\.js$/, '.ts');
    const provider: Provider = { file, kind, target, name, methods: [] };
    // Policy shims destructure the export into a local JS binding.
    if (
      kind === 'Policies' &&
      ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, name).scan() !==
        ts.SyntaxKind.Identifier
    )
      report(file, 'INVALID_POLICY_NAME');
    if (ids.has(target.toLowerCase()) || name in Object.prototype || (match && name.toLowerCase() === 'index')) {
      report(file, 'CODE_COLLISION');
      continue;
    }
    ids.add(target.toLowerCase());
    const ast = ts.createSourceFile(file, fs.readFileSync(path.join(from, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const item = items.find(c => c.file === file);
    if (!item) continue;
    const id = hash(json([file, item.subject]) + '0').slice(0, 20);
    const port = choices.find(d => d.id === id && d.choice.action === 'manual')?.choice.target;
    for (const ref of item.dependencies) {
      const child = resolveLocal(files, file, ref);
      if (child && /^typescript\/(lib|helpers)\//.test(child)) pending.add(child);
    }
    let expected: string[] | undefined;
    if (match) {
      const identity = literalIdentity(defaultExport(ast));
      if (kind === 'Services' || kind.endsWith('Controllers')) expected = publicMethods(ast, identity);
      else
        for (const statement of ast.statements) {
          if (
            ts.isExpressionStatement(statement) &&
            ts.isBinaryExpression(statement.expression) &&
            statement.expression.left.getText() === 'module.exports'
          )
            Object.assign(identity, literalIdentity(statement.expression.right));
        }
      if (Object.keys(identity).length) provider.serviceIdentity = identity;
      registered.push(provider);
    }
    if (port && /^src\/ports\/[A-Za-z][\w-]*\.ts$/.test(port)) {
      provider.target = port;
      provider.manual = id;
      const source = ts.createSourceFile(
        port,
        fs.readFileSync(path.join(to, port), 'utf8'),
        ts.ScriptTarget.Latest,
        true
      );
      if (credentialInCode(source)) report(port, 'SECRET_REVIEW');
      const exp = defaultExport(source);
      if (exp && ts.isObjectLiteralExpression(exp)) {
        for (const prop of exp.properties) {
          const fn = ts.isPropertyAssignment(prop) ? prop.initializer : prop;
          if (prop.name && ts.isIdentifier(prop.name) && implemented(fn)) provider.methods.push(prop.name.text);
          else if (ts.isMethodDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
            report(port, 'PORT_METHOD_REVIEW');
        }
      }
      if (match) {
        let uncertain = false;
        const metadata = literalIdentity(exp, () => {
          uncertain = true;
        });
        if (uncertain) report(file, collisionCode(provider));
        ports.push({ ...provider, serviceIdentity: metadata });
      }
      if (['Services', 'Controllers', 'WebserviceControllers'].includes(kind)) {
        if (!expected || expected.some(method => !provider.methods.includes(method)))
          report(file, 'PORT_METHOD_REVIEW');
      }
      if (
        !exp ||
        (kind === 'Bootstrap' && !asyncLifecycle(exp, 0)) ||
        (['Services', 'Controllers', 'WebserviceControllers'].includes(kind) && !provider.methods.length) ||
        (kind === 'Models' && (!ts.isObjectLiteralExpression(exp) || !exp.properties.length)) ||
        (['Policies', 'Helper'].includes(kind) && !implemented(exp))
      )
        report(port, 'PORT_EXPORT_REVIEW');
    } else {
      diagnostics(ast, report);
      const source = automatic(ast, provider, files, child => pending.add(child));
      if (!source) {
        report(file, 'CODE_PORT_REQUIRED');
        continue;
      }
      sources.set(target, source);
    }
    item.target = provider.target;
    if (kind !== 'Helper') item.registration = 'registerRedbox' + kind;
    providers.push(provider);
  }
  // Each shim needs a distinct module instance. Node caches a manual port
  // by path, and include-all writes identity and globalId onto its export.
  const targets = new Map<string, Provider>();
  const shared = new Set<Provider>();
  for (const p of ports) {
    const previous = targets.get(p.target);
    if (previous) shared.add(previous).add(p);
    else targets.set(p.target, p);
  }
  for (const p of shared) report(p.file, 'SHARED_PROVIDER_PORT');
  const conflicts = providerCollisions(registered);
  if (ports.length)
    for (const p of providerCollisions([...registered.filter(p => !p.manual), ...ports]))
      conflicts.add(registered.find(source => source.file === p.file)!);
  for (const p of conflicts) report(p.file, collisionCode(p));
  const graph = new Map<string, string[]>();
  for (const p of providers) {
    if (p.manual) continue;
    const dependencies: string[] = [];
    graph.set(p.file, dependencies);
    for (const ref of items.find(i => i.file === p.file)?.dependencies ?? []) {
      const child = resolveLocal(files, p.file, ref);
      if (!child || !providers.some(other => other.file === child && !other.manual))
        report(p.file, 'CODE_IMPORT_REVIEW');
      else dependencies.push(child);
    }
  }
  // A cycle can turn a CommonJS default import into a partial export.
  const active = new Set<string>();
  const done = new Set<string>();
  function check(file: string) {
    if (done.has(file)) return;
    if (active.has(file)) return report(file, 'CODE_IMPORT_CYCLE');
    active.add(file);
    for (const child of graph.get(file) ?? []) check(child);
    active.delete(file);
    done.add(file);
  }
  for (const file of graph.keys()) check(file);
  const init = items.find(c => c.file === entry && c.subject === 'initialize');
  if (init) {
    const id = hash(json([entry, init.subject]) + '0').slice(0, 20);
    const port = choices.find(d => d.id === id && d.choice.action === 'manual')?.choice.target;
    const events = initializer(fs.readFileSync(path.join(from, entry), 'utf8'), hookName);
    if (events && port && /^src\/ports\/[A-Za-z][\w-]*\.ts$/.test(port)) {
      const source = ts.createSourceFile(
        port,
        fs.readFileSync(path.join(to, port), 'utf8'),
        ts.ScriptTarget.Latest,
        true
      );
      if (credentialInCode(source)) report(port, 'SECRET_REVIEW');
      const exp = defaultExport(source);
      if (!exp || !asyncLifecycle(exp, 1)) report(port, 'PORT_EXPORT_REVIEW');
      providers.push({
        file: entry,
        target: port,
        manual: id,
        kind: 'Initialize',
        name: 'initialize',
        methods: [],
        events,
      });
      init.target = port;
      init.registration = 'initialize';
    }
  }
  return { sources, providers };
}

// Only accept a single initializer and one wait. The developer owns the
// callback body. Other lifecycle phases or dynamic waits remain unresolved.
export function initializer(source: string, hookName: string) {
  const ast = ts.createSourceFile('index.js', source, ts.ScriptTarget.Latest, true);
  const [statement] = ast.statements;
  if (ast.statements.length !== 1 || !ts.isExpressionStatement(statement)) return;
  const exp = statement.expression;
  if (
    !ts.isBinaryExpression(exp) ||
    exp.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    exp.left.getText() !== 'module.exports' ||
    !ts.isFunctionExpression(exp.right) ||
    exp.right.parameters.length !== 1 ||
    exp.right.parameters[0].getText() !== 'sails' ||
    exp.right.body.statements.length !== 1
  )
    return;
  const ret = exp.right.body.statements[0];
  if (
    !ts.isReturnStatement(ret) ||
    !ret.expression ||
    !ts.isObjectLiteralExpression(ret.expression) ||
    ret.expression.properties.length !== 1
  )
    return;
  const prop = ret.expression.properties[0];
  if (prop.name?.getText() !== 'initialize') return;
  const fn = ts.isPropertyAssignment(prop) ? prop.initializer : prop;
  if (
    !(ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn)) ||
    !fn.body ||
    fn.body.statements.length !== 1 ||
    !ts.isExpressionStatement(fn.body.statements[0])
  )
    return;
  const call = fn.body.statements[0].expression;
  if (!ts.isCallExpression(call) || call.expression.getText() !== 'sails.after' || call.arguments.length !== 2) return;
  let waits = 0;
  function count(node: ts.Node) {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'after') waits++;
    ts.forEachChild(node, count);
  }
  count(ast);
  if (waits !== 1) return;
  const arg = call.arguments[0];
  const events = (ts.isArrayLiteralExpression(arg) ? [...arg.elements] : [arg]).map(e =>
    ts.isStringLiteral(e) ? e.text : ''
  );
  // Built-in Sails providers have no dependency on the migrating hook.
  if (
    !events.length ||
    events.some(
      e => !/^hook:(orm|http|policies|views|services):loaded$/.test(e) || e === 'hook:' + hookName + ':loaded'
    )
  )
    return;
  return events;
}
