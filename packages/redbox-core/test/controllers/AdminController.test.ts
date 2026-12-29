import { of } from 'rxjs';
import * as sinon from 'sinon';
import { Services as Users } from '../../src/identity/Users';
import { mountAdminUsers } from '../../src/http/express/adminUsers';
import { httpRouteFixture } from '../helpers/httpRouteFixture';

describe('Composed admin user listing', () => {
  let expect: Chai.ExpectStatic;
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let users: any, roles: any;
  let links: sinon.SinonStub, primaries: sinon.SinonStub;
  let hiddenUsers: string[];
  before(async () => { expect = (await import('chai')).expect; });
  beforeEach(async () => {
    hiddenUsers = [];
    links = sinon.stub();
    primaries = sinon.stub().resolves([]);
    roles = { getAdmin: () => f.actor.roles[0], getSignInMethods: () => [] };
    users = {
            getUsersForBrand: sinon.stub().callsFake(() => of([
                { id: 'primary-1', username: 'primary-user', name: 'Primary User', roles: [{ id: 'local', branding: f.brand.id, name: 'Researcher' }], hasApiKey: true, token: 'hashed' },
                { id: 'alias-1', username: 'alias-user', name: 'Alias User', linkedPrimaryUserId: 'primary-1', accountLinkState: 'linked-alias', roles: [] }
            ])),

      enrichUsersWithEffectiveDisabledState: Users.Users.prototype.enrichUsersWithEffectiveDisabledState,
      enrichUsersWithLinkMetadata: Users.Users.prototype.enrichUsersWithLinkMetadata,
    };
    f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => {
        Object.assign(req, { user: f.actor, isAuthenticated: () => true,
          session: { branding: f.brand.name, portal: f.input.portals[0],
            authenticationVersion: 6, passport: { user: f.actor.id } } });
        next();
      });
      mountAdminUsers(router, {
        ...input, policyConfiguration: { '*': true }, users, roles,
        brandById: () => f.brand, hiddenUsers, hiddenRoles: [],
        repository: { list: (entity: string, criteria: unknown) => {
          if (entity === 'userlink') return links(criteria);
          expect(entity).to.equal('user');
          return primaries(criteria);
        } },
        pathRules: { getRulesFromPath: () => [{}], canRead: () => true, canWrite: () => true },
      } as any);
    });
    f.authenticate.resolves(f.actor);
    links.resolves([
                { primaryUserId: 'primary-1', secondaryUserId: 'alias-1', brandId: f.brand.id, status: 'active' }

    ]);
  });
  afterEach(async () => { await f.close(); sinon.restore(); });

  async function request(query = '', status = 200) {
    const response = await f.request('/' + f.brand.name + '/' + f.input.portals[0] + '/admin/users/get' + query);
    expect(response.status).to.equal(status);
    return response.body;
  }

    it('should enrich admin users with link metadata', async () => {

    const payload = { data: await request() };
        expect(payload.data).to.have.length(2);
        expect(payload.data[0].linkedAccountCount).to.equal(1);
        expect(payload.data[1].effectivePrimaryUsername).to.equal('primary-user');
        sinon.assert.calledOnceWithExactly(links, { brandId: f.brand.id, status: 'active' });
        expect(users.getUsersForBrand.firstCall.args[2]).to.deep.equal([
            { primaryUserId: 'primary-1', secondaryUserId: 'alias-1', brandId: f.brand.id, status: 'active' }
        ]);
        sinon.assert.notCalled(primaries);
    });
    it('reuses cached primaries across ID types and omits missing IDs from primary lookups', async () => {
        const invalidIds = [null, undefined, ''];

    links.resolves([
            { brandId: f.brand.id, status: 'active', primaryUserId: 42, secondaryUserId: 'a' },
            { brandId: f.brand.id, status: 'active', primaryUserId: '43', secondaryUserId: 'b' }

    ]);
        primaries.resolves([{ id: '43', username: 'external-primary' }]);
        users.getUsersForBrand.callsFake(() => of([
            { id: '42', username: 'cached-primary', roles: [] },
            { id: 'a', username: 'first-alias', linkedPrimaryUserId: 42, roles: [] },
            { id: 'b', username: 'second-alias', linkedPrimaryUserId: 43, roles: [] },
            { id: 'c', username: 'third-alias', linkedPrimaryUserId: '43', roles: [] },
            ...invalidIds.map((linkedPrimaryUserId, index) => ({ id: `invalid-${index}`, roles: [], linkedPrimaryUserId }))
        ]));

    const data = await request();
    sinon.assert.calledOnce(primaries);
    expect(primaries.firstCall.args[0].id.map(String)).to.deep.equal(['43']);
        expect(data[0].linkedAccountCount).to.equal(1);
        expect(data[1].effectivePrimaryUsername).to.equal('cached-primary');
        expect(data[2].effectivePrimaryUsername).to.equal('external-primary');
        expect(data[3].effectivePrimaryUsername).to.equal('external-primary');
    });
    it('paginates after literal search, role, sign-in and disabled filtering with stable sorting', async () => {
        const role = { id: 'local', branding: f.brand.id, name: 'Researcher' };
        users.getUsersForBrand.callsFake(() => of([
            { id: 'c', username: 'zed', name: 'Same', type: 'local', roles: [role], hasApiKey: true, token: 'secret', password: 'secret' },
            { id: 'b', username: 'bee', name: 'Same', type: 'local', roles: [role] },
            { id: 'a', username: 'disabled', name: 'Same', type: 'local', effectiveLoginDisabled: true, roles: [role] },
            { id: 'x', username: 'other', name: 'Other', type: 'oidc', roles: [] }
        ]));
        users.enrichUsersWithEffectiveDisabledState = async (rows: any[]) => rows;
        roles.getSignInMethods = () => ['local', 'oidc'];
    const page = await request("?" + new URLSearchParams({ page: '2', pageSize: '1', query: 'SAME', role: 'Researcher', signIn: 'local' }));
        expect(page.summary).to.deep.equal({ page: 2, start: 1, numFound: 2 });
        expect(page.records.map((user: any) => user.id)).to.deep.equal(['c']);
        expect(page.records[0]).not.to.have.property('password');
        expect(page.records[0].token).to.equal('user-has-token-but-is-suppressed');
        expect(page.roleCounts.Researcher).to.deep.equal({ active: 2, disabled: 1, removableActive: 2 });
        expect(users.getUsersForBrand.firstCall.args[1]).to.equal('local');
    });
    it('keeps counts for disabled members and excludes existing members and aliases from candidate searches', async () => {
    const result = await request("?" + new URLSearchParams({ page: '1', excludeRole: 'Researcher', candidates: 'true', includeDisabled: 'true' }));
        expect(result.summary.numFound).to.equal(0);
        expect(result.roleCounts.Researcher.active).to.equal(1);
    });

    it('keeps the legacy array contract with disabled and hidden users, suppressed credentials and brand roles', async () => {
        const brandRole = { id: 'local', branding: { id: f.brand.id }, name: 'Researcher' };
        const fixture = [
            { id: 'active', username: 'active', name: 'Active', roles: [brandRole, { branding: 'other', name: 'Admin' }], password: 'secret', hasApiKey: true, token: 'token' },
            { id: 'hidden', username: 'hidden-user', name: 'Hidden', roles: [brandRole] },
            { id: 'disabled', username: 'disabled', name: 'Disabled', effectiveLoginDisabled: true, roles: [brandRole] }
        ];
        hiddenUsers.push('hidden-user');
        users.getUsersForBrand.callsFake(() => of(fixture.map(user => ({ ...user }))));

    users.enrichUsersWithEffectiveDisabledState = async (rows: unknown[]) => rows;
    expect(await request()).to.deep.equal([{
            id: 'active', username: 'active', name: 'Active', roles: [{ id: brandRole.id, name: brandRole.name }], accountLinkState: 'active',
            linkedAccountCount: 0, effectivePrimaryUsername: 'active', token: 'user-has-token-but-is-suppressed'
        }]);

    expect((await request('?includeDisabled=true')).map((user: { id: string }) => user.id))
      .to.deep.equal(['active', 'disabled']);
    });

    it('rejects malformed or unbounded user pagination before reading users', async () => {

    for (const query of ['page=0', 'pageSize=101', 'page=NaN', 'sort=password', 'role=a&role=b']) {
      await request('?' + query, 400);
    }
    expect(users.getUsersForBrand.called).to.equal(false);
  });
    it('reuses the in-list primary when a second lookup is unavailable', async () => {

    const data = await request();
    sinon.assert.notCalled(primaries);
        expect(data[1].effectivePrimaryUsername).to.equal('primary-user');

  });
});
