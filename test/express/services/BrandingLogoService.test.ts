export {};
const { current, service } = require('../../helpers/portalFixture.cjs');

type Disposal = () => Promise<unknown>;
const disposals: Disposal[] = [];
async function release() {
  const failures: unknown[] = [];
  for (const dispose of disposals.splice(0).reverse()) {
    try { await dispose(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Suite cleanup failed');
}

const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
async function removeRows(model: string, where: Record<string, unknown>) {
  const db = await persistence.prismaDatabase(current().owner, 'mongodb');
  await db.orm[model].where(prismaModelFilter(where)).deleteAndCount();
}

const brands = () => persistence.getBrandingRepository(current().owner);

async function clearImages(id: string) {
  const disk = service('StorageManagerService').primaryDisk();
  const prefix = 'branding-images/' + id + '/';
  const keys = new Set<string>();
  let paginationToken: string | undefined;
  do {
    const page = await disk.listAll(prefix, { recursive: true, ...(paginationToken ? { paginationToken } : {}) });
    for (const entry of page.objects) {
      const key = typeof entry === 'string' ? entry : entry.key;
      if (key.startsWith(prefix)) keys.add(key);
    }
    paginationToken = page.paginationToken;
  } while (paginationToken);
  const results = await Promise.allSettled([...keys].map(async key => disk.delete(key)));
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'Image cleanup failed');
}
async function temporaryBrand(name: string) {
  const row = await brands().createBrand({ name });
  disposals.push(() => removeRows('brandingconfig', { _id: row.id }));
  disposals.push(() => clearImages(row.id));
  disposals.push(async () => {
    const results = await Promise.allSettled((await brands().listHistories(row.id)).map(version => brands().removeHistory(version.id)));
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'History cleanup failed');
  });
  return row;
}

const { expect } = require('chai');
const { createHash } = require('node:crypto');

describe('BrandingLogoService (Task 6)', () => {
  let testBrand;
  beforeEach(async () => {
    disposals.push(() => service('BrandingService').loadAvailableBrands(null).toPromise());
    testBrand = await temporaryBrand('image-storage-test-' + Date.now());
  });
  afterEach(release);

  it('accepts and stores a PNG logo', async () => {
    const pngBuf = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000a49444154789c636000000200015c0d0a2db40000000049454e44ae426082',
      'hex'
    );
    const expectedHash = createHash('sha256').update(pngBuf).digest('hex');
    const res = await service('BrandingLogoService').putLogo({
      branding: testBrand.name,
      portal: 'default',
      expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
      fileBuffer: pngBuf,
      contentType: 'image/png',
    });
    expect(res.hash).to.match(/^[0-9a-f]{64}$/);
    expect(res.hash).to.equal(expectedHash);
    const brand = await brands().getBrand({ id: testBrand.id });
    expect(brand.draftImages.logo).to.have.property('sha256', res.hash);
    await service('BrandingService').publish(testBrand.name, 'default', {}, {
      expectedVersion: brand.version, expectedDraftRevision: brand.draftRevision,
    });
    const active = await brands().getBrand({ id: testBrand.id });
    expect(active.logo).to.have.property('sha256', res.hash);
  });

  it('rejects unsupported content type', async () => {
    let err;
    try {
      await service('BrandingLogoService').putLogo({
        branding: testBrand.name,
        portal: 'default',
        expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
        fileBuffer: Buffer.from('test'),
        contentType: 'text/plain',
      });
    } catch (e) {
      err = e;
    }
    expect(err).to.exist;
    expect(err.message).to.match(/logo-invalid/);
  });

  it('rejects oversized file', async () => {
    const input = Reflect.get(service('BrandingLogoService'), 'input');
    const original = input.config;
    disposals.push(async () => { input.config = original; });
    input.config = { ...original, logoMaxBytes: 100 };
    const big = Buffer.alloc(110, 0);
    let err;
    try {
      await service('BrandingLogoService').putLogo({
        branding: testBrand.name,
        portal: 'default',
        expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
        fileBuffer: big,
        contentType: 'image/png',
      });
    } catch (e) {
      err = e;
    }
    expect(err).to.exist;
    expect(err.message).to.match(/logo-invalid: .*too-large/);
  });

  it('sanitizes unsafe SVG', async () => {
    const unsafe = Buffer.from('<svg><script>alert(1)</script></svg>');
    let err;
    try {
      await service('BrandingLogoService').putLogo({
        branding: testBrand.name,
        portal: 'default',
        expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
        fileBuffer: unsafe,
        contentType: 'image/svg+xml',
      });
    } catch (e) {
      err = e;
    }
    expect(err).to.exist;
    expect(err.message).to.match(/svg-script-element/);
  });

  it('accepts safe minimal SVG', async () => {
    const safe = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#000"/></svg>'
    );
    const res = await service('BrandingLogoService').putLogo({
      branding: testBrand.name,
      portal: 'default',
      expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
      fileBuffer: safe,
      contentType: 'image/svg+xml',
    });
    expect(res.hash).to.match(/^[0-9a-f]{64}$/);
    expect(res.contentType).to.equal('image/svg+xml');
    const stored = await service('BrandingLogoService').getBinaryAsync(res.gridFsId);
    expect(stored).to.be.instanceOf(Buffer);
    const expectedHash = createHash('sha256').update(stored).digest('hex');
    expect(res.hash).to.equal(expectedHash);
  });

  it('replaces the draft logo at a new immutable key', async () => {
    const buf1 = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000a49444154789c636000000200015c0d0a2db40000000049454e44ae426082',
      'hex'
    );
    const first = await service('BrandingLogoService').putLogo({
      branding: testBrand.name,
      portal: 'default',
      expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
      fileBuffer: buf1,
      contentType: 'image/png',
    });
    const buf2 = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000005c72a8660000000a49444154789c636000000200015c0d0a2db40000000049454e44ae426082',
      'hex'
    );
    const second = await service('BrandingLogoService').putLogo({
      branding: testBrand.name,
      portal: 'default',
      expectedDraftRevision: (await brands().getBrand({ id: testBrand.id })).draftRevision || 0,
      fileBuffer: buf2,
      contentType: 'image/png',
    });
    expect(second.storageKey).to.not.equal(first.storageKey);
    expect(second.hash).to.not.equal(first.hash);
  });
});
