'use strict';

const { spawnSync } = require('node:child_process');
const { checkMochaSelectors } = require('./mocha-selectors.cjs');

function runCompiledMocha(args, env = process.env, project = 'test/tsconfig.json') {
  checkMochaSelectors(args, project);
  const result = spawnSync(process.execPath, [require.resolve('mocha/bin/mocha.js'), ...args], {
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (require.main === module) {
  try {
    process.exitCode = runCompiledMocha(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { runCompiledMocha };
