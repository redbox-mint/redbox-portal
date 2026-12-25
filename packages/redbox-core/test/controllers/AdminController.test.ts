import { repositoryFixtures } from '../helpers/repositoryFixtures';
import { installIdentityRepositoryMock } from '../helpers/identityMock';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Controllers } from '../../src/controllers/AdminController';
import { createQueryObject } from '../services/testHelper';
import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;

describe('AdminController', () => {
    let controller: Controllers.Admin;
    let originalSails: any;
    let originalUsersService: any;
    let originalBrandingService: any;
    let originalUser: any;
    let originalUserLink: any;

    before(async () => {
        const chai = await import('chai');
        expect = chai.expect;
    });

    beforeEach(() => {
    installIdentityRepositoryMock();
        originalSails = (global as any).sails;
        originalUsersService = (global as any).UsersService;
        originalBrandingService = (global as any).BrandingService;
        originalUser = repositoryFixtures.User;
        originalUserLink = repositoryFixtures.UserLink;

        (global as any).sails = {
            config: {
                auth: {
                    hiddenUsers: [],
                    hiddenRoles: []
                }
            },
            log: createSinonStubLogger(sinon)
        };
        (global as any).BrandingService = {
            getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' })
        };
        (global as any).RolesService = {
            getAdminFromBrand: sinon.stub().returns({ id: 'role-admin', name: 'Admin' })
        };
        (global as any).UsersService = {
            getUsersForBrand: sinon.stub().returns(of([
                { id: 'primary-1', username: 'primary-user', name: 'Primary User', roles: [{ branding: 'brand-1', name: 'Researcher' }], token: 'hashed' },
                { id: 'alias-1', username: 'alias-user', name: 'Alias User', linkedPrimaryUserId: 'primary-1', accountLinkState: 'linked-alias', roles: [] }
            ])),
            enrichUsersWithEffectiveDisabledState: sinon.stub().callsFake((users: any[]) => Promise.resolve(users.map((u: any) => ({ ...u, effectiveLoginDisabled: false })))),
            hasRole: sinon.stub().returns({ id: 'role-admin', name: 'Admin' }),
            getUserWithId: sinon.stub().returns(of({ id: 'user-1', username: 'target-user', password: 'secret', token: 'tok' })),
            getUserAudit: sinon.stub().resolves({
                records: [{ id: 'audit-1', action: 'login', details: 'User logged in' }],
                summary: { returnedCount: 1, truncated: false }
            }),
            searchLinkCandidates: sinon.stub().returns(of([{ id: 'candidate-1', username: 'candidate-user' }])),
            getLinkedAccounts: sinon.stub().returns(of({ primary: { id: 'primary-1', username: 'primary-user' }, linkedAccounts: [] })),
            linkAccounts: sinon.stub().returns(of({ primary: { id: 'primary-1', username: 'primary-user' }, linkedAccounts: [], impact: { rolesMerged: 1, recordsRewritten: 2 } })),
            disableUser: sinon.stub().resolves(),
            enableUser: sinon.stub().resolves()
        };
        repositoryFixtures.UserLink = {
            find: sinon.stub().returns(createQueryObject([
                { primaryUserId: 'primary-1', secondaryUserId: 'alias-1', brandId: 'brand-1', status: 'active' }
            ]))
        };
        repositoryFixtures.User = {
            find: sinon.stub().returns(createQueryObject([
                { id: 'primary-1', username: 'primary-user' }
            ]))
        };

        controller = new Controllers.Admin();
    });

    afterEach(() => {
        sinon.restore();
        (global as any).sails = originalSails;
        (global as any).UsersService = originalUsersService;
        (global as any).BrandingService = originalBrandingService;
        repositoryFixtures.User = originalUser;
        repositoryFixtures.UserLink = originalUserLink;
    });

    it('should enrich admin users with link metadata', async () => {
        const req = { session: { branding: 'default' }, query: {} } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.getUsers(req, res);

        expect(sendRespStub.called).to.be.true;
        const payload = sendRespStub.firstCall.args[2];
        expect(payload.data).to.have.length(2);
        expect(payload.data[0].linkedAccountCount).to.equal(1);
        expect(payload.data[1].effectivePrimaryUsername).to.equal('primary-user');
        sinon.assert.calledOnceWithExactly(repositoryFixtures.UserLink.find as sinon.SinonStub, { brandId: 'brand-1', status: 'active' });
        expect((global as any).UsersService.getUsersForBrand.firstCall.args[2]).to.deep.equal([
            { primaryUserId: 'primary-1', secondaryUserId: 'alias-1', brandId: 'brand-1', status: 'active' }
        ]);
        sinon.assert.notCalled(repositoryFixtures.User.find as sinon.SinonStub);
    });

    it('reuses cached primaries across ID types and omits missing IDs from primary lookups', async () => {
        const invalidIds = [null, undefined, ''];
        (repositoryFixtures.UserLink.find as sinon.SinonStub).returns(createQueryObject([
            { primaryUserId: 42, secondaryUserId: 'a' },
            { primaryUserId: '43', secondaryUserId: 'b' }
        ]));
        (repositoryFixtures.User.find as sinon.SinonStub).returns(createQueryObject([{ id: '43', username: 'external-primary' }]));
        (UsersService.getUsersForBrand as sinon.SinonStub).returns(of([
            { id: '42', username: 'cached-primary', roles: [] },
            { id: 'a', username: 'first-alias', linkedPrimaryUserId: 42, roles: [] },
            { id: 'b', username: 'second-alias', linkedPrimaryUserId: 43, roles: [] },
            { id: 'c', username: 'third-alias', linkedPrimaryUserId: '43', roles: [] },
            ...invalidIds.map((linkedPrimaryUserId, index) => ({ id: `invalid-${index}`, roles: [], linkedPrimaryUserId }))
        ]));
        const send = sinon.stub(controller as any, 'sendResp');

        await controller.getUsers({ session: { branding: 'default' }, query: {} } as Sails.Req, {} as Sails.Res);

        sinon.assert.calledOnce(repositoryFixtures.User.find as sinon.SinonStub);
        expect((repositoryFixtures.User.find as sinon.SinonStub).firstCall.args[0].id.map(String)).to.deep.equal(['43']);
        const { data } = send.firstCall.args[2];
        expect(data[0].linkedAccountCount).to.equal(1);
        expect(data[1].effectivePrimaryUsername).to.equal('cached-primary');
        expect(data[2].effectivePrimaryUsername).to.equal('external-primary');
        expect(data[3].effectivePrimaryUsername).to.equal('external-primary');
    });

    it('paginates after literal search, role, sign-in and disabled filtering with stable sorting', async () => {
        const role = { branding: 'brand-1', name: 'Researcher' };
        (global as any).UsersService.getUsersForBrand.returns(of([
            { id: 'c', username: 'zed', name: 'Same', type: 'local', roles: [role], token: 'secret', password: 'secret' },
            { id: 'b', username: 'bee', name: 'Same', type: 'local', roles: [role] },
            { id: 'a', username: 'disabled', name: 'Same', type: 'local', effectiveLoginDisabled: true, roles: [role] },
            { id: 'x', username: 'other', name: 'Other', type: 'oidc', roles: [] }
        ]));
        (global as any).UsersService.enrichUsersWithEffectiveDisabledState.callsFake(async (rows: any[]) => rows);
        (global as any).RolesService.getSignInMethods = () => ['local', 'oidc'];
        const send = sinon.stub(controller as any, 'sendResp');
        await controller.getUsers({ session: { branding: 'default' }, query: { page: '2', pageSize: '1', query: 'SAME', role: 'Researcher', signIn: 'local' } } as any, {} as any);
        const page = send.firstCall.args[2].data;
        expect(page.summary).to.deep.equal({ page: 2, start: 1, numFound: 2 });
        expect(page.records.map((user: any) => user.id)).to.deep.equal(['c']);
        expect(page.records[0]).not.to.have.property('password');
        expect(page.records[0].token).to.equal('user-has-token-but-is-suppressed');
        expect(page.roleCounts.Researcher).to.deep.equal({ active: 2, disabled: 1, removableActive: 2 });
        expect((global as any).UsersService.getUsersForBrand.firstCall.args[1]).to.equal('local');
    });

    it('keeps counts for disabled members and excludes existing members and aliases from candidate searches', async () => {
        const send = sinon.stub(controller as any, 'sendResp');
        await controller.getUsers({ session: { branding: 'default' }, query: { page: '1', excludeRole: 'Researcher', candidates: 'true', includeDisabled: 'true' } } as any, {} as any);
        expect(send.firstCall.args[2].data.summary.numFound).to.equal(0);
        expect(send.firstCall.args[2].data.roleCounts.Researcher.active).to.equal(1);
    });

    it('keeps the legacy array contract with disabled and hidden users, suppressed credentials and brand roles', async () => {
        const brandRole = { branding: { id: 'brand-1' }, name: 'Researcher' };
        const fixture = [
            { id: 'active', username: 'active', name: 'Active', roles: [brandRole, { branding: 'other', name: 'Admin' }], password: 'secret', token: 'token' },
            { id: 'hidden', username: 'hidden-user', name: 'Hidden', roles: [brandRole] },
            { id: 'disabled', username: 'disabled', name: 'Disabled', effectiveLoginDisabled: true, roles: [brandRole] }
        ];
        (global as any).sails.config.auth.hiddenUsers = ['hidden-user'];
        (global as any).UsersService.getUsersForBrand.callsFake(() => of(fixture.map(user => ({ ...user }))));
        (global as any).UsersService.enrichUsersWithEffectiveDisabledState.callsFake(async (rows: unknown[]) => rows);
        const send = sinon.stub(controller as any, 'sendResp');
        const req = { session: { branding: 'default' }, query: {} } as Sails.Req;
        const res = {} as Sails.Res;

        await controller.getUsers(req, res);
        expect(send.lastCall.args[2].data).to.deep.equal([{
            id: 'active', username: 'active', name: 'Active', roles: [brandRole], accountLinkState: 'active',
            linkedAccountCount: 0, effectivePrimaryUsername: 'active', token: 'user-has-token-but-is-suppressed'
        }]);
        await controller.getUsers({ ...req, query: { includeDisabled: 'true' } } as Sails.Req, res);
        expect(send.lastCall.args[2].data.map((user: { id: string }) => user.id)).to.deep.equal(['active', 'disabled']);
    });

    it('rejects malformed or unbounded user pagination before reading users', async () => {
        const send = sinon.stub(controller as any, 'sendResp');
        for (const query of [{ page: '0' }, { pageSize: '101' }, { page: 'NaN' }, { sort: 'password' }, { role: ['Admin'] }]) {
            await controller.getUsers({ session: { branding: 'default' }, query } as any, {} as any);
            expect(send.lastCall.args[2].status).to.equal(400);
        }
        expect((global as any).UsersService.getUsersForBrand.called).to.equal(false);
    });

    it('should render the harvest runs admin page', () => {
        const req = {} as Sails.Req;
        const res = {} as Sails.Res;
        const sendViewStub = sinon.stub(controller as any, 'sendView');

        controller.harvestRunsIndex(req, res);

        expect(sendViewStub.calledOnceWithExactly(req, res, 'admin/harvest-runs')).to.be.true;
    });

    it('reuses the in-list primary when a second lookup is unavailable', async () => {
        const req = { session: { branding: 'default' }, query: {} } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        delete repositoryFixtures.User;

        await controller.getUsers(req, res);

        expect(sendRespStub.calledOnce).to.be.true;
        const payload = sendRespStub.firstCall.args[2];
        expect(payload.data[1].effectivePrimaryUsername).to.equal('primary-user');
    });

    it('should return audit data for an admin and sanitize the user payload', async () => {
        const param = sinon.stub();
        param.withArgs('id').returns('user-1');
        const req = {
            session: { branding: 'default' },
            user: { username: 'admin-user' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.getUserAudit(req, res);

        expect((global as any).UsersService.getUserWithId.calledWith('user-1')).to.be.true;
        expect((global as any).UsersService.getUserAudit.calledWith('user-1')).to.be.true;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.data?.user?.password).to.be.undefined;
        expect(sendRespStub.firstCall.args[2]?.data?.user?.token).to.be.undefined;
        expect(sendRespStub.firstCall.args[2]?.data?.summary?.returnedCount).to.equal(1);
    });

    it('should reject link candidate searches when branding cannot be resolved', async () => {
        (global as any).BrandingService.getBrand = sinon.stub().returns(null);
        const param = sinon.stub();
        param.withArgs('query').returns('candidate');
        param.withArgs('primaryUserId').returns('primary-1');
        const req = {
            session: { branding: 'default' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.searchLinkCandidates(req, res);

        expect((global as any).UsersService.searchLinkCandidates.called).to.be.false;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.status).to.equal(400);
    });

    it('should reject user audit requests when branding cannot be resolved', async () => {
        (global as any).BrandingService.getBrand = sinon.stub().returns(null);
        const param = sinon.stub();
        param.withArgs('id').returns('user-1');
        const req = {
            session: { branding: 'default' },
            user: { username: 'admin-user' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.getUserAudit(req, res);

        expect((global as any).UsersService.getUserAudit.called).to.be.false;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.status).to.equal(400);
    });

    it('should link accounts through the admin controller', async () => {
        const req = {
            session: { branding: 'default' },
            user: { username: 'admin-user' },
            body: { primaryUserId: 'primary-1', secondaryUserId: 'secondary-1' }
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.linkAccounts(req, res);

        expect((global as any).UsersService.linkAccounts.calledWith('primary-1', 'secondary-1', 'admin-user', 'brand-1')).to.be.true;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.data?.impact?.rolesMerged).to.equal(1);
    });

    it('should reject link requests when a user is linked to itself', async () => {
        const req = {
            session: { branding: 'default' },
            user: { username: 'admin-user' },
            body: { primaryUserId: 'user-1', secondaryUserId: 'user-1' }
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.linkAccounts(req, res);

        expect((global as any).UsersService.linkAccounts.called).to.be.false;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.status).to.equal(400);
    });

    it('should disable a user through the admin controller', async () => {
        const param = sinon.stub();
        param.withArgs('id').returns('user-2');
        const req = {
            session: { branding: 'default' },
            user: { id: 'admin-1', username: 'admin-user' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.disableUser(req, res);

        expect((global as any).UsersService.disableUser.calledWith('user-2', 'admin-user', 'brand-1')).to.be.true;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.data?.status).to.equal(true);
    });

    it('should reject disabling your own admin account', async () => {
        const param = sinon.stub();
        param.withArgs('id').returns('admin-1');
        const req = {
            session: { branding: 'default' },
            user: { id: 'admin-1', username: 'admin-user' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.disableUser(req, res);

        expect((global as any).UsersService.disableUser.called).to.be.false;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.status).to.equal(400);
    });

    it('should enable a user through the admin controller', async () => {
        const param = sinon.stub();
        param.withArgs('id').returns('user-2');
        const req = {
            session: { branding: 'default' },
            user: { id: 'admin-1', username: 'admin-user' },
            param
        } as unknown as Sails.Req;
        const res = {} as unknown as Sails.Res;
        const sendRespStub = sinon.stub(controller as any, 'sendResp');

        await controller.enableUser(req, res);

        expect((global as any).UsersService.enableUser.calledWith('user-2', 'admin-user', 'brand-1')).to.be.true;
        expect(sendRespStub.calledOnce).to.be.true;
        expect(sendRespStub.firstCall.args[2]?.data?.status).to.equal(true);
    });
});
