import { memberPath, resolveLiteral } from './bindings';
import * as ts from 'typescript';
import { credentialHeader, credentialPath, isDiscoveryList } from './static-config';

// Follow only expressions that contribute to a credential value. Lookup keys,
// encoding arguments and conditions describe how to obtain it.
const encoders = new Set([
  'Buffer.from',
  'String',
  'atob',
  'decodeURI',
  'decodeURIComponent',
  'btoa',
  'encodeURIComponent',
  'encodeURI',
  'window.btoa',
  'globalThis.btoa',
  'globalThis.encodeURIComponent',
]);
// Only the receiver supplies output characters for these transformations.
const receiverOnly = new Set([
  'trim',
  'trimStart',
  'trimEnd',
  'trimLeft',
  'trimRight',
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
  'toString',
  'valueOf',
  'slice',
  'substring',
  'substr',
  'normalize',
  'repeat',
  'charAt',
  'at',
  'toWellFormed',
]);

function stringValue(node: ts.Expression) {
  const value = resolveLiteral(node);
  return ts.isStringLiteralLike(value) ? value.text : undefined;
}

export function propertyKey(name: ts.PropertyName) {
  if (!ts.isComputedPropertyName(name))
    return ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : undefined;
  const key = name.expression;
  return stringValue(key) ?? (ts.isIdentifier(key) || ts.isNumericLiteral(key) ? key.text : undefined);
}

const scheme = /^(?:Basic|Bearer|Token|Digest|Negotiate|OAuth|DPoP|ApiKey|AWS4-HMAC-SHA256)\s+$/i;

export function credentialExpression(keys: string[], expression: ts.Expression, extra?: (literal: string) => boolean) {
  const header = credentialHeader.test(keys.at(-1) ?? '');
  const path = header ? ['headers', keys.at(-1)!] : keys;
  const active = new Set<ts.Node>();
  function literal(text: string | undefined, before: boolean, after: boolean) {
    if (!text) return false;
    if ((!before && scheme.test(text)) || (before && after && text === ':')) return false;
    return credentialPath(path, text) || !!extra?.(text);
  }
  function check(expr: ts.Expression, before = false, after = false): boolean {
    const value = resolveLiteral(expr);
    if (active.has(value)) return false;
    active.add(value);
    try {
      const branch = (child: ts.Expression) => check(child, before, after);
      if (ts.isCallExpression(value)) {
        // Keep the syntactic name when a CommonJS binding resolves to require(...).
        const name = value.expression.getText();
        const resolved = memberPath(value.expression).join('.');
        const args = value.arguments;
        if (encoders.has(name) || encoders.has(resolved)) return !!args[0] && check(args[0]);
        const callee = value.expression;
        if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          const method = ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : stringValue(callee.argumentExpression);
          if (method && receiverOnly.has(method)) return branch(callee.expression);
          if (method === 'concat')
            return (
              check(callee.expression, before, after || !!args.length) ||
              args.some((arg, i) => check(arg, true, after || i < args.length - 1))
            );
          if (method === 'replace' || method === 'replaceAll' || method === 'padStart' || method === 'padEnd')
            return branch(callee.expression) || (!!args[1] && branch(args[1]));
        }
        if (
          [name, resolved].some(n => ['get', '_.get', 'lodash.get'].includes(n)) ||
          /^\(0,\s*lodash_\d+\.get\)$/.test(name)
        )
          return !!args[2] && branch(args[2]);
        if (name === 'sails.config.get') return !!args[1] && branch(args[1]);
        return false;
      }
      if (ts.isConditionalExpression(value)) return branch(value.whenTrue) || branch(value.whenFalse);
      if (ts.isBinaryExpression(value)) {
        switch (value.operatorToken.kind) {
          case ts.SyntaxKind.PlusToken:
            return check(value.left, before, true) || check(value.right, true, after);
          case ts.SyntaxKind.AmpersandAmpersandToken:
            return branch(value.right);
          case ts.SyntaxKind.BarBarToken:
          case ts.SyntaxKind.QuestionQuestionToken:
            return branch(value.left) || branch(value.right);
        }
      }
      if (ts.isTemplateExpression(value))
        return (
          literal(value.head.text, before, true) ||
          value.templateSpans.some(
            (span, i) =>
              check(
                span.expression,
                before || i > 0 || !!value.head.text,
                after || i < value.templateSpans.length - 1 || !!span.literal.text
              ) || literal(span.literal.text, true, after || i < value.templateSpans.length - 1)
          )
        );
      if (ts.isArrayLiteralExpression(value))
        return value.elements.some((item, i) =>
          isDiscoveryList(keys.at(-1) ?? '') ? credentialPath([...keys, String(i)], stringValue(item)) : branch(item)
        );
      return literal(ts.isStringLiteralLike(value) ? value.text : undefined, before, after);
    } finally {
      active.delete(value);
    }
  }
  return check(expression);
}

export function defaultExport(source: ts.SourceFile) {
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) return statement.expression;
    if (ts.isFunctionDeclaration(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword))
      return statement;
  }
}

export function asyncLifecycle(node: ts.Node, arity: 0 | 1) {
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) &&
    !node.asteriskToken &&
    node.parameters.length === arity &&
    !node.parameters.some(p => p.dotDotDotToken || p.initializer || p.questionToken) &&
    node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) &&
    implemented(node)
  );
}

export function credentialSink(node: ts.Node): boolean {
  if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && /^\s*(?:Bearer|Basic)\s+\S/i.test(node.text))
    return true;
  if (ts.isCallExpression(node) && node.arguments.length >= 2) {
    const key = stringValue(node.arguments[0]);
    const callee = node.expression;
    const method = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isElementAccessExpression(callee)
        ? stringValue(callee.argumentExpression)
        : undefined;
    if (key && (method === 'set' || method === 'append' || credentialHeader.test(key)))
      return credentialExpression([key], node.arguments[1]);
  }
  if (ts.isShorthandPropertyAssignment(node)) return credentialExpression([node.name.text], node.name);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return credentialExpression(
      ts.isIdentifier(node.left) ? [node.left.text] : memberPath(node.left).map(k => k ?? ''),
      node.right
    );
  if (
    ts.isPropertyAssignment(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isParameter(node) ||
    ts.isBindingElement(node)
  ) {
    const name = node.name;
    const key = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? undefined : propertyKey(name);
    const value = node.initializer;
    // Form authorization and session cookie objects are configuration, not HTTP header values.
    if (value && !ts.isObjectLiteralExpression(value) && key && credentialExpression([key], value)) return true;
  }
  return false;
}

export function credentialInCode(ast: ts.SourceFile) {
  function inspect(node: ts.Node): boolean {
    return credentialSink(node) || !!ts.forEachChild(node, inspect);
  }
  return inspect(ast);
}

export function implemented(fn: ts.Node) {
  if (
    !ts.isArrowFunction(fn) &&
    !ts.isFunctionExpression(fn) &&
    !ts.isMethodDeclaration(fn) &&
    !ts.isFunctionDeclaration(fn)
  )
    return false;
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
      (ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) &&
      node.name.getText() !== '_exportedMethods' &&
      (ts.isPrivateIdentifier(node.name) ||
        node.modifiers?.some(m =>
          [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword].includes(m.kind)
        ))
    )
      return;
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
  }
  function exported(value: ts.Expression) {
    const target = resolveLiteral(value);
    if (ts.isObjectLiteralExpression(target)) target.properties.forEach(visit);
    else if (ts.isClassExpression(target)) target.members.forEach(visit);
    else if (
      ts.isCallExpression(target) &&
      !target.arguments.length &&
      ts.isPropertyAccessExpression(target.expression) &&
      target.expression.name.text === 'exports' &&
      ts.isNewExpression(target.expression.expression)
    ) {
      // v4 core factories expose the explicit list, not the class's
      // exports() adapter or other helpers. Resolve only the constructed class.
      const constructor = target.expression.expression.expression;
      if (!ts.isPropertyAccessExpression(constructor) || !ts.isIdentifier(constructor.expression)) {
        uncertain = true;
        return;
      }
      const namespace = constructor.expression.text;
      const classes = ast.statements.flatMap(statement =>
        ts.isModuleDeclaration(statement) &&
        ts.isIdentifier(statement.name) &&
        statement.name.text === namespace &&
        statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
        statement.body &&
        ts.isModuleBlock(statement.body)
          ? statement.body.statements
              .filter(ts.isClassDeclaration)
              .filter(
                cls =>
                  cls.name?.text === constructor.name.text &&
                  cls.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
              )
          : []
      );
      const lists = classes.flatMap(cls =>
        cls.members.filter(ts.isPropertyDeclaration).filter(prop => prop.name.getText() === '_exportedMethods')
      );
      if (classes.length !== 1 || lists.length !== 1) uncertain = true;
      else visit(lists[0]);
    } else uncertain = true;
  }
  for (const statement of ast.statements) {
    if (ts.isExportAssignment(statement)) exported(statement.expression);
    if (ts.isClassDeclaration(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
      statement.members.forEach(visit);
    if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)) {
      const assignment = statement.expression;
      const left = assignment.left.getText();
      if (left === 'module.exports') exported(assignment.right);
      else if (/^(?:module\.)?exports[.\[]/.test(left)) visit(assignment);
    }
  }
  return uncertain || !methods.size ? undefined : [...methods];
}
