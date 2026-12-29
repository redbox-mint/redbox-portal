'use strict';
const { fork } = require('node:child_process');
const path = require('node:path');

async function withMount(run) {
  const child = fork(__filename, [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, REDBOX_ROOT_CONTEXT: '/repository', REDBOX_PORT: '0', REDBOX_HOSTNAME: '127.0.0.1' },
  });
  let ready, fail;
  const address = new Promise((resolve, reject) => { ready = resolve; fail = reject; });
  // With ignored stdio, exit is the drain signal. After an explicit IPC
  // disconnect Node 26 can exit cleanly without emitting close.
  const exited = new Promise(resolve => {
    child.once('error', () => {
      fail(new Error('Mounted fixture process failed'));
      if (!child.pid) resolve(false);
    });
    child.once('exit', (code, signal) => {
      fail(new Error('Mounted fixture exited before readiness'));
      resolve(code === 0 && !signal);
    });
  });
  child.once('message', port => {
    if (Number.isInteger(port) && port > 0 && port <= 65535) ready('http://127.0.0.1:' + port);
    else fail(new Error('Invalid mounted listener'));
  });
  const startup = setTimeout(() => fail(new Error('Mounted fixture startup timeout')), 300000);
  try {
    const url = await address;
    clearTimeout(startup);
    return await run(url);
  } finally {
    clearTimeout(startup);
    const deadline = setTimeout(() => child.kill('SIGKILL'), 120000);
    try {
      if (child.connected) child.disconnect();
      if (!await exited) throw new Error('Mounted fixture did not drain cleanly');
    } finally { clearTimeout(deadline); }
  }
}
module.exports = { withMount };

async function worker() {
  require('./compiledCore.cjs').requireCompiledCore();
  const { createPortalHost, persistenceStatus } = require('@researchdatabox/redbox-core/portal');
  const { FigsharePublishing } = require('@researchdatabox/redbox-core/dist/configmodels/FigsharePublishing.js');
  const { session } = require('./portalFixture.cjs');
  const sinon = require('sinon');
  let log, fixtureConfig;
  async function create() {
    log = Object.fromEntries(
      ['info', 'warn', 'error', 'fatal', 'debug', 'trace', 'verbose', 'silly', 'crit', 'log', 'blank', 'silent'].map(
        name => [
          name,
          (...args) => {
            if (['warn', 'error', 'fatal'].includes(name)) console.error(name, ...args);
          },
        ]
      )
    );
    const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, REDBOX_LOCAL_CONFIG, ...env } = process.env;
    return createPortalHost({
      appPath: process.cwd(),
      environment: 'integrationtest',
      portals: ['rdmp', 'alternate'],
      includeDevDependencies: true,
      env,
      files: {
        application: REDBOX_APPLICATION_CONFIG,
        environment: REDBOX_ENVIRONMENT_CONFIG,
        local: REDBOX_LOCAL_CONFIG,
      },
      log,
      requestLogging: () => fixtureConfig?.log?.requestChronicle,
      localesDirectory: path.resolve('language-defaults'),
    });
  }
  const isolated = session({
    create, persistenceStatus,
    async bind(portal, fixture, own) {
      const address = portal.host.address();
      if (portal.config.server.rootContext !== '/repository' || address.address !== '127.0.0.1')
        throw new Error('Unexpected mounted deployment');
      const configs = portal.data.reference.appConfigs.get();
      const original = configs.getAppConfigurationForBrand.bind(configs);
      const config = new FigsharePublishing();
      config.administrationEnabled = true;
      config.connection.token = 'synthetic-private-value';
      const stub = sinon.stub(configs, 'getAppConfigurationForBrand');
      own(() => stub.restore());
      stub.callsFake(name => name === 'default' ? { ...original(name), figsharePublishing: config } : original(name));
      fixture.port = address.port;
    },
  });
  const disconnected = new Promise(resolve => process.once('disconnect', resolve));
  try {
    const fixture = await isolated.start();
    if (process.connected) {
      process.send(fixture.port);
      await disconnected;
    }
  } finally { await isolated.close(); }
}
if (require.main === module) worker().catch(() => { process.exitCode = 1; if (process.connected) process.disconnect(); });
