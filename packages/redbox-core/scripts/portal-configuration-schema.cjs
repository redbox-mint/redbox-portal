// Build-time only. Installed startup validates the shipped schema without loading TypeScript.
const { resolve, join } = require('node:path');
const { readFileSync, writeFileSync } = require('node:fs');
const { format, resolveConfig } = require('prettier');
const { generateSchema } = require('typescript-json-schema');
const {
  readConfigFile,
  parseJsonConfigFileContent,
  createProgram,
  ModuleKind,
  ModuleResolutionKind,
  sys,
} = require('typescript');
const root = resolve(__dirname, '..');
const input = join(root, 'src/configuration/PortalDomainConfiguration.ts');
const file = join(root, 'src/configuration/portal-domains.schema.json');
const config = readConfigFile(join(root, 'tsconfig.json'), sys.readFile);
if (config.error) throw new Error('Cannot read core TypeScript configuration');
const options = parseJsonConfigFileContent(config.config, sys, root).options;
// The schema is independent of the consumer's module format. Resolve its
// imports uniformly so TypeScript does not encode machine-local resolution
// mode specifiers in names from native ESM packages.
const program = createProgram([input], {
  ...options,
  module: ModuleKind.ESNext,
  moduleResolution: ModuleResolutionKind.Bundler,
  composite: false,
  noEmit: true,
});
const schema = generateSchema(program, 'PortalDomainConfiguration', {
  required: true,
  strictNullChecks: true,
  ref: true,
  ignoreErrors: false,
});
if (!schema) throw new Error('Cannot generate portal domain configuration schema');
// Compiler discovery order can vary between a clean image and an incremental
// workspace. Only definition keys and unordered lists of references are sorted.
// Preserve property order, tuples, enums and all literal configuration values.
function stableSchema(key, value) {
  if (key === 'definitions' && value === schema.definitions)
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(name => [name, value[name]])
    );
  if (key === 'anyOf' && Array.isArray(value) && value.every(item => typeof item?.$ref === 'string'))
    return [...value].sort((a, b) => (a.$ref < b.$ref ? -1 : a.$ref > b.$ref ? 1 : 0));
  return value;
}

async function main() {
  const content = await format(JSON.stringify(schema, stableSchema), {
    ...(await resolveConfig(file)),
    parser: 'json',
  });
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8') !== content)
      throw new Error('Stale portal domain schema; run npm run generate:portal-config');
  } else writeFileSync(file, content);
  console.log('Portal domain configuration schema verified');
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
