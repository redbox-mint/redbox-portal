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

import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';

/** Session routes and real persistence; isolated locale removed in teardown. */
describe('Translation admin API', function () {
  this.timeout(60_000);
  const locale = 'zz-admin-translations-' + Date.now();
  const base = `/default/rdmp/admin/translation/${locale}/translation`;
  let admin: supertest.Agent;
  let ordinary: supertest.Agent;
  let csrf: string;
  let userId: string;
  let brand: any;
  const app = () => current().server;
  const token = csrfToken;
  const login = loginSession;
  before(async () => {
    brand = service('BrandingService').getBrand('default');
    const identity = persistence.getIdentityRepositories(current().owner);
    const suffix = `translationfixture${Date.now()}`;
    const user = await firstValueFrom<{ id: string | number }>(service('UsersService').addLocalUser(suffix, 'Translation fixture', `${suffix}@example.test`, 'Testing123!'));
    userId = String(user.id);
    disposals.push(() => identity.remove('user', { id: userId }));
    disposals.push(() => identity.replaceMemberships('user', userId, []));
    disposals.push(() => service('TranslationService').reloadResources(String(brand.id)));
    disposals.push(() => removeRows('i18nbundle', { branding: brand.id, locale }));
    disposals.push(() => removeRows('i18ntranslation', { branding: brand.id, locale }));
    await firstValueFrom(service('UsersService').updateUserRoles(userId, service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Researcher'])));
    await service('I18nEntriesService').setBundle(brand, locale, 'translation', { label: 'Parent', 'label.help': 'Help' }, 'Fixture');
    admin = await login('admin', 'rbadmin');
    ordinary = await login(suffix, 'Testing123!');
    csrf = await token(admin);
  });
  after(release);
  it('requires brand Admin and session CSRF', async function () {
    const anonymous = supertest.agent(app());
    for (const agent of [anonymous, ordinary]) {
      const agentToken = await token(agent);
      await agent.post(base + '/display-name').set('X-CSRF-Token', agentToken).send({ displayName: 'Forbidden' }).expect(403);
    }
    await admin.post(base + '/display-name').send({ displayName: 'Forbidden' }).expect(403);
    await admin.post(base + '/display-name').set('X-CSRF-Token', 'invalid').send({ displayName: 'Forbidden' }).expect(403);
  });
  it('updates only the display name and rejects tenant/data injection', async () => {
    const bundle = await service('I18nEntriesService').getBundle(brand, locale, 'translation');
    const entries = await service('I18nEntriesService').listEntries(brand, locale, 'translation');
    await admin.post(base + '/display-name').set('X-CSRF-Token', csrf).send({ displayName: 'Renamed' }).expect(200);
    const after = await service('I18nEntriesService').getBundle(brand, locale, 'translation');
    expect(after.data).to.deep.equal(bundle.data);
    expect(after.displayName).to.equal('Renamed');
    expect(await service('I18nEntriesService').listEntries(brand, locale, 'translation')).to.deep.equal(entries);
    await admin.post(base + '/display-name').set('X-CSRF-Token', csrf).send({ displayName: 'No', branding: 'other', data: {} }).expect(400);
    await admin.post(base + '/display-name').set('X-CSRF-Token', csrf).send({ displayName: '<script>' }).expect(400);
  });
  it('returns provenance, translated counts and a sanitized revert without crossing brands', async () => {
    const rows = (await admin.get(base + '/editor').expect(200)).body;
    expect(rows.find(row => row.key === 'label').provenance).to.equal('override');
    expect(rows.find(row => row.key === 'menu-admin').provenance).to.equal('missing');
    const counts = (await admin.get('/default/rdmp/admin/translation/languages').expect(200)).body;
    expect(counts.find(row => row.code === locale).translated).to.equal(2);
    const defaults = await service('I18nEntriesService').defaultValues(locale, 'translation');
    await admin.post(base + '/revert').set('X-CSRF-Token', csrf).send({ key: 'menu-admin' }).expect(200);
    expect((await service('I18nEntriesService').getBundle(brand, locale, 'translation')).data['menu-admin']).to.equal(defaults['menu-admin']);
    await admin.post(base + '/revert').set('X-CSRF-Token', csrf).send({ key: 'unknown' }).expect(404);
    await ordinary.get(base + '/editor').expect(403);
    await ordinary.get('/default/rdmp/admin/translation/languages').expect(403);
    const ordinaryToken = await token(ordinary);
    await ordinary.post(base + '/revert').set('X-CSRF-Token', ordinaryToken).send({ key: 'menu-admin' }).expect(403);
  });

  it('previews, exports and applies only allowed flat JSON changes', async () => {
    const json = JSON.stringify({ label: 'Changed parent', 'label.help': 'Help', 'menu-admin': 'Imported admin', 'translation-unknown-fixture': 'Unknown' });
    const before = await service('I18nEntriesService').getBundle(brand, locale, 'translation');
    const preview = (await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).send({ json }).expect(200)).body;
    expect(preview.counts.unknown).to.equal(1);
    expect(await service('I18nEntriesService').getBundle(brand, locale, 'translation')).to.deep.equal(before);
    const exported = await admin.get(base + '/export').expect(200).expect('Content-Disposition', /attachment; filename=/);
    expect(exported.body.label).to.equal('Parent');
    expect(exported.body['label.help']).to.equal('Help');
    expect(exported.body).not.to.have.property('_meta');
    const result = (await admin.post(base + '/import/apply').set('X-CSRF-Token', csrf).send({ json, previewToken: preview.previewToken }).expect(200)).body;
    expect(result.failed).to.equal(0);
    const values = (await admin.get(base + '/export').expect(200)).body;
    expect(values.label).to.equal('Changed parent');
    expect(values['label.help']).to.equal('Help');
    expect(values).not.to.have.property('translation-unknown-fixture');
    await admin.post(base + '/import/apply').set('X-CSRF-Token', csrf).send({ json, previewToken: preview.previewToken }).expect(409);
    const opted = (await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).send({ json, keepUnknown: true }).expect(200)).body;
    await admin.post(base + '/import/apply').set('X-CSRF-Token', csrf).send({ json, keepUnknown: true, previewToken: opted.previewToken }).expect(200);
    expect((await admin.get(base + '/export').expect(200)).body['translation-unknown-fixture']).to.equal('Unknown');
  });
  it('rejects invalid imports and protects preview/apply/export with brand Admin and CSRF', async function () {
    await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).set('Content-Type', 'application/json').send('{malformed').expect(400);
    await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).send({ json: JSON.stringify({ label: 'a'.repeat(1024 * 1024 + 100) }) }).expect(200);
    for (const json of ['{', '[]', '{"label":1}', '{"label":{}}', '{"__proto__":"bad"}']) {
      await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).send({ json }).expect(400);
    }
    await admin.post(base + '/import/preview').set('X-CSRF-Token', csrf).send({ json: JSON.stringify({ label: 'é'.repeat(1100000) }) }).expect(413);
    for (const action of ['preview', 'apply']) {
      const ordinaryToken = await token(ordinary);
      await ordinary.post(base + '/import/' + action).set('X-CSRF-Token', ordinaryToken).send({ json: '{}' }).expect(403);
      await admin.post(base + '/import/' + action).send({ json: '{}' }).expect(403);
    }
    await ordinary.get(base + '/export').expect(403);
  });

});
