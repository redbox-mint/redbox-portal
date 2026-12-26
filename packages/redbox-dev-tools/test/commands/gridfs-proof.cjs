// Standalone opt-in integration test. Only the random disposable container is writable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { buffer } = require('node:stream/consumers');
const { MongoClient, GridFSBucket } = require('mongodb');
const { GridFSDriver } = require('@researchdatabox/redbox-core/dist/storage/GridFSDriver');
const { inventoryScript, liveEvidence } = require('../../dist/hook-migration/live-inventory');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
const matrix = process.argv[3] ?? '--quick';
assert(['--quick', '--full'].includes(matrix), 'Choose --quick or --full for the report matrix');
const dir = fs.mkdtempSync(path.join(process.argv[2], 'proof-'));
// v4.6.1 lockfile, @researchdatabox/sails-hook-redbox-storage-mongo 1.4.10.
// Load the released implementation with inert Sails startup and unrelated export dependencies.
const source = fs.readFileSync(path.join(process.argv[2], 'package/api/services/MongoStorageService.js'));
assert.equal(digest(source), 'fe1e0221054f43b591ab00f69c4df24ab7dadc8972576ab79c1f13131c47284a');
const legacy = { exports: {} };
require('node:vm').runInNewContext(source.toString(), {
  exports: legacy.exports,
  module: legacy,
  _: require('lodash'),
  sails: { on() {}, log: { verbose() {} }, config: { record: { attachments: { stageDir: dir } } } },
  require(id) {
    if (id === '@researchdatabox/redbox-core-types')
      return {
        Services: {
          Core: {
            Service: class {
              exports() {
                return this;
              }
            },
          },
        },
        Attachment: class {},
      };
    if (id === 'json2csv') return { transforms: {} };
    return ['fs', 'util', 'stream', 'mongodb'].includes(id) ? require(id) : {};
  },
});
async function proof() {
  const id = docker('run', '-d', '--rm', '-p', '127.0.0.1::27017', 'mongo:9.0.4');
  let client;
  try {
    const url = 'mongodb://' + docker('port', id, '27017/tcp') + '/redbox-storage';
    global.sails = { config: { datastores: { redboxStorage: { url } } } };
    client = await MongoClient.connect(url);
    const db = client.db(),
      portal = client.db('redbox-portal');
    const v4 = legacy.exports;
    v4.gridFsBucket = new GridFSBucket(db);
    const storage = {
      keyPrefix: '',
      primaryDisk: 'primary',
      disks: { primary: { driver: 'gridfs', config: { datastore: 'redboxStorage', bucketName: 'fs' } } },
    };
    const {
      Services: { StorageManager },
    } = require('@researchdatabox/redbox-core/dist/services/StorageManagerService');
    const {
      Services: { StandardDatastream },
    } = require('@researchdatabox/redbox-core/dist/services/StandardDatastreamService');
    const {
      Controllers: { Record },
    } = require('@researchdatabox/redbox-core/dist/controllers/RecordController');
    const { nothingLogger } = require('@researchdatabox/sails-ng-common');
    const { of } = require('rxjs');
    global.sails.config.storage = {
      ...storage,
      stagingDisk: 'staging',
      disks: { ...storage.disks, staging: { driver: 'fs', config: { root: dir } } },
    };
    global.sails.services = {};
    global._ = require('lodash');
    global.sails.log = nothingLogger;
    global.BrandingService = { getBrandAndPortalPath: () => '' };
    const manager = (global.StorageManagerService = new StorageManager());
    await manager.processDynamicImports();
    await manager.bootstrap();
    const disk = manager.primaryDisk();
    const streams = new StandardDatastream();
    const oid = 'fixture',
      bytes = Buffer.alloc(531000, 83);
    const metadata = { fileId: 'legacy', name: 'study notes.txt', mimeType: 'text/plain', size: bytes.length };
    fs.writeFileSync(path.join(dir, metadata.fileId), bytes);
    await v4.addDatastream(oid, { fileId: metadata.fileId, metadata });
    const key = storage.keyPrefix + oid + '/legacy';
    const objects = [...(await disk.listAll(oid + '/')).objects];
    assert.deepEqual(
      objects.map(o => o.key),
      [key]
    );
    assert.equal(digest(await disk.getBytes(key)), digest(bytes));
    assert.equal(objects[0].contentType, undefined);
    assert.equal(objects[0].name, 'legacy');
    const secret = 'never-output-this';
    await db.collection('record').insertOne({
      metaMetadata: { type: 'rdmp', attachmentFields: ['files'] },
      workflow: { stage: 'draft' },
      metadata: { files: [metadata], title: secret },
    });
    // RecordController resolves response headers from attachmentFields, not the disk basename.
    const row = await db.collection('record').findOne({});
    const listing = await streams.listDatastreams(oid);
    assert.equal(listing[0].filename, key);
    assert.equal(listing[0].metadata.name, 'legacy');
    const response = new (require('node:stream').PassThrough)();
    const body = buffer(response);
    const headers = {};
    response.set = (name, value) => (headers[name] = value);
    response.attachment = name => (headers.name = name);
    await Record.prototype.doAttachment.call(
      {
        getReqBrand: () => ({}),
        initTusServer() {},
        logger: nothingLogger,
        getRecord: () => of(row),
        hasViewAccess: () => of(true),
        datastreamService: streams,
      },
      { param: key => ({ oid, attachId: 'legacy' })[key], method: 'GET', url: '/record/fixture', headers: {} },
      response
    );
    assert.equal(digest(await body), digest(bytes));
    assert.equal(headers.name, 'study notes.txt');
    assert.equal(headers['Content-Type'], 'text/plain');
    await portal.collection('recordtype').insertOne({ name: 'rdmp' });
    await portal.collection('workflowstep').insertOne({ name: 'draft' });
    await portal.collection('brandingconfig').insertOne({ name: 'default' });
    const role = await portal.collection('role').insertOne({ name: 'Researcher' });
    await portal.collection('pathrule').insertOne({ role: role.insertedId, path: '/read' });
    await portal.collection('agendaJobs').insertOne({ name: 'queued', nextRunAt: new Date(), data: secret });
    await portal.collection('user').insertOne({ email: secret });
    await db.createCollection('recordView', { viewOn: 'record', pipeline: [{ $project: { metadata: 1 } }] });
    const snapshot = async () => Promise.all([portal, db].map(async d => (await d.command({ dbHash: 1 })).md5));
    const before = await snapshot();
    const script = path.join(dir, 'inventory.js');
    fs.writeFileSync(script, inventoryScript());
    docker('cp', script, id + ':/inventory.js');
    const capture = () =>
      docker(
        'exec',
        '-e',
        'REDBOX_SOURCE_VERSION=4.6.1',
        id,
        'mongosh',
        'redbox-portal',
        '--quiet',
        '--norc',
        '--file',
        '/inventory.js'
      );
    const output = capture();
    assert(!output.includes(secret));
    assert.deepEqual(await snapshot(), before);
    const file = path.join(dir, 'snapshot.json');
    fs.writeFileSync(file, output);
    assert.deepEqual(liveEvidence(file, '4.6.1').issues, []);
    const report = JSON.parse(output);
    assert.deepEqual(report.attachments, { store: 'fs', count: 1, bytes: bytes.length });
    assert.deepEqual(report.records, [{ type: 'rdmp', step: 'draft', count: 1 }]);
    assert.deepEqual(report.rules, [{ path: '/read', role: 'Researcher' }]);
    assert.deepEqual(report.jobs, ['queued']);
    assert.deepEqual(report.views, [{ store: 'storage', name: 'recordView' }]);
    const token = '1234abcd'.repeat(4);
    await portal
      .collection('pathrule')
      .insertOne({ role: role.insertedId, path: '/:branding/:portal/webhook/' + token + '/customWord' });
    const redacted = capture();
    assert(!redacted.includes(token) && !redacted.includes('customWord'));
    assert(JSON.parse(redacted).rules.some(r => r.path === '/:branding/:portal/webhook/redacted/redacted'));
    fs.writeFileSync(file, redacted);
    assert(liveEvidence(file, '4.6.1').issues.includes('INCOMPLETE_INVENTORY'));
    const fresh = Buffer.from('new upload');
    await manager.stagingDisk().put('fresh', fresh);
    await streams.addDatastream(oid, { fileId: 'fresh', metadata: { name: 'new.txt', mimeType: 'text/plain' } });
    assert.equal((await streams.listDatastreams(oid)).length, 2);
    for (const [fileId, expected] of [
      ['legacy', bytes],
      ['fresh', fresh],
    ]) {
      assert.equal(digest(await buffer((await v4.getDatastream(oid, fileId)).readstream)), digest(expected));
    }
    // A key-only mapping is insufficient for rollback discovery.
    assert.deepEqual(
      (await v4.listDatastreams(oid)).map(f => f.filename),
      [key]
    );
    assert.equal((await v4.listDatastreams(oid, 'fresh')).length, 1);
    await require('./upgrade-proof.cjs')(client, docker, id, digest(bytes), matrix === '--full');
    // Restore both original dumps into new namespaces after the interrupted upgrade.
    const rollback = await MongoClient.connect('mongodb://' + docker('port', id, '27017/tcp'));
    try {
      for (const name of ['redbox-storage', 'redbox-portal']) {
        docker('exec', id, 'mongorestore', '--quiet', '--nsInclude', name + '.*',
          '--nsFrom', name + '.*', '--nsTo', 'rollback-' + name + '.*', '/tmp/snapshot');
      }
      const restored = rollback.db('rollback-redbox-storage');
      assert.equal(await restored.collection('record').countDocuments({ 'metaMetadata.type': 'legacy' }), 53);
      assert.equal(await restored.collection('recordaudit').countDocuments(), 0);
      assert.equal(await rollback.db('rollback-redbox-portal').collection('brandingconfig').countDocuments(), 2);
      v4.gridFsBucket = new GridFSBucket(restored);
      assert.equal(digest(await buffer((await v4.getDatastream(oid, 'legacy')).readstream)), digest(bytes));
      assert.deepEqual((await v4.listDatastreams(oid)).map(f => f.filename), [key]);
      console.log('Restored original stores and verified released v4 attachment reads.');
    } finally {
      await rollback.close();
    }
    console.log('Report matrix', matrix);
    console.log('Inventory unchanged. GridFS bytes round-trip. Metadata and rollback listing require review.');
  } finally {
    try {
      await GridFSDriver.dispose();
      await client?.close();
    } finally {
      docker('container', 'rm', '-fv', id);
    }
  }
}
proof().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
