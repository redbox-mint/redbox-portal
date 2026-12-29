import sinon from 'sinon';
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
import { firstValueFrom } from 'rxjs';
import type { VocabularyAttributes } from '../../../packages/redbox-core/src/persistence/rows';

describe('Vocabulary administration brand listing', function () {
  // Only this suite's names are eligible for recovery after a partial write.
  before(async () => {
    const db = await persistence.mongoDatabase(current().owner, 'mongodb');
    const table = db.collection('vocabulary');
    const entries = db.collection('vocabularyentry');
    const filter = { name: { $regex: '^' + suffix } };
    const saved = await table.find(filter).toArray();
    const ids = saved.map((row: any) => row._id);

    cleanup.push(async () => {
      const rows = await table.find(filter).toArray();
      const affected = rows.map((row: any) => row._id).filter((id: any) => !ids.some((old: any) => old.equals(id)));
      await release([
        () => entries.deleteMany({ vocabulary: { $in: affected } }),
        () => table.deleteMany({ _id: { $in: affected } }),
      ]);
    });
  });
  before(() => {
    cleanup.push(() => release([
      async () => { if (vocabularyIds.length) await fixtureRemove('Vocabulary', { id: vocabularyIds }); },
      async () => { if (userIds.length) await fixtureRemove('User', { id: userIds }); },
      async () => { if (pathRuleId) await fixtureRemove('PathRule', { id: pathRuleId }); },
      async () => { if (otherRoleId) await fixtureRemove('Role', { id: otherRoleId }); },
      async () => { if (otherBrandId) await fixtureRemove('BrandingConfig', { id: otherBrandId }); },
      async () => { await firstValueFrom(service('BrandingService').loadAvailableBrands(null)); },
      async () => { await service('PathRulesService').loadRules(); },
    ]));
  });
  after(async () => { await release(); });
  this.timeout(60_000);

  const suffix = `vocablisting${Date.now()}`;
  const otherBrandName = `${suffix}brand`;
  const vocabularyIds: string[] = [];
  const userIds: string[] = [];
  let otherBrandId: string;
  let otherRoleId: string;
  let pathRuleId: string;
  let admin: supertest.Agent;
  let otherAdmin: supertest.Agent;
  let researcher: supertest.Agent;
  let expected: VocabularyAttributes[];

  const app = () => current().server;
  const login = async (username: string, password: string, branding = 'default') => {
    const agent = supertest.agent(app());
    const csrf = await csrfToken(agent);
    const response = await agent
      .post('/user/login_local')
      .set('X-CSRF-Token', csrf)
      .set('X-Source', 'jsclient')
      .send({ username, password, branding, portal: 'rdmp' })
      .expect(200);
    ownSession(agent, branding);
    expect(response.body.user.username).to.equal(username);
    return agent;
  };
  const list = (agent: supertest.Agent, branding = 'default', query = {}) =>
    agent
      .get(`/${branding}/rdmp/admin/vocabulary`)
      .set('X-Source', 'jsclient')
      .query({ q: suffix, sort: 'name ASC', ...query });

  before(async function () {
    const brand = await fixtureCreate('BrandingConfig', { name: otherBrandName });
    otherBrandId = String(brand.id);
    const role = await fixtureCreate('Role', { name: 'Admin', branding: otherBrandId });
    otherRoleId = String(role.id);
    const rule = await fixtureCreate('PathRule', {
      path: '/:branding/:portal/admin/vocabulary(/*)',
      role: otherRoleId,
      branding: otherBrandId,
      can_update: true,
    });
    pathRuleId = String(rule.id);
    await firstValueFrom(service('BrandingService').loadAvailableBrands(null));
    await service('PathRulesService').loadRules();

    const foreignUser: any = await firstValueFrom(
      service('UsersService').addLocalUser(
        `${suffix}admin`,
        'Vocabulary Other Admin',
        `${suffix}admin@example.edu.au`,
        'RBTest123!'
      )
    );
    userIds.push(String(foreignUser.id));
    await firstValueFrom(service('UsersService').updateUserRoles(foreignUser.id, [otherRoleId]));
    const ordinaryUser: any = await firstValueFrom(
      service('UsersService').addLocalUser(
        `${suffix}researcher`,
        'Vocabulary Researcher',
        `${suffix}researcher@example.edu.au`,
        'RBTest123!'
      )
    );
    userIds.push(String(ordinaryUser.id));
    await firstValueFrom(
      service('UsersService').updateUserRoles(
        ordinaryUser.id,
        service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Researcher'])
      )
    );

    // Interleave brands in sort order, and include different types/sources in both.
    expected = [];
    for (const [index, branding, type, source] of [
      [0, otherBrandName, 'flat', 'local'],
      [1, 'default', 'flat', 'local'],
      [2, otherBrandId, 'tree', 'local'],
      [3, 'default', 'flat', 'local'],
      [4, 'default', 'tree', 'local'],
      [5, 'default', 'flat', 'external'],
    ] as const) {
      const vocabulary = await fixtureCreate('Vocabulary', { name: `${suffix} ${index}`, branding, type, source });
      vocabularyIds.push(String(vocabulary.id));
      if (branding === 'default' && type === 'flat' && source === 'local') expected.push(vocabulary);
    }
    admin = await login('admin', 'rbadmin');
    otherAdmin = await login(`${suffix}admin`, 'RBTest123!', otherBrandName);
    researcher = await login(`${suffix}researcher`, 'RBTest123!');
  });

  it('counts and paginates only the requested brand while combining search, type and source', async function () {
    for (const offset of [0, 1, 2]) {
      const response = await list(admin, 'default', { type: 'flat', source: 'local', limit: 1, offset }).expect(200);
      expect(response.body.summary).to.include({ numFound: 2, start: offset, page: offset + 1 });
      expect(response.body.records.map((record: VocabularyAttributes) => record.id)).to.deep.equal(
        expected.slice(offset, offset + 1).map((record) => record.id)
      );
      expect(
        response.body.records.every(
          (record: VocabularyAttributes) => String(record.branding) === String(service('BrandingService').getDefault().id)
        )
      ).to.equal(true);
    }
  });

  it('ignores a query brand override and supports another brand with its own Admin', async function () {
    const response = await list(admin, 'default', { branding: otherBrandName }).expect(200);
    expect(response.body.summary.numFound).to.equal(4);
    expect(
      response.body.records.every(
        (record: VocabularyAttributes) => String(record.branding) === String(service('BrandingService').getDefault().id)
      )
    ).to.equal(true);
    const otherResponse = await list(otherAdmin, otherBrandName).expect(200);
    expect(otherResponse.body.summary.numFound).to.equal(2);
    expect(
      otherResponse.body.records.every((record: VocabularyAttributes) => String(record.branding) === otherBrandId)
    ).to.equal(true);
  });

  const listingState = async () => ({
    records: await vocabulary().listVocabularies({ id: vocabularyIds }, { sort: 'id ASC' }),
    entries: await vocabulary().listEntries({ vocabulary: vocabularyIds }, { sort: 'id ASC' }),
  });
  it('challenges anonymous listing requests', async function () {
    const original = await listingState();
    const sync = sinon.spy(service('RvaImportService'), 'syncRvaVocabulary');
    try {
      const response = await list(supertest.agent(app())).set('Content-Type', 'application/json').expect(401);
      expect(response.headers['www-authenticate']).to.equal('Bearer');
      expect(response.body).to.deep.equal({ message: 'Authentication required', details: '' });
      expect(await listingState()).to.deep.equal(original);
      expect(sync.called).to.equal(false);
    } finally {
      sync.restore();
    }
  });

  it('denies a Researcher and an Admin from another brand', async function () {
    const original = await listingState();
    const sync = sinon.spy(service('RvaImportService'), 'syncRvaVocabulary');
    try {
      await list(researcher).expect(403);
      await list(otherAdmin).expect(403);
      await list(admin, otherBrandName).expect(403);
      expect(await listingState()).to.deep.equal(original);
      expect(sync.called).to.equal(false);
    } finally {
      sync.restore();
    }
  });

  it('normalizes brand names, IDs and objects against persisted associations', async function () {
    for (const branding of [
      'default',
      String(service('BrandingService').getDefault().id),
      service('BrandingService').getDefault(),
      { name: 'default' },
      undefined,
    ]) {
      const result = await service('VocabularyService').list({
        branding,
        q: suffix,
        type: 'flat',
        source: 'local',
        limit: 1,
        offset: 1,
      });
      expect(result.meta).to.deep.equal({ total: 2, limit: 1, offset: 1 });
      expect(result.data.map((record: VocabularyAttributes) => record.id)).to.deep.equal([expected[1].id]);
    }
    for (const branding of ['', ' ', {}, '000000000000000000000000']) {
      const result = await service('VocabularyService').list({ branding, q: suffix });
      expect(result.meta.total).to.equal(0);
      expect(result.data).to.deep.equal([]);
    }
  });
});
