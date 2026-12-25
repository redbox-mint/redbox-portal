import { resolveLiteral } from './bindings';
import * as ts from 'typescript';
import { credentialHeader, credentialPath } from './static-config';

export function credentialInCode(ast: ts.SourceFile) {
  function inspect(node: ts.Node): boolean {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && /^\s*(?:Bearer|Basic)\s+\S/i.test(node.text))
      return true;
    if (
      ts.isCallExpression(node) &&
      node.arguments.length >= 2 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      credentialHeader.test(node.arguments[0].text) &&
      ts.isStringLiteralLike(node.arguments[1])
    )
      return true;
    if (
      ts.isPropertyAssignment(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    ) {
      const name = ts.isBinaryExpression(node) ? node.left : node.name;
      const key = ts.isComputedPropertyName(name)
        ? name.expression
        : ts.isPropertyAccessExpression(name)
          ? name.name
          : ts.isElementAccessExpression(name)
            ? name.argumentExpression
            : name;
      const value = ts.isBinaryExpression(node) ? node.right : node.initializer;
      // Form authorization and session cookie objects are configuration, not HTTP header values.
      if (
        value &&
        !ts.isObjectLiteralExpression(value) &&
        (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
        (credentialHeader.test(key.text) || (ts.isStringLiteralLike(value) && credentialPath([key.text], value.text)))
      )
        return true;
    }
    return !!ts.forEachChild(node, inspect);
  }
  return inspect(ast);
}

export function implemented(fn: ts.Node) {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn) && !ts.isMethodDeclaration(fn)) return false;
  if (!fn.body) return false;
  if (!ts.isBlock(fn.body)) return fn.body.getText() !== 'undefined';
  return fn.body.statements.some(
    s =>
      !ts.isEmptyStatement(s) &&
      !ts.isThrowStatement(s) &&
      !(ts.isReturnStatement(s) && (!s.expression || s.expression.getText() === 'undefined')) &&
      !(ts.isExpressionStatement(s) && ts.isStringLiteralLike(s.expression))
  );
}

// Require an explicit public surface. Never infer that an opaque factory
// or dynamic export list contributed no methods.
export function publicMethods(ast: ts.SourceFile) {
  const methods = new Set<string>();
  let uncertain = false;
  function visit(node: ts.Node) {
    if (
      ts.isMethodDeclaration(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isPropertyDeclaration(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    ) {
      const name = ts.isBinaryExpression(node) ? node.left : node.name;
      const key = ts.isPropertyAccessExpression(name)
        ? name.name
        : ts.isElementAccessExpression(name)
          ? name.argumentExpression
          : ts.isComputedPropertyName(name)
            ? name.expression
            : name;
      const value = ts.isBinaryExpression(node) ? node.right : ts.isMethodDeclaration(node) ? node : node.initializer;
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
        if (key.text === '_exportedMethods') {
          const list = value && !ts.isMethodDeclaration(value) && resolveLiteral(value);
          if (!list || !ts.isArrayLiteralExpression(list)) uncertain = true;
          else
            for (const item of list.elements) {
              if (!ts.isStringLiteralLike(item)) uncertain = true;
              else methods.add(item.text);
            }
        } else if (value && !key.text.startsWith('_')) {
          const resolved = ts.isMethodDeclaration(value) ? value : resolveLiteral(value);
          if (
            ts.isMethodDeclaration(resolved) ||
            ts.isFunctionExpression(resolved) ||
            ts.isArrowFunction(resolved) ||
            (ts.isIdentifier(resolved) &&
              (ts.isPropertyAssignment(node) ||
                (ts.isBinaryExpression(node) && /^(?:module\.)?exports\./.test(node.left.getText()))))
          )
            methods.add(key.text);
        }
      } else uncertain = true;
    }
    if (ts.isSpreadAssignment(node) || ts.isShorthandPropertyAssignment(node)) uncertain = true;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return uncertain || !methods.size ? undefined : [...methods];
}
