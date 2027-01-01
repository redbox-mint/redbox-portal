'use strict';

try {
  // Selector validation and the CLI both read the Mocha config.
  require('./register-hook-test-packages.mjs');
  const [project] = process.argv.splice(2, 1);
  require('./mocha-selectors.cjs').checkMochaSelectors(process.argv.slice(2), project);
  require('mocha/bin/mocha.js');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
