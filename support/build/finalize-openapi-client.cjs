// Give the pinned TypeScript Axios generator's output native Node specifiers
// and use the Axios instance configured by existing CommonJS consumers.
const { readFileSync, writeFileSync } = require('node:fs');

for (const name of ['api', 'base', 'common', 'index']) {
  const file = `src/${name}.ts`;
  const source = readFileSync(file, 'utf8');
  const finalized = source
    .replace(/(from ['"]\.\/)(api|base|common|configuration)(['"])/g, '$1$2.js$3')
    .replace(
      /^import globalAxios(?:, \{ ([^}]+) \})? from ['"]axios['"];/gm,
      (_match, types) =>
        (types ? `import type { ${types} } from 'axios';\n` : '') + "import globalAxios = require('axios');"
    )
    .replace(
      /^import (?:type )?(\{ [^}]+ \} from ['"]axios['"]);$/gm,
      "import type $1 with { 'resolution-mode': 'require' };"
    );
  writeFileSync(file, finalized);
}
