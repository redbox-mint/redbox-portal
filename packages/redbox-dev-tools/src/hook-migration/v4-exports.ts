import * as ts from 'typescript';
import { resolveLiteral } from './bindings';

// Own prototype methods captured from v4.6.1 core/src/Core{Controller,Service}.ts.
// Only explicitly requested inherited methods belong to the hook contract.
const bases = {
  Controller: [
    'processDynamicImports',
    'onDynamicImportsCompleted',
    'exports',
    '_handleRequest',
    'index',
    '_getResolvedView',
    '_getResolvedLayout',
    'sendView',
    'respond',
    'isAjax',
    'ajaxOk',
    'ajaxFail',
    'apiFail',
    'apiRespond',
    'ajaxRespond',
    'getNg2Apps',
  ],
  Service: [
    'getObservable',
    'exec',
    'processDynamicImports',
    'onDynamicImportsCompleted',
    'exports',
    'metTriggerCondition',
    'sleep',
    'convertToType',
  ],
};

function inheritedMethods(cls: ts.ClassDeclaration): string[] {
  const base = cls.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0].expression;
  if (
    !base ||
    !ts.isPropertyAccessExpression(base) ||
    !ts.isPropertyAccessExpression(base.expression) ||
    base.expression.name.text !== 'Core' ||
    !ts.isIdentifier(base.expression.expression)
  )
    return [];
  const name = base.name.text;
  if (name !== 'Controller' && name !== 'Service') return [];
  const alias = base.expression.expression.text;
  for (const statement of cls.getSourceFile().statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== '@researchdatabox/redbox-core-types'
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some(el => el.name.text === alias && (el.propertyName ?? el.name).text === name + 's')
    )
      return bases[name];
  }
  return [];
}

export function v4Exports(cls: ts.ClassDeclaration) {
  const decorated = ts
    .getDecorators(cls)
    ?.some(d => ts.isIdentifier(d.expression) && d.expression.text === 'PopulateExportedMethods');
  const prototype: string[] = [];
  const fields: string[] = [];
  let explicit: string[] | undefined;
  for (const member of cls.members) {
    if (!ts.isMethodDeclaration(member) && !ts.isPropertyDeclaration(member)) continue;
    if (ts.isPrivateIdentifier(member.name) || member.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword))
      continue;
    if (!ts.isIdentifier(member.name) && !ts.isStringLiteralLike(member.name)) return;
    const name = member.name.text;
    if (ts.isMethodDeclaration(member) && member.body) prototype.push(name);
    if (
      ts.isPropertyDeclaration(member) &&
      member.initializer &&
      (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))
    )
      fields.push(name);
    if (ts.isPropertyDeclaration(member) && name === '_exportedMethods') {
      const list = member.initializer && resolveLiteral(member.initializer);
      if (explicit || !list || !ts.isArrayLiteralExpression(list)) return;
      explicit = [];
      for (const item of list.elements) {
        if (!ts.isStringLiteralLike(item)) return;
        explicit.push(item.text);
      }
    }
  }
  let selected = explicit ?? [];
  for (const ctor of cls.members.filter(ts.isConstructorDeclaration)) {
    for (const stmt of ctor.body?.statements ?? []) {
      if (
        ts.isVariableStatement(stmt) &&
        stmt.declarationList.declarations.every(d => d.initializer?.kind === ts.SyntaxKind.ThisKeyword)
      )
        continue;
      if (!ts.isExpressionStatement(stmt)) return;
      const expr = stmt.expression;
      if (ts.isCallExpression(expr)) {
        if (
          expr.expression.kind === ts.SyntaxKind.SuperKeyword ||
          /^sails\.(on|after|log\.\w+)$/.test(expr.expression.getText())
        )
          continue;
        if (!/^this\._exportedMethods\.(push|unshift)$/.test(expr.expression.getText())) return;
        const args = [];
        for (const arg of expr.arguments) {
          if (!ts.isStringLiteralLike(arg)) return;
          args.push(arg.text);
        }
        if (expr.expression.getText().endsWith('.push')) selected.push(...args);
        else selected.unshift(...args);
      } else if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (expr.left.getText() === 'this._exportedMethods') {
          if (!ts.isArrayLiteralExpression(expr.right)) return;
          const names = [];
          for (const item of expr.right.elements) {
            if (!ts.isStringLiteralLike(item)) return;
            names.push(item.text);
          }
          selected = names;
        } else if (!ts.isStringLiteralLike(expr.right) || expr.left.getText() !== 'this.logHeader') return;
      } else return;
    }
  }
  // The decorator replaces the instance list after the constructor runs.
  if (decorated) selected = prototype.filter(name => name !== 'constructor');
  const methods = new Set([...prototype, ...fields, ...inheritedMethods(cls), 'exports']);
  if (selected.some(name => !methods.has(name) && typeof Reflect.get(Object.prototype, name) !== 'function')) return;
  // Core binds defaults first. Only explicitly selected names survive.
  const ordered = ['_config', 'convertToType', ...selected];
  return [...new Set(ordered)].filter(name => selected.includes(name) && (!name.startsWith('_') || name === '_config'));
}
