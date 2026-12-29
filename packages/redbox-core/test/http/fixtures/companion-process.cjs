const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHook } = require('node:async_hooks');
const { pathToFileURL } = require('node:url');
const { CompanionUploads } = require('../../../dist/http/express/companion');
(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sr-companion-process-'));
  const owner = { config: {}, log: console };
  const input = {
    owner,
    path: '/companion',
    origins: ['http://127.0.0.1'],
    isReady: () => true,
    options: {
      secret: 'synthetic-companion-secret-at-least-32-characters',
      metrics: false,
      uploadUrls: ['http://localhost:1/upload'],
      filePath: directory,
      server: { host: 'localhost:1', protocol: 'http', path: '/companion' },
      providerOptions: {},
    },
  };
  // Observe only Companion's daily job. Other provider dependencies also create timers.
  const cleanup = new Map();
  const observer = createHook({
    init(id, type, triggerId, resource) {
      if (type !== 'Timeout') return;
      const stack = new Error().stack ?? '';
      if (/at scheduleNext .*[/\\]server[/\\]jobs\.[jt]s:/.test(stack)) cleanup.set(id, resource);
    },
    destroy(id) {
      cleanup.delete(id);
    },
  }).enable();
  const uploads = new CompanionUploads(input),
    server = createServer();
  assert.equal(cleanup.size, 0, 'Construction starts no cleanup timer');
  assert.equal(server.listenerCount('upgrade'), 0);
  await Promise.all([uploads.initialize(server), uploads.initialize(server)]);
  assert(uploads.bridge instanceof require('node:events').EventEmitter);
  assert(!(uploads.bridge instanceof require('node:http').Server), 'Companion creates no second HTTP server');
  assert.equal(server.listenerCount('upgrade'), 1, 'Repeated initialize attaches once');
  assert.equal(cleanup.size, 1, 'Production cleanup starts once during initialize');
  assert.equal(cleanup.values().next().value.hasRef(), false, 'Cleanup must not keep Node alive');
  const loggerUrl = new URL('./server/logger.js', pathToFileURL(require.resolve('@uppy/companion')));
  const logger = await import(loggerUrl.href);
  const secret = 'private-provider-data';
  logger.setProcessName(secret);
  logger.debug(secret);
  logger.default.info(secret, secret, secret);
  logger.warn(secret, secret, secret);
  logger.error(new Error(secret, { cause: new Error(secret) }), secret, secret);
  const duplicate = new CompanionUploads({ ...input, owner: { config: {}, log: console } });
  await assert.rejects(duplicate.initialize(createServer()), /Only one Companion app\(\).*per process/);
  await duplicate.close();
  await uploads.drain({ deadline: Date.now() + 1000 });
  await uploads.close();
  await uploads.close();
  assert.equal(server.listenerCount('upgrade'), 0);
  assert.equal(uploads.bridge.eventNames().length, 0, 'Provider event bridge detaches');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cleanup.size, 1, 'Provider cleanup remains scheduled after stop');
  assert.equal(cleanup.values().next().value.hasRef(), false);
  observer.disable();
  assert.equal(server.listening, false);
  assert.equal(server.address(), null);
  assert.equal(uploads.requests.size, 0);
  assert.equal(uploads.transfers.size, 0);
  assert.equal(uploads.sockets.size, 0);
  const afterStop = new CompanionUploads({ ...input, owner: { config: {}, log: console } });
  await assert.rejects(afterStop.initialize(createServer()), /Only one Companion app\(\).*per process/);
  await afterStop.close();
  await rm(directory, { recursive: true, force: true });
  console.log(
    'Companion process qualification: construction inert, initialize once, production cleanup timer in initialize, singleton enforced after stop, event bridge detached.'
  );
  // Natural exit also proves the provider timer does not hold the process open.
})().catch(error => {
  console.error(error);
  process.exit(1);
});
