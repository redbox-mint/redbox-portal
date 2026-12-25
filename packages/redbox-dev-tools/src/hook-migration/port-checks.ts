import { literalText, memberPath, resolveLiteral } from './bindings';
import * as ts from 'typescript';
import { credentialHeader, credentialPath } from './static-config';

// Shared by discovery, reviewed TypeScript and the actual npm publication set.
// Walk only value-producing branches, never conditions or lookup property names.
export function credentialExpression(keys: string[], expression: ts.Expression, seen = new Set<ts.Node>()): boolean {
  const value = resolveLiteral(expression);
  if (seen.has(value)) return false;
  seen.add(value);
  const key = keys.at(-1) ?? '';
  const header = credentialHeader.test(key);
  const secret = (part: string | undefined) => {
    if (header && /^(?:Bearer|Basic)\s+$/i.test(part ?? '')) return false;
    return credentialPath(header ? ['headers', key] : keys, part);
  };
  const check = (child: ts.Expression) => credentialExpression(keys, child, seen);
  // Inspect encoder payloads without treating encoding labels as secrets.
  if (ts.isCallExpression(value)) {
    const callee = memberPath(value.expression).join('.');
    if (
      [
        'Buffer.from',
        'btoa',
        'encodeURIComponent',
        'encodeURI',
        'window.btoa',
        'globalThis.btoa',
        'globalThis.encodeURIComponent',
      ].includes(callee)
    )
      return !!value.arguments[0] && check(value.arguments[0]);
    if (ts.isPropertyAccessExpression(value.expression) && value.expression.name.text === 'toString')
      return check(value.expression.expression);
  }
  if (header && ts.isArrayLiteralExpression(value)) return value.elements.some(check);
  if (ts.isConditionalExpression(value)) return check(value.whenTrue) || check(value.whenFalse);
  if (ts.isBinaryExpression(value)) {
    if (value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return check(value.right);
    if (
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.PlusToken].includes(
        value.operatorToken.kind
      )
    )
      return check(value.left) || check(value.right);
  }
  if (ts.isTemplateExpression(value))
    return (
      secret(value.head.text) ||
      value.templateSpans.some((span, i) => {
        // Only an interior Basic auth separator can separate two runtime values.
        const separator = header && span.literal.text === ':' && i < value.templateSpans.length - 1;
        return check(span.expression) || (!separator && secret(span.literal.text));
      })
    );
  return secret(literalText(value));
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

export function credentialInCode(ast: ts.SourceFile) {
  function inspect(node: ts.Node): boolean {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && /^\s*(?:Bearer|Basic)\s+\S/i.test(node.text))
      return true;
    if (
      ts.isCallExpression(node) &&
      node.arguments.length >= 2 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      credentialHeader.test(node.arguments[0].text) &&
      credentialExpression([node.arguments[0].text], node.arguments[1])
    )
      return true;
    if (
      ts.isPropertyAssignment(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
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
        credentialExpression([key.text], value)
      )
        return true;
    }
    return !!ts.forEachChild(node, inspect);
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
