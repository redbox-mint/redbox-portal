import { readFileSync } from 'node:fs';
import ajv = require('ajv');
import type { ValidateFunction } from 'ajv';
import { formObject } from './FormConfigLint';

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  allOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
};

export interface FormSchemaProblem {
  pointer: string;
  expected: string;
  kind: 'type' | 'literal';
}

const escapePointerKey = (value: string) => value.replaceAll('~', '~0').replaceAll('/', '~1');
const validator = new ajv.Ajv({ strict: false });
const validators = new Map<string, ValidateFunction>();
let document: Schema & { definitions: Record<string, Schema> };

const dereference = (schema: Schema): Schema =>
  schema.$ref ? document.definitions[schema.$ref.slice('#/definitions/'.length)] : schema;

function checkValue(schema: Schema, value: unknown): Omit<FormSchemaProblem, 'pointer'> | undefined {
  const { type, const: literal, enum: choices } = schema;
  if (!type && literal === undefined && !choices) return;
  const constraints = { type, const: literal, enum: choices };
  const key = JSON.stringify(constraints);
  let validate = validators.get(key);
  if (!validate) {
    validate = validator.compile(JSON.parse(key));
    validators.set(key, validate);
  }
  if (validate(value)) return;
  const names: Record<string, string> = {
    string: 'text',
    number: 'a number',
    integer: 'a whole number',
    boolean: 'true or false',
    array: 'a list',
    object: 'a JSON object',
    null: 'null',
  };
  if (validate.errors?.[0]?.keyword === 'type') {
    const expected = (Array.isArray(type) ? type : [type!]).map((item) => names[item] ?? item).join(' or ');
    return { expected, kind: 'type' };
  }
  return { expected: 'a supported value', kind: 'literal' };
}

/** Narrow generated union variants with the literal fields present in the draft. */
function chooseBranches(branches: Schema[], value: Record<string, unknown>): Schema[] {
  const discriminants = new Map<string, Set<Schema>>();
  function collect(schema: Schema, branch: Schema, input: Record<string, unknown>, path: string, depth: number): void {
    const { properties } = dereference(schema);
    if (!properties) return;
    for (const [key, field] of Object.entries(properties)) {
      if (!Object.hasOwn(input, key)) continue;
      const at = path + '/' + key;
      const setting = input[key];
      if (field.const !== undefined && setting === field.const) {
        if (!discriminants.has(at)) discriminants.set(at, new Set());
        discriminants.get(at)!.add(branch);
      }
      if (depth && formObject(setting)) collect(field, branch, setting, at, depth - 1);
    }
  }
  branches.forEach((branch) => collect(branch, branch, value, '', 1));
  for (const matching of discriminants.values()) {
    const narrowed = branches.filter((branch) => matching.has(branch));
    if (narrowed.length) branches = narrowed;
  }
  // Optional discriminator fields select the variant that handles their omission.
  const missing = branches.map(
    (branch) => (dereference(branch).required ?? []).filter((key) => !Object.hasOwn(value, key)).length,
  );
  return branches.filter((_branch, index) => missing[index] === Math.min(...missing));
}

function inspect(schema: Schema, value: unknown, pointer: string): FormSchemaProblem[] {
  schema = dereference(schema);
  if (schema.anyOf) {
    const branches = formObject(value) ? chooseBranches(schema.anyOf, value) : schema.anyOf;
    let closest: FormSchemaProblem[] | undefined;
    for (const branch of branches) {
      const problems = inspect(branch, value, pointer);
      if (!problems.length) return [];
      if (!closest || problems.length < closest.length) closest = problems;
    }
    return closest ?? [];
  }
  const expected = checkValue(schema, value);
  if (expected) return [{ pointer, ...expected }];
  if (schema.allOf) return schema.allOf.flatMap((part) => inspect(part, value, pointer));
  if (schema.items && Array.isArray(value)) {
    const item = schema.items;
    return value.flatMap((entry, index) => inspect(item, entry, pointer + '/' + index));
  }
  if (!formObject(value)) return [];
  return Object.entries(value).flatMap(([key, setting]) => {
    const child =
      schema.properties && Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : typeof schema.additionalProperties === 'object'
          ? schema.additionalProperties
          : undefined;
    return child ? inspect(child, setting, pointer + '/' + escapePointerKey(key)) : [];
  });
}

/**
 * Validate authored settings with the published schema. Validate types of present
 * properties with Ajv after resolving the generated unions. Runtime construction
 * owns required settings because it can supply defaults and accept legacy extras.
 */
export function formSchemaProblems(configuration: unknown): FormSchemaProblem[] {
  document ??= JSON.parse(readFileSync(require.resolve('../../dist/forms/form-config.schema.json'), 'utf8'));
  return inspect(document, configuration, '');
}
