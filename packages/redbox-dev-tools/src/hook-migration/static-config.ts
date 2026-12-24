import * as ts from 'typescript';
import * as path from 'node:path';
import { ModuleInfo } from './scanner';
import { hash, readJson } from './files';
import { literalText, memberPath } from './bindings';
import { toPath } from 'lodash';

export type Value = string | number | boolean | null | undefined | Value[] | Config;
export interface Config { [key: string]: Value }
export const object = (value: Value): value is Config => !!value && typeof value === 'object' && !Array.isArray(value);
export const dictionary = (): Config => Object.create(null);
const unsafe = new Set(['constructor', 'prototype', '__proto__']);

export function resolveLocal(files: Set<string>, file: string, ref: string) {
  const base = path.posix.join(path.posix.dirname(file), ref);
  return [base, base + '.js', base + '.ts', base + '.cjs', base + '.mjs', base + '.json',
    base + '/index.js', base + '/index.ts'].find(name => files.has(name));
}

// Deliberately small CommonJS subset. No loader, VM, property getters or hook-provided functions.
export function literals(root: string, files: Set<string>, modules: Map<string, ModuleInfo>, issue: (file: string, code: string, line: number) => void) {
  const cache = new Map<string, Value>();
  function load(file: string): Value {
    if (cache.has(file)) return cache.get(file);
    cache.set(file, undefined);
    if (file.endsWith('.json')) {
      const value = readJson(path.join(root, file));
      visitValues(value, (keys, child) => {
        if (unsafe.has(keys.at(-1)!)) throw Error('Unsafe JSON configuration key');
        if (object(child)) Object.setPrototypeOf(child, null);
      });
      cache.set(file, value);
      return value;
    }
    if (!modules.has(file)) return undefined;
    const ast = modules.get(file)!.ast;
    const bindings = new Map<string, Value>();
    const initial = dictionary();
    const commonJS = dictionary();
    commonJS.exports = initial;
    bindings.set('module', commonJS);
    bindings.set('exports', initial);
    function evaluate(node: ts.Expression): Value {
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return evaluate(node.expression);
      if (ts.isStringLiteralLike(node)) return node.text;
      if (ts.isNumericLiteral(node)) return Number(node.text);
      if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return node.kind === ts.SyntaxKind.TrueKeyword;
      if (node.kind === ts.SyntaxKind.NullKeyword) return null;
      if (ts.isIdentifier(node)) return bindings.get(node.text);
      if (ts.isArrayLiteralExpression(node)) return node.elements.map(evaluate);
      if (ts.isObjectLiteralExpression(node)) {
        const value = dictionary();
        for (const item of node.properties) {
          if ((ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item))
              && (ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name)) && !unsafe.has(item.name.text)) {
            value[item.name.text] = evaluate(ts.isPropertyAssignment(item) ? item.initializer : item.name);
          } else issue(file, 'DYNAMIC_PROPERTY', ast.getLineAndCharacterOfPosition(item.getStart()).line + 1);
        }
        return value;
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : literalText(node.argumentExpression);
        return key === undefined ? undefined : lookup(evaluate(node.expression), [key]);
      }
      if (ts.isCallExpression(node) && node.expression.getText() === 'require') {
        const ref = node.arguments[0] && literalText(node.arguments[0]);
        if (ref?.startsWith('.')) {
          const child = resolveLocal(files, file, ref);
          if (child) return load(child);
        }
      }
      return undefined;
    }
    // Model only unconditional writes through known references. Keep aliases pointing
    // at the same object, including the original exports after module.exports changes.
    const handled = new Set<ts.Node>();
    const unresolved = (node: ts.Node) => issue(file, 'DYNAMIC_WRITE', ast.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    function assign(left: ts.Expression, value: Value) {
      if (ts.isIdentifier(left) && bindings.has(left.text) && left.text !== 'module') {
        bindings.set(left.text, value);
        return true;
      }
      if (!ts.isPropertyAccessExpression(left) && !ts.isElementAccessExpression(left)) return false;
      const key = ts.isPropertyAccessExpression(left) ? left.name.text : literalText(left.argumentExpression);
      const parent = evaluate(left.expression);
      if (key === undefined || unsafe.has(key) || !parent || typeof parent !== 'object') return false;
      if (Array.isArray(parent) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) > parent.length)) return false;
      let cyclic = false;
      visitValues(value, (_, child) => { if (child === parent) cyclic = true; });
      if (cyclic) return false;
      (parent as Config)[key] = value;
      return true;
    }
    for (const stmt of ast.statements) {
      if (ts.isVariableStatement(stmt)) for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) bindings.set(decl.name.text, decl.initializer && evaluate(decl.initializer));
      }
      if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) continue;
      const { left, right, operatorToken } = stmt.expression;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && assign(left, evaluate(right))) handled.add(stmt.expression);
    }
    function checkWrites(node: ts.Node) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !handled.has(node)) unresolved(node);
      if (ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node) ||
          (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator))) unresolved(node);
      if (ts.isCallExpression(node)) {
        const method = memberPath(node.expression).at(-1);
        if (method && /^(push|pop|shift|unshift|splice|sort|reverse|copyWithin|fill|set|unset|merge|assign|defineProperty|defineProperties)$/.test(method)) {
          unresolved(node);
        }
      }
      ts.forEachChild(node, checkWrites);
    }
    checkWrites(ast);
    const result = commonJS.exports;
    cache.set(file, result);
    return result;
  }
  return load;
}

export function lookup(value: Value, keys: string[]): Value {
  for (const key of keys) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key) || unsafe.has(key)) return undefined;
    value = (value as Config)[key];
  }
  return value;
}

export function visitValues(value: Value, visit: (keys: string[], value: Value) => void, keys: string[] = []) {
  visit(keys, value);
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) visitValues(child, visit, [...keys, key]);
  }
}

export function mergeV4(base: Config, source: Config) {
  // v4.6.1 ConfigService uses a separate findKey for each directive.
  function firstWith(name: string) {
    return Object.values(source).find((item): item is Config => object(item) && !!item[name]);
  }
  const custom = firstWith('_dontMerge');
  const deletion = firstWith('_delete');
  const names = custom?._dontMerge;
  const replace = new Set<Value>(['fields', ...(Array.isArray(names) ? names : [names])]);
  function merge(previous: Value, next: Value, key: string): Value {
    if (!next || typeof next !== 'object') return next;
    const old = replace.has(key) ? undefined : previous;
    if (Array.isArray(next)) {
      const items = Array.isArray(old) ? old : [];
      next.forEach((item, i) => { items[i] = merge(items[i], item, String(i)); });
      return items;
    }
    const dest = object(old) ? old : dictionary();
    if (next === deletion && Array.isArray(deletion._delete)) {
      for (const name of deletion._delete) if (typeof name === 'string') {
        const parts = Object.hasOwn(dest, name) ? [name] : toPath(name);
        const parent = lookup(dest, parts.slice(0, -1));
        const key = parts.at(-1);
        if (key !== undefined && parent && typeof parent === 'object' && !unsafe.has(key) && Object.hasOwn(parent, key)) {
          Reflect.deleteProperty(parent, key);
        }
      }
    }
    for (const [name, item] of Object.entries(next)) {
      if ((next === deletion && name === '_delete') || (next === custom && name === '_dontMerge')) continue;
      dest[name] = merge(dest[name], item, name);
    }
    return dest;
  }
  merge(base, source, '');
}

export const sensitive = /password|secret|token|api[_-]?key|^pass$|credential|private[_-]?key/i;
export function comparison(config: Config) {
  const known: Record<string, string> = Object.create(null);
  visitValues(config, (keys, value) => {
    if (value !== undefined && (!value || typeof value !== 'object') && !keys.some(k => sensitive.test(k))) {
      known[keys.join('.')] = hash(JSON.stringify(value));
    }
  });
  return known;
}
