import * as ts from 'typescript';
import { literalText, memberPath } from './bindings';

interface Write {
  node: ts.Node;
  names: Set<string>;
  imports: Set<string>;
  config: Set<string>;
  fields: boolean;
  mutator: boolean;
}

const cache = new WeakMap<ts.SourceFile, Write[]>();
const pure = new Set(['require', 'Array.isArray', 'Object.keys', '_.cloneDeep', '_.concat', '_.clone', '_.get', '_.has']);

// Index every possible source before resolving writes. Branches, destructuring
// and aliases can share a root even when no single literal initializer exists.
// Union possible bindings conservatively rather than executing control flow.
export function writesOf(ast: ts.SourceFile) {
  const cached = cache.get(ast);
  if (cached) return cached;
  const sources = new Map<string, ts.Expression[]>();
  const writes: Write[] = [];
  const pending: (() => void)[] = [];
  function bind(name: ts.Node, value: ts.Expression) {
    if (ts.isIdentifier(name)) {
      const values = sources.get(name.text) ?? [];
      values.push(value);
      sources.set(name.text, values);
    } else if (ts.isBindingElement(name)) {
      bind(name.name, value);
      if (name.initializer) bind(name.name, name.initializer);
    } else if (ts.isArrayBindingPattern(name) || ts.isObjectBindingPattern(name) || ts.isArrayLiteralExpression(name)) {
      for (const element of name.elements) bind(element, value);
    } else if (ts.isObjectLiteralExpression(name)) {
      for (const p of name.properties) {
        if (ts.isPropertyAssignment(p)) bind(p.initializer, value);
        if (ts.isShorthandPropertyAssignment(p)) bind(p.name, value);
        if (ts.isSpreadAssignment(p)) bind(p.expression, value);
      }
    } else if (ts.isSpreadElement(name)) bind(name.expression, value);
  }
  function record(node: ts.Node, targets: ts.Expression[], mutator = false, fields = false) {
    const write: Write = { node, names: new Set(), imports: new Set(), config: new Set(), fields, mutator };
    writes.push(write);
    const seen = new Set<ts.Node>();
    function trace(expr: ts.Expression) {
      if (seen.has(expr)) return;
      seen.add(expr);
      if (ts.isIdentifier(expr)) {
        write.names.add(expr.text);
        sources.get(expr.text)?.forEach(trace);
      } else if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
        const parts = memberPath(expr);
        if (parts[0] === 'sails' && parts[1] === 'config') {
          write.config.add(parts[2] ?? '');
          return;
        }
        trace(expr.expression);
      } else if (ts.isCallExpression(expr)) {
        if (expr.expression.getText() === 'require' && expr.arguments[0]) {
          const ref = literalText(expr.arguments[0]);
          if (ref) write.imports.add(ref);
        } else if (expr.expression.getText() !== '_.cloneDeep') {
          expr.arguments.forEach(trace);
          if (ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)) trace(expr.expression.expression);
        }
      } else if (ts.isConditionalExpression(expr)) {
        trace(expr.whenTrue);
        trace(expr.whenFalse);
      } else if (ts.isBinaryExpression(expr)) {
        trace(expr.left);
        trace(expr.right);
      } else if (ts.isArrayLiteralExpression(expr)) expr.elements.forEach(trace);
      else if (ts.isObjectLiteralExpression(expr)) {
        for (const p of expr.properties) {
          if (ts.isPropertyAssignment(p)) trace(p.initializer);
          if (ts.isShorthandPropertyAssignment(p)) trace(p.name);
          if (ts.isSpreadAssignment(p)) trace(p.expression);
        }
      } else if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) ||
          ts.isSpreadElement(expr) || ts.isAwaitExpression(expr)) trace(expr.expression);
      else if (ts.isStringLiteralLike(expr) && ts.isImportDeclaration(expr.parent)) write.imports.add(expr.text);
    }
    pending.push(() => {
      for (const target of targets) {
        const parts = memberPath(target);
        if (!['module', 'exports'].includes(parts[0] ?? '') && parts.some(k => k === 'forms' || k === 'fields')) write.fields = true;
        trace(target);
      }
    });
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
      record(node, ts.isIdentifier(node.left) ? [] : [node.left]);
    }
    if (ts.isDeleteExpression(node)) record(node, [node.expression]);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) record(node, [node.operand]);
    if (ts.isCallExpression(node)) {
      const method = memberPath(node.expression).at(-1);
      if (!pure.has(node.expression.getText()) && method !== 'mergeHookConfig') {
        const targets = [...node.arguments];
        if (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression)) targets.push(node.expression.expression);
        const mutator = !!method && /^(push|pop|shift|unshift|splice|sort|reverse|copyWithin|fill|set|unset|merge|mergeWith|remove|assign|defineProperty|defineProperties)$/.test(method);
        record(node, targets, mutator, !!node.arguments[1] && /\b(forms|fields)\b/.test(literalText(node.arguments[1]) ?? ''));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  pending.forEach(resolve => resolve());
  cache.set(ast, writes);
  return writes;
}
