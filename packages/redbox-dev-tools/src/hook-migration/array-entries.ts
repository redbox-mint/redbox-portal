import { fieldFlags, normalizeField } from './solr';
import * as path from 'node:path';
import * as ts from 'typescript';
import { validateRecordHookConfiguration } from '@researchdatabox/redbox-core/dist/services/record-hooks/coordinator';
import { isRecordSchemaIntegrationPinConfig } from '@researchdatabox/redbox-core/dist/config/recordSchema.config';
import type { Report } from './discovery';
import { Config, Value, object, visitValues } from './static-config';

// Follow the installed core's declaration graph, including index signatures
// and nested arrays. Only read trusted config declarations and TS libraries.
// No customer tsconfig, source files, plugins or module resolution hooks.
function configTypes() {
  const dir = path.join(path.dirname(require.resolve('@researchdatabox/redbox-core')), 'config');
  const options: ts.CompilerOptions = { types: [], lib: ['lib.es5.d.ts'], strictNullChecks: true,
    moduleResolution: ts.ModuleResolutionKind.Node10, skipLibCheck: true };
  const host = ts.createCompilerHost(options);
  const lib = path.dirname(ts.getDefaultLibFilePath(options));
  const trusted = (file: string) => file.endsWith('.d.ts') && [dir, lib].includes(path.dirname(file));
  host.readFile = file => trusted(file) ? ts.sys.readFile(file) : undefined;
  host.fileExists = file => trusted(file) && ts.sys.fileExists(file);
  const files = ['index', 'report.config'].map(name => path.join(dir, name + '.d.ts'));
  const program = ts.createProgram(files, options, host);
  const checker = program.getTypeChecker();
  function root(file: string, name: string) {
    const declaration = program.getSourceFile(file)?.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === name);
    if (!declaration) throw Error('Missing core declaration for ' + name);
    return checker.getTypeAtLocation(declaration);
  }
  const config = root(files[0], 'SailsConfig');
  const report = root(files[1], 'ReportDefinition');
  function child(type: ts.Type, key: string) {
    const property = type.getProperty(key);
    return (property ? checker.getTypeOfSymbol(property) :
      /^\d+$/.test(key) && type.getNumberIndexType() || type.getStringIndexType())?.getNonNullableType();
  }
  return (keys: string[]) => {
    const reports = keys[0] === 'reports';
    let type: ts.Type | undefined = reports ? report : config;
    for (const key of reports ? keys.slice(2) : keys) type = type && child(type, key);
    const item = type?.getNumberIndexType();
    return (entry: Value) => !item || complete(checker, item, entry);
  };
}

let entryValidator: ReturnType<typeof configTypes> | undefined;
const text = (value: Value) => typeof value === 'string' && !!value.trim();

function complete(checker: ts.TypeChecker, type: ts.Type, value: Value): boolean {
  if (type.isUnion()) return type.types.some(branch => complete(checker, branch, value));
  if (type.flags & ts.TypeFlags.Null) return value === null;
  if (type.isStringLiteral()) return value === type.value;
  if (type.flags & ts.TypeFlags.StringLike) return typeof value === 'string';
  if (type.flags & ts.TypeFlags.NumberLike) return typeof value === 'number';
  if (type.flags & ts.TypeFlags.BooleanLike) return typeof value === 'boolean';
  if (!(type.flags & ts.TypeFlags.Object)) return true;
  if (checker.isArrayType(type) || checker.isTupleType(type)) return Array.isArray(value);
  if (!object(value)) return false;
  return type.getProperties().every(property => (property.flags & ts.SymbolFlags.Optional) ||
    (Object.hasOwn(value, property.name) && value[property.name] !== undefined &&
      complete(checker, checker.getTypeOfSymbol(property), value[property.name])));
}

export function checkArrayEntries(config: Config, report: Report) {
  const missing = (keys: string[]) => report('config', 'MISSING_V4_DEFINITION', 1, keys.join('.'), keys);
  function controls(value: Value, keys: string[]) {
    if (!Array.isArray(value)) return missing(keys);
    for (const [index, field] of value.entries()) {
      const scope = [...keys, String(index)];
      if (!object(field) || !text(field.class)) missing(scope);
      if (!object(field)) continue;
      const nested = object(field.definition) && field.definition.fields !== undefined;
      const children = nested && object(field.definition) ? field.definition.fields : field.fields;
      if (children !== undefined) controls(children, [...scope, ...(nested ? ['definition'] : []), 'fields']);
    }
  }
  visitValues(config, (keys, value) => {
    const [root, , group, mode, phase] = keys;
    if ((root === 'form' && keys[1] === 'forms' && keys.length === 4 && mode === 'fields') ||
        (root === 'forms' && keys.length === 3 && group === 'fields')) {
      controls(value, root === 'forms' ? ['form', ...keys] : keys);
      return;
    }
    // Older exports also use a flat list, sometimes wrapping each trigger.
    if (root === 'recordtype' && group === 'hooks' && keys.length === 3 && Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        const trigger = object(entry) && object(entry.triggerConfiguration) ? entry.triggerConfiguration : entry;
        if (!object(trigger) || !text(trigger.function)) missing([...keys, String(index)]);
      }
      return;
    }
    const hooks = root === 'recordtype' && group === 'hooks' && keys.length === 5 &&
      (phase === 'pre' || phase === 'post' || phase === 'postSync');
    if (hooks) {
      // Validate policy and duplicate IDs with the runtime parser. Service
      // references are checked statically by checkReferences, never invoked.
      if (!Array.isArray(value)) return missing(keys);
      let invalid = false;
      for (const [index, entry] of value.entries()) {
        if (!object(entry) || !text(entry.function)) {
          missing([...keys, String(index)]);
          invalid = true;
        }
      }
      if (invalid) return;
      try {
        validateRecordHookConfiguration({ hooks: { [mode]: { [phase]: value } } }, [mode], () => () => undefined, [phase]);
      } catch {
        missing(keys);
      }
      return;
    }
    const jobs = root === 'agendaQueue' && keys.length === 2 && keys[1] === 'jobs';
    if (jobs && !Array.isArray(value)) {
      if (!object(value)) return missing(keys);
      for (const [id, job] of Object.entries(value)) {
        if (!id.trim() || !object(job) || !text(job.fnName)) missing([...keys, id]);
      }
    }
    if (!Array.isArray(value)) return;
    // Solr inherits omitted flags from the field type. Preserve omission
    // even though the core declaration describes fully specified fields.
    const solrSchema = root === 'solr' && keys[1] === 'cores' && keys.length === 5 && mode === 'schema';
    const solrField = solrSchema && (phase === 'add-field' || phase === 'add-dynamic-field');
    const validate = (entryValidator ??= configTypes())(keys);
    for (const [index, item] of value.entries()) {
      const entry = solrField ? normalizeField(item) : item;
      const valid = jobs ? object(entry) && text(entry.name) && text(entry.fnName)
        : solrSchema && phase === 'add-copy-field' ? object(entry) && text(entry.source) &&
          (Array.isArray(entry.dest) ? entry.dest.length > 0 && entry.dest.every(text) : text(entry.dest))
        : solrField ? object(entry) && text(entry.name) && text(entry.type) &&
          fieldFlags.every(flag =>
            !Object.hasOwn(entry, flag) || typeof entry[flag] === 'boolean')
        : root === 'recordSchema' && keys[1] === 'integrationPins' ? isRecordSchemaIntegrationPinConfig(entry)
        : validate(entry);
      if (!valid) missing([...keys, String(index)]);
    }
  });
}
