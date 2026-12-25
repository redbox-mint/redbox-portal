import { Script } from 'node:vm';
import * as ts from 'typescript';
import { localFunction, resolveLiteral } from './bindings';

export interface ServiceIdentity {
  identity?: string;
  globalId?: string;
}

// Compile just the export operations. Only JSON-quoted keys and inert values
// enter the sandbox. No module initializers, dependency code or method bodies
// run during planning. Unsupported operations on an exported alias fail closed.
export function commonJsExports(
  ast: ts.SourceFile,
  target: ts.ObjectLiteralExpression,
  bound: (call: ts.CallExpression) => boolean,
  identity: ServiceIdentity
): string[] | undefined {
  const code = ['const module={exports:{}}, exports=module.exports, service=Object.create(null);'];
  const allowed = new Set<ts.Node>();
  const alias = (expr: ts.Expression) => resolveLiteral(expr) === target;
  function put(owner: string, key: string | undefined, expr: ts.Expression | ts.MethodDeclaration) {
    if (!key || key === '__proto__') return false;
    const value = ts.isMethodDeclaration(expr) ? expr : resolveLiteral(expr);
    let stub: string;
    if (
      ts.isMethodDeclaration(value) ||
      ts.isArrowFunction(value) ||
      ts.isFunctionExpression(value) ||
      (ts.isIdentifier(value) && localFunction(value)) ||
      (ts.isCallExpression(value) && bound(value))
    )
      stub = 'function(){}';
    else if (
      (key === 'identity' || key === 'globalId') &&
      ts.isStringLiteralLike(value) &&
      /^[a-zA-Z_]\w*$/.test(value.text)
    )
      stub = JSON.stringify(value.text);
    else if (
      (key === 'sails' || key === '_config') &&
      (ts.isObjectLiteralExpression(value) ||
        ts.isStringLiteralLike(value) ||
        value.kind === ts.SyntaxKind.FalseKeyword ||
        value.kind === ts.SyntaxKind.TrueKeyword ||
        value.kind === ts.SyntaxKind.NullKeyword)
    )
      stub = 'null';
    else return false;
    code.push(owner + '[' + JSON.stringify(key) + ']=' + stub + ';');
    return true;
  }
  for (const prop of target.properties) {
    if (!prop.name || (!ts.isIdentifier(prop.name) && !ts.isStringLiteralLike(prop.name))) return;
    const value = ts.isMethodDeclaration(prop)
      ? prop
      : ts.isPropertyAssignment(prop)
        ? prop.initializer
        : ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer
          ? prop.name
          : undefined;
    if (!value || !put('service', prop.name.text, value)) return;
  }
  let exported = false;
  for (const stmt of ast.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations)
        if (ts.isIdentifier(decl.name) && decl.initializer && alias(decl.initializer)) allowed.add(decl.initializer);
    }
    if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) continue;
    const { left, right, operatorToken } = stmt.expression;
    if (operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    if (left.getText() === 'module.exports') {
      if (exported || !alias(right)) return;
      exported = true;
      allowed.add(right);
      allowed.add(left);
      code.push('module.exports=service;');
    } else if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
      const receiver = left.expression;
      const owner = alias(receiver)
        ? 'service'
        : ['exports', 'module.exports'].find(name => name === receiver.getText());
      if (!owner) continue;
      const name = ts.isPropertyAccessExpression(left)
        ? left.name.text
        : ts.isStringLiteralLike(left.argumentExpression)
          ? left.argumentExpression.text
          : undefined;
      if (!put(owner, name, right)) return;
      allowed.add(receiver);
    }
  }
  function unsupported(node: ts.Node): boolean {
    if (allowed.has(node)) return false;
    if (ts.isIdentifier(node) && alias(node)) return true;
    if (ts.isPropertyAccessExpression(node) && node.getText() === 'module.exports') return true;
    return !!ts.forEachChild(node, unsupported);
  }
  if (!exported || unsupported(ast)) return;
  code.push(`JSON.stringify({methods:Object.keys(module.exports).filter(k=>typeof module.exports[k]==='function'),
    identity:module.exports.identity,globalId:module.exports.globalId})`);
  try {
    const output = new Script(code.join('\n')).runInNewContext(Object.create(null), {
      timeout: 250,
      contextCodeGeneration: { strings: false, wasm: false },
    });
    const result = JSON.parse(output);
    if (result.identity) identity.identity = result.identity;
    if (result.globalId) identity.globalId = result.globalId;
    return result.methods;
  } catch {
    return;
  }
}
