import type { Expression } from 'typescript';
import { jsonataCompile } from '@researchdatabox/sails-ng-common';
import { checkAst } from './migration-verification';

export function checked(template: string) {
  checkAst(jsonataCompile(template).ast());
  return template;
}

// JSONata counts code points. Each surrogate pair adds one more JS code unit.
export const jsLength = (v: string) =>
  String.raw`($length(${v}) + $count($match(${v}, /[\uD800-\uDBFF][\uDC00-\uDFFF]/)))`;

// A non-Unicode regex reads UTF-16 code units, including individual surrogate halves.
export function access(root: string, keys: (string | number)[]) {
  return keys.reduce<string>(
    (path, key) =>
      typeof key === 'number' || /^(0|[1-9]\d*)$/.test(key)
        ? String.raw`($base := ${path}; $type($base) = "string" ? $match($base, /[\s\S]/)[${key}].match : $type($base) = "array" ? $base[${key}] : $type($base) = "object" ? $lookup($base,"${key}"))`
        : // JS reads a single property. JSONata's dot and $lookup both project across arrays.
          `($base := ${path}; $type($base) = "object" ? $lookup($base, ${JSON.stringify(key)}))`,
    root
  );
}

// JS Array.toString recursively joins elements and blanks null slots.
export const interpolate = (expr: string) => `($coerce:=function($x){$not($exists($x)) or $x=null ? "" :
          $type($x)="array" ? $join([$map($x,function($item){$coerce($item)})],",") :
          $type($x)="object" ? "[object Object]" : $string($x)}; $coerce(${expr}))`;

export const truth = (value: string) =>
  `($v := ${value}; $exists($v) and ($type($v) in ["array","object"] or $boolean($v)))`;
export const includes = (value: string, needle: string) =>
  `($collection := ${value}; $type($collection) = "array" ? (${needle} in $collection) : $type($collection) = "string" ? $contains($collection, $string(${needle})) : $type($collection) = "object" ? (${needle} in $each($collection,function($x){$x})) : false)`;

// Convert JSON primitives to the numeric operand of JS abstract equality.
// An invalid numeric string must never reach JSONata's throwing $number.
const numeric = (x: string) =>
  `($s := $trim($string(${x})); $type(${x}) = "boolean" ? $number(${x}) : $s = "" ? 0 :
  $contains($s,/^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+)$/) ? $number($lowercase($s)) :
  $contains($s,/^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/) ?
    ($unsigned := $replace($s,/^[+-]/,"");
     $decimal := $replace($replace($unsigned,/^\\./,"0."),/\\.([eE]|$)/,".0$1");
     ($substring($s,0,1) = "-" ? -1 : 1) * $number($decimal)) : $lookup({}, "missing"))`;
function equality(a: string, b: string, loose: boolean) {
  if (!loose)
    return `($a := ${a}; $b := ${b}; ($not($exists($a)) and $not($exists($b))) or ($type($a) = $type($b) and $a = $b))`;
  const primitive = (x: string) =>
    `($type(${x}) = "array" ? ($count(${x}) = 0 ? "" : $join($map(${x}, function($i){$i = null ? "" : $type($i) = "object" ? "[object Object]" : $string($i)}),",")) : $type(${x}) = "object" ? "[object Object]" : ${x})`;
  return `($left := ${a}; $right := ${b}; $a := ${primitive('$left')}; $b := ${primitive('$right')};
    $not($exists($a)) or $a = null ? ($not($exists($b)) or $b = null) :
    $not($exists($b)) or $b = null ? false :
    $type($a) = $type($b) ? $a = $b : (${numeric('$a')} = ${numeric('$b')}))`;
}

export function translate(
  expression: string,
  resolve: (keys: string[], emptySafe?: boolean) => string,
  literal?: (value: string) => void
) {
  const ts: typeof import('typescript') = require('typescript');
  if (!expression.includes('<%') && !expression.includes('${')) return JSON.stringify(expression);
  const match = /^<%[=-]((?:(?!<%|%>)[\s\S])*)%>$/.exec(expression);
  if (!match) throw Error('Expected one complete template interpolation');
  const source = match[1];
  const file = ts.createSourceFile('rule.js', '(' + source + ')', ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const statement = file.statements[0];
  if ((file as any).parseDiagnostics.length || file.statements.length !== 1 || !ts.isExpressionStatement(statement))
    throw Error('Expected one expression');
  function emit(node: Expression): string {
    if (ts.isParenthesizedExpression(node)) return emit(node.expression);
    if (ts.isStringLiteral(node)) {
      literal?.(node.text);
      return JSON.stringify(node.text);
    }
    if (ts.isNumericLiteral(node)) return String(Number(node.text));
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind))
      return node.getText();
    if (ts.isArrayLiteralExpression(node)) return '[' + node.elements.map(emit).join(',') + ']';
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return '$not(' + truth(emit(node.operand)) + ')';
    if (ts.isConditionalExpression(node))
      return `(${truth(emit(node.condition))} ? ${emit(node.whenTrue)} : ${emit(node.whenFalse)})`;
    if (ts.isBinaryExpression(node)) {
      const literalOperand = (operand: Expression): boolean =>
        ts.isParenthesizedExpression(operand)
          ? literalOperand(operand.expression)
          : ts.isArrayLiteralExpression(operand) || ts.isObjectLiteralExpression(operand);
      if (
        ['===', '!==', '==', '!='].includes(node.operatorToken.getText()) &&
        (literalOperand(node.left) || literalOperand(node.right))
      )
        throw Error('Equality against array or object literals is unsupported');
      const a = emit(node.left),
        b = emit(node.right),
        op = node.operatorToken.getText();
      if (['===', '!==', '==', '!='].includes(op)) {
        const eq = equality(a, b, op.length === 2);
        return op.startsWith('!') ? '$not(' + eq + ')' : eq;
      }
      if (op === '&&' || op === '||')
        return `($lhs := ${a}; ${truth('$lhs')} ? ${op === '&&' ? b : '$lhs'} : ${op === '&&' ? '$lhs' : b})`;
    }
    if (ts.isCallExpression(node)) {
      const args = node.arguments.map(emit),
        fn = node.expression.getText();
      if (fn === '_.isEmpty' && args.length === 1)
        return `($item := ${args[0]}; $type($item) = "array" ? $count($item) = 0 : $type($item) = "object" ? $count($keys($item)) = 0 : $type($item) = "string" ? $item = "" : true)`;
      if (fn === '_.includes' && args.length === 2) return includes(args[0], args[1]);
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'includes' &&
        args.length === 1
      )
        return includes(emit(node.expression.expression), args[0]);
    }
    const keys: string[] = [];
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (ts.isPropertyAccessExpression(node)) keys.unshift(node.name.text);
      else if (ts.isStringLiteral(node.argumentExpression)) keys.unshift(node.argumentExpression.text);
      else throw Error('Dynamic property index');
      node = node.expression;
    }
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined' && !keys.length) return '$lookup({}, "missing")';
      if (keys.at(-1) === 'length') {
        const base = resolve([node.text, ...keys.slice(0, -1)]);
        return `($base := ${base}; $type($base) = "array" ? $count($base) : $type($base) = "string" ? ${jsLength('$base')} : $type($base) = "object" ? $lookup($base,"length"))`;
      }
      // A nonempty string comparison treats undefined and the empty string alike.
      const parent = node.parent;
      if (
        (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
        (ts.isCallExpression(parent) && parent.expression.getText() === '_.isEmpty')
      )
        return resolve([node.text, ...keys], true);
      if (ts.isBinaryExpression(parent) && ['===', '!==', '==', '!='].includes(parent.operatorToken.getText())) {
        const other = parent.left === node ? parent.right : parent.left;
        if (ts.isStringLiteral(other) && other.text !== '') return resolve([node.text, ...keys], true);
      }
      return resolve([node.text, ...keys]);
    }
    throw Error('Unsupported Lodash expression');
  }
  return checked(emit(statement.expression));
}
