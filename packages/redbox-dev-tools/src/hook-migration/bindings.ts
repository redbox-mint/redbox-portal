import * as ts from 'typescript';

// Follow lexical const aliases only. Stop at shadowed, ambiguous or cyclic bindings.
export function resolveLiteral(node: ts.Expression, seen = new Set<ts.Node>()): ts.Expression {
  if (seen.has(node)) return node;
  seen.add(node);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return resolveLiteral(node.expression, seen);
  if (!ts.isIdentifier(node)) return node;
  for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(p => p.name.getText() === node.text)) break;
    if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue;
    for (const stmt of scope.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const binding of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(binding.name) || binding.name.text !== node.text) continue;
        if (!(stmt.declarationList.flags & ts.NodeFlags.Const) || !binding.initializer || binding.end > node.pos) return node;
        return resolveLiteral(binding.initializer, seen);
      }
    }
  }
  return node;
}

export function literalText(node: ts.Expression) {
  const value = resolveLiteral(node);
  return ts.isStringLiteralLike(value) || ts.isNumericLiteral(value) ? value.text : undefined;
}

export function memberPath(node: ts.Expression, seen = new Set<ts.Node>()): (string | undefined)[] {
  const current = resolveLiteral(node);
  if (seen.has(current)) return [undefined];
  seen.add(current);
  if (ts.isIdentifier(current)) return [current.text];
  if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    return [...memberPath(current.expression, seen),
      ts.isPropertyAccessExpression(current) ? current.name.text : literalText(current.argumentExpression)];
  }
  return [undefined];
}
