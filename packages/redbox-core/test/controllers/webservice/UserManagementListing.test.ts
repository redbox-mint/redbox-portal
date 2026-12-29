import * as sinon from 'sinon';
import { expect } from 'chai';
import { Services } from '../../../src/identity/Users';
import { createSinonStubLogger } from '../../logger.test';
import { httpIdentityFixture } from '../../helpers/httpIdentityFixture';
import { firstValueFrom } from 'rxjs';

describe('Webservice UserManagement listUsers membership boundaries', () => {
  let f: Awaited<ReturnType<typeof httpIdentityFixture>>;
  let domain: Services.Users;
  let roleFind: sinon.SinonStub;
  let memberships: sinon.SinonStub;
  let linkFind: sinon.SinonStub;
  let userFind: sinon.SinonStub;
  let enrichDisabled: sinon.SinonStub;
  beforeEach(async () => {
    f = await httpIdentityFixture();
    roleFind = sinon.stub().resolves([]);
    memberships = sinon.stub().resolves([]);
    linkFind = sinon.stub().resolves([]);
    userFind = sinon.stub().rejects(new Error('Unexpected user repository query'));
    enrichDisabled = sinon.stub().callsFake(async users => users);
    const repository = { ...f.repository, memberships, create: sinon.stub(), update: sinon.stub() };
    repository.list.callsFake((entity, criteria) => {
      if (entity === 'user') return userFind(criteria);
      if (entity === 'userlink') return linkFind(criteria).then((rows: object[]) =>
        rows.map(row => ({ ...row, brandId: 'brand-1', status: 'active' })));
      if (entity === 'role') return roleFind(criteria).then((rows: object[]) =>
        rows.map(row => ({ ...row, branding: 'brand-1' })));
      throw new Error('Unexpected identity collection');
    });
    domain = new Services.Users({ repository, accounts: {} as any,
      defaultBrand: sinon.stub(), log: createSinonStubLogger(sinon) });
    f.users.getUsersForBrand.callsFake((brand: { id: string }) => domain.getUsersForBrand(brand));
    f.users.enrichUsersWithEffectiveDisabledState = enrichDisabled;
  });
  afterEach(async () => { await f.close(); sinon.restore(); });

  function request(query: Record<string, unknown> = {}) {
    const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
    return f.request('/default/portal/api/users?' + params, { headers: { 'X-ReDBox-Api-Version': '2.0' } });
  }
  async function list(query: Record<string, unknown> = {}) {
    const response = await request(query);
    expect(response.status).to.equal(200);
    return response.body.data;
  }
  for (const brand of [null, {}, { id: '' }]) {
    it(`fails closed without querying membership or users for brand ${JSON.stringify(brand)}`, async () => {
      expect(await firstValueFrom(domain.getUsersForBrand(brand as { id: string }))).to.deep.equal([]);
      f.getBrand.resolves(null);

      const response = await request({ includeDisabled: true });
      expect(response.status).to.equal(404);
      sinon.assert.notCalled(f.users.getUsersForBrand);
      expect(roleFind.called).to.equal(false);
      expect(memberships.called).to.equal(false);
      expect(linkFind.called).to.equal(false);
      expect(userFind.called).to.equal(false);
      expect(enrichDisabled.called).to.equal(false);
    });
  }

  it('returns role members when there are no active links', async () => {
    roleFind.resolves([{ id: 'editor' }]);
    memberships.resolves([{ role_users: 'editor', user_roles: 'member' }]);
    userFind.withArgs({ id: ['member'] })
      .resolves([{ id: 'member', username: 'member' }]);

    const result = await list();

    expect(roleFind.firstCall.calledWithExactly({ branding: 'brand-1' })).to.equal(true);
    expect(memberships.firstCall.calledWithExactly('role_users', ['editor'])).to.equal(true);
    expect(linkFind.calledTwice && linkFind.alwaysCalledWithExactly({ brandId: 'brand-1', status: 'active' })).to.equal(true);
    expect(result.records).to.deep.equal([
      {
        id: 'member',
        username: 'member', roles: [{ id: 'editor', branding: 'brand-1' }],
        accountLinkState: 'active',
        linkedAccountCount: 0,
        effectivePrimaryUsername: 'member',
      },
    ]);
    expect(result.summary.numFound).to.equal(1);
    expect(userFind.calledOnce).to.equal(true);
  });

  it('does not treat a failed link lookup as an empty link set', async () => {
    linkFind.rejects(new Error('Link lookup failed'));
    const response = await request();
    expect(response.status).to.equal(500);
    expect(response.body.data).to.equal(undefined);
    expect(userFind.called).to.equal(false);
  });

  for (const roles of [[], [{ id: 'empty' }]]) {
    it(`treats ${roles.length ? 'roles without edges' : 'no roles'} and no links as empty membership`, async () => {
      roleFind.resolves(roles);
      const result = await list();

      expect(result.records).to.deep.equal([]);
      expect(result.summary.numFound).to.equal(0);
      expect(linkFind.calledTwice && linkFind.alwaysCalledWithExactly({ brandId: 'brand-1', status: 'active' })).to.equal(true);
      expect(userFind.called).to.equal(false);
    });
  }

  for (const includeDisabled of [false, true]) {
    it(`scopes roleless aliases to active brand links and search with includeDisabled=${includeDisabled}`, async () => {
      linkFind.resolves([{ primaryUserId: 'primary', secondaryUserId: 'alias' }]);
      userFind
        .withArgs({ id: ['alias'] })
        .resolves([
          { id: 'alias', username: 'alias', email: 'alias@example.test', linkedPrimaryUserId: 'primary', password: 'secret', token: 'secret' },
        ]);
      userFind.withArgs({ id: ['primary'] }).resolves([{ id: 'primary', username: 'primary-name' }]);

      const result = await list({ searchBy: 'email', query: 'alias@example.test', includeDisabled });

      expect(roleFind.firstCall.calledWithExactly({ branding: 'brand-1' })).to.equal(true);
      expect(userFind.firstCall.args[0]).to.deep.equal({ id: ['alias'] });
      expect(linkFind.calledTwice && linkFind.alwaysCalledWithExactly({ brandId: 'brand-1', status: 'active' })).to.equal(true);
      expect(userFind.calledTwice).to.equal(true);
      expect(result.summary.numFound).to.equal(1);
      expect(result.records).to.deep.equal([
        {
          id: 'alias',
          username: 'alias', email: 'alias@example.test', roles: [],
          linkedPrimaryUserId: 'primary',
          accountLinkState: 'active',
          linkedAccountCount: 0,
          effectivePrimaryUsername: 'primary-name',
        },
      ]);
    });
  }

  it('deduplicates role members and linked aliases before counting and pagination', async () => {
    const member = { id: 'member', username: 'member' };
    roleFind.resolves([{ id: 'editor' }, { id: 'reader' }]);
    memberships.resolves([
      { role_users: 'editor', user_roles: 'member' },
      { role_users: 'reader', user_roles: 'member' },
      { role_users: 'reader', user_roles: 'member' },
    ]);
    linkFind.resolves([
      { primaryUserId: 'primary', secondaryUserId: 'member' },
      { primaryUserId: 'primary', secondaryUserId: 'alias' },
      { primaryUserId: 'primary', secondaryUserId: 'alias' },
    ]);
    // Mongo may return a link-only alias first even when the member ID was requested first.
    userFind.withArgs({ id: ['member', 'alias'] })
      .resolves([{ id: 'alias', username: 'alias' }, member]);
    userFind.withArgs({ id: ['primary'] }).resolves([]);

    const result = await list({ includeDisabled: true, page: 2, pageSize: 1 });

    expect(userFind.calledTwice).to.equal(true);
    expect(memberships.firstCall.calledWithExactly('role_users', ['editor', 'reader'])).to.equal(true);
    expect(enrichDisabled.firstCall.args[0].map((user: { id: string }) => user.id)).to.deep.equal(['member', 'alias']);
    expect(result.summary.numFound).to.equal(2);
    expect(result.summary.page).to.equal(2);
    expect(result.records.map((user: { id: string }) => user.id)).to.deep.equal(['alias']);
  });

  it('does not fetch an alias again when it already has a brand role', async () => {
    roleFind.resolves([{ id: 'editor' }]);
    memberships.resolves([{ role_users: 'editor', user_roles: 'alias' }]);
    userFind.withArgs({ id: ['alias'] })
      .resolves([{ id: 'alias', username: 'alias', linkedPrimaryUserId: 'missing-primary' }]);
    linkFind.resolves([{ primaryUserId: 'missing-primary', secondaryUserId: 'alias' }]);
    userFind.withArgs({ id: ['missing-primary'] }).resolves([]);

    const result = await list();

    expect(userFind.calledTwice).to.equal(true);
    expect(userFind.secondCall.args[0]).to.deep.equal({ id: ['missing-primary'] });
    expect(result.summary.numFound).to.equal(1);
    expect(result.records[0].effectivePrimaryUsername).to.equal('alias');
  });

  it('ignores dangling secondary links without listing their primary as a member', async () => {
    linkFind.resolves([{ primaryUserId: 'foreign-primary', secondaryUserId: 'deleted-alias' }]);
    userFind.withArgs({ id: ['deleted-alias'] }).resolves([]);
    userFind.withArgs({ id: ['foreign-primary'] }).resolves([{ id: 'foreign-primary', username: 'foreign' }]);

    const result = await list({ includeDisabled: true });

    expect(userFind.calledTwice).to.equal(true);
    expect(result.records).to.deep.equal([]);
    expect(result.summary.numFound).to.equal(0);
  });

  it('excludes inherited disabled state before computing counts and slicing pages', async () => {
    roleFind.resolves([{ id: 'editor' }]);
    memberships.resolves(['disabled-alias', 'active'].map(user_roles => ({ role_users: 'editor', user_roles })));
    userFind.withArgs({ id: ['disabled-alias', 'active'] })
      .resolves([
        { id: 'disabled-alias', username: 'disabled-alias' },
        { id: 'active', username: 'active' },
      ]);
    enrichDisabled.resolves([
      { id: 'disabled-alias', effectiveLoginDisabled: true },
      { id: 'active', effectiveLoginDisabled: false },
    ]);

    const result = await list({ pageSize: 1 });

    expect(result.summary.numFound).to.equal(1);
    expect(result.records).to.deep.equal([{ id: 'active', effectiveLoginDisabled: false }]);
    expect(userFind.calledOnce).to.equal(true);
  });
});
