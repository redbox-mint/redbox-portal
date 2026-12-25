import * as ts from 'typescript';

// A reassigned alias can point to more than one module. Never use its first
// initializer as definitive evidence. Cache per AST to keep repeated lookups cheap.
const writes = new WeakMap<ts.Node, Set<string>>();
function writtenNames(scope: ts.Node): Set<string> {
  const cached = writes.get(scope);
  if (cached) return cached;
  const names = new Set<string>();
  const declarations = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (declarations.has(node.name.text)) names.add(node.name.text);
      declarations.add(node.name.text);
    }
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      names.add(node.left.text);
    }
    if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) && ts.isIdentifier(node.operand) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) names.add(node.operand.text);
    ts.forEachChild(node, visit);
  }
  visit(scope);
  writes.set(scope, names);
  return names;
}


// Module-level function declarations are hoisted, including declarations
// after module.exports. A reassignment makes the shorthand ambiguous.
export function localFunction(name: ts.Identifier) {
  const source = name.getSourceFile();
  if (writtenNames(source).has(name.text)) return false;
  const value = resolveLiteral(name);
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value)) return true;
  return source.statements.some(statement => ts.isFunctionDeclaration(statement) &&
    statement.name?.text === name.text && !!statement.body);
}

// Follow lexical aliases only when they have a single known initializer.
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
        if (!binding.initializer || binding.end > node.pos) return node;
        if (!(stmt.declarationList.flags & ts.NodeFlags.Const) && writtenNames(scope).has(node.text)) return node;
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
