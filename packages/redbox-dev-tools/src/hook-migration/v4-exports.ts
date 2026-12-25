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
  if (!decorated && (!explicit || explicit.some(name => !prototype.includes(name) && !fields.includes(name)))) return;
  const source =
    runtime +
    `
    class Hook extends Core {
      _exportedMethods = ${JSON.stringify(explicit ?? [])};
      ${fields.map(name => '[' + JSON.stringify(name) + '] = () => {};').join('\n')}
      ${prototype.map(name => '[' + JSON.stringify(name) + ']() {}').join('\n')}
    }
    const Selected = ${decorated ? 'PopulateExportedMethods(Hook)' : 'Hook'};
    JSON.stringify(Object.keys(Core.prototype.exports.call(new Selected())));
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
