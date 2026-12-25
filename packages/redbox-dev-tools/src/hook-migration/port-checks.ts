import { commonJsExports, ServiceIdentity } from './commonjs-exports';
import { hash } from './files';
import { v4Exports } from './v4-exports';
import { localFunction, memberPath, resolveLiteral } from './bindings';
import * as ts from 'typescript';
import { credentialHeader, credentialPath, isDiscoveryList, sensitive } from './static-config';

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

const redactions = new Set([
  '***',
  'user-has-token-but-is-suppressed',
  '[REDACTED]',
  '__REDACTED__',
  '__CLEAR_SECRET__',
  '__REDACTED_FROM__:',
]);
const themeKeys = new Set(['primary', 'secondary', 'success', 'info', 'warning', 'danger', 'light', 'dark']);

// Recognise the sink from the leading scheme, then inspect the entire expression
// with the same value-flow rules as an explicit HTTP header.
function authScheme(expr: ts.Expression): boolean {
  let value = resolveLiteral(expr);
  const seen = new Set<ts.Expression>();
  while (!seen.has(value)) {
    seen.add(value);
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken)
      value = resolveLiteral(value.left);
    else if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression))
      value = resolveLiteral(value.expression.expression);
    else {
      const text = ts.isTemplateExpression(value) ? value.head.text : ts.isStringLiteralLike(value) ? value.text : '';
      return scheme.test(text) || (/^\S+\s+\S+$/.test(text) && scheme.test(text.slice(0, text.search(/\s/) + 1)));
    }
  }
  return false;
}

export function credentialExpression(keys: string[], expression: ts.Expression, extra?: (literal: string) => boolean) {
  const key = keys.at(-1) ?? '';
  const header = credentialHeader.test(key) && (!/^authorization$/i.test(key) || /headers$/i.test(keys.at(-2) ?? ''));
  const path = header ? ['headers', key] : keys;
  const active = new Set<ts.Node>();
  function literal(text: string | undefined, before: boolean, after: boolean) {
    if (!text || redactions.has(text)) return false;
    if ((key === 'max_tokens' && text === 'maxOutputTokens') || (key === 'maxOutputTokens' && text === 'max_tokens'))
      return false;
    if (key === 'compatTokenKeys' && themeKeys.has(text)) return false;
    if ((!before && scheme.test(text)) || (before && after && text === ':')) return false;
    return credentialPath(path, text) || !!extra?.(text);
  }
  function check(expr: ts.Expression, before = false, after = false): boolean {
    const value = resolveLiteral(expr);
    if (active.has(value)) return false;
    active.add(value);
    try {
      const branch = (child: ts.Expression) => check(child, before, after);
      if (
        key === 'secretRef' &&
        ts.isTemplateExpression(value) &&
        value.head.text === 'appconfig:' &&
        value.templateSpans.length === 2 &&
        value.templateSpans[0].literal.text === ':' &&
        !value.templateSpans[1].literal.text
      )
        return value.templateSpans.some(span => branch(span.expression));
      if (/headers$/i.test(key) && ts.isObjectLiteralExpression(value)) {
        return value.properties.some(prop => {
          if (ts.isSpreadAssignment(prop)) return branch(prop.expression);
          if (ts.isShorthandPropertyAssignment(prop))
            return credentialExpression(['headers', prop.name.text], prop.name);
          return (
            ts.isPropertyAssignment(prop) &&
            credentialExpression(['headers', propertyKey(prop.name) ?? ''], prop.initializer)
          );
        });
      }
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
          if (
            (method === 'replace' || method === 'replaceAll') &&
            args[0] &&
            sensitive.test(memberPath(args[0]).at(-1) ?? '') &&
            stringValue(args[0]) === undefined
          )
            return branch(callee.expression);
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

const httpContainers = new Set(['URLSearchParams', 'Headers', 'FormData']);

function formCredentials(value: ts.StringLiteralLike | ts.TemplateExpression) {
  // Keep interpolation boundaries through form decoding. A runtime value
  // is safe only if its own contributing expressions are also safe.
  const spans = ts.isTemplateExpression(value) ? value.templateSpans : [];
  // Reserve NUL for interpolation boundaries, including after percent decoding.
  if (
    ts.isTemplateExpression(value) &&
    [value.head, ...spans.map(span => span.literal)].some(part => /%00|\x00/.test(part.text))
  )
    return true;
  const text = ts.isTemplateExpression(value)
    ? value.head.text + spans.map((span, i) => '\x00' + i + '\x00' + span.literal.text).join('')
    : value.text;
  for (const [key, part] of new URLSearchParams(text)) {
    const keys = ['headers', key];
    if (!spans.length) {
      if (credentialExpression(keys, ts.factory.createStringLiteral(part))) return true;
      continue;
    }
    for (const match of part.matchAll(/\x00(\d+)\x00/g)) {
      const span = spans[Number(match[1])];
      if (!span || credentialExpression(keys, span.expression)) return true;
    }
    if (credentialPath(keys, part.replace(/\x00\d+\x00/g, ''))) return true;
  }
  return false;
}

function constructorCredentials(input: ts.Expression) {
  const value = resolveLiteral(input);
  if (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value)) return formCredentials(value);
  if (ts.isArrayLiteralExpression(value))
    return value.elements.some(element => {
      const pair = resolveLiteral(element);
      if (!ts.isArrayLiteralExpression(pair) || pair.elements.length < 2) return false;
      const key = stringValue(pair.elements[0]);
      return !!key && credentialExpression(['headers', key], pair.elements[1]);
    });
  return credentialExpression(['headers'], value);
}

function headerWriter(receiver: ts.Expression) {
  const value = resolveLiteral(receiver);
  return ts.isNewExpression(value)
    ? httpContainers.has(value.expression.getText())
    : /(?:headers|params|formData|form|req|res|request|response)$/i.test(receiver.getText());
}

export function textualCredential(source: string) {
  for (const [, key, value] of source.matchAll(/["']?([\w.-]{1,120})["']?\s*[:=]\s*["'`]([^"'`\n]+)["'`]/g))
    if (credentialPath([key], value) && !redactions.has(value)) return true;
  return false;
}

// Exact example-response comments in v4.6.1 FigshareService.ts, lines 1774 and 1807.
// A changed response or another comment in the same trivia still needs review.
const sampleReplies = new Set([
  'e116132e0e63acf1767b88f4f29b7a69fd812851115c69bf69d12713cbc4b2dd',
  'e46c517e774cbd4fb39e73451e256c9825fc0793054ff5f2381e965e5eb01d19',
]);

// Use parser token boundaries so comment markers in strings and regular
// expressions cannot hide real comments or turn source text into a comment.
export function credentialComment(ast: ts.SourceFile): number | undefined {
  if (!ast.text.includes('//') && !ast.text.includes('/*')) return;
  function visit(node: ts.Node): number | undefined {
    if (node.kind <= ts.SyntaxKind.LastToken) {
      const trivia = ast.text.slice(node.pos, node.getStart(ast));
      if (textualCredential(trivia)) {
        const remaining = trivia.replace(/\/\*[\s\S]*?\*\//g, comment =>
          sampleReplies.has(hash(comment.replace(/\r\n/g, '\n'))) ? '' : comment
        );
        if (textualCredential(remaining)) return node.pos;
      }
      return;
    }
    for (const child of node.getChildren(ast)) {
      const hit = visit(child);
      if (hit !== undefined) return hit;
    }
  }
  return visit(ast);
}

export function credentialSink(node: ts.Node): boolean {
  // A form field can also be completed by concatenation after its '='.
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = resolveLiteral(node.left);
    const prefix = ts.isTemplateExpression(left) ? left.templateSpans.at(-1)?.literal.text : stringValue(left);
    if (prefix?.endsWith('=')) {
      const field = prefix.slice(prefix.lastIndexOf('&') + 1);
      for (const key of new URLSearchParams(field).keys())
        if (credentialExpression(['headers', key], node.right)) return true;
    }
  }
  // Form bodies can be posted directly or stored independently of the HTTP client.
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
    const first = ts.isTemplateExpression(node) ? node.head.text : node.text;
    const form = /(?:^\??|&)[^?&=\s]+=/u;
    if (
      (form.test(first) ||
        (ts.isTemplateExpression(node) && node.templateSpans.some(span => form.test(span.literal.text)))) &&
      formCredentials(node)
    )
      return true;
  }
  if (
    ts.isTemplateExpression(node) ||
    ts.isBinaryExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isStringLiteralLike(node)
  ) {
    // Standalone prose is not a header. Require a credential-shaped token for
    // isolated literals unless the property itself identifies the scheme.
    if (authScheme(node)) {
      const parent = node.parent;
      const named = ts.isPropertyAssignment(parent) && /^authorization$/i.test(propertyKey(parent.name) ?? '');
      const token = ts.isStringLiteralLike(node) ? node.text.trim().split(/\s+/)[1] : undefined;
      if (
        (!ts.isStringLiteralLike(node) ||
          named ||
          (token &&
            (token.length >= 20 || (/^basic\s/i.test(node.text) && Buffer.from(token, 'base64').includes(58))))) &&
        credentialExpression(['headers', 'authorization'], node)
      )
        return true;
    }
  }
  if (ts.isNewExpression(node) && node.arguments?.length && httpContainers.has(node.expression.getText()))
    return constructorCredentials(node.arguments[0]);
  if (ts.isCallExpression(node) && node.arguments.length >= 2) {
    const key = stringValue(node.arguments[0]);
    const callee = node.expression;
    const method = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isElementAccessExpression(callee)
        ? stringValue(callee.argumentExpression)
        : undefined;
    const write = method === 'set' || method === 'append';
    const http =
      method === 'setHeader' ||
      method === 'appendHeader' ||
      method === 'header' ||
      (write &&
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        headerWriter(callee.expression));
    if (key && (write || http || credentialHeader.test(key)))
      return credentialExpression(http ? ['headers', key] : [key], node.arguments[1]);
  }
  if (ts.isShorthandPropertyAssignment(node)) return credentialExpression([node.name.text], node.name);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    const left = node.left;
    const keys = ts.isIdentifier(left) ? [left.text] : memberPath(left).map(k => k ?? '');
    // Resolving a local headers object to its initializer loses the binding name.
    if (
      (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) &&
      ts.isIdentifier(left.expression) &&
      /headers$/i.test(left.expression.text)
    )
      return credentialExpression(['headers', keys.at(-1) ?? ''], node.right);
    return credentialExpression(keys, node.right);
  }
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
    if (value && key && credentialExpression([key], value)) return true;
  }
  return false;
}

export function credentialInCode(ast: ts.SourceFile) {
  function inspect(node: ts.Node): boolean {
    return credentialSink(node) || !!ts.forEachChild(node, inspect);
  }
  return credentialComment(ast) !== undefined || inspect(ast);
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

function boundFunction(call: ts.CallExpression) {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'bind') return false;
  const fn = resolveLiteral(callee.expression);
  if (ts.isIdentifier(fn)) return localFunction(fn);
  if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) return true;
  if (!ts.isPropertyAccessExpression(fn)) return false;
  const owner = resolveLiteral(fn.expression);
  if (
    !ts.isObjectLiteralExpression(owner) ||
    owner.properties.some(prop => ts.isSpreadAssignment(prop) || (prop.name && ts.isComputedPropertyName(prop.name)))
  )
    return false;
  const matches = owner.properties.filter(prop => prop.name && propertyKey(prop.name) === fn.name.text);
  if (matches.length !== 1) return false;
  const prop = matches[0];
  if (ts.isMethodDeclaration(prop)) return !!prop.body;
  if (ts.isShorthandPropertyAssignment(prop)) return localFunction(prop.name);
  if (!ts.isPropertyAssignment(prop)) return false;
  const target = resolveLiteral(prop.initializer);
  return (
    ts.isFunctionExpression(target) || ts.isArrowFunction(target) || (ts.isIdentifier(target) && localFunction(target))
  );
}

// Require an explicit public surface. Never infer that an opaque factory
// or dynamic export list contributed no methods.
export function publicMethods(ast: ts.SourceFile, identity: ServiceIdentity = {}) {
  for (const statement of ast.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
    const { left, right } = statement.expression;
    if (left.getText() !== 'module.exports') continue;
    const target = resolveLiteral(right);
    if (ts.isObjectLiteralExpression(target)) {
      const names = commonJsExports(ast, target, boundFunction, identity);
      return names?.length ? names : undefined;
    }
  }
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
            (ts.isCallExpression(resolved) && boundFunction(resolved)) ||
            ts.isMethodDeclaration(resolved) ||
            ts.isFunctionExpression(resolved) ||
            ts.isArrowFunction(resolved) ||
            (ts.isIdentifier(resolved) &&
              (ts.isPropertyAssignment(node) ||
                (ts.isBinaryExpression(node) && /^(?:module\.)?exports\./.test(node.left.getText()))))
          )
            methods.add(key.text);
          else if (ts.isPropertyAssignment(node) || ts.isBinaryExpression(node)) uncertain = true;
        }
      } else uncertain = true;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      if (node.objectAssignmentInitializer || !localFunction(node.name)) uncertain = true;
      else if (!node.name.text.startsWith('_')) methods.add(node.name.text);
    }
    if (ts.isSpreadAssignment(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node))
      uncertain = true;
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
      // Resolve only the constructed class and its v4 export mechanism.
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
      const names = classes.length === 1 ? v4Exports(classes[0]) : undefined;
      if (!names?.length) uncertain = true;
      else names.forEach(name => methods.add(name));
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
