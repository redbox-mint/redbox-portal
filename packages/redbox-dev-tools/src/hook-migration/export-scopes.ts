import * as ts from 'typescript';
import { memberPath } from './bindings';

// Index the consumers of each expression, including named helpers used by
// several exports. Unknown or escaping statements retain file-level review.
export function exportScopes(ast: ts.SourceFile) {
  const bindings = new Map<string, ts.Node[]>();
  const scopes = new WeakMap<ts.Node, string[][]>();
  function bind(name: string, node: ts.Node) {
    const values = bindings.get(name) ?? [];
    values.push(node);
    bindings.set(name, values);
  }
  for (const stmt of ast.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) bind(stmt.name.text, stmt);
    if (ts.isVariableStatement(stmt)) for (const decl of stmt.declarationList.declarations)
      if (decl.initializer && ts.isIdentifier(decl.name)) bind(decl.name.text, decl.initializer);
  }
  const active = new Set<ts.Node>();
  function index(node: ts.Node, path: string[], literal: boolean) {
    if (active.has(node)) return;
    const paths = scopes.get(node) ?? [];
    if (paths.some(p => p === path)) return;
    paths.push(path);
    scopes.set(node, paths);
    active.add(node);
    if (literal && ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if ((ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
            (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) || ts.isNumericLiteral(prop.name)))
          index(ts.isPropertyAssignment(prop) ? prop.initializer : prop.name, [...path, prop.name.text], true);
        else index(prop, path, false);
      }
    } else {
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
          !(ts.isPropertyAssignment(node.parent) && node.parent.name === node))
        for (const source of bindings.get(node.text) ?? []) index(source, path, literal);
      ts.forEachChild(node, child => index(child, path, false));
    }
    active.delete(node);
  }
  for (const stmt of ast.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression) ||
        stmt.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    const parts = memberPath(stmt.expression.left);
    if (parts[0] === 'module') parts.shift();
    if (parts.shift() === 'exports' && parts.every((key): key is string => key !== undefined))
      index(stmt.expression.right, parts, true);
  }
  return (node: ts.Node) => scopes.get(node);
}
