'use strict';

module.exports = {
  require: ['chai'],
  extension: ['js', 'cjs'],
  'fail-zero': true,
  recursive: true,
  slow: 2000,
  timeout: '30s',
  ui: 'bdd',
  exit: true,
  global: ['luxon', '_'],
};

if (process.env.CI === 'true') {
  console.log('Mocha running in CI.');
  // (For CI) Run mocha and write results to a junit format file:
  module.exports['reporter'] = 'xunit';
  module.exports['reporter-option'] = 'output=./.tmp/junit/backend-mocha/backend-mocha.xml';
} else {
  console.log('Mocha running in local dev.');
  // (For development) Run mocha and show the results on stdout:
  module.exports['reporter'] = 'spec';
}
