import { resolveLocal } from './local-module';
import * as ts from 'typescript';
import * as path from 'node:path';
import { ModuleInfo } from './scanner';
import { hash, readJson } from './files';
import { literalText, memberPath, resolveLiteral } from './bindings';
import { writesOf } from './writes';
import { merge, toPath } from 'lodash';

export type Value = string | number | boolean | null | undefined | Value[] | Config;
export interface Config { [key: string]: Value }
export const object = (value: Value): value is Config => !!value && typeof value === 'object' && !Array.isArray(value);
export const arrayIndex = (key: string) => /^(0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff;
export const dictionary = (): Config => Object.create(null);
export const unsafe: ReadonlySet<string> = new Set(['constructor', 'prototype', '__proto__']);

// Attribute a local builder's writes only when every use can be traced to
// literal CommonJS export paths. A shared or escaping alias stays unscoped.
function builderScopes(ast: ts.SourceFile, node: ts.Node): string[][] {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return [];
  const receiver = node.expression.expression;
  if (!ts.isIdentifier(receiver) || !ts.isNewExpression(resolveLiteral(receiver))) return [];
  const receiverName = receiver.text;
  const paths: string[][] = [];
  let ambiguous = false;
  function visit(child: ts.Node) {
    if (ts.isIdentifier(child) && child.text === receiverName) {
      if (ts.isVariableDeclaration(child.parent) && child.parent.name === child) return;
      if (!ts.isPropertyAccessExpression(child.parent) || child.parent.expression !== child ||
          !ts.isCallExpression(child.parent.parent)) { ambiguous = true; return; }
      let current: ts.Node = child.parent.parent;
      if (ts.isExpressionStatement(current.parent)) return;
      const parts: string[] = [];
      while (current.parent) {
        const parent = current.parent;
        if (ts.isPropertyAssignment(parent) && (ts.isIdentifier(parent.name) || ts.isStringLiteralLike(parent.name)))
          parts.unshift(parent.name.text);
        else if (ts.isBinaryExpression(parent) && parent.right === current && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const keys = memberPath(parent.left);
          if (keys[0] === 'module') keys.shift();
          if (keys.shift() === 'exports' && keys.every((key): key is string => key !== undefined)) {
            paths.push([...keys, ...parts]);
            return;
          }
          break;
        } else if (!ts.isObjectLiteralExpression(parent) && !ts.isTemplateSpan(parent) && !ts.isTemplateExpression(parent)) break;
        current = parent;
      }
      ambiguous = true;
    }
    ts.forEachChild(child, visit);
  }
  visit(ast);
  return ambiguous ? [] : paths;
}

// Only model an unshadowed URLSearchParams whose entire mutation history
// consists of top-level set calls. Aliases or conditional edits are ambiguous.
function staticParams(ast: ts.SourceFile, name: ts.Identifier) {
  function allowed(node: ts.Node): boolean {
    if (ts.isIdentifier(node) && node.text === 'URLSearchParams' &&
        !(ts.isNewExpression(node.parent) && node.parent.expression === node)) return false;
    if (ts.isIdentifier(node) && node !== name && node.text === name.text) {
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== node ||
          !ts.isCallExpression(access.parent) || access.parent.expression !== access) return false;
      const call = access.parent;
      if (access.name.text === 'toString') return !call.arguments.length;
      return access.name.text === 'set' && ts.isExpressionStatement(call.parent) && call.parent.parent === ast;
    }
    return !ts.forEachChild(node, child => !allowed(child) || undefined);
  }
  return allowed(ast);
}

// Deliberately small CommonJS subset. No loader, VM, property getters or hook-provided functions.
export function literals(root: string, files: Set<string>, modules: Map<string, ModuleInfo>, issue: (file: string, code: string, line: number, subject?: string, scope?: string[]) => void,
    resolved = new Map<string, Set<string>>(), scopes: (node: ts.Node) => string[][] | undefined = () => undefined) {
  const cache = new Map<string, Value>();
  const complete = new Set<string>();
  const localAssignments = new WeakSet<ts.Node>();
  // The evaluator also uses undefined for unknown expressions. Record only
  // proven undefined slots so defaults cannot conceal a dynamic initializer.
  const definedMissing = new WeakMap<object, Set<string>>();
  function markMissing(container: object, key: string, missing: boolean) {
    if (!missing) return definedMissing.get(container)?.delete(key);
    const keys = definedMissing.get(container) ?? new Set<string>();
    keys.add(key);
    definedMissing.set(container, keys);
  }
  function load(file: string): Value {
    if (cache.has(file)) return cache.get(file);
    cache.set(file, undefined);
    if (file.endsWith('.json')) {
      const value = readJson(path.join(root, file));
      visitValues(value, (keys, child) => {
        if (unsafe.has(keys.at(-1)!)) throw Error('Unsafe JSON configuration key');
        if (credentialUrl(child) || credentialPath(keys, child)) issue(file, 'SECRET_REVIEW', 1);
        if (object(child)) Object.setPrototypeOf(child, null);
      });
      complete.add(file);
      cache.set(file, value);
      return value;
    }
    if (!modules.has(file)) return undefined;
    const ast = modules.get(file)!.ast;
    const bindings = new Map<string, Value>();
    const params = new Map<string, URLSearchParams>();
    const initial = dictionary();
    const commonJS = dictionary();
    commonJS.exports = initial;
    bindings.set('module', commonJS);
    bindings.set('exports', initial);
    // A readable export does not cover executable statements or unused
    // dynamic initializers in a helper outside the merge directories.
    let literalModule = true;
    function evaluate(node: ts.Expression): Value {
      const value = decode(node);
      if (value === undefined) literalModule = false;
      return value;
    }
    function literalSlot(container: object, key: string, expr: ts.Expression) {
      const missing = ts.isIdentifier(expr) && expr.text === 'undefined' && !bindings.has('undefined');
      markMissing(container, key, missing);
      return missing ? undefined : evaluate(expr);
    }
    function append(items: Value[], source: Value[], start = 0) {
      for (let i = start; i < source.length; i++) {
        if (!Object.hasOwn(source, i) || definedMissing.get(source)?.has(String(i)))
          markMissing(items, String(items.length), true);
        items.push(source[i]);
      }
    }
    function decode(node: ts.Expression): Value {
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return evaluate(node.expression);
      if (ts.isStringLiteralLike(node)) return node.text;
      if (ts.isTemplateExpression(node)) {
        let text = node.head.text;
        for (const span of node.templateSpans) {
          const part = evaluate(span.expression);
          if (typeof part !== 'string') return undefined;
          text += part + span.literal.text;
        }
        return text;
      }
      if (ts.isNumericLiteral(node)) {
        const value = Number(node.text);
        return Number.isFinite(value) ? value : undefined;
      }
      // Decode signed priorities and stock durations such as 30 * 1000.
      // No coercion, user-defined operators or execution of source expressions.
      if (ts.isPrefixUnaryExpression(node)) {
        const value = evaluate(node.operand);
        if (typeof value !== 'number') return undefined;
        if (node.operator === ts.SyntaxKind.MinusToken) return -value;
        if (node.operator === ts.SyntaxKind.PlusToken) return value;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
        const left = evaluate(node.left), right = evaluate(node.right);
        if (typeof left === 'number' && typeof right === 'number' && Number.isFinite(left * right)) return left * right;
      }
      if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return node.kind === ts.SyntaxKind.TrueKeyword;
      if (node.kind === ts.SyntaxKind.NullKeyword) return null;
      if (ts.isIdentifier(node)) return bindings.get(node.text);
      if (ts.isArrayLiteralExpression(node)) {
        // Leave elisions absent so visits and positional merges skip them.
        // An actual expression that cannot be decoded remains an own undefined.
        const items: Value[] = [];
        for (const item of node.elements) {
          if (ts.isOmittedExpression(item)) items.length++;
          else if (ts.isSpreadElement(item)) {
            const source = evaluate(item.expression);
            if (!Array.isArray(source)) return undefined;
            append(items, source);
          } else items.push(literalSlot(items, String(items.length), item));
        }
        return items;
      }
      if (ts.isObjectLiteralExpression(node)) {
        const value = dictionary();
        for (const item of node.properties) {
          if (ts.isSpreadAssignment(item)) {
            const source = evaluate(item.expression);
            if (object(source)) {
              for (const key of Object.keys(source))
                markMissing(value, key, !!definedMissing.get(source)?.has(key));
              Object.assign(value, source);
              continue;
            }
            literalModule = false;
            issue(file, 'DYNAMIC_PROPERTY', ast.getLineAndCharacterOfPosition(item.getStart()).line + 1);
          } else if ((ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item))
              && (ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name) || ts.isNumericLiteral(item.name)) && !unsafe.has(item.name.text)) {
            value[item.name.text] = literalSlot(value, item.name.text, ts.isPropertyAssignment(item) ? item.initializer : item.name);
          } else issue(file, 'DYNAMIC_PROPERTY', ast.getLineAndCharacterOfPosition(item.getStart()).line + 1);
        }
        return value;
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : literalText(node.argumentExpression);
        return key === undefined ? undefined : lookup(evaluate(node.expression), [key]);
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) && node.expression.name.text === 'toString' && !node.arguments.length)
        return params.get(node.expression.expression.text)?.toString();
      // The publication forms use lodash to assemble tabs and snapshot each
      // variant. Only operate on already decoded data, never on a hook function.
      if (ts.isCallExpression(node) && node.expression.getText() === '_.concat') {
        return node.arguments.map(evaluate).flat();
      }
      if (ts.isCallExpression(node) && node.expression.getText() === '_.cloneDeep' && node.arguments.length === 1) {
        return structuredClone(evaluate(node.arguments[0]));
      }
      if (ts.isCallExpression(node) && node.expression.getText() === 'require') {
        const ref = node.arguments[0] && literalText(node.arguments[0]);
        if (ref?.startsWith('.')) {
          const manifests = new Set<string>();
          const child = resolveLocal(files, file, ref, root, manifests);
          if (child && node.arguments.length === 1) {
            const value = load(child);
            visitValues(value, (_, part) => { if (part && typeof part === 'object') imported.add(part); });
            if (complete.has(child)) {
              const dependencies = resolved.get(file) ?? new Set<string>();
              dependencies.add(child);
              for (const manifest of manifests) dependencies.add(manifest);
              resolved.set(file, dependencies);
            } else literalModule = false;
            return value;
          }
        }
      }
      return undefined;
    }
    // Model only unconditional writes through known references. Keep aliases pointing
    // at the same object, including the original exports after module.exports changes.
    const handled = new Set<ts.Node>();
    const imported = new WeakSet<object>();
    const unresolved = (node: ts.Node) => {
      const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const paths = scopes(node) ?? builderScopes(ast, node);
      if (!paths.length) issue(file, 'DYNAMIC_WRITE', line);
      for (const path of paths) issue(file, 'DYNAMIC_WRITE', line, undefined, path);
    };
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
      if (imported.has(parent)) return false;
      markMissing(parent, key, false);
      (parent as Config)[key] = value;
      return true;
    }
    // Apply only the literal subset of common v4 lodash edits. Never invoke
    // an iteratee, customizer, or function supplied by the source module.
    function modelEdit(call: ts.CallExpression) {
      const [first, second] = call.arguments;
      if (!first || !second) return;
      const target = evaluate(first);
      if (call.expression.getText() === '_.mergeWith' && object(target) && call.arguments.length === 2 &&
          ts.isObjectLiteralExpression(second)) {
        const source = evaluate(second);
        let literal = true;
        visitValues(source, (_, value) => { if (value === undefined || value === target) literal = false; });
        if (literal && object(source)) merge(target, source);
      }
      if (call.expression.getText() !== '_.remove' || !Array.isArray(target) || !ts.isArrowFunction(second) ||
          second.parameters.length !== 1 || !ts.isBinaryExpression(second.body)) return;
      const { left, right, operatorToken } = second.body;
      if (operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken || !ts.isPropertyAccessExpression(left) ||
          left.expression.getText() !== second.parameters[0].name.getText()) return;
      const expected = evaluate(right);
      if (expected === undefined || typeof expected === 'object') return;
      for (let index = target.length - 1; index >= 0; index--) {
        if (lookup(target[index], [left.name.text]) === expected) target.splice(index, 1);
      }
    }
    // Binding declarations and assignment patterns have different TS nodes
    // but consume the same keys, iterator positions and lazy defaults.
    function bind(name: ts.BindingName | ts.Expression, source: Value, declaration = true): boolean {
      if (ts.isIdentifier(name) && declaration) {
        bindings.set(name.text, source);
        return true;
      }
      const array = ts.isArrayBindingPattern(name) || ts.isArrayLiteralExpression(name);
      if (!array && !ts.isObjectBindingPattern(name) && !ts.isObjectLiteralExpression(name))
        return assign(name, source);
      if (source == null) return false;
      const items = Array.isArray(source) ? source : typeof source === 'string' ? Array.from(source) : undefined;
      if (array && !items) return false;
      // Object patterns use own string indices, whereas array patterns iterate
      // strings by code point. Never read inherited properties or accessors.
      const data: Config = Object(array ? items : source);
      const consumed = new Set<string>();
      const elements = ts.isObjectLiteralExpression(name) ? name.properties : name.elements;
      for (const [index, element] of elements.entries()) {
        if (ts.isOmittedExpression(element)) continue;
        let target: ts.BindingName | ts.Expression;
        let property: ts.PropertyName | undefined;
        let fallback: ts.Expression | undefined;
        const rest = ts.isSpreadAssignment(element) || ts.isSpreadElement(element);
        if (ts.isBindingElement(element)) {
          target = element.name;
          property = element.propertyName;
          fallback = element.initializer;
        } else if (rest) target = element.expression;
        else if (ts.isPropertyAssignment(element)) {
          property = element.name;
          target = element.initializer;
        } else if (ts.isShorthandPropertyAssignment(element)) {
          target = element.name;
          fallback = element.objectAssignmentInitializer;
        } else if (ts.isExpression(element)) target = element;
        else return false;
        if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          fallback = target.right;
          handled.add(target);
          target = target.left;
        }
        if (rest || (ts.isBindingElement(element) && element.dotDotDotToken)) {
          if (index !== elements.length - 1 || fallback) return false;
          if (array && items) {
            const tail: Value[] = [];
            append(tail, items, index);
            return bind(target, tail, declaration);
          }
          const remaining = dictionary();
          for (const key of Object.keys(data)) {
            if (unsafe.has(key)) return false;
            if (consumed.has(key)) continue;
            remaining[key] = data[key];
            if (definedMissing.get(data)?.has(key)) markMissing(remaining, key, true);
          }
          return bind(target, remaining, declaration);
        }
        let key: string;
        if (array) key = String(index);
        else if (property && ts.isComputedPropertyName(property)) {
          const computed = evaluate(property.expression);
          if (computed === undefined || (computed !== null && typeof computed === 'object')) return false;
          key = String(computed);
        } else if (property) key = property.text;
        else if (ts.isIdentifier(target)) key = target.text;
        else return false;
        if (unsafe.has(key) || (!Object.hasOwn(data, key) && (key in data || Object.hasOwn(Object.prototype, key)))) return false;
        consumed.add(key);
        const missing = !Object.hasOwn(data, key) || definedMissing.get(data)?.has(key);
        const value = missing ? fallback && evaluate(fallback) : data[key];
        if (!bind(target, value, declaration)) return false;
      }
      return true;
    }
    for (const stmt of ast.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          // Model the stock GeoNames builder with our own parameter list.
          // Never call constructors or methods from the source module.
          if (ts.isIdentifier(decl.name) && decl.initializer && ts.isNewExpression(decl.initializer) &&
              decl.initializer.expression.getText() === 'URLSearchParams' && !bindings.has('URLSearchParams') &&
              !decl.initializer.arguments?.length && (stmt.declarationList.flags & ts.NodeFlags.Const) && staticParams(ast, decl.name)) {
            params.set(decl.name.text, new URLSearchParams());
            continue;
          }
          if (!bind(decl.name, decl.initializer && evaluate(decl.initializer))) literalModule = false;
        }
        continue;
      }
      if (!ts.isExpressionStatement(stmt)) { literalModule = false; continue; }
      if (ts.isStringLiteralLike(stmt.expression)) continue;
      let expression = stmt.expression;
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      if (!ts.isBinaryExpression(expression)) {
        const call = stmt.expression;
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
            ts.isIdentifier(call.expression.expression)) {
          const name = call.expression.expression.text;
          const builder = params.get(name);
          if (builder) {
            const [key, value] = call.arguments.map(evaluate);
            if (call.expression.name.text === 'set' && call.arguments.length === 2 &&
                typeof key === 'string' && typeof value === 'string') {
              builder.set(key, value);
              handled.add(call);
              continue;
            }
            params.delete(name);
          }
        }
        literalModule = false;
        if (ts.isCallExpression(stmt.expression)) modelEdit(stmt.expression);
        continue;
      }
      const { left, right, operatorToken } = expression;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const value = evaluate(right);
        if (bind(left, value, false)) {
          handled.add(expression);
          if (value !== undefined) localAssignments.add(expression);
        } else literalModule = false;
      }
      else literalModule = false;
    }
    for (const write of writesOf(ast)) {
      if (handled.has(write.node)) continue;
      if (!ts.isCallExpression(write.node) || write.mutator || write.imports.size || write.config.size ||
          [...write.names].some(name => bindings.has(name))) unresolved(write.node);
    }
    const result = commonJS.exports;
    if (literalModule && result !== undefined) complete.add(file);
    cache.set(file, result);
    return result;
  }
  return Object.assign(load, { complete, localAssignments });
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

// H2 never infers presentation behavior. Inspect the complete legacy form
// before the visitor can discard visibility, skip or substitution metadata.
// Do not print the matched value, which can contain private configuration.
export function hasFormSubstitutions(form: Value, effective: Config) {
  const custom = lookup(effective, ['record', 'customFields']);
  const tokens = object(custom) ? Object.keys(custom).filter(key => key.startsWith('@')) : [];
  let found = false;
  visitValues(form, (keys, value) => {
    if (keys.at(-1) === 'variableSubstitutionFields' && Array.isArray(value) && value.length) found = true;
    if (typeof value !== 'string') return;
    // Translation labels and ordinary mentions are not substitution keys.
    const text = value.replace(/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g, ' ');
    if (/<%|%>|\$\{|(?<![\w.+%-])@(?:(?:metadata|record)\s*\[|(?:referrer_\w+|user_\w+|branding|portal|oid)(?![\w-]))/.test(text)) found = true;
    for (const match of text.matchAll(/(?<![\w.+%-])@[\w$-]+/g)) {
      if (tokens.includes(match[0])) found = true;
    }
  });
  return found;
}

// Only the two documented lodash consumers may retain a path interpolation. URLs have their
// own v5 placeholder grammar, validated by the offline lookup inventory.
export function legacyTemplate(keys: string[], value: Value) {
  if (typeof value !== 'string') return false;
  if (keys.length === 5 && keys[0] === 'vocab' && keys[1] === 'queries' && keys[3] === 'resultObjectMapping' &&
      /^<%=\s*record(?:\.\w+)+\s*%>$/.test(value)) return false;
  if (keys[0] === 'recordtype' && keys[2] === 'workflowGuards' && keys.at(-1) === 'condition' &&
      ((keys[3] === 'saves' && keys.length === 6) || (keys[3] === 'transitions' && keys.length === 7)) &&
      /^<%=\s*(?:today|(?:record|metadata|user)(?:\.[a-zA-Z_]\w*)+)\s*%>$/.test(value) &&
      !/\.(?:constructor|prototype|__proto__)\b/.test(value)) return false;
  if (value.includes('<%')) return true;
  const vocabularyUrl = keys.length === 4 && keys[0] === 'vocab' && keys[1] === 'external' && keys[3] === 'url';
  return !vocabularyUrl && value.includes('${');
}

export function mergeV4(base: Config, source: Config, replaced?: (path: string[], explicit: boolean) => void,
    options: { partial?: boolean; missingIndex?: (path: string[]) => void } = {}) {
  // v4.6.1 ConfigService uses a separate findKey for each directive.
  function firstWith(name: string) {
    return Object.values(source).find((item): item is Config => object(item) && !!item[name]);
  }
  const custom = firstWith('_dontMerge');
  const deletion = firstWith('_delete');
  const names = custom?._dontMerge;
  const replace = new Set<Value>(['fields', ...(Array.isArray(names) ? names : [names])]);
  function merge(previous: Value, next: Value, path: string[]): Value {
    const key = path.at(-1);
    const replacing = key !== undefined && replace.has(key);
    if (replacing) replaced?.(path, key !== 'fields' || (Array.isArray(names) ? names.includes(key) : names === key));
    if (!next || typeof next !== 'object') return next;
    const old = replacing ? undefined : previous;
    // Discovery sees only hook layers. A short array is a patch, not a
    // bound on the next layer's indices. Keep mixed patches as an index
    // map until replay establishes the array shape from the v4 snapshot.
    if (options.partial && ((Array.isArray(old) && object(next) && Object.keys(next).every(arrayIndex)) ||
        (object(old) && Object.keys(old).every(arrayIndex) && Array.isArray(next)))) {
      const entries = Object.assign(dictionary(), old);
      for (const [index, item] of Object.entries(next))
        entries[index] = merge(entries[index], item, [...path, index]);
      return entries;
    }
    if (Array.isArray(next)) {
      const items = Array.isArray(old) ? old : [];
      next.forEach((item, i) => { items[i] = merge(items[i], item, [...path, String(i)]); });
      return items;
    }
    // Lodash keeps the destination array when the source is an object
    // keyed by index. Never infer an array from numeric registry IDs alone.
    if (Array.isArray(old) && Object.keys(next).every(arrayIndex)) {
      for (const [index, item] of Object.entries(next)) {
        const i = Number(index);
        if (i > old.length) {
          if (!options.missingIndex) throw Error('Missing v4 array entries at ' + path.join('.'));
          options.missingIndex([...path, index]);
          continue;
        }
        old[i] = merge(old[i], item, [...path, index]);
      }
      return old;
    }
    const dest = object(old) ? old : dictionary();
    if (next === deletion && Array.isArray(deletion._delete)) {
      for (const name of deletion._delete) {
        // ConfigService passes each entry directly to _.unset. Array elements
        // are literal keys, including numeric indices and dotted form IDs.
        const parts = typeof name === 'string' ? (Object.hasOwn(dest, name) ? [name] : toPath(name))
          : Array.isArray(name) && name.every(k => typeof k === 'string' || typeof k === 'number')
            ? name.map(String) : [];
        if (!parts.length || parts.some(part => unsafe.has(part))) continue;
        replaced?.([...path, ...parts], true);
        const parent = lookup(dest, parts.slice(0, -1));
        const key = parts.at(-1);
        if (key !== undefined && parent && typeof parent === 'object' && !unsafe.has(key) && Object.hasOwn(parent, key)) {
          Reflect.deleteProperty(parent, key);
        }
      }
    }
    for (const [name, item] of Object.entries(next)) {
      if ((next === deletion && name === '_delete') || (next === custom && name === '_dontMerge')) continue;
      dest[name] = merge(dest[name], item, [...path, name]);
    }
    return dest;
  }
  merge(base, source, []);
  // Expose the actual directive owners, since v4 consumes only the first
  // namespace carrying each marker in a CommonJS export.
  return { custom, deletion };
}

export const sensitive = /password|secret|token|(?:api|private|access|subscription)[_-]?key|(?:pw|pwd|pass|passphrase)$|credential/i;
export const credentialHeader = /^(?:(?:proxy[-_]?)?authorization|(?:set[-_]?)?cookie2?|x[-_]?api[-_]?key)$/i;
// Only discovery fields matching the sensitive-key detector need exceptions.
// Reuse the corresponding client setting validator for each advertised value.
const discoverySettings = new Map([
  ['token_endpoint_auth_methods_supported', 'token_endpoint_auth_method'],
  ['token_endpoint_auth_signing_alg_values_supported', 'token_endpoint_auth_signing_alg'],
  ['id_token_signing_alg_values_supported', 'id_token_signed_response_alg'],
  ['id_token_encryption_alg_values_supported', 'id_token_encrypted_response_alg'],
  ['id_token_encryption_enc_values_supported', 'id_token_encrypted_response_enc'],
]);

export function isDiscoveryList(key: string) {
  return discoverySettings.has(key);
}

function oauthMetadata(key: string, value: Value, indexed: boolean) {
  const setting = discoverySettings.get(key);
  if (setting) {
    if (!indexed) return false;
    key = setting;
  }
  if (typeof value !== 'string') return false;
  if (/_(?:signed_response_alg|signing_alg)$/i.test(key))
    return /^(?:none|(?:HS|RS|ES|PS)(?:256|384|512)|EdDSA|ES256K)$/.test(value);
  if (/_encrypted_response_alg$/i.test(key))
    return /^(?:RSA1_5|RSA-OAEP(?:-256|-384|-512)?|A(?:128|192|256)(?:GCM)?KW|dir|ECDH-ES(?:\+A(?:128|192|256)KW)?|PBES2-HS(?:256\+A128|384\+A192|512\+A256)KW)$/.test(value);
  if (/_encrypted_response_enc$/i.test(key))
    return /^(?:A(?:128|192|256)GCM|A(?:128CBC-HS256|192CBC-HS384|256CBC-HS512))$/.test(value);
  if (/_(?:endpoint|uri)$/i.test(key)) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !credentialUrl(value);
    } catch { return false; }
  }
  return /_method$/i.test(key) &&
    /^(?:none|client_secret_basic|client_secret_post|client_secret_jwt|private_key_jwt|tls_client_auth|self_signed_tls_client_auth)$/.test(value);
}

function sensitiveParameter(key: string) {
  return sensitive.test(key) || /^(?:key|sig|signature|x-amz-signature|x-goog-signature)$/i.test(key);
}

function runtimePlaceholder(value: string) {
  return /^(?:\$\{\s*[\w.]+\s*\}|\{\{\s*[\w.]+\s*\}\}|\$[A-Za-z_]\w*)$/.test(value.trim());
}

// Only populated leaves carry credentials. A field selector or an options
// container describes configuration, not a password or token value.
export function credentialPath(keys: string[], value: Value) {
  if ((typeof value !== 'string' && typeof value !== 'number') || !String(value).trim() || runtimePlaceholder(String(value))) return false;
  return keys.some((key, i) =>
    (sensitive.test(key) && !/Field$/i.test(key) && !oauthMetadata(key, value, i === keys.length - 2 && /^\d+$/.test(keys[i + 1])) &&
      (i === keys.length - 1 || /^credentials?$/i.test(key) || /^\d+$/.test(keys[i + 1]))) ||
    (i > 0 && /headers$/i.test(keys[i - 1]) && credentialHeader.test(key)) ||
    (i >= 4 && keys[i - 4] === 'vocab' && keys[i - 3] === 'external' &&
      keys[i - 1] === 'options' && sensitiveParameter(key)));
}

// The TypeScript parser decodes escapes and keeps quoted Solr filters intact.
export function urlLiteral(node: ts.Node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span =>
    (ts.isIdentifier(span.expression) || ts.isPropertyAccessExpression(span.expression) ? '${query}' : 'expression') + span.literal.text).join('');
  return undefined;
}

// Last line of defence for unfamiliar parameter names in external URLs.
// Review long opaque tokens, not ordinary phrases or runtime placeholders.
function opaqueParameter(value: string) {
  // Score only single base64/base64url or hex-like tokens. Decoded Solr
  // expressions, wildcard searches and runtime substitutions are structured.
  if (value.length < 24 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(value) ||
      /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) return false;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy >= 3.5;
}

function endpointParameter(url: URL, key: string, value: string, packed: boolean) {
  if (!value.trim() || runtimePlaceholder(value)) return false;
  if (key.toLowerCase() === 'code' && /(?:^|\.)(?:azurewebsites|azure-api)\.net\.?$/i.test(url.hostname)) return true;
  return packed && !/^(?:migration\.invalid|localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname) &&
    opaqueParameter(value);
}

export function providerCredential(provider: Value, packed = false) {
  if (!object(provider) || typeof provider.url !== 'string' || !object(provider.options)) return false;
  let url: URL;
  try { url = new URL(provider.url, 'https://migration.invalid/'); }
  catch { return false; }
  return Object.entries(provider.options).some(([key, value]) =>
    (typeof value === 'string' || typeof value === 'number') && endpointParameter(url, key, String(value), packed));
}

export function normalizeUrlPlaceholders(value: string) {
  return value.replace(/\$\{\s*[\w.]+\s*\}|\{\{\s*[\w.]+\s*\}\}/g, '${query}');
}

export function credentialUrl(value: Value, packed = false) {
  if (typeof value !== 'string' || (!value.includes('?') && !value.includes('@'))) return false;
  // Normalize placeholders before parsing so spaces inside them do not
  // split a URL. URLSearchParams decodes both form-style '+' and '%20'.
  const normalized = normalizeUrlPlaceholders(value);
  function password(text: string) {
    try { return !runtimePlaceholder(decodeURIComponent(text)); }
    catch { return true; }
  }
  try {
    const parsed = new URL(normalized, 'https://migration.invalid/');
    if ((parsed.password && password(parsed.password)) || (parsed.username && normalized.includes(':@'))) return true;
    for (const [key, literal] of parsed.searchParams)
      if ((sensitiveParameter(key) && !runtimePlaceholder(literal)) || endpointParameter(parsed, key, literal, packed)) return true;
  } catch {
    const query = normalized.indexOf('?');
    if (query >= 0) for (const [key, literal] of new URLSearchParams(normalized.slice(query + 1)))
      if (sensitiveParameter(key) && !runtimePlaceholder(literal)) return true;
  }
  // Shell assignments and text assets can embed a connection URI in prose.
  for (const match of normalized.matchAll(/[a-z][a-z0-9+.\-]*:\/\/[^\s/?#@:]*:([^\s/?#@]+)@/gi))
    if (password(match[1])) return true;
  return false;
}
export function comparison(config: Config) {
  const known: Record<string, string> = Object.create(null);
  visitValues(config, (keys, value) => {
    if (keys[0] === 'vocab' && keys[1] === 'external' && keys[3] === 'options' &&
        providerCredential(lookup(config, keys.slice(0,3)))) return;
    if (value !== undefined && (!value || typeof value !== 'object') && !credentialUrl(value) && !credentialPath(keys, value)) {
      known[keys.join('.')] = hash(JSON.stringify(value));
    }
  });
  return known;
}
