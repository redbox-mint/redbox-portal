import { Script } from 'node:vm';
import * as ts from 'typescript';

export interface ServiceIdentity {
  identity?: string;
  globalId?: string;
}

// Compile module-level declarations and writes in order. The VM handles object
// identity, aliases, replacements and overwrites. Only generated operations
// and JSON-quoted names enter it, never hook bodies, imports or shared globals.
export function commonJsExports(
  ast: ts.SourceFile,
  bound: (call: ts.CallExpression) => boolean,
  factory: (expr: ts.CallExpression) => string[] | undefined,
  identity: ServiceIdentity
): string[] | undefined {
  const code = [
    `"use strict";const module={exports:Object.create(null)},locals=Object.create(null);
    let exports=module.exports;const unknown=Symbol(),fn=()=>{};`,
  ];
  const local = (name: string) => (name === 'exports' ? 'exports' : 'locals[' + JSON.stringify(name) + ']');
  function key(name: ts.PropertyName) {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
    if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  }
  function value(expr: ts.Expression | ts.MethodDeclaration, field?: string): string {
    if (ts.isMethodDeclaration(expr) || ts.isFunctionExpression(expr) || ts.isArrowFunction(expr)) return 'fn';
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return value(expr.expression, field);
    if (ts.isIdentifier(expr)) return local(expr.text);
    if (expr.getText() === 'module.exports') return 'module.exports';
    if (ts.isCallExpression(expr)) {
      if (bound(expr)) return 'fn';
      const names = factory(expr);
      if (names) return 'Object.fromEntries(' + JSON.stringify(names) + '.map(k=>[k,fn]))';
      if (['require', 'util.promisify', 'promisify'].includes(expr.expression.getText())) return 'unknown';
      throw Error();
    }
    if (ts.isObjectLiteralExpression(expr)) {
      const entries = expr.properties.map(prop => {
        const name = prop.name && key(prop.name);
        if (!name) throw Error();
        const item = ts.isMethodDeclaration(prop)
          ? prop
          : ts.isPropertyAssignment(prop)
            ? prop.initializer
            : ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer
              ? prop.name
              : undefined;
        if (!item) throw Error();
        return '[' + JSON.stringify(name) + ',' + value(item, name) + ']';
      });
      return 'Object.fromEntries([' + entries.join(',') + '])';
    }
    if (ts.isStringLiteralLike(expr)) return JSON.stringify(expr.text);
    if (ts.isArrayLiteralExpression(expr) && expr.elements.every(ts.isStringLiteralLike)) return 'unknown';
    if (
      (field === 'sails' || field === '_config') &&
      [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.NullKeyword].includes(expr.kind)
    )
      return 'null';
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) return 'unknown';
    if (
      ts.isLiteralExpression(expr) ||
      [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.NullKeyword].includes(expr.kind)
    )
      return 'unknown';
    throw Error();
  }
  try {
    for (const stmt of ast.statements)
      if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) code.push(local(stmt.name.text) + '=fn;');
    for (const stmt of ast.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) {
            if (
              decl.initializer &&
              ts.isCallExpression(decl.initializer) &&
              decl.initializer.expression.getText() === 'require'
            )
              continue;
            return;
          }
          const init = decl.initializer;
          // Data templates have no callable surface. Never invoke interpolations.
          const rhs = !init || ts.isTemplateExpression(init) ? 'unknown' : value(init);
          code.push(local(decl.name.text) + '=' + rhs + ';');
        }
        continue;
      }
      if (
        ts.isImportDeclaration(stmt) ||
        ts.isModuleDeclaration(stmt) ||
        ts.isFunctionDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEmptyStatement(stmt)
      )
        continue;
      if (!ts.isExpressionStatement(stmt)) return;
      const expr = stmt.expression;
      if (ts.isStringLiteralLike(expr)) continue;
      if (ts.isCallExpression(expr) && expr.expression.getText() === 'require') continue;
      if (
        ts.isNewExpression(expr) &&
        expr.expression.getText() === 'URLSearchParams' &&
        expr.arguments?.every(arg => ts.isTemplateExpression(arg) || ts.isStringLiteralLike(arg))
      )
        continue;
      if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
      const { left, right } = expr;
      if (ts.isIdentifier(left) || left.getText() === 'module.exports') {
        code.push((ts.isIdentifier(left) ? local(left.text) : 'module.exports') + '=' + value(right) + ';');
        continue;
      }
      if (!ts.isPropertyAccessExpression(left) && !ts.isElementAccessExpression(left)) return;
      const owner = value(left.expression);
      const name = ts.isPropertyAccessExpression(left)
        ? left.name.text
        : ts.isStringLiteralLike(left.argumentExpression)
          ? left.argumentExpression.text
          : undefined;
      if (!name || name === '__proto__') return;
      if (
        name === 'Services' &&
        ts.isIdentifier(right) &&
        right.text === name &&
        ast.statements.some(s => ts.isModuleDeclaration(s) && s.name.text === name)
      )
        continue;
      code.push(owner + '[' + JSON.stringify(name) + ']=' + value(right, name) + ';');
    }
    code.push(`const out=module.exports;
      if (!out || typeof out!=='object')throw Error();
      const methods=[];
      for(const [key,item] of Object.entries(out)){
        if(typeof item==='function')methods.push(key);
        else if(key==='identity'||key==='globalId'){
          if(typeof item!=='string'||!/^[a-zA-Z_]\\w*$/.test(item))throw Error();
        } else if(!['sails','_config'].includes(key)||item===unknown||item===undefined)throw Error();
      }
      JSON.stringify({methods,identity:out.identity,globalId:out.globalId})`);
    const output = new Script(code.join('\n')).runInNewContext(Object.create(null), {
      timeout: 250,
      contextCodeGeneration: { strings: false, wasm: false },
    });
    const result = JSON.parse(output);
    if (result.identity) identity.identity = result.identity;
    if (result.globalId) identity.globalId = result.globalId;
    return result.methods.length ? result.methods : undefined;
  } catch {
    return;
  }
}
