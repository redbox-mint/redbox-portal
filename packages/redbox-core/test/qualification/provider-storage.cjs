// The deployed storage package still loads Core.Service. Keep its module graph,
// logging facade and connection pools separate from the standalone provider.
const { cleanup } = require('./provider-cleanup.cjs');
const assert = require('node:assert/strict');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { nothingLogger: log } = require('@researchdatabox/sails-ng-common');
const { storagePorts } = require('./storage-ports.cjs');
const runtime = require('../../dist/persistence/runtime');

const methods = [
  'createIntegrationAudit', 'create', 'getMeta', 'setRecordFields', 'pendingFigshareIntents',
  'recoverStaleFigshareIntents', 'acknowledgeFigshareIntent', 'findFigshareArticleRecords',
  'hasFigshareArticleReference', 'scanFigshareRecords',
];

async function serve(url) {
  const owner = {
    config: { datastores: { mongodb: { url }, redboxStorage: { url } } }, log,
  };
  assert.equal(Object.hasOwn(global, 'sails'), false);
  const storage = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight');
  const { createPrismaStorage } = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage');
  const { prepareSelectedPersistenceIndexes } = require('../../dist/persistence/maintenance');
  try {
    assert.equal((await prepareSelectedPersistenceIndexes(owner, 'ensure', { storage })).ready, true);
    await require('../../dist/persistence/storage/runtime').initializeOwnedStoragePersistence(owner);
    const adapter = await createPrismaStorage(owner, storagePorts(log));
    assert.equal(owner.config.beforeShutdown, undefined);
    const stopped = Promise.withResolvers();
    parentPort.on('message', async ({ id, method, args }) => {
      if (method === 'close') return stopped.resolve();
      try {
        assert(methods.includes(method));
        const result = await adapter[method](...args);
        parentPort.postMessage({ id, result, oid: method === 'create' ? args[1].redboxOid : undefined });
      } catch {
        parentPort.postMessage({ id, failed: true });
      }
    });
    parentPort.postMessage({ id: 0 });
    await stopped.promise;
  } finally {
    await cleanup(
      () => runtime.cleanupPersistence(owner),
      () => assert.equal(runtime.persistenceStatus(owner).pools, 0),
      () => assert.equal(owner.config.beforeShutdown, undefined),
      () => assert.equal(Object.hasOwn(global, 'sails'), false),
    );
  }
}

if (parentPort && workerData?.providerStorage) {
  serve(workerData.url)
    .then(() => parentPort.postMessage({ closed: true }))
    .catch(() => { process.exitCode = 1; })
    .finally(() => parentPort.close());
}

exports.openStorage = async url => {
  const worker = new Worker(__filename, { workerData: { providerStorage: true, url } });
  const ready = Promise.withResolvers();
  const pending = new Map([[0, ready]]);
  let sequence = 0;
  let closing;
  let shutdownRequested = false;
  let acknowledged = false;
  let failed = false;
  const exit = new Promise(resolve => worker.once('exit', code => {
    for (const request of pending.values()) request.reject(new Error('Storage worker exited'));
    if (!acknowledged || code !== 0) failed = true;
    resolve(code);
  }));
  worker.on('error', () => { failed = true; });
  worker.on('message', ({ id, result, oid, failed, closed }) => {
    if (closed) {
      acknowledged = shutdownRequested;
      return;
    }
    const request = pending.get(id);
    pending.delete(id);
    if (failed) request.reject(new Error('Provider storage operation failed'));
    else request.resolve({ result, oid });
  });
  try {
    await ready.promise;
  } catch {
    await exit;
    throw new Error('Provider storage initialization failed');
  }
  const storage = Object.fromEntries(methods.map(method => [method, async (...args) => {
    if (closing || failed) throw new Error('Provider storage unavailable');
    const id = ++sequence;
    const request = Promise.withResolvers();
    pending.set(id, request);
    try {
      worker.postMessage({ id, method, args });
      const { result, oid } = await request.promise;
      if (method === 'create') args[1].redboxOid = oid;
      return result;
    } finally {
      pending.delete(id);
    }
  }]));
  storage.close = () => closing ??= (async () => {
    await Promise.allSettled([...pending.values()].map(request => request.promise));
    if (!failed) {
      shutdownRequested = true;
      try {
        worker.postMessage({ method: 'close' });
      } catch {
        failed = true;
        await worker.terminate();
      }
    }
    assert.equal(await exit, 0);
    if (failed || !acknowledged) throw new Error('Storage worker shutdown failed');
  })();
  return storage;
};
