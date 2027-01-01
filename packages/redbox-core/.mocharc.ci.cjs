'use strict';

const { existsSync } = require('node:fs');
const { join } = require('node:path');
const defaults = require('./.mocharc.cjs');

// These CPU-heavy suites took 26 minutes together. Keep both CI jobs below
// CircleCI's one-hour limit without changing the default local selection.
const contracts = [
  'FastifyHostSurvival',
  'loggingSurvival',
  'rawBoundaryReconciliation',
  'registration-types',
  'routes-differential',
].map(name => `dist-test/redbox-core/test/http/fastify/${name}.test.js`);

switch (process.env.REDBOX_CORE_TEST_GROUP) {
  case 'core':
    module.exports = { ...defaults, ignore: [...defaults.ignore, ...contracts] };
    break;
  case 'http-contracts':
    for (const file of contracts) {
      if (!existsSync(join(__dirname, file)) || defaults.ignore.includes(file)) {
        throw new Error(`Missing or excluded core HTTP contract: ${file}`);
      }
    }
    module.exports = { ...defaults, spec: contracts };
    break;
  default:
    throw new Error('Set REDBOX_CORE_TEST_GROUP to core or http-contracts');
}
