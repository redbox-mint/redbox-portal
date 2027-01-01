'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { matchingFiles } = require('../../packages/redbox-dev-tools/bin/mocha-selectors.cjs');

const output = path.resolve('.tmp/integration-tests');
const source = path.resolve('test');

try {
  const compiled = process.argv.slice(2).flatMap(selector => {
    const files = matchingFiles(selector, ['ts', 'js', 'cjs'], true);
    return files.map(file => {
      const absolute = path.resolve(file);
      if (!absolute.startsWith(source + path.sep) && !file.endsWith('.ts')) return file;
      const result = path.join(output, path.relative(process.cwd(), absolute)).replace(/\.ts$/, '.js');
      if (!result.startsWith(output + path.sep) || !fs.existsSync(result)) {
        throw new Error(`Missing compiled integration test for "${file}"`);
      }
      return path.relative(process.cwd(), result);
    });
  });
  console.log([...new Set(compiled)].join('\n'));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
