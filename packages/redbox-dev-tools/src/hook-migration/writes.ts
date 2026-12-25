import * as ts from 'typescript';
import { toPath } from 'lodash';
import { literalText, memberPath, resolveLiteral } from './bindings';

interface Write {
  node: ts.Node;
  names: Set<string>;
  arrays: Set<ts.ArrayLiteralExpression>;
  imports: Set<string>;
  argumentImports?: Set<string>;
  config: Set<ConfigPath>;
  fields: boolean;
  mutator: boolean;
}

// Keep lodash strings distinct until the effective config is known: an own
// key containing dots takes precedence over parsing the string as a path.
export type ConfigPath = (string | undefined | { lodash: string })[];
interface Analysis {
  writes: Write[];
  leaves: Set<ts.Identifier>;
  configPaths: (expr: ts.Expression) => ConfigPath[];
}
const cache = new WeakMap<ts.SourceFile, Analysis>();
export function destructuredLeaves(ast: ts.SourceFile) { return analyze(ast).leaves; }
export function writesOf(ast: ts.SourceFile) { return analyze(ast).writes; }
export function configPaths(expr: ts.Expression) { return analyze(expr.getSourceFile()).configPaths(expr); }
export const configReaders = new Set(['_.get', '_.has', '_.result']);
const pure = new Set(['require', 'Array.isArray', 'Object.keys', '_.cloneDeep', '_.concat', '_.clone', ...configReaders]);

// Index every possible source before resolving writes. Branches, destructuring
// and aliases can share a root even when no single literal initializer exists.
// Union possible bindings conservatively rather than executing control flow.
function analyze(ast: ts.SourceFile): Analysis {
  const cached = cache.get(ast);
  if (cached) return cached;
  // Rest creates a shallow copy. Array rest also offsets the source index.
  type Rest = 'object' | number;
  const sources = new Map<string, { value: ts.Expression; path: string[]; rest?: Rest }[]>();
  const writes: Write[] = [];
  const leaves = new Set<ts.Identifier>();
  const pending: (() => void)[] = [];
  function property(name: ts.PropertyName) {
    if (ts.isComputedPropertyName(name)) return literalText(name.expression) ?? '';
    return name.text;
  }
  function bind(name: ts.Node, value: ts.Expression, path: string[] = [], rest?: Rest) {
    if (ts.isIdentifier(name)) {
      if (path.length) leaves.add(name);
      const values = sources.get(name.text) ?? [];
      values.push({ value, path, rest });
      sources.set(name.text, values);
    } else if (ts.isBindingElement(name)) {
      const key = name.propertyName ?? (ts.isIdentifier(name.name) ? name.name : undefined);
      bind(name.name, value, key && !name.dotDotDotToken && ts.isObjectBindingPattern(name.parent)
        ? [...path, property(key)] : path, name.dotDotDotToken && ts.isObjectBindingPattern(name.parent) ? 'object' : rest);
      if (name.initializer) bind(name.name, name.initializer);
    } else if (ts.isArrayBindingPattern(name) || ts.isObjectBindingPattern(name) || ts.isArrayLiteralExpression(name)) {
      name.elements.forEach((element, i) => {
        const index = i + (typeof rest === 'number' ? rest : 0);
        if (ts.isObjectBindingPattern(name)) bind(element, value, path);
        else if ((ts.isBindingElement(element) && element.dotDotDotToken) || ts.isSpreadElement(element))
          bind(element, value, path, index);
        else bind(element, value, [...path, String(index)]);
      });
    } else if (ts.isObjectLiteralExpression(name)) {
      for (const p of name.properties) {
        if (ts.isPropertyAssignment(p)) bind(p.initializer, value, [...path, property(p.name)]);
        if (ts.isShorthandPropertyAssignment(p)) bind(p.name, value, [...path, p.name.text]);
        if (ts.isSpreadAssignment(p)) bind(p.expression, value, path, 'object');
      }
    } else if (ts.isSpreadElement(name)) bind(name.expression, value, path, rest);
  }
  // Resolve the same property paths for both readers and writers. Only writes
  // need to follow objects passed through calls or embedded in containers.
  function resolve(targets: ts.Expression[], write?: Write) {
    const pathsFound: ConfigPath[] = [];
    const seen = new Map<ts.Node, Set<string>>();
    const active = new Set<ts.Expression>();
    function trace(expr: ts.Expression, path: ConfigPath = []) {
      if (active.has(expr)) return;
      active.add(expr);
      follow(expr, path);
      active.delete(expr);
    }
    function sharedValue(path: ConfigPath) {
      return !write || path.length > 1 || ts.isCallExpression(write.node);
    }
    function follow(expr: ts.Expression, path: ConfigPath = []) {
      const key = JSON.stringify(path);
      const paths = seen.get(expr) ?? new Set<string>();
      if (paths.has(key)) return;
      paths.add(key);
      seen.set(expr, paths);
      if (ts.isIdentifier(expr)) {
        if (expr.text === 'sails') {
          const [first, ...rest] = path;
          const [root, ...keys] = typeof first === 'object' ? [...toPath(first.lodash), ...rest] : path;
          if (root === 'config') {
            pathsFound.push(keys);
            write?.config.add(keys);
          }
        }
        write?.names.add(expr.text);
        for (const source of sources.get(expr.text) ?? []) {
          if (source.rest !== undefined && !sharedValue(path)) continue;
          const tail = typeof source.rest === 'number' && typeof path[0] === 'string' && /^\d+$/.test(path[0])
            ? [String(source.rest + Number(path[0])), ...path.slice(1)] : path;
          trace(source.value, [...source.path, ...tail]);
        }
      } else if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
        const part = ts.isPropertyAccessExpression(expr) ? expr.name.text : literalText(expr.argumentExpression);
        trace(expr.expression, [part, ...path]);
      } else if (ts.isConditionalExpression(expr)) {
        trace(expr.whenTrue, path);
        trace(expr.whenFalse, path);
      } else if (ts.isBinaryExpression(expr)) {
        trace(expr.left, path);
        trace(expr.right, path);
      } else if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) ||
          ts.isSpreadElement(expr) || ts.isAwaitExpression(expr)) trace(expr.expression, path);
      else if (ts.isCallExpression(expr) && configReaders.has(expr.expression.getText()) && expr.arguments[1]) {
        const arg = resolveLiteral(expr.arguments[1]);
        const keys: ConfigPath = ts.isArrayLiteralExpression(arg) && !writes.some(w => w.arrays.has(arg))
          ? arg.elements.map(literalText) : ts.isStringLiteralLike(arg) ? [{ lodash: arg.text }] : [undefined];
        trace(expr.arguments[0], [...keys, ...path]);
      } else if (ts.isCallExpression(expr) && ['_.clone', '_.cloneDeep'].includes(expr.expression.getText())) {
        // Shallow copies share nested values, but their own properties are independent.
        if (expr.arguments[0] && (!write || (sharedValue(path) && expr.expression.getText() === '_.clone'))) {
          trace(expr.arguments[0], path);
        }
      } else if (ts.isCallExpression(expr) && expr.expression.getText() === 'Object.assign') {
        for (const [i, source] of expr.arguments.entries()) {
          if (i === 0 || sharedValue(path)) trace(source, path);
        }
      } else if (!write && ts.isObjectLiteralExpression(expr)) {
        for (const prop of expr.properties) if (ts.isSpreadAssignment(prop)) trace(prop.expression, path);
      } else if (!write) return;
      else if (ts.isCallExpression(expr)) {
        if (expr.expression.getText() === 'require' && expr.arguments[0]) {
          const ref = literalText(expr.arguments[0]);
          if (ref) write.imports.add(ref);
        } else {
          expr.arguments.forEach(arg => trace(arg));
          if (ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)) trace(expr.expression.expression);
        }
      } else if (ts.isArrayLiteralExpression(expr)) {
        write.arrays.add(expr);
        if (!sharedValue(path)) return;
        // A spread can change every subsequent index. Keep possible matches
        // after it, but never follow siblings of a known literal index.
        const [index, ...tail] = path;
        let shifted = false;
        for (const [i, item] of expr.elements.entries()) {
          if (ts.isSpreadElement(item)) {
            if (typeof index === 'string' && Number(index) < i && !shifted) break;
            trace(item.expression, path.length ? [undefined, ...tail] : []);
            shifted = true;
          } else if (shifted || typeof index !== 'string' || index === String(i)) trace(item, tail);
        }
      } else if (ts.isObjectLiteralExpression(expr)) {
        if (!sharedValue(path)) return;
        const [key, ...tail] = path;
        for (const p of [...expr.properties].reverse()) {
          if (ts.isSpreadAssignment(p)) { trace(p.expression, path); continue; }
          if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
          const name = property(p.name);
          if (typeof key === 'string' && name && name !== key) continue;
          trace(ts.isPropertyAssignment(p) ? p.initializer : p.name, tail);
          if (name && name === key) break;
        }
      } else if (ts.isStringLiteralLike(expr) && ts.isImportDeclaration(expr.parent)) write.imports.add(expr.text);
    }
    for (const target of targets) trace(target);
    return pathsFound;
  }
  function record(node: ts.Node, targets: ts.Expression[], mutator = false, fields = false) {
    const write: Write = { node, arrays: new Set(), names: new Set(), imports: new Set(), config: new Set(), fields, mutator };
    writes.push(write);
    pending.push(() => {
      for (const target of targets) {
        const parts = memberPath(target);
        if (!['module', 'exports'].includes(parts[0] ?? '') && parts.some(k => k === 'forms' || k === 'fields')) write.fields = true;
      }
      // Keep argument origins separate from a method's receiver. A provider
      // call can accept imported configuration, including through aliases.
      if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
        resolve(targets.slice(0, -1), write);
        write.argumentImports = new Set(write.imports);
        resolve(targets.slice(-1), write);
      } else resolve(targets, write);
    });
  }
  // Destructuring rebinds local names. Only member targets write through
  // the previous binding, e.g. ({ value: settings.flag } = input).
  function assignmentTargets(left: ts.Expression): ts.Expression[] {
    if (ts.isIdentifier(left)) return [];
    if (ts.isArrayLiteralExpression(left)) return left.elements.flatMap(assignmentTargets);
    if (ts.isObjectLiteralExpression(left)) return left.properties.flatMap(p =>
      ts.isPropertyAssignment(p) ? assignmentTargets(p.initializer) :
        ts.isSpreadAssignment(p) ? assignmentTargets(p.expression) : []);
    if (ts.isSpreadElement(left) || ts.isParenthesizedExpression(left)) return assignmentTargets(left.expression);
    if (ts.isBinaryExpression(left)) return assignmentTargets(left.left);
    return [left];
  }
  function visit(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer) bind(node.name, node.initializer);
    if (ts.isForOfStatement(node)) {
      if (ts.isVariableDeclarationList(node.initializer)) {
        for (const decl of node.initializer.declarations) bind(decl.name, node.expression);
      } else bind(node.initializer, node.expression);
    }
    if (ts.isImportDeclaration(node) && node.importClause) {
      const { name, namedBindings } = node.importClause;
      if (name) bind(name, node.moduleSpecifier);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) bind(namedBindings.name, node.moduleSpecifier);
      if (namedBindings && ts.isNamedImports(namedBindings)) for (const item of namedBindings.elements) bind(item.name, node.moduleSpecifier);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      bind(node.left, node.right);
      record(node, assignmentTargets(node.left));
    }
    if (ts.isDeleteExpression(node)) record(node, [node.expression]);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) record(node, [node.operand]);
    if (ts.isCallExpression(node)) {
      const method = memberPath(node.expression).at(-1);
      if (!pure.has(node.expression.getText()) && method !== 'mergeHookConfig') {
        const targets = node.expression.getText() === 'Object.assign' ? node.arguments.slice(0, 1) : [...node.arguments];
        if (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression)) targets.push(node.expression.expression);
        const mutator = !!method && /^(push|pop|shift|unshift|splice|sort|reverse|copyWithin|fill|set|unset|merge|mergeWith|remove|assign|defineProperty|defineProperties)$/.test(method);
        record(node, targets, mutator, !!node.arguments[1] && /\b(forms|fields)\b/.test(literalText(node.arguments[1]) ?? ''));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  pending.forEach(resolve => resolve());
  const analysis: Analysis = { writes, leaves, configPaths: expr => resolve([expr]) };
  cache.set(ast, analysis);
  return analysis;
}
