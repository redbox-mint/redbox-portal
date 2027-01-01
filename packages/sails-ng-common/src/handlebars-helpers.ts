import type Handlebars from 'handlebars';
import { normaliseVisual } from './config/names/naming-helpers.js';
import { handlebarsInstance as compilerInstance } from './handlebars-browser-compiler.js';

export {
  handlebarsHelperDefinitions,
  loadMarkdownParser,
  dateModifyOperations,
  dateModifyShiftUnits,
  dateModifyPlusUnits,
} from './handlebars-helper-definitions.js';

/** The original full compiler instance for Node/CommonJS callers. */
export function handlebarsInstance(): typeof Handlebars {
  return compilerInstance();
}

export function handlebarsPrecompile(input: unknown, options?: PrecompileOptions): TemplateSpecification {
  return handlebarsInstance().precompile(normaliseVisual(input), options);
}

export function handlebarsCompile(input: unknown, options?: CompileOptions): HandlebarsTemplateDelegate {
  return handlebarsInstance().compile(normaliseVisual(input), options);
}

export function handlebarsTemplate(precompilation: TemplateSpecification): HandlebarsTemplateDelegate {
  return handlebarsInstance().template(precompilation);
}

export type { DateModifyOperations } from './handlebars-helper-definitions.js';
