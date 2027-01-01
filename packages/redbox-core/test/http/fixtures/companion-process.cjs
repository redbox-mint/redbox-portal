const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHook } = require('node:async_hooks');
const { CompanionUploads } = require('../../../dist/http/integrations/companion/uploads');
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
  // Companion 7.3 uses an unreferenced native timer, not node-schedule.
  // Observe the real provider without substituting timers or invoking cleanup.
  const cleanup = new Map();
  const hook = createHook({
    init(id, type, _trigger, timer) {
      if (type === 'Timeout' && new Error().stack?.includes('/@uppy/companion/dist/server/jobs.js:'))
        cleanup.set(id, timer);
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
  assert.equal(cleanup.size, 1, 'Production cleanup starts during initialize');
  const duplicate = new CompanionUploads({ ...input, owner: { config: {}, log: console } });
  await assert.rejects(duplicate.initialize(createServer()), /Only one Companion app\(\).*per process/);
  await duplicate.close();
  await uploads.drain({ deadline: Date.now() + 1000 });
  await uploads.close();
  await uploads.close();
  assert.equal(server.listenerCount('upgrade'), 0);
  assert.equal(uploads.bridge.eventNames().length, 0, 'Provider event bridge detaches');
  assert.equal(server.listening, false);
  assert.equal(server.address(), null);
  assert.equal(uploads.requests.size, 0);
  assert.equal(uploads.transfers.size, 0);
  assert.equal(uploads.sockets.size, 0);
  hook.disable();
  assert.equal(cleanup.size, 1, 'Cleanup timer retains process lifetime after stop');
  assert.equal([...cleanup.values()][0].hasRef(), false, 'Cleanup does not keep the process alive');
  const afterStop = new CompanionUploads({ ...input, owner: { config: {}, log: console } });
  await assert.rejects(afterStop.initialize(createServer()), /Only one Companion app\(\).*per process/);
  await afterStop.close();
  await rm(directory, { recursive: true, force: true });
  console.log(
    'Companion process qualification: construction inert, initialize once, unreferenced cleanup timer in initialize, singleton enforced after stop, event bridge detached.'
  );
  // Let the process exit naturally. A referenced timer would hang the probe.
})().catch(error => {
  console.error(error);
  process.exit(1);
});
