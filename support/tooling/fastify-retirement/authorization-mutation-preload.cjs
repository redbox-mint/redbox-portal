'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const overlay = JSON.parse(process.env.FM043_MUTATION_OVERLAY ?? 'null');
if (overlay) {
  const { original, copy, loaded } = overlay;
  const core = path.resolve(__dirname, '../../../packages/redbox-core');
  const source = path.relative(path.join(core, 'src'), original).replace(/\.ts$/, '.js');
  const compiled = path.join(core, 'dist-test/redbox-core/src', source);
  // FM-019 exercises a packed consumer. Keep resolution relative to the
  // original JS module in either the workspace test build or installed core.
  const packed = '/node_modules/@researchdatabox/redbox-core/dist/' + source;
  const javascript = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (filename !== compiled && !(filename.includes('/fm019-consumer-') && filename.endsWith(packed))) {
      return javascript(module, filename);
    }
    writeFileSync(loaded, original);
    return module._compile(readFileSync(copy, 'utf8'), filename);
  };
}
