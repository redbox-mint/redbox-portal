import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import type { FigshareSyncModel } from '../../src/model/storage/FigshareSyncModel';
import type { FigshareFile } from '../../src/services/figshare-v2/types';
const requireTest = createRequire(__filename);
const { fc, budget }: typeof import('./figshare-v2/properties') = requireTest('./figshare-v2/properties');
const { createDomainFixture } = requireTest('./testHelper');
const { FigsharePublishing } = requireTest('../../src/configmodels/FigsharePublishing');
let environment: ReturnType<typeof createDomainFixture>;
type Managed = ReturnType<typeof import('../../src/integrations/figshare/managed-assets').createFigshareManagedAssets>;
let assets: Managed;
type Mirror = Parameters<Managed['mirrorManagedAssets']>;
type Projection = Parameters<Managed['cleanupProjection']>;
function mirrorManagedAssets(client: object, config: Mirror[1], record: object, ...args: [Mirror[3], Mirror[4], Mirror[5]]) {
  return assets.mirrorManagedAssets(client as Mirror[0], config, record as Mirror[2], ...args);
}
function cleanupProjection(client: object, config: Projection[1], record: object, article: object, state: Projection[4]) {
  return assets.cleanupProjection(client as Projection[0], config, record as Projection[2], article as Projection[3], state);
}
const { FigshareWaiting, FigshareRepairRequired } = requireTest('../../src/services/figshare-v2/execution');
const { FigshareLeaseLost } = requireTest('../../src/services/figshare-v2/sync-store');

describe('Figshare managed asset receipts and retained-byte cleanup', () => {
  let state: FigshareSyncModel;
  let bytes: Buffer;
  let files: FigshareFile[];
  let links: string[];
  let uploads: number;
  let initialisations: number;
  let deleted: string[];
  let failInit: boolean;
  let pending: boolean;
  let config: InstanceType<typeof FigsharePublishing>;
  const staged = new Map<string, Buffer>();
  const checkpoint = async (change: (s: FigshareSyncModel) => void) => { change(state); return state; };
  const record = () => ({ redboxOid: 'oid', metadata: { dataLocations: [{ type: 'attachment', fileId: 'local', name: 'same.txt', selected: true }] } });
  const client = () => ({
    listArticleFiles: async () => structuredClone(files),
    createArticleFile: async (_articleId: string, payload: { name: string; size: number; md5: string } | { link: string }) => {
      initialisations++; const id = 100 + initialisations;
      if ('link' in payload) {
        links.push(payload.link);
        files.push({ id, name: payload.link, size: 0, is_link_only: true, download_url: payload.link });
      } else files.push({ id, name: payload.name, size: payload.size, computed_md5: payload.md5, status: 'created', download_url: `https://files.test/${id}` });
      if (failInit) throw new Error('Response lost after initialisation');
      return { location: `https://api.test/account/articles/51/files/${id}`, entity_id: id };
    },
    getLocation: async (location: string) => location.startsWith('https://uploader.test/')
      ? { parts: [{ partNo: 1, startOffset: 0, endOffset: bytes.length - 1 }] }
      : { id: Number(location.split('/').pop()), upload_url: `https://uploader.test/${location.split('/').pop()}` },
    uploadFilePart: async (_url: string, _part: number, stream: Readable) => { uploads++; for await (const _chunk of stream) { /* consume streamed part */ } return {}; },
    completeFileUpload: async (_articleId: string, id: string) => { if (!pending) files.find(f => String(f.id) === id)!.status = 'available'; return {}; },
    deleteArticleFile: async (_articleId: string, id: string) => { deleted.push(id); files = files.filter(f => String(f.id) !== id); return {}; },
    getPublicArticle: async () => ({ id: 51, files })
  });
  function resetAssets() {
    staged.clear();
    config = new FigsharePublishing(); bytes = Buffer.from('first content'); initialisations = 0; links = []; uploads = 0; deleted = []; failInit = false; pending = false;
    files = [{ id: 9, name: 'same.txt', size: bytes.length, status: 'available', download_url: 'https://files.test/9' }];
    const work = () => ({ requested: 0, processed: 0, sourceGeneration: 0, dueAt: null, policies: [], requestedBy: '' });
    state = { oid: 'oid', brandId: 'brand', revision: 0, importedGeneration: 0, work: { sync: work(), cleanup: work(), observe: work() },
      nextActionAt: null, dispatchUntil: 0, leaseOwner: null, leaseUntil: 0, receipts: [], checkpoints: {}, status: 'running' };
  }
  beforeEach(() => {
    environment = createDomainFixture();
    resetAssets();
    const disk = {
      putStream: async (key: string, stream: Readable) => { const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(Buffer.from(chunk)); staged.set(key, Buffer.concat(chunks)); },
      getMetaData: async (key: string) => ({ contentLength: staged.get(key)!.length }),
      getStream: async (key: string) => Readable.from(staged.get(key)!), delete: async (key: string) => { staged.delete(key); }
    };
    const disks = { disk: () => disk, stagingDisk: () => disk };
    Object.assign(environment.config, { record: { datastreamService: 'teststreams' } });
    Reflect.set(environment, 'collaborators', { teststreams: { getDatastream: async () => ({ size: bytes.length, readstream: Readable.from(bytes) }), removeDatastream: async () => { throw new Error('Local bytes must never be deleted'); } } });
    const { createFigshareAssets } = requireTest('../../src/integrations/figshare/assets');
    const { createFigshareManagedAssets } = requireTest('../../src/integrations/figshare/managed-assets');
    (assets = createFigshareManagedAssets(createFigshareAssets({ disks, datastream: () => environment.collaborators.teststreams, log: environment.log })));

  });
  afterEach(() => staged.clear());
  const url = 'https://example.org/0';
  const selectedLink = (location: string) => ({ type: 'url', selected: true, location });
  const syncLinks = (...urls: string[]) => mirrorManagedAssets(client(), config,
    { redboxOid: 'oid', metadata: { dataLocations: urls.map(selectedLink) } }, '51', state, checkpoint);

  for (const urls of [[url], [url, url], [url, url + '/']]) {
    it(`mirrors exact links once per selection: ${urls.join(', ')}`, async () => {
      files = [];
      const expected = [...new Set(urls)];
      await syncLinks(...urls);
      assert.deepEqual(links, expected);
      assert.deepEqual(state.receipts.map(r => r.link), expected);
      assert.deepEqual(files.map(f => f.download_url), expected);
      await syncLinks(...urls);
      await syncLinks(...expected);
      assert.deepEqual(links, expected);
      assert.deepEqual(deleted, []);
      await syncLinks();
      await syncLinks();
      assert.deepEqual(deleted, expected.map((_, i) => String(101 + i)));
      assert.deepEqual(files, []);
    });
  }
  it('never uses an active receipt from another article to accept or delete a file with the same ID', async () => {
    const row = { type: 'url', location: 'https://example.org/data', selected: true };
    const current = { redboxOid: 'oid', metadata: { dataLocations: [row] } };
    await mirrorManagedAssets(client(), config, current, '51', state, checkpoint);
    await assert.rejects(mirrorManagedAssets(client(), config, current, '52', state, checkpoint), FigshareRepairRequired);
    current.metadata.dataLocations = [];
    await assert.rejects(mirrorManagedAssets(client(), config, current, '52', state, checkpoint), FigshareRepairRequired);
    assert.deepEqual(deleted, []);
    assert.equal(state.receipts[0].state, 'available');
    assert.equal(initialisations, 1);
  });
  it('checks the first duplicate against existing receipts even after a lost link reply or missing file', async () => {
    failInit = true;
    await assert.rejects(syncLinks(url, url), /Response lost/);
    failInit = false;
    await assert.rejects(syncLinks(url, url), FigshareRepairRequired);
    state.receipts[0].fileId = '101';
    state.receipts[0].state = 'available';
    files = [];
    await assert.rejects(syncLinks(url, url), FigshareRepairRequired);
    assert.deepEqual(links, [url]);
    assert.deepEqual(deleted, []);
  });
  it('generates exact URL selections with foreign links and hosted precedence', async function () {
    this.timeout(30000);
    const row = fc.record({
      type: fc.constant('url'), selected: fc.boolean(), ignore: fc.boolean(),
      location: fc.constantFrom(url, url + '/', url + '?a', url + '?A', url + '?a=1&b=2', url + '?b=2&a=1')
    });
    await fc.assert(fc.asyncProperty(fc.array(row, { maxLength: 10 }), fc.boolean(), fc.boolean(), async (rows, attachment, enabled) => {
      resetAssets();
      config.assets.enableHostedFiles = enabled;
      files.push({ id: 77, name: 'legacy', size: 0, is_link_only: true, download_url: url });
      const foreign = structuredClone(files);
      const repeated = [...rows, ...rows].map(row => ({ ...row }));
      const dataLocations = attachment ? [...repeated, ...record().metadata.dataLocations] : repeated;
      const source = { redboxOid: 'oid', metadata: { dataLocations } };
      const original = structuredClone(source);
      const expected = attachment && enabled ? [] :
        [...new Set(rows.filter(r => r.selected && !r.ignore && r.location !== url).map(r => r.location))];
      for (let pass = 0; pass < 2; pass++) {
        await mirrorManagedAssets(client(), config, source, '51', state, checkpoint);
        assert.deepEqual(source, original);
        assert.deepEqual(links, expected);
        assert.deepEqual(files.filter(f => f.is_link_only).map(f => f.download_url), [url, ...expected]);
        assert.equal(initialisations, expected.length + Number(attachment && enabled));
        assert.deepEqual(deleted, []);
      }
      await syncLinks();
      assert.deepEqual(files, foreign);
      assert.equal(deleted.length, initialisations);
    }), budget());
  });
  it('generates interrupted uploads, byte changes and public cleanup evidence', async function () {
    this.timeout(30000);
    await fc.assert(fc.asyncProperty(
      fc.uint8Array({ minLength: 2, maxLength: 64 }), fc.constantFrom('init', 'part', 'none'),
      fc.constantFrom('private', 'embargo', 'missing', 'size', 'digest', 'public embargo', 'local', 'accessible'),
      async (input, failure, access) => {
        resetAssets();
        bytes = Buffer.from(input);
        const current = record();
        const remote = client();
        const sync = () => mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
        if (failure === 'init') {
          failInit = true;
          await assert.rejects(sync(), /Response lost/);
          failInit = false;
          await assert.rejects(sync(), FigshareRepairRequired);
          assert.equal(initialisations, 1);
          assert.deepEqual(deleted, []);
          assert.deepEqual(bytes, Buffer.from(input));
          return;
        }
        if (failure === 'part') {
          const upload = remote.uploadFilePart;
          remote.uploadFilePart = async () => { throw new Error('interrupted part'); };
          await assert.rejects(sync(), /interrupted part/);
          remote.uploadFilePart = upload;
        }
        await sync();
        await sync();
        assert.equal(initialisations, 1);
        bytes[0] ^= 1;
        await sync();
        assert.equal(initialisations, 2);
        assert.equal(uploads, 2);
        assert.deepEqual(deleted, ['101']);
        assert.deepEqual(files.map(f => f.id), [9, 102]);
        if (access === 'missing') files.pop();
        if (access === 'size') files[1].size = bytes.length + 1;
        if (access === 'digest') files[1].computed_md5 = 'wrong';
        if (access === 'public embargo') remote.getPublicArticle = async () => ({ id: 51, files, is_embargoed: true });
        if (access === 'local') bytes[1] ^= 1;
        const local = Buffer.from(bytes);
        const article = { id: 51, is_public: access !== 'private', published_date: '2026-01-01', is_embargoed: access === 'embargo' };
        const project = () => cleanupProjection(remote, config, current, article, state);
        if (access === 'accessible') assert.equal((await project())[0].location, 'https://files.test/102');
        else await assert.rejects(project(), FigshareWaiting);
        assert.deepEqual(bytes, local);
        assert.equal(staged.size, 0);
      }), budget());
  });
  it('replaces changed content with the same filename while preserving foreign files', async () => {
    const current = record(); const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(initialisations, 1); assert.equal(uploads, 1); assert.equal(files.length, 2);
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(initialisations, 1);
    bytes = Buffer.from('changed bytes');
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(initialisations, 2); assert.deepEqual(deleted, ['101']); assert.ok(files.some(f => f.id === 9));
  });
  it('removes only receipt-owned files when deselected', async () => {
    const current = record(); const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    current.metadata.dataLocations[0].selected = false;
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.deepEqual(deleted, ['101']); assert.equal(files[0].id, 9);
  });
  it('never repeats uncertain file initialisation or deletes a foreign slow upload', async () => {
    failInit = true;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), /Response lost/);
    failInit = false;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), FigshareRepairRequired);
    assert.equal(initialisations, 1); assert.deepEqual(deleted, []);
  });
  it('resumes only an explicitly approved existing upload without initialising another file', async () => {
    failInit = true;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), /Response lost/);
    failInit = false;
    Object.assign(state.receipts[0], { fileId: '101', state: 'uploading', resumeApproved: true });
    await mirrorManagedAssets(client(), config, record(), '51', state, checkpoint);
    assert.equal(initialisations, 1); assert.equal(uploads, 1);
    assert.equal(state.receipts[0].state, 'available'); assert.equal(state.receipts[0].resumeApproved, false);
    assert.deepEqual(deleted, []);
  });
  it('never transfers resume approval to a replacement descriptor returned to the worker', async () => {
    failInit = true;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), /Response lost/);
    failInit = false;
    Object.assign(state.receipts[0], { fileId: '101', state: 'uploading', resumeApproved: true });
    const remote = { ...client(), getLocation: async () => ({ id: 102, upload_url: 'https://uploader.test/102' }) };
    await assert.rejects(mirrorManagedAssets(remote, config, record(), '51', state, checkpoint), FigshareRepairRequired);
    assert.equal(state.receipts[0].fileId, '101');
    assert.equal(state.receipts[0].resumeApproved, false);
    assert.equal(uploads, 0);
    assert.equal(initialisations, 1);
  });
  it('consumes resume approval before reading parts if the descriptor contradicts the bound article', async () => {
    failInit = true;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), /Response lost/);
    failInit = false;
    const remote = client();
    const getLocation = remote.getLocation;
    let partReads = 0;
    let completions = 0;
    remote.completeFileUpload = async () => { completions++; return {}; };
    for (const articleId of [52, '051', [51], null, '9007199254740992']) {
      Object.assign(state.receipts[0], { fileId: '101', state: 'uploading', resumeApproved: true });
      remote.getLocation = async location => {
        if (location.startsWith('https://uploader.test/')) partReads++;
        return { ...await getLocation(location), article_id: articleId };
      };
      await assert.rejects(mirrorManagedAssets(remote, config, record(), '51', state, checkpoint), FigshareRepairRequired);
      assert.equal(state.receipts[0].state, 'uploading');
      assert.equal(state.receipts[0].fileId, '101');
      assert.equal(state.receipts[0].resumeApproved, false);
      assert.equal(partReads, 0);
      assert.equal(uploads, 0);
      assert.equal(completions, 0);
    }
  });
  it('skips re-reading an unchanged attachment, and re-reads it once its stored bytes change', async () => {
    let reads = 0;
    const streams = Reflect.get(environment.collaborators, 'teststreams');
    const read = streams.getDatastream;
    Object.assign(streams, { getDatastream: async () => { reads++; return read(); }, getDatastreamFingerprint: async () => `etag-${bytes.toString('hex')}` });
    const current = record(); const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(reads, 1); assert.equal(state.receipts[0].fingerprint, `etag-${bytes.toString('hex')}`);
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(reads, 1); assert.equal(initialisations, 1); assert.equal(state.receipts[0].desired, true); assert.deepEqual(deleted, []);
    bytes = Buffer.from('changed bytes');
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(reads, 2); assert.equal(initialisations, 2); assert.deepEqual(deleted, ['101']);
  });
  it('re-reads once to fingerprint a receipt verified before fingerprints were recorded', async () => {
    let reads = 0;
    const streams = Reflect.get(environment.collaborators, 'teststreams');
    const read = streams.getDatastream;
    streams.getDatastream = async () => { reads++; return read(); };
    const current = record(); const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(state.receipts[0].fingerprint, undefined);
    streams.getDatastreamFingerprint = async () => 'etag-1';
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(reads, 2); assert.equal(initialisations, 1); assert.equal(state.receipts[0].fingerprint, 'etag-1');
  });
  it('approves resuming its own interrupted upload while it holds the lease, then resumes without another file', async () => {
    let failPart = true;
    const remote = { ...client(), uploadFilePart: async (_url: string, _part: number, stream: Readable) => {
      if (failPart) { failPart = false; throw new Error('Part upload interrupted'); }
      uploads++; for await (const _chunk of stream) { /* consume streamed part */ } return {};
    } };
    await assert.rejects(mirrorManagedAssets(remote, config, record(), '51', state, checkpoint), /Part upload interrupted/);
    assert.equal(state.receipts[0].state, 'uploading'); assert.equal(state.receipts[0].fileId, '101'); assert.equal(state.receipts[0].resumeApproved, true);
    await mirrorManagedAssets(remote, config, record(), '51', state, checkpoint);
    assert.equal(initialisations, 1); assert.equal(uploads, 1);
    assert.equal(state.receipts[0].state, 'available'); assert.equal(state.receipts[0].resumeApproved, false);
  });
  it('leaves an upload interrupted by a lost lease for an operator decision', async () => {
    let leaseLost = false;
    const guarded = async (change: (s: FigshareSyncModel) => void) => { if (leaseLost) throw new FigshareLeaseLost(); return checkpoint(change); };
    const remote = { ...client(), uploadFilePart: async () => { leaseLost = true; throw new Error('Part upload interrupted'); } };
    await assert.rejects(mirrorManagedAssets(remote, config, record(), '51', state, guarded), FigshareLeaseLost);
    assert.equal(state.receipts[0].state, 'uploading'); assert.equal(state.receipts[0].resumeApproved, undefined);
  });
  it('observes pending completion without another upload or completion POST', async () => {
    pending = true;
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), FigshareWaiting);
    await assert.rejects(mirrorManagedAssets(client(), config, record(), '51', state, checkpoint), FigshareWaiting);
    assert.equal(initialisations, 1); assert.equal(uploads, 1);
    files[1].status = 'available';
    await mirrorManagedAssets(client(), config, record(), '51', state, checkpoint);
    assert.equal(state.receipts[0].state, 'available');
  });
  it('projects verified public links while retaining bytes and remote desired identity', async () => {
    const current = record(); const remote = client();
    config.selection.attachmentMode = 'all'; config.selection.urlMode = 'selectedOnly'; current.metadata.dataLocations[0].selected = false;
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    const locations = await cleanupProjection(remote, config, current, { id: 51, is_public: true, published_date: '2026-01-01' }, state);
    assert.equal(locations[0].type, 'url'); assert.equal(locations[0].localBytesRetained, true); assert.equal(bytes.toString(), 'first content');
    await mirrorManagedAssets(remote, config, { ...current, metadata: { dataLocations: locations } }, '51', state, checkpoint);
    assert.deepEqual(deleted, []); assert.equal(initialisations, 1);
  });
  it('retains the managed file through a stale attachment and a projected URL missing its key', async () => {
    const current = record(); const remote = client();
    config.selection.attachmentMode = 'all'; config.selection.urlMode = 'selectedOnly';
    current.metadata.dataLocations[0].selected = false;
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    const entries = await cleanupProjection(remote, config, current, { id: 51, is_public: true, published_date: '2026-01-01' }, state);
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    delete entries[0].figshareReceipt;
    const projected = { ...current, metadata: { dataLocations: entries } };
    await mirrorManagedAssets(remote, config, projected, '51', state, checkpoint);
    assert.equal(initialisations, 1);
    assert.equal(state.receipts[0].desired, true);
    assert.deepEqual(deleted, []);
    entries[0].fileId = 'unknown';
    await assert.rejects(mirrorManagedAssets(remote, config, projected, '51', state, checkpoint), FigshareRepairRequired);
    assert.deepEqual(deleted, []);
  });
  it('lets later syncs skip a deselected projected URL whose managed file was already removed', async () => {
    const current = record(); const remote = client();
    config.selection.attachmentMode = 'selectedOnly'; config.selection.urlMode = 'selectedOnly';
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    const entries = await cleanupProjection(remote, config, current, { id: 51, is_public: true, published_date: '2026-01-01' }, state);
    // A form serializer drops the key, then the researcher deselects the row.
    delete entries[0].figshareReceipt;
    entries[0].selected = false;
    const projected = { ...current, metadata: { dataLocations: entries } };
    await mirrorManagedAssets(remote, config, projected, '51', state, checkpoint);
    assert.deepEqual(deleted, ['101']);
    assert.equal(state.receipts[0].state, 'removed');
    // The unsaved recovered key is gone, so the next pass must still respect the deselection.
    await mirrorManagedAssets(remote, config, projected, '51', state, checkpoint);
    assert.deepEqual(deleted, ['101']);
    assert.equal(initialisations, 1);
  });
  it('never readopts a file while the old worker can still delete it', async () => {
    const remote = client(); const current = record();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    let lost = false;
    const first = { ...remote, deleteArticleFile: async (articleId: string, id: string) => {
      lost = true;
      await assert.rejects(mirrorManagedAssets(remote, config, current, '51', structuredClone(state), checkpoint), /unresolved deletion/);
      assert.equal(state.receipts[0].state, 'deleting');
      return remote.deleteArticleFile(articleId, id);
    } };
    await assert.rejects(mirrorManagedAssets(first, config, { ...current, metadata: { dataLocations: [] } }, '51', structuredClone(state),
      async (change: (s: FigshareSyncModel) => void) => {
        if (lost) throw new FigshareLeaseLost();
        return checkpoint(change);
      }), FigshareLeaseLost);
    assert.deepEqual(deleted, ['101']);
    assert.equal(state.receipts[0].state, 'deleting');
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    assert.equal(state.receipts[0].fileId, '102');
    assert.equal(state.receipts[0].state, 'available');
    assert.equal(initialisations, 2);
  });
  it('does not reuse a reselected link targeted by an outstanding delete', async () => {
    await syncLinks(url);
    state.receipts[0].state = 'deleting';
    await assert.rejects(syncLinks(url), /unresolved deletion/);
    await client().deleteArticleFile('51', '101');
    await syncLinks(url);
    assert.equal(state.receipts[0].fileId, '102');
  });
  it('accepts an uppercase receipt checksum for the same public bytes', async () => {
    const current = record();
    const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    state.receipts[0].md5 = state.receipts[0].md5!.toUpperCase();
    const article = { id: 51, is_public: true, published_date: '2026-01-01' };
    const locations = await cleanupProjection(remote, config, current, article, state);
    assert.equal(locations[0].type, 'url');
  });
  it('retains two local bytes when the public digest differs or public access is embargoed', async () => {
    bytes = Buffer.from([0, 0]);
    const current = record();
    const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    const article = { id: 51, is_public: true, published_date: '2026-01-01' };
    for (const file of [{ computed_md5: 'wrong' }, { computed_md5: undefined }, { is_link_only: true }]) {
      const publicFile = { ...files[1], ...file };
      const mismatch = { ...remote, getPublicArticle: async () => ({ id: 51, files: [publicFile] }) };
      await assert.rejects(cleanupProjection(mismatch, config, current, article, state), FigshareWaiting);
    }
    const embargo = { ...remote, getPublicArticle: async () => ({ id: 51, files, is_embargoed: true }) };
    await assert.rejects(cleanupProjection(embargo, config, current, article, state), FigshareWaiting);
    assert.deepEqual(bytes, Buffer.from([0, 0]));
    assert.equal(current.metadata.dataLocations[0].type, 'attachment');
  });
  it('defers cleanup for embargo, unavailable public files and changed local bytes', async () => {
    const current = record(); const remote = client();
    await mirrorManagedAssets(remote, config, current, '51', state, checkpoint);
    const article = { id: 51, is_public: true, published_date: '2026-01-01' };
    await assert.rejects(cleanupProjection(remote, config, current, { ...article, is_embargoed: true }, state), FigshareWaiting);
    bytes = Buffer.from('new local edit');
    await assert.rejects(cleanupProjection(remote, config, current, article, state), FigshareWaiting);
    assert.equal(current.metadata.dataLocations[0].type, 'attachment');
    assert.deepEqual(deleted, []);
  });
  it('publishes selected URLs when hosted files are disabled for a record that also has attachments', async () => {
    config.assets.enableHostedFiles = false;
    const current = record();
    current.metadata.dataLocations.push({ type: 'url', location: 'https://example.org/data', selected: true } as never);
    await mirrorManagedAssets(client(), config, current, '51', state, checkpoint);
    assert.equal(initialisations, 1); assert.equal(uploads, 0);
    assert.equal(state.receipts.find(r => r.kind === 'link')?.link, 'https://example.org/data');
  });
  it('reuses a legacy linked file without a receipt instead of creating a duplicate', async () => {
    files.push({ id: 77, name: 'legacy', size: 0, is_link_only: true, download_url: 'https://example.org/data' });
    const current = { redboxOid: 'oid', metadata: { dataLocations: [{ type: 'url', location: 'https://example.org/data', selected: true }] } };
    await mirrorManagedAssets(client(), config, current, '51', state, checkpoint);
    assert.equal(initialisations, 0); assert.equal(state.receipts.length, 0); assert.deepEqual(deleted, []);
  });
});
