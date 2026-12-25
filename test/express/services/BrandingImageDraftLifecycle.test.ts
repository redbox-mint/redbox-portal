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
/** Obtain a real token even when only individual routes enable CSRF. */
async function csrfToken(agent: supertest.Agent): Promise<string> {
  const response = await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token) throw new Error('The integration session did not receive a CSRF token');
  return token;
}

/** Finish token requests before constructing a Supertest mutation request. */
async function loginSession(username = 'admin', password = 'rbadmin'): Promise<supertest.Agent> {
  const agent = supertest.agent(current().server);
  const token = await csrfToken(agent);
  const response = await agent.post('/user/login_local')
    .set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token)
    .send({ username, password, branding: 'default', portal: 'rdmp' })
    .expect(200);
  if (response.body.user) ownSession(agent);
  if (response.body.user?.username !== username) throw new Error(`Could not establish the ${username} integration session`);
  return agent;
}

function ownSession(agent: supertest.Agent) {
  disposals.push(async () => {
    const token = await csrfToken(agent);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).expect(302);
  });
}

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

function ownPreview(token: string) {
  for (const prefix of ['branding-preview:', 'branding-preview-images:']) {
    disposals.push(async () => {
      const cache = current().cacheEntries();
      const entry = await cache.findByName(prefix + token);
      if (entry) await cache.deleteById(entry.id);
    });
  }
}

const { expect } = require('chai');
import supertest from 'supertest';

// Uses throwaway brands exclusively: never reset, publish or restore default.
describe('Branding image drafts (mounted)', function () {
  this.timeout(60000);
  let brand;
  let other;
  let admin;
  let csrf;
  let prefix;
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS/8AAAAASUVORK5CYII=',
    'base64'
  );

  before(async function () {
    disposals.push(() => service('BrandingService').loadAvailableBrands(null).toPromise());
    const suffix = Date.now();
    brand = await temporaryBrand(`branding-draft-test-${suffix}`);
    other = await temporaryBrand(`branding-other-test-${suffix}`);
    await service('BrandingService').refreshBrandingCache(brand.id);
    await service('BrandingService').refreshBrandingCache(other.id);
    prefix = `/${brand.name}/rdmp/app/branding`;
    admin = await loginSession();
    csrf = await csrfToken(admin);
    // Grant the logged-in admin the test brand Admin role using the same brand
    // association as production authorization, and refresh the session below.
    const identity = persistence.getIdentityRepositories(current().owner);
    const role = await identity.create('role', { name: 'Admin', branding: brand.id });
    disposals.push(() => identity.remove('role', { id: role.id }));
    await service('BrandingService').refreshBrandingCache(brand.id);
    const user = await identity.one('user', { username: 'admin' });
    disposals.push(() => identity.removeMemberships('user', user.id, [role.id]));
    await identity.addMemberships('user', user.id, [role.id]);
    admin = await loginSession();
    csrf = await csrfToken(admin);
  });

  after(release);

  it('isolates uploads, promotes and versions images, restores and atomically resets', async function () {
    const live = await supertest(current().server).get(`/${brand.name}/rdmp/images/logo`).expect(200);
    const response = await admin
      .post(`${prefix}/logo`)
      .set('X-CSRF-Token', csrf)
      .field('expectedDraftRevision', '0')
      .attach('logo', image, { filename: 'draft.png', contentType: 'image/png' })
      .expect(200);
    expect(response.body.draft.dirty.logo).to.equal(true);
    const unchanged = await supertest(current().server).get(`/${brand.name}/rdmp/images/logo`).expect(200);
    expect(unchanged.body).to.deep.equal(live.body);
    const preview = await service('BrandingService').preview(brand.name, 'rdmp', 1);
    ownPreview(preview.token);
    await admin.get(preview.images.logo).expect(200);
    await admin.get(`/${other.name}/rdmp/app/branding/draft/images/logo?preview=${preview.token}`).expect(403);
    const published = await service('BrandingService').publish(
      brand.name,
      'rdmp',
      {},
      { expectedVersion: 0, expectedDraftRevision: 1 }
    );
    expect(published.state.versions[0].images).to.deep.equal(published.state.active.images);
    await service('BrandingService').uploadImage({
      branding: brand.name,
      kind: 'favicon',
      fileBuffer: image,
      contentType: 'image/png',
      expectedDraftRevision: 2,
    });
    await service('BrandingService').publish(brand.name, 'rdmp', {}, { expectedVersion: 1, expectedDraftRevision: 3 });
    const restored = await service('BrandingService').restore({
      branding: brand.name,
      versionId: published.state.versions[0].id,
      expectedVersion: 2,
      expectedDraftRevision: 4,
    });
    expect(restored.state.active.images).to.deep.equal(published.state.active.images);
    await service('BrandingService').saveDraft({
      branding: brand.name,
      variables: { primary: '#123456' },
      expectedDraftRevision: 5,
    });
    const reset = await admin
      .post(`${prefix}/draft/reset`)
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 3, expectedDraftRevision: 6 })
      .expect(200);
    expect(Object.values(reset.body.draft.dirty).every(value => value === false)).to.equal(true);
    await admin.get(preview.images.logo).expect(200);
    expect((await brands().getBrand({ id: other.id })).draftRevision).to.equal(0);
  });

  it('rejects unauthenticated, wrong-brand Admin, missing-CSRF and stale resets', async function () {
    await admin.get(`/${other.name}/rdmp/app/branding/draft/images/logo`).expect(403);
    await admin
      .post(`/${other.name}/rdmp/app/branding/draft/reset`)
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 0, expectedDraftRevision: 0 })
      .expect(403);
    await supertest(current().server)
      .post(`${prefix}/draft/reset`)
      .send({ expectedVersion: 0, expectedDraftRevision: 0 })
      .expect(401);
    await admin.post(`${prefix}/draft/reset`).send({ expectedVersion: 0, expectedDraftRevision: 0 }).expect(403);
    await admin
      .post(`${prefix}/draft/reset`)
      .set('X-CSRF-Token', csrf)
      .send({ expectedVersion: 0, expectedDraftRevision: 0 })
      .expect(409);
  });
});
