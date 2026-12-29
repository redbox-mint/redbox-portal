const config = {
  require: 'chai',
  recursive: true,
  slow: 2000,
  timeout: '20s',
  ui: 'bdd',
  global: ['sails', '_', 'expect'],
};

if (process.env.CI === 'true') {
  console.log('Mocha running in CI.');
  // (For CI) Run mocha and write results to a junit format file:
  config['reporter'] = 'xunit';
  config['reporter-option'] =
    'output=/opt/redbox-portal/node_modules/@researchdatabox/sails-hook-redbox-storage-mongo/support/junit/unit-mocha.xml';
} else {
  console.log('Mocha running in local dev.');
  // (For development) Run mocha and show the results on stdout:
  config['reporter'] = 'spec';
}

export default config;
export { config as 'module.exports' };
