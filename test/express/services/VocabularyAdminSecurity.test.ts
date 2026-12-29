export {};
const { current, service } = require('../../helpers/portalFixture.cjs');
const cleanup: Array<() => Promise<unknown>> = [];
async function release(tasks = cleanup.splice(0).reverse()) {
  const errors: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Vocabulary fixture cleanup failed');
}
import { csrf as csrfToken } from '../../helpers/csrf';
function ownSession(agent: supertest.Agent, branding = 'default') {
  cleanup.push(async () => {
    const token = await csrfToken(agent);
    await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).expect(302);
  });
}
const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const vocabulary = () => persistence.getVocabularyRepositories(current().owner);
async function fixtureRows(name: string, where: object = {}, page?: object): Promise<any[]> {
  return name === 'Vocabulary' ? vocabulary().listVocabularies(where, page) : vocabulary().listEntries(where, page);
}
async function fixtureRow(name: string, where: object) {
  return (await fixtureRows(name, where))[0] ?? null;
}
async function fixtureCount(name: string, where: object) {
  return name === 'Vocabulary' ? vocabulary().countVocabularies(where) : vocabulary().countEntries(where);
}
async function fixtureCreate(name: string, values: object) {
  if (name === 'Vocabulary') return vocabulary().createVocabulary(values);
  if (name === 'VocabularyEntry') return vocabulary().createEntry(values);
  if (name === 'BrandingConfig') return persistence.getBrandingRepository(current().owner).createBrand(values);
  if (name === 'Role' || name === 'PathRule')
    return persistence.getIdentityRepositories(current().owner).create(name.toLowerCase(), values);
  throw new Error('Unknown vocabulary fixture ' + name);
}
async function fixtureRemove(name: string, where: any) {
  const ids = [where.id ?? where.vocabulary].flat();
  await release(ids.map(id => async () => {
    if (name === 'VocabularyEntry') return vocabulary().removeVocabularyEntries(id);
    if (name === 'Vocabulary') return vocabulary().removeVocabulary(id);
    if (name === 'BrandingConfig') {
      const db = await persistence.prismaDatabase(current().owner, 'mongodb');
      const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
      return db.orm.brandingconfig.where(prismaModelFilter({ _id: id })).deleteAndCount();
    }
    const identity = persistence.getIdentityRepositories(current().owner);
    if (name === 'User') {
      const rows = await identity.memberships('user_roles', [id]);
      await release([
        async () => { if (rows.length) await identity.removeMemberships('user', id, rows.map((row: any) => row.role_users)); },
        () => identity.remove('user', { id }),
      ]);
      return;
    }
    return identity.remove(name.toLowerCase(), { id });
  }));
}

import supertest from 'supertest';
import sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import type { VocabularyEntryAttributes } from '../../../packages/redbox-core/src/persistence/rows';

declare const expect: Chai.ExpectStatic;

/** Real HTTP, session authentication, policies and Mongo-backed tenant associations. */
describe('Vocabulary administration ID security', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { $or: [{ name: { $regex: '^' + suffix } }, { sourceId: suffix }] };
    const saved = await table.find(filter).toArray();
    const ids = saved.map((row: any) => row._id);
    if (ids.length) throw new Error('Vocabulary security fixture prefix already in use');
    const { ObjectId } = require('mongodb');

    cleanup.push(async () => {
      const rows = await table.find(filter).toArray();
      // Include tracked IDs even if a previous cleanup step removed only the parent.
      const affected = [...rows.map((row: any) => row._id), ...vocabIds.map(id => new ObjectId(id))]
        .filter((id: any) => !ids.some((old: any) => old.equals(id)));
      await release([
        () => entries.deleteMany({ vocabulary: { $in: affected } }),
        () => table.deleteMany({ _id: { $in: affected } }),
      ]);
    });
  });
  before(() => {
    cleanup.push(() => release([
      async () => {
        // Capture committed imports even when the response or an assertion failed.
        const db = await persistence.mongoDatabase(current().owner, 'mongodb');
        const rows = await db.collection('vocabulary').find({ name: { $regex: '^' + suffix } }).toArray();
        for (const row of rows) {
          if (!vocabIds.includes(String(row._id))) vocabIds.push(String(row._id));
        }
      },
      async () => { await fixtureRemove('VocabularyEntry', { vocabulary: vocabIds }); },
      async () => { await fixtureRemove('Vocabulary', { id: vocabIds }); },
      async () => { if (userId) await fixtureRemove('User', { id: userId }); },
      async () => { if (researcherId) await fixtureRemove('User', { id: researcherId }); },
      async () => { if (ruleIds.length) await fixtureRemove('PathRule', { id: ruleIds }); },
      async () => { if (roleId) await fixtureRemove('Role', { id: roleId }); },
      async () => { if (brandId) await fixtureRemove('BrandingConfig', { id: brandId }); },
      async () => { await firstValueFrom(service('BrandingService').loadAvailableBrands(null)); },
      async () => { await service('PathRulesService').loadRules(); },
    ]));
  });
  after(async () => { await release(); });
  this.timeout(60_000);
  const suffix = `vocabsecurity${Date.now()}`;
  const otherName = `${suffix}brand`;
  const vocabIds: string[] = [];
  const ruleIds: string[] = [];
  let brandId: string;
  let roleId: string;
  let userId: string;
  let researcherId: string;
  let admin: supertest.Agent;
  let otherAdmin: supertest.Agent;
  let researcher: supertest.Agent;
  let ownId: string;
  let foreignId: string;
  let ownEntry: string;
  let foreignEntry: string;
  let syncStub: sinon.SinonSpy;
  let metadata: sinon.SinonStub;
  let tree: sinon.SinonStub;
  before(() => {
    const rva = service('RvaImportService');
    // Non-numeric comparison IDs are intentional. Stop at the two upstream reads.
    metadata = sinon.stub(rva, 'getVocabularyById');
    cleanup.push(async () => metadata.restore());
    metadata.callsFake(async (id: string) => {
      expect([suffix, 'fixture']).to.include(id);
      return { id, title: suffix + 'import' + vocabIds.length, version: [{ id: 1316, status: 'current' }] };
    });
    tree = sinon.stub(rva, 'getConceptTree');
    cleanup.push(async () => tree.restore());
    tree.resolves([{ id: 'test-concept', label: 'Test concept' }]);
  });
  const app = () => current().server;
  const headers = new WeakMap<supertest.Agent, string>();
  const prepare = async (agent: supertest.Agent) => {
    headers.set(agent, await csrfToken(agent));
    return agent;
  };
  const csrf = (agent: supertest.Agent) => {
    const value = headers.get(agent);
    if (!value) throw new Error('Session was not prepared');
    return value;
  };
  const login = async (username: string, password: string, branding = 'default') => {
    const agent = supertest.agent(app());
    const initial = await csrfToken(agent);
    const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
      .set('X-CSRF-Token', initial)
      .send({ username, password, branding, portal: 'rdmp' }).expect(200);
    ownSession(agent, branding);
    expect(response.body.user.username).to.equal(username);
    return prepare(agent);
  };
  const request = (agent: supertest.Agent, transport: string, method: string, id: string,
    action = '', branding = 'default', body = {}) => {
    const path = `/${branding}/rdmp/${transport}/vocabulary/${id}${action}`;
    const call = method === 'get' ? agent.get(path) : method === 'put' ? agent.put(path)
      : method === 'delete' ? agent.delete(path) : agent.post(path);
    return call.set('X-CSRF-Token', csrf(agent)).set('X-Source', 'jsclient').set('Content-Type', 'application/json').send(body);
  };
  const snapshot = async () => ({
    vocabularies: await fixtureRows('Vocabulary', { id: [ownId, foreignId] }, { sort: 'id ASC' }),
    entries: await fixtureRows('VocabularyEntry', { vocabulary: [ownId, foreignId] }, { sort: 'id ASC' }),
  });
  before(async function () {
    const brand = await fixtureCreate('BrandingConfig', { name: otherName });
    brandId = String(brand.id);
    const role = await fixtureCreate('Role', { name: 'Admin', branding: brandId });
    roleId = String(role.id);
    const rule = await fixtureCreate('PathRule', { path: '/:branding/:portal/admin/vocabulary(/*)',
      role: roleId, branding: brandId, can_update: true });
    ruleIds.push(String(rule.id));
    await firstValueFrom(service('BrandingService').loadAvailableBrands(null));
    await service('PathRulesService').loadRules();
    const user: any = await firstValueFrom(service('UsersService').addLocalUser(`${suffix}admin`, 'Other admin',
      `${suffix}@example.edu.au`, 'RBTest123!'));
    userId = String(user.id);
    await firstValueFrom(service('UsersService').updateUserRoles(user.id, [roleId]));
    const ordinary: any = await firstValueFrom(service('UsersService').addLocalUser(`${suffix}researcher`, 'Researcher',
      `${suffix}researcher@example.edu.au`, 'RBTest123!'));
    researcherId = String(ordinary.id);
    await firstValueFrom(service('UsersService').updateUserRoles(ordinary.id,
      service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Researcher'])));
    admin = await login('admin', 'rbadmin');
    otherAdmin = await login(`${suffix}admin`, 'RBTest123!', otherName);
    researcher = await login(`${suffix}researcher`, 'RBTest123!');
  });
  beforeEach(async function () {
    for (const branding of ['default', brandId]) {
      const vocab = await service('VocabularyService').create({ name: `${suffix}${vocabIds.length}`, branding,
        type: 'tree', source: 'rva', sourceId: suffix,
        entries: [{ id: 'root', label: 'Original', value: 'original', order: 0, children: [
          { id: 'child', label: 'Original child', value: 'original-child', order: 0 },
        ] }] });
      vocabIds.push(String(vocab.id));
    }
    [ownId, foreignId] = vocabIds.slice(-2);
    ownEntry = String((await fixtureRows('VocabularyEntry', { vocabulary: ownId }) as VocabularyEntryAttributes[])[0].id);
    foreignEntry = String((await fixtureRows('VocabularyEntry', { vocabulary: foreignId }) as VocabularyEntryAttributes[])[0].id);
    // Spy at the external sync boundary; actual routing, authorization and storage stay real.
    metadata.resetHistory();
    tree.resetHistory();
    syncStub = sinon.spy(service('RvaImportService'), 'syncRvaVocabulary');
  });
  afterEach(function () { syncStub?.restore(); });

  for (const transport of ['api', 'admin']) {
    for (const [method, action] of [['get', ''], ['put', ''], ['delete', ''], ['post', '/sync'],
      ...(transport === 'api' ? [['put', '/reorder']] : [])]) {
      it(`${transport} ${method} ${action || 'detail'} denies foreign IDs before changes or sync`, async function () {
        const before = await snapshot();
        await request(admin, transport, method, foreignId, action, 'default', {
          name: 'Attacker update', branding: brandId, entryOrders: [{ id: foreignEntry, order: 7 }],
        }).query({ branding: otherName }).expect(404);
        expect(await snapshot()).to.deep.equal(before);
        expect(syncStub.called).to.equal(false);
      });
    }
    it(`${transport} preserves own-brand access and prevents body branding reassignment`, async function () {
      await request(admin, transport, 'get', ownId).expect(200);
      await request(admin, transport, 'put', ownId, '', 'default', { name: 'Own update', branding: brandId, id: foreignId })
        .query({ branding: otherName, id: foreignId }).expect(200);
      expect(String((await fixtureRow('Vocabulary', { id: ownId }))?.branding)).to.equal(String(service('BrandingService').getDefault().id));
      await request(admin, transport, 'post', ownId, '/sync').expect(200);
      expect(syncStub.calledOnceWithExactly(ownId, undefined)).to.equal(true);
      expect(metadata.calledOnceWithExactly(suffix)).to.equal(true);
      expect(tree.calledOnceWithExactly('1316')).to.equal(true);
      await request(otherAdmin, transport, 'get', foreignId, '', otherName).expect(200);
      await request(otherAdmin, transport, 'put', foreignId, '', otherName, { description: 'Other own update' }).expect(200);
      await request(admin, transport, 'delete', ownId).expect(204);
      expect(await fixtureCount('VocabularyEntry', { vocabulary: ownId })).to.equal(0);
      expect(await fixtureCount('VocabularyEntry', { vocabulary: foreignId })).to.equal(2);
    });
    it(`${transport} challenges anonymous requests before access or sync`, async function () {
      const original = await snapshot();
      const anonymous = await prepare(supertest.agent(app()));
      for (const [method, action] of [['get', ''], ['put', ''], ['delete', ''], ['post', '/sync']]) {
        const response = await request(anonymous, transport, method, ownId, action, 'default', {}).expect(401);
        expect(response.headers['www-authenticate']).to.equal('Bearer');
        expect(response.body).to.deep.equal({ message: 'Authentication required', details: '' });
        expect(await snapshot()).to.deep.equal(original);
        expect(syncStub.called).to.equal(false);
      }
    });
    it(`${transport} denies a Researcher and an admin of another brand`, async function () {
      const original = await snapshot();
      for (const agent of [researcher, otherAdmin]) {
        for (const [method, action] of [['get', ''], ['put', ''], ['delete', ''], ['post', '/sync']]) {
          await request(agent, transport, method, ownId, action, 'default', {}).expect(403);
        }
      }
      await request(admin, transport, 'get', foreignId, '', otherName).expect(403);
      expect(await snapshot()).to.deep.equal(original);
      expect(syncStub.called).to.equal(false);
    });
    it(`${transport} denies authenticated sync without CSRF`, async function () {
      const original = await snapshot();
      await admin.post('/default/rdmp/' + transport + '/vocabulary/' + ownId + '/sync')
        .set('X-Source', 'jsclient').send({}).expect(403);
      expect(syncStub.called).to.equal(false);
      expect(await snapshot()).to.deep.equal(original);
    });
    it(`${transport} rejects unknown and missing path brands despite overrides`, async function () {
      const before = await snapshot();
      for (const branding of ['unknownsecuritybrand', '']) {
        const response = await request(admin, transport, 'post', foreignId, '/sync', branding,
          { branding: otherName }).query({ branding: otherName });
        expect(response.status).to.equal(404);
      }
      expect(syncStub.called).to.equal(false);
      expect(await snapshot()).to.deep.equal(before);
    });
    it(`${transport} treats replacement IDs as local aliases without mutating foreign entries`, async function () {
      const foreignBefore = await fixtureRows('VocabularyEntry', { vocabulary: foreignId });
      await request(admin, transport, 'put', ownId, '', 'default', {
        entries: [{ id: foreignEntry, label: 'Parent', value: 'parent', children: [
          { id: 'child', label: 'Child', value: 'child' },
        ] }],
      }).expect(200);
      const ownEntries = await fixtureRows('VocabularyEntry', { vocabulary: ownId }) as VocabularyEntryAttributes[];
      expect(ownEntries).to.have.length(2);
      expect(String(ownEntries.find(entry => entry.value === 'child')?.parent))
        .to.equal(String(ownEntries.find(entry => entry.value === 'parent')?.id));
      expect(await fixtureRows('VocabularyEntry', { vocabulary: foreignId })).to.deep.equal(foreignBefore);
    });
    it(`${transport} fixes create/import to the authorized path brand`, async function () {
      await (transport === 'api'
        ? admin.post('/default/rdmp/api/vocabulary') : admin.post('/default/rdmp/admin/vocabulary'))
        .set('X-CSRF-Token', csrf(admin))
        .set('X-Source', 'jsclient').query({ branding: otherName })
        .send({ name: `${suffix}create${transport}`, branding: brandId }).expect(201);
      // Inspect storage rather than depending on response-envelope versions.
      const created = await fixtureRow('Vocabulary', { name: `${suffix}create${transport}` });
      expect(created).to.exist;
      if (created) {
        vocabIds.push(String(created.id));
        expect(String(created.branding)).to.equal(String(service('BrandingService').getDefault().id));
      }
      const importStub = sinon.spy(service('RvaImportService'), 'importRvaVocabulary');
      try {
        await admin.post(`/default/rdmp/${transport}/vocabulary/import`).set('X-CSRF-Token', csrf(admin)).set('X-Source', 'jsclient')
          .query({ branding: otherName }).send({ rvaId: 'fixture', branding: brandId }).expect(200);
        expect(metadata.calledOnceWithExactly('fixture')).to.equal(true);
        expect(tree.calledOnceWithExactly('1316')).to.equal(true);
        const imported = await importStub.firstCall.returnValue;
        vocabIds.push(String(imported.id));
        expect(await fixtureCount('Vocabulary', { id: imported.id })).to.equal(1);
        expect(await fixtureCount('VocabularyEntry', { vocabulary: imported.id })).to.equal(1);
        expect(importStub.calledOnceWithExactly('fixture', undefined, String(service('BrandingService').getDefault().id))).to.equal(true);
        await researcher.post(`/default/rdmp/${transport}/vocabulary/import`).set('X-CSRF-Token', csrf(researcher)).set('X-Source', 'jsclient')
          .send({ rvaId: 'fixture' }).expect(403);
        expect(importStub.calledOnce).to.equal(true);
      } finally {
        importStub.restore();
      }
    });
    it(`${transport} rejects foreign parents before replacing entries or changing vocabulary metadata`, async function () {
      const before = await snapshot();
      const response = await request(admin, transport, 'put', ownId, '', 'default', {
        name: 'Should not change', entries: [{ id: ownEntry, label: 'New', value: 'new', parent: foreignEntry }],
      });
      expect(response.status).to.equal(transport === 'admin' ? 500 : 400);
      expect(await snapshot()).to.deep.equal(before);
    });
  }
  it('reorders own entries and rejects a mixed foreign entry batch atomically', async function () {
    const before = await snapshot();
    await request(admin, 'api', 'put', ownId, '/reorder', 'default', {
      entryOrders: [{ id: ownEntry, order: 5 }, { id: foreignEntry, order: 6 }],
    }).expect(400);
    expect(await snapshot()).to.deep.equal(before);
    await request(admin, 'api', 'put', ownId, '/reorder', 'default', {
      entryOrders: [{ id: ownEntry, order: 5 }],
    }).expect(200);
    expect((await fixtureRow('VocabularyEntry', { id: ownEntry }))?.order).to.equal(5);
  });
  it('keeps trusted unscoped service consumers and scoped public lookups working', async function () {
    expect((await service('VocabularyService').getById(foreignId))?.id).to.equal(foreignId);
    expect(await service('VocabularyService').getByIdOrSlug('default', foreignId)).to.be.oneOf([null, undefined]);
    expect((await service('VocabularyService').getByIdOrSlug(otherName, foreignId))?.id).to.equal(foreignId);
  });
});
