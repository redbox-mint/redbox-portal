import { Script } from 'node:vm';
import * as ts from 'typescript';
import { resolveLiteral } from './bindings';

// Captured from tag v4.6.1, core/src/decorator/PopulateExportedMethods.decorator.ts
// and core/src/CoreService.ts (exports, production branch lines 69–70, 90–111,
// 113–114). CoreController uses the same export loop. The base contributes no
// inherited implementations here: we compare the hook's own methods only.
const runtime = `
const process = {env:{}};
const _ = {isFunction: value => typeof value === 'function'};
const console = {error() {}};
function PopulateExportedMethods <T extends { new (...args: any[]): {} }>(constructor: T) {
  if(process.env["sails_redbox__mochaTesting"] !== "true") {
  return class extends constructor {

      _exportedMethods: any =Object.getOwnPropertyNames(constructor.prototype)
      .filter(prop => prop !== 'constructor' && typeof this[prop] === 'function');
    };
  } else {
    return constructor;
  }
}
class Core {
  _defaultExportedMethods = ['_config','convertToType'];
  _exportedMethods = [];
    public exports(): any {
      let exportedMethods: any = {};
      // Merge default array and custom array from child.
      let methods: any = this._defaultExportedMethods.concat(this._exportedMethods);


      for (let i = 0; i < methods.length; i++) {
        // Check if the method exists.
        if (typeof this[methods[i]] !== 'undefined') {
          // Check that the method shouldn't be private. (Exception for _config, which is a sails config)
          if (methods[i][0] !== '_' || methods[i] === '_config') {

            if (_.isFunction(this[methods[i]])) {
              exportedMethods[methods[i]] = this[methods[i]].bind(this);
            } else {
              exportedMethods[methods[i]] = this[methods[i]];
            }
          } else {
            console.error('The method "' + methods[i] + '" is not public and cannot be exported. ' + this);
          }
        } else {
          console.error('The method "' + methods[i] + '" does not exist on the controller ' + this);
        }
      }
      return exportedMethods;
    }
}
`;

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

// Compile a declaration-only copy. Never evaluate hook expressions, constructors,
// imports, method bodies or decorators. Only JSON-quoted names enter the script.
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
  // Replay list mutations on the instance, after field initialization. Only
  // literal data enters the VM; lifecycle callbacks are registered but not run.
  const init: string[] = [];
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
        init.push(expr.expression.getText() + '(...' + JSON.stringify(args) + ');');
      } else if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (expr.left.getText() === 'this._exportedMethods') {
          if (!ts.isArrayLiteralExpression(expr.right)) return;
          const names = [];
          for (const item of expr.right.elements) {
            if (!ts.isStringLiteralLike(item)) return;
            names.push(item.text);
          }
          init.push('this._exportedMethods=' + JSON.stringify(names) + ';');
        } else if (!ts.isStringLiteralLike(expr.right) || expr.left.getText() !== 'this.logHeader') return;
      } else return;
    }
  }
  const inherited = inheritedMethods(cls).filter(name => name !== 'exports');
  const source =
    runtime +
    `
    class Base extends Core {
      ${inherited.map(name => '[' + JSON.stringify(name) + ']() {}').join('\n')}
    }
    class Hook extends Base {
      constructor(){super(); ${init.join('\n')} }
      _exportedMethods = ${JSON.stringify(explicit ?? [])};
      ${fields.map(name => '[' + JSON.stringify(name) + '] = () => {};').join('\n')}
      ${prototype.map(name => '[' + JSON.stringify(name) + ']() {}').join('\n')}
    }
    const Selected = ${decorated ? 'PopulateExportedMethods(Hook)' : 'Hook'};
    const instance=new Selected();
    if(!instance._exportedMethods.every(name=>typeof instance[name]==='function'))throw Error();
    JSON.stringify(Object.keys(Core.prototype.exports.call(instance)).filter(name=>instance._exportedMethods.includes(name)));
  `;
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  try {
    const result = new Script(js).runInNewContext(Object.create(null), {
      timeout: 250,
      contextCodeGeneration: { strings: false, wasm: false },
    });
    return JSON.parse(result) as string[];
  } catch {
    return undefined;
  }
}
