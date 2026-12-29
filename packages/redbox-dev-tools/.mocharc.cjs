module.exports = {
  extension: ['js'],
  spec: ['dist-test/test/**/*.test.js'],
  'fail-zero': true,
  timeout: 5000,
};

if (process.env.CI === 'true') {
  console.log('Mocha running in CI.');
  // (For CI) Run mocha and write results to a junit format file:
  module.exports['reporter'] = 'xunit';
  module.exports['reporter-option'] = 'output=support/junit/mocha.xml';
} else {
  console.log('Mocha running in local dev.');
  // (For development) Run mocha and show the results on stdout:
  module.exports['reporter'] = 'spec';
}
