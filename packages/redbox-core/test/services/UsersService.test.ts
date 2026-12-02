import * as sinon from 'sinon';
import * as AuthorizedEmailAccess from '../../src/utilities/AuthorizedEmailAccess';
import { of, throwError, Subject, EMPTY, Observable, firstValueFrom } from 'rxjs';
import { UserWLDef } from '../../src/waterline-models/User';
import {
  setupServiceTestGlobals,
  cleanupServiceTestGlobals,
  createMockSails,
  createQueryObject,
  configureModelMethod,
} from './testHelper';
import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;

describe('UsersService', function () {
  let mockSails: any;
  let UsersService: any;
  let mockUser: any;
  let mockUserAudit: any;
  let mockUserLink: any;
  let mockRecord: any;
  let mockRole: any;
  let findMemberships: sinon.SinonStub;

  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    mockSails = createMockSails({
      config: {
        appPath: '/app',
        auth: {
          roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
          postLogoutRedir: '/logout',
        },
        brandingAware: sinon.stub().returns({
          authorizedDomainsEmails: {
            enabled: 'true',
            domainsAaf: ['example.edu.au'],
            emailsAaf: ['allowed@other.com'],
            domainsOidc: ['uni.edu'],
            emailsOidc: ['special@third.com'],
          },
        }),
      },
      log: createSinonStubLogger(sinon),
    });

    mockUser = {
      schema: { roles: { referenceIdentity: 'memberships', on: 'user_column' } },
      find: sinon.stub().returns(createQueryObject([])),
      findOne: sinon.stub().returns(createQueryObject(null)),
      create: sinon.stub().returns(createQueryObject({ id: 'user-1', username: 'testuser' })),
      update: sinon.stub().returns(createQueryObject([{ id: 'user-1' }])),
      destroy: sinon.stub().returns(createQueryObject([])),
      addToCollection: sinon.stub().returns({
        members: sinon.stub().returns(createQueryObject([])),
      }),
      replaceCollection: sinon.stub().returns({
        members: sinon.stub().returns(createQueryObject([])),
      }),
    };

    mockUserAudit = {
      find: sinon.stub().returns(createQueryObject([])),
      create: sinon.stub().returns(createQueryObject({ id: 'audit-1' })),
    };

    mockUserLink = {
      find: sinon.stub().returns(createQueryObject([])),
      findOne: sinon.stub().returns(createQueryObject(null)),
      create: sinon.stub().returns(createQueryObject({ id: 'link-1' })),
    };

    mockRecord = {
      find: sinon.stub().returns({
        meta: sinon.stub().returns({
          then: sinon.stub().callsFake(cb => {
            cb([]);
            return { catch: sinon.stub() };
          }),
        }),
      }),
    };

    mockRole = {
      find: sinon.stub().returns(createQueryObject([])),
      findOne: sinon.stub().returns(createQueryObject(null)),
      addToCollection: sinon.stub().returns({
        members: sinon.stub().returns(createQueryObject([])),
      }),
    };

    findMemberships = sinon.stub().resolves([]);
    mockSails.models = { memberships: {
      schema: {
        member: { columnName: 'user_column', references: 'user' },
        permission: { columnName: 'role_column', references: 'role' },
      },
      find: findMemberships,
    } };

    setupServiceTestGlobals(mockSails);
    (global as any).User = mockUser;
    (global as any).UserAudit = mockUserAudit;
    (global as any).UserLink = mockUserLink;
    (global as any).Record = mockRecord;
    (global as any).Role = mockRole;
    (global as any).RolesService = {
      getRoleByName: sinon.stub().returns({ id: 'role-1', name: 'Admin' }),
      getAdminFromRoles: sinon.stub().returns({ id: 'role-admin', name: 'Admin', users: [] }),
      getAdminFromBrand: sinon.stub().returns({ id: 'role-admin', name: 'Admin' }),
      getDefAuthenticatedRole: sinon.stub().returns({ id: 'role-auth', name: 'Researcher' }),
      getNestedRoles: sinon.stub().returns([{ id: 'role-1' }]),
    };
    (global as any).BrandingService = {
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default', roles: [] }),
      getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'default', roles: [] }),
      getDefault: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getBrandNameFromReq: sinon.stub().returns('default'),
    };
    (global as any).ConfigService = {
      getBrand: sinon.stub().returns({
        local: {
          usernameField: 'username',
          passwordField: 'password',
          default: {
            adminUser: 'admin',
            adminPw: 'adminpass',
            email: 'admin@test.com',
          },
        },
        active: ['local'],
        aaf: {
          attributesField: 'attributes',
          usernameField: 'sub',
          defaultRole: 'Researcher',
        },
      }),
    };
    (global as any).RecordsService = {
      provideUserAccessAndRemovePendingAccess: sinon.stub().resolves({
        requestId: '00000000-0000-4000-8000-000000000001',
        wasPersisted: () => true,
      }),
      mutateMetaInternal: sinon.stub().resolves({
        isSuccessful: () => true,
        wasPersisted: () => true,
        isComplete: () => true,
      }),
    };
    (global as any).FormVocabularyService = {};
    (global as any).SecurityEventService = {
      emitFromUserAudit: sinon.stub().resolves(null)
    };

    // Import after mocks are set up
    const { Services } = require('../../src/services/UsersService');
    UsersService = new Services.Users();
    sinon.spy(UsersService, 'updateChronicle');
  });

  afterEach(function () {
    cleanupServiceTestGlobals();
    delete (global as any).User;
    delete (global as any).UserAudit;
    delete (global as any).UserLink;
    delete (global as any).Record;
    delete (global as any).Role;
    delete (global as any).RolesService;
    delete (global as any).BrandingService;
    delete (global as any).ConfigService;
    delete (global as any).RecordsService;
    delete (global as any).FormVocabularyService;
    delete (global as any).SecurityEventService;
    sinon.restore();
  });

  describe('hasRole', function () {
    it('should return role object when user has the role', function () {
      const user = {
        roles: [
          { id: 'role-1', name: 'Admin' },
          { id: 'role-2', name: 'Researcher' },
        ],
      };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.deep.equal({ id: 'role-1', name: 'Admin' });
    });

    it('should return undefined when user does not have the role', function () {
      const user = {
        roles: [{ id: 'role-2', name: 'Researcher' }],
      };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.be.undefined;
    });

    it('should return undefined for user with no roles', function () {
      const user = { roles: [] };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.be.undefined;
    });
  });

  describe('stringifyObject', function () {
    it('should stringify a simple object', function () {
      const obj = { name: 'test', value: 123 };

      const result = UsersService.stringifyObject(obj);

      expect(result).to.equal('{"name":"test","value":123}');
    });

    it('should handle function properties by replacing them', function () {
      const obj = {
        name: 'test',
        callback: function () {
          return 'hello';
        },
      };

      const result = UsersService.stringifyObject(obj);
      const parsed = JSON.parse(result);

      expect(parsed.name).to.equal('test');
      expect(parsed.callback).to.equal('function-property-not-exported');
    });

    it('should handle nested objects', function () {
      const obj = {
        user: {
          name: 'test',
          details: { age: 30 },
        },
      };

      const result = UsersService.stringifyObject(obj);
      const parsed = JSON.parse(result);

      expect(parsed.user.name).to.equal('test');
      expect(parsed.user.details.age).to.equal(30);
    });

    it('should handle null values', function () {
      const obj = { name: null, value: undefined };

      const result = UsersService.stringifyObject(obj);
      const parsed = JSON.parse(result);

      expect(parsed.name).to.be.null;
      expect(parsed.value).to.be.undefined;
    });
  });

  describe('checkAuthorizedEmail', function () {
    it('should return false when no email provided', function () {
      const result = UsersService.checkAuthorizedEmail('', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return false for invalid email format', function () {
      const result = UsersService.checkAuthorizedEmail('invalidemail', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return true when authorization is disabled', function () {
      mockSails.config.brandingAware.returns({
        authorizedDomainsEmails: {
          enabled: 'false',
        },
      });

      const result = UsersService.checkAuthorizedEmail('test@any.com', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return true for allowed AAF domain', function () {
      const result = UsersService.checkAuthorizedEmail('user@example.edu.au', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return true for allowed AAF email exception', function () {
      const result = UsersService.checkAuthorizedEmail('allowed@other.com', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return false for disallowed AAF email', function () {
      const result = UsersService.checkAuthorizedEmail('unauthorized@random.com', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return true for allowed OIDC domain', function () {
      const result = UsersService.checkAuthorizedEmail('user@uni.edu', 'default', 'oidc');

      expect(result).to.be.true;
    });

    it('should return true for allowed OIDC email exception', function () {
      const result = UsersService.checkAuthorizedEmail('special@third.com', 'default', 'oidc');

      expect(result).to.be.true;
    });

    it('should return false for disallowed OIDC email', function () {
      const result = UsersService.checkAuthorizedEmail('unauthorized@random.com', 'default', 'oidc');

      expect(result).to.be.false;
    });

    it('should return false for unknown auth type', function () {
      const result = UsersService.checkAuthorizedEmail('user@example.edu.au', 'default', 'unknown');

      expect(result).to.be.false;
    });

    it('should return true when no domains or emails are configured', function () {
      mockSails.config.brandingAware.returns({
        authorizedDomainsEmails: {
          enabled: 'true',
          domainsAaf: [],
          emailsAaf: [],
        },
      });

      const result = UsersService.checkAuthorizedEmail('any@email.com', 'default', 'aaf');

      expect(result).to.be.true;
    });
  });

  describe('OIDC authorization request parameters', function () {
    it('should generate a unique state while preserving default and configured parameters', async function () {
      const passportUse = sinon.stub();
      mockSails.config.passport = {
        use: passportUse,
      };
      (global as any).ConfigService.getBrand.returns({
        active: ['oidc'],
        oidc: {
          discoverAttemptsMax: 1,
          opts: {
            issuer: {
              issuer: 'https://example.okta.com/oauth2/default',
              authorization_endpoint: 'https://example.okta.com/oauth2/default/v1/authorize',
              token_endpoint: 'https://example.okta.com/oauth2/default/v1/token',
              jwks_uri: 'https://example.okta.com/oauth2/default/v1/keys',
              code_challenge_methods_supported: ['S256'],
            },
            client: {
              client_id: 'test-client',
              client_secret: 'test-secret',
              redirect_uris: ['https://portal.example.com/user/login_oidc'],
            },
            params: {
              scope: 'openid profile email',
              claims: {
                userinfo: {
                  email: { essential: true },
                },
              },
            },
          },
        },
      });

      (UsersService as any).openIdConnectAuth();
      expect(mockSails.on.calledOnceWith('ready')).to.be.true;
      await mockSails.on.firstCall.args[1]();

      expect(passportUse.calledOnce).to.be.true;
      const strategy = passportUse.firstCall.args[1];
      const firstParams = strategy.authorizationRequestParams({}, { prompt: 'login' });
      const secondParams = strategy.authorizationRequestParams({}, { prompt: 'login' });

      expect(firstParams.get('state')).to.be.a('string').and.not.be.empty;
      expect(secondParams.get('state')).to.be.a('string').and.not.be.empty;
      expect(firstParams.get('state')).to.not.equal(secondParams.get('state'));
      expect(firstParams.get('prompt')).to.equal('login');
      expect(firstParams.get('claims')).to.equal(
        JSON.stringify({
          userinfo: {
            email: { essential: true },
          },
        })
      );
    });
  });

  describe('addUserAuditEvent', function () {
    it('should return null when no user provided', async function () {
      const result = await UsersService.addUserAuditEvent(null, 'login', {});

      expect(result).to.be.null;
    });

    it('should return null for empty user object', async function () {
      const result = await UsersService.addUserAuditEvent({}, 'login', {});

      expect(result).to.be.null;
    });

    it('should create audit event for valid user', async function () {
      const user = { id: 'user-1', username: 'testuser', email: 'test@test.com' };
      configureModelMethod(mockUserAudit.create, { id: 'audit-1', action: 'login' });

      const result = await UsersService.addUserAuditEvent(user, 'login', { ip: '127.0.0.1' });

      expect(result).to.exist;
      expect(mockUserAudit.create.called).to.be.true;
    });

    it('should remove password from user before auditing', async function () {
      const user = { id: 'user-1', username: 'testuser', password: 'secret123' };
      configureModelMethod(mockUserAudit.create, { id: 'audit-1' });

      await UsersService.addUserAuditEvent(user, 'login', {});

      expect(user.password).to.be.undefined;
    });
  });

  describe('findUsersWithName', function () {
    it('should find users matching name', async function () {
      const users = [
        { id: 'user-1', name: 'John Doe', roles: [{ branding: 'brand-1' }] },
        { id: 'user-2', name: 'John Smith', roles: [{ branding: 'brand-1' }] },
      ];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.findUsersWithName('John', 'brand-1').toPromise();

      expect(result).to.have.length(2);
    });

    it('should filter by brand', async function () {
      const users = [
        { id: 'user-1', name: 'John Doe', roles: [{ branding: 'brand-1' }] },
        { id: 'user-2', name: 'John Smith', roles: [{ branding: 'brand-2' }] },
      ];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.findUsersWithName('John', 'brand-1').toPromise();

      expect(result).to.have.length(1);
      expect(result[0].id).to.equal('user-1');
    });
  });

  describe('findUsersWithEmail', function () {
    it('should find users matching email', async function () {
      const users = [{ id: 'user-1', email: 'john@test.com', roles: [{ branding: 'brand-1' }] }];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.findUsersWithEmail('john@test.com', 'brand-1', null).toPromise();

      expect(result).to.have.length(1);
      expect(result[0].email).to.equal('john@test.com');
    });
  });

  describe('findUsersWithQuery', function () {
    it('should find users with custom query', async function () {
      const users = [{ id: 'user-1', name: 'Test', type: 'local', roles: [{ branding: 'brand-1' }] }];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.findUsersWithQuery(
        { name: { contains: 'Test' } },
        'brand-1',
        'local'
      ).toPromise();

      expect(result).to.have.length(1);
    });

    it('should return all users when no brand filter', async function () {
      const users = [
        { id: 'user-1', name: 'Test1', roles: [] },
        { id: 'user-2', name: 'Test2', roles: [] },
      ];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.findUsersWithQuery({ name: { contains: 'Test' } }, null, null).toPromise();

      expect(result).to.have.length(2);
    });
  });

  describe('findAndAssignAccessToRecords', function () {
    it('should not crash when no pending records found', async function () {
      const result = await UsersService.findAndAssignAccessToRecords('pending-email@test.com', 'user-1');
      expect(result).to.equal(0);
    });

    it('should call RecordsService for found records', async function () {
      const records = [{ redboxOid: 'record-1' }, { redboxOid: 'record-2' }];
      configureModelMethod(mockRecord.find, records);

      const result = await UsersService.findAndAssignAccessToRecords('pending@test.com', 'user-1');

      expect(mockRecord.find.called).to.be.true;
      expect((global as any).RecordsService.provideUserAccessAndRemovePendingAccess.callCount).to.equal(2);
      expect(result).to.equal(2);
    });

    it('propagates pending-access mutation failures through the user lifecycle hook', async function () {
      const failure = new Error('conditional mutation failed');
      mockUser.assignAccessToPendingRecords = sinon.stub().rejects(failure);

      const hookError = await new Promise<Error | undefined>(resolve => {
        UserWLDef.afterCreate?.({ email: 'pending@test.com', username: 'user-1', name: 'Test User' }, resolve);
      });

      expect(hookError).to.equal(failure);
    });
  });

  describe('getUserWithUsername', function () {
    it('should return user when found', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [{ id: 'role-1' }] };
      configureModelMethod(mockUser.findOne, user);

      const result = await UsersService.getUserWithUsername('testuser').toPromise();

      expect(result).to.exist;
      expect(result.username).to.equal('testuser');
    });

    it('should return null when user not found', async function () {
      configureModelMethod(mockUser.findOne, null);

      const result = await UsersService.getUserWithUsername('nonexistent').toPromise();

      expect(result).to.be.null;
    });
  });

  describe('getUserWithId', function () {
    it('should return user when found', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [{ id: 'role-1' }] };
      configureModelMethod(mockUser.findOne, user);

      const result = await UsersService.getUserWithId('user-1').toPromise();

      expect(result).to.exist;
      expect(result.id).to.equal('user-1');
    });

    it('should return null when user not found', async function () {
      configureModelMethod(mockUser.findOne, null);

      const result = await UsersService.getUserWithId('nonexistent').toPromise();

      expect(result).to.be.null;
    });
  });

  describe('getUsers', function () {
    it('should return all users', async function () {
      const users = [
        { id: 'user-1', username: 'user1', roles: [] },
        { id: 'user-2', username: 'user2', roles: [] },
      ];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.getUsers().toPromise();

      expect(result).to.have.length(2);
    });

    it('should return empty array when no users', async function () {
      configureModelMethod(mockUser.find, []);

      const result = await UsersService.getUsers().toPromise();

      expect(result).to.be.an('array').that.is.empty;
    });
  });

  function seedRolePopulation(
    users: Array<{ id: string; type: string }>,
    roles: Array<{ id?: string | null; name: string; branding: string; description?: string }>,
    memberships: Array<{ member?: string | number | null; permission?: string | number | null }>
  ) {
    findMemberships.callsFake(async (criteria: { member?: (string | number)[]; permission?: (string | number)[] }) => {
      const key = criteria.member ? 'member' : 'permission';
      const ids = new Set(criteria[key]?.map(String));
      return memberships.filter(row => ids.has(String(row[key])));
    });
    mockRole.find.callsFake(({ id, branding }: { id?: (string | number)[]; branding?: string }) => {
      const ids = new Set(id?.map(String));
      return createQueryObject(roles.filter(role => id ? ids.has(String(role.id)) : role.branding === branding));
    });
    mockUser.find.callsFake(({ id, type }: { id?: (string | number)[]; type?: string }) => {
      const ids = new Set(id?.map(String));
      return createQueryObject(users.filter(user => (!id || ids.has(user.id)) && (!type || user.type === type)).map(user => ({ ...user })));
    });
  }

  describe('getUsersForBrand', function () {
    it('should return empty array for empty brand', async function () {
      const result = await UsersService.getUsersForBrand('').toPromise();

      expect(result).to.be.an('array').that.is.empty;
      sinon.assert.notCalled(mockRole.find);
      sinon.assert.notCalled(mockUser.find);
    });

    it('matches populated brand members and linked secondaries, including all their roles', async function () {
      const roles = [
        { id: 'role-3', name: 'Other', branding: 'brand-2' },
        { id: 'role-1', name: 'Admin', branding: 'brand-1', description: 'Custom description' },
        { id: 'role-2', name: 'Researcher', branding: 'brand-1' },
      ];
      const primary = { id: 'primary', username: 'primary', type: 'local' };
      const member = { id: 'member', username: 'member', type: 'oidc' };
      const alias = { id: 'alias', username: 'alias', type: 'oidc', linkedPrimaryUserId: 'primary' };
      const external = { id: 'external', username: 'external', type: 'oidc' };
      seedRolePopulation([primary, member, alias, external], roles, [
        { member: 'primary', permission: 'role-3' },
        { member: 'primary', permission: 'role-2' },
        { member: 'primary', permission: 'role-1' },
        { member: 'member', permission: 'role-2' },
        { member: 'external', permission: 'role-3' },
      ]);
      configureModelMethod(mockUserLink.find, [
        { primaryUserId: 'primary', secondaryUserId: 'alias', brandId: 'brand-1', status: 'active' },
      ]);
      const expected = [
        { ...primary, roles: [roles[1], roles[2], roles[0]] },
        { ...member, roles: [roles[2]] },
        { ...alias, roles: [] },
      ];

      const result = await firstValueFrom(UsersService.getUsersForBrand({ id: 'brand-1', name: 'default' }));
      expect(result).to.deep.equal(expected);
      expect(mockUser.find.firstCall.args[0]).to.deep.equal({ id: ['primary', 'member', 'alias'] });
      sinon.assert.notCalled(mockUser.find.firstCall.returnValue.populate);
      sinon.assert.calledOnceWithExactly(mockUserLink.find, { brandId: 'brand-1', status: 'active' });

      mockUser.find.resetHistory();
      mockRole.find.resetHistory();
      findMemberships.resetHistory();
      const oidcUsers = await firstValueFrom(UsersService.getUsersForBrand('brand-1', 'oidc'));
      expect(oidcUsers).to.deep.equal(expected.filter(user => user.type === 'oidc'));
      sinon.assert.calledOnceWithExactly(mockUser.find, { type: 'oidc' });
      sinon.assert.calledOnceWithExactly(findMemberships, { member: ['member', 'alias', 'external'] });
      sinon.assert.callOrder(mockUser.find, findMemberships, mockRole.find);
      sinon.assert.calledOnceWithExactly(mockRole.find, { id: ['role-2', 'role-3'] });
    });

    it('matches numeric link and junction IDs to string user and role IDs', async function () {
      const alias = { id: '42', type: 'oidc' };
      const member = { id: '7', type: 'oidc' };
      const role = { id: '9', name: 'Researcher', branding: 'brand-1' };
      seedRolePopulation([alias, member], [role], [
        { member: 7, permission: 9 },
        { member: '7', permission: '9' },
      ]);
      configureModelMethod(mockUserLink.find, [
        { secondaryUserId: 42 },
        { secondaryUserId: '7' },
      ]);

      const expected = [{ ...alias, roles: [] }, { ...member, roles: [role] }];
      expect(await firstValueFrom(UsersService.getUsersForBrand('brand-1'))).to.deep.equal(expected);
      expect(await firstValueFrom(UsersService.getUsersForBrand('brand-1', 'oidc'))).to.deep.equal(expected);
      expect(mockUser.find.firstCall.args[0].id.map(String)).to.deep.equal(['7', '42']);
    });

    it('omits null, undefined and empty link and junction IDs from database lookups', async function () {
      const user = { id: 'member', type: 'local' };
      const role = { id: 'researcher', name: 'Researcher', branding: 'brand-1' };
      const invalidIds = [null, undefined, ''];
      seedRolePopulation([user], [role, ...invalidIds.map(id => ({ ...role, id }))], [
        { member: user.id, permission: role.id },
        ...invalidIds.map(member => ({ member, permission: role.id })),
        ...invalidIds.map(permission => ({ member: user.id, permission })),
      ]);
      configureModelMethod(mockUserLink.find, invalidIds.map(secondaryUserId => ({ secondaryUserId })));

      expect(await firstValueFrom(UsersService.getUsersForBrand('brand-1'))).to.deep.equal([{ ...user, roles: [role] }]);
      sinon.assert.calledOnceWithExactly(mockUser.find, { id: [user.id] });
      expect(findMemberships.args).to.deep.equal([[{ permission: [role.id] }], [{ member: [user.id] }]]);
      expect(mockRole.find.args).to.deep.equal([[{ branding: 'brand-1' }], [{ id: [role.id] }]]);
    });

    it('uses the same number of model queries for one or a thousand brand members', async function () {
      const role = { id: 'researcher', name: 'Researcher', branding: 'brand-1' };
      for (const size of [1, 1000]) {
        const users = Array.from({ length: size }, (_, i) => ({ id: `user-${i}`, type: 'local' }));
        seedRolePopulation(users, [role], users.map(user => ({ member: user.id, permission: role.id })));
        for (const find of [mockUser.find, mockRole.find, findMemberships, mockUserLink.find]) find.resetHistory();

        const result = await firstValueFrom(UsersService.getUsersForBrand('brand-1'));

        expect(result).to.have.length(size);
        expect(result.every((user: { roles: unknown[] }) => user.roles[0] === role)).to.equal(true);
        sinon.assert.calledOnce(mockUser.find);
        sinon.assert.calledOnce(mockUserLink.find);
        sinon.assert.calledTwice(mockRole.find);
        sinon.assert.calledTwice(findMemberships);
        expect(findMemberships.firstCall.args[0]).to.deep.equal({ permission: ['researcher'] });
        expect(mockRole.find.lastCall.args[0]).to.deep.equal({ id: ['researcher'] });
      }
    });

    it('chunks user and role ID lookups without losing memberships', async function () {
      const primaryRole = { id: 'brand-role', name: 'Researcher', branding: 'brand-1' };
      const users = Array.from({ length: 5001 }, (_, i) => ({ id: `user-${i}`, type: 'local' }));
      const roles = users.map(user => ({ id: `role-${user.id}`, name: 'Other', branding: 'brand-2' }));
      seedRolePopulation(users, [primaryRole, ...roles], users.flatMap((user, i) => [
        { member: user.id, permission: primaryRole.id },
        { member: user.id, permission: roles[i].id },
      ]));

      const result = await firstValueFrom(UsersService.getUsersForBrand('brand-1'));

      expect(result).to.deep.equal(users.map((user, i) => ({ ...user, roles: [primaryRole, roles[i]] })));
      expect(mockUser.find.getCalls().map((call: sinon.SinonSpyCall) => call.args[0].id.length)).to.deep.equal([5000, 1]);
      expect(findMemberships.getCalls().slice(1).map(call => call.args[0].member.length)).to.deep.equal([5000, 1]);
      expect(mockRole.find.getCalls().slice(1).map((call: sinon.SinonSpyCall) => call.args[0].id.length)).to.deep.equal([5000, 2]);
    });
  });

  describe('getEffectiveUser', function () {
    it('should resolve a linked alias to its primary user', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'alias-1',
          username: 'alias',
          linkedPrimaryUserId: 'primary-1',
          roles: [],
        })
      );
      mockUser.findOne.onSecondCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary',
          roles: [],
        })
      );

      const result = await UsersService.getEffectiveUser('alias-1').toPromise();

      expect(result).to.exist;
      expect(result.username).to.equal('primary');
    });
  });

  describe('getLinkedAccounts (public service surface)', function () {
    it('should be exported on the public service surface', function () {
      expect(UsersService.exports()).to.have.property('getLinkedAccounts');
    });

    it('should return linked account data for a seeded primary user', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      configureModelMethod(mockUserLink.find, [
        {
          primaryUserId: 'primary-1',
          secondaryUserId: 'secondary-1',
          status: 'active',
          createdAt: '2026-03-26T00:00:00.000Z',
        },
      ]);
      mockUser.find.onFirstCall().returns(
        createQueryObject([
          {
            id: 'secondary-1',
            username: 'secondary-user',
            name: 'Secondary User',
            email: 'secondary@test.com',
            type: 'local',
            roles: [],
          },
        ])
      );

      const result = await UsersService.getLinkedAccounts('primary-1').toPromise();

      expect(result.primary.username).to.equal('primary-user');
      expect(result.linkedAccounts).to.have.length(1);
      expect(result.linkedAccounts[0].username).to.equal('secondary-user');
    });

    it('should return an empty linkedAccounts array when no links exist', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      configureModelMethod(mockUserLink.find, []);

      const result = await UsersService.getLinkedAccounts('primary-1').toPromise();

      expect(result.linkedAccounts).to.deep.equal([]);
    });

    it('should surface repository failures from linked account lookups', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      mockUserLink.find = sinon.stub().throws(new Error('Permission denied'));

      try {
        await UsersService.getLinkedAccounts('primary-1').toPromise();
        expect.fail('Expected getLinkedAccounts to throw');
      } catch (error) {
        expect((error as Error).message).to.equal('Permission denied');
      }
    });
  });

  describe('searchLinkCandidates', function () {
    it('should return active matching users in the brand or with no roles', async function () {
      configureModelMethod(mockUser.find, [
        {
          id: 'user-1',
          username: 'primary',
          name: 'Primary User',
          email: 'primary@test.com',
          accountLinkState: 'active',
        },
        {
          id: 'user-2',
          username: 'orphan',
          name: 'Orphan User',
          email: 'orphan@test.com',
          accountLinkState: 'active',
        },
        {
          id: 'user-3',
          username: 'linked',
          name: 'Linked User',
          email: 'linked@test.com',
          accountLinkState: 'linked-alias',
        },
        {
          id: 'user-4',
          username: 'other',
          name: 'Other User',
          email: 'other@test.com',
          accountLinkState: 'active',
        },
      ]);
      findMemberships.resolves([
        { member: 'user-1', permission: 'role-1' },
        { member: 'user-3', permission: 'role-1' },
        { member: 'user-4', permission: 'role-2' },
      ]);
      configureModelMethod(mockRole.find, [
        { id: 'role-1', branding: 'brand-1' },
        { id: 'role-2', branding: 'brand-2' },
      ]);
      configureModelMethod(mockUserLink.find, []);

      const result = await UsersService.searchLinkCandidates('user', 'brand-1', 'user-1').toPromise();

      expect(mockUser.find.firstCall.args[0]).to.deep.equal({
        accountLinkState: 'active',
        loginDisabled: { '!=': true },
        id: { '!=': 'user-1' },
        or: [{ username: { contains: 'user' } }, { name: { contains: 'user' } }, { email: { contains: 'user' } }],
      });
      expect(result).to.have.length(1);
      expect(result[0].username).to.equal('orphan');
      sinon.assert.calledOnce(findMemberships);
      sinon.assert.calledOnce(mockRole.find);
      sinon.assert.notCalled(mockUser.find.firstCall.returnValue.populate);
    });

    it('should exclude users who already have linked accounts of their own', async function () {
      configureModelMethod(mockUser.find, [
        {
          id: 'user-1',
          username: 'primary',
          name: 'Primary User',
          email: 'primary@test.com',
          accountLinkState: 'active',
          roles: [{ branding: 'brand-1' }],
        },
        {
          id: 'user-2',
          username: 'candidate',
          name: 'Candidate User',
          email: 'candidate@test.com',
          accountLinkState: 'active',
          roles: [],
        },
        {
          id: 'user-3',
          username: 'alias',
          name: 'Alias User',
          email: 'alias@test.com',
          accountLinkState: 'linked-alias',
          roles: [],
        },
      ]);
      configureModelMethod(mockUserLink.find, [
        { primaryUserId: 'user-1', secondaryUserId: 'user-3', status: 'active' },
      ]);

      const result = await UsersService.searchLinkCandidates('user', 'brand-1').toPromise();

      expect(mockUserLink.find.firstCall.args[0]).to.deep.equal({
        status: 'active',
        primaryUserId: ['user-1', 'user-2', 'user-3'],
      });
      expect(result).to.have.length(1);
      expect(result[0].username).to.equal('candidate');
    });
  });

  describe('getLinkedAccounts (detailed scenarios)', function () {
    it('should return linked accounts for a primary user', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      configureModelMethod(mockUserLink.find, [
        {
          primaryUserId: 'primary-1',
          secondaryUserId: 'secondary-1',
          brandId: 'brand-1',
          status: 'active',
          createdAt: '2026-03-26T00:00:00.000Z',
        },
      ]);
      configureModelMethod(mockUser.find, [
        {
          id: 'secondary-1',
          username: 'secondary-user',
          name: 'Secondary User',
          email: 'secondary@test.com',
          type: 'local',
          accountLinkState: 'linked-alias',
          roles: [],
        },
      ]);

      const result = await UsersService.getLinkedAccounts('primary-1').toPromise();

      expect(result).to.exist;
      expect(result.primary).to.exist;
      expect(result.linkedAccounts).to.have.length(1);
      expect(result.linkedAccounts[0].username).to.equal('secondary-user');
    });

    it('should return empty linked accounts when none exist', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'user-with-no-links',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      configureModelMethod(mockUserLink.find, []);
      configureModelMethod(mockUser.find, []);

      const result = await UsersService.getLinkedAccounts('user-with-no-links').toPromise();

      expect(result).to.exist;
      expect(result.linkedAccounts).to.have.length(0);
    });

    it('should handle errors gracefully', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          name: 'Primary User',
          email: 'primary@test.com',
          type: 'local',
          roles: [],
        })
      );
      (mockUserLink.find as sinon.SinonStub).throws(new Error('Database error'));

      try {
        await UsersService.getLinkedAccounts('primary-1').toPromise();
        expect.fail('Expected getLinkedAccounts to throw');
      } catch (error) {
        expect((error as Error).message).to.include('Database error');
      }
    });
  });

  describe('linkAccounts', function () {
    it('should create links and rewrite authorization references', async function () {
      (global as any).RecordsService.mutateMetaInternal.resolves({
        outcome: 'saved-with-warnings',
        wasPersisted: () => true,
        isComplete: () => false,
      });
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'primary-user',
          accountLinkState: 'active',
          roles: [{ id: 'role-primary', branding: 'brand-1' }],
        })
      );
      mockUser.findOne.onSecondCall().returns(
        createQueryObject({
          id: 'secondary-1',
          username: 'secondary-user',
          email: 'secondary@test.com',
          accountLinkState: 'active',
          roles: [{ id: 'role-secondary', branding: 'brand-1' }],
        })
      );
      configureModelMethod(mockUserLink.findOne, null);
      configureModelMethod(mockRecord.find, [
        {
          redboxOid: 'record-1',
          metaMetadata: { brandId: 'brand-1' },
          authorization: {
            edit: ['secondary-user'],
            view: [],
            editPending: ['secondary@test.com'],
            viewPending: [],
          },
        },
      ]);
      configureModelMethod(mockUserLink.find, [
        {
          primaryUserId: 'primary-1',
          secondaryUserId: 'secondary-1',
          createdAt: '2026-03-26T00:00:00.000Z',
          status: 'active',
        },
      ]);
      mockUser.find.onFirstCall().returns(
        createQueryObject([
          {
            id: 'secondary-1',
            username: 'secondary-user',
            name: 'Secondary User',
            email: 'secondary@test.com',
            type: 'local',
            accountLinkState: 'linked-alias',
            roles: [],
          },
        ])
      );

      const result = await UsersService.linkAccounts('primary-1', 'secondary-1', 'admin-user', 'brand-1').toPromise();

      expect(mockUserLink.create.calledOnce).to.be.true;
      expect(mockUser.addToCollection.calledOnce).to.be.true;
      expect(mockUser.replaceCollection.calledOnce).to.be.true;
      expect(mockUser.update.called).to.be.true;
      expect((global as any).RecordsService.mutateMetaInternal.calledOnce).to.be.true;
      expect(result.impact?.rolesMerged).to.equal(1);
      expect(result.impact?.recordsRewritten).to.equal(1);
    });

    it('should reject linking a secondary user that already has linked accounts', async function () {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary-2',
          username: 'other-primary',
          accountLinkState: 'active',
          roles: [{ id: 'role-primary', branding: 'brand-1' }],
        })
      );
      mockUser.findOne.onSecondCall().returns(
        createQueryObject({
          id: 'primary-1',
          username: 'current-primary',
          email: 'primary@test.com',
          accountLinkState: 'active',
          roles: [{ id: 'role-secondary', branding: 'brand-1' }],
        })
      );
      mockUserLink.findOne.onFirstCall().returns(createQueryObject(null));
      mockUserLink.findOne.onSecondCall().returns(
        createQueryObject({
          primaryUserId: 'primary-1',
          secondaryUserId: 'secondary-1',
          status: 'active',
        })
      );

      try {
        await UsersService.linkAccounts('primary-2', 'primary-1', 'admin-user', 'brand-1').toPromise();
        expect.fail('Expected linkAccounts to throw');
      } catch (error) {
        expect((error as Error).message).to.equal('Secondary user already has linked accounts');
      }

      expect(mockUserLink.create.called).to.be.false;
    });
  });

  describe('setUserKey', function () {
    it('should set user token when user exists', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', token: 'hashed' }]);

      const result = await UsersService.setUserKey('user-1', 'new-api-key').toPromise();

      expect(result).to.exist;
    });

    it('should clear the token when revoking with an empty uuid', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', token: null }]);

      const result = await UsersService.setUserKey('user-1', '').toPromise();

      expect(result).to.deep.equal({ id: 'user-1', token: null });
      expect(mockUser.update.firstCall.args[1]).to.deep.equal({ token: null });
    });

    it('should clear the token when revoking with a null uuid', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', token: null }]);

      await UsersService.setUserKey('user-1', null).toPromise();

      expect(mockUser.update.firstCall.args[1]).to.deep.equal({ token: null });
    });

    it('should report a failed token update instead of acknowledging it', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, null, new Error('update rejected'));

      let caught: unknown;
      try {
        await UsersService.setUserKey('user-1', '').toPromise();
      } catch (error) {
        caught = error;
      }

      expect((caught as Error)?.message).to.equal('update rejected');
    });
  });

  describe('updateUserDetails', function () {
    it('should update user name and email', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', name: 'New Name', email: 'new@email.com' }]);

      const result = await UsersService.updateUserDetails('user-1', 'New Name', 'new@email.com', null).toPromise();

      expect(result).to.exist;
    });

    it('should update password when provided', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', name: 'Name', password: 'hashedpw' }]);

      const result = await UsersService.updateUserDetails('user-1', 'Name', '', 'newpassword').toPromise();

      expect(result).to.exist;
    });
  });

  describe('updateUserRoles', function () {
    it('should update user roles', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [{ id: 'role-1' }] };
      configureModelMethod(mockUser.findOne, user);

      const result = await UsersService.updateUserRoles('user-1', ['role-1', 'role-2']).toPromise();

      expect(result).to.exist;
      expect(mockUser.replaceCollection.called).to.be.true;
    });
  });

  describe('addLocalUser', function () {
    it('should create new local user', async function () {
      // First call for getUserWithUsername - returns null (user doesn't exist)
      mockUser.findOne.onFirstCall().returns(createQueryObject(null));
      // Second call for findUsersWithEmail - returns empty array
      configureModelMethod(mockUser.find, []);
      // Create returns new user
      configureModelMethod(mockUser.create, { id: 'user-new', username: 'newuser' });

      const result = await UsersService.addLocalUser('newuser', 'New User', 'new@email.com', 'password123').toPromise();

      expect(result).to.exist;
      expect(result.username).to.equal('newuser');
    });
  });

  describe('mapAdditionalAttributes (via protected method access)', function () {
    it('should map additional attributes from profile', function () {
      // Access the protected method through the service instance
      const profile = {
        department: 'IT',
        employeeId: '12345',
        customField: 'value',
      };
      const mappings = {
        department: 'dept',
        employeeId: 'empId',
      };

      // The mapAdditionalAttributes is protected, we can test it indirectly
      // or access it through the instance since TypeScript protection is compile-time only
      const result = (UsersService as any).mapAdditionalAttributes(profile, mappings);

      expect(result).to.have.property('department', 'IT');
      expect(result).to.have.property('employeeId', '12345');
    });
  });

  describe('trigger configuration checks', function () {
    it('hasPreSaveTriggerConfigured should return false when no hooks configured', function () {
      const config = {};

      const result = (UsersService as any).hasPreSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.false;
    });

    it('hasPreSaveTriggerConfigured should return true when valid hooks configured', function () {
      const config = {
        hooks: {
          onUpdate: {
            pre: [{ function: 'someFunction', options: {} }],
          },
        },
      };

      const result = (UsersService as any).hasPreSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.true;
    });

    it('hasPostSaveTriggerConfigured should return false when no hooks configured', function () {
      const config = {};

      const result = (UsersService as any).hasPostSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.false;
    });

    it('hasPostSaveTriggerConfigured should return true when valid hooks configured', function () {
      const config = {
        hooks: {
          onUpdate: {
            post: [{ function: 'someFunction', options: {} }],
          },
        },
      };

      const result = (UsersService as any).hasPostSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.true;
    });

    it('hasPostSaveSyncTriggerConfigured should return false when no hooks configured', function () {
      const config = {};

      const result = (UsersService as any).hasPostSaveSyncTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.false;
    });

    it('hasPostSaveSyncTriggerConfigured should return true when valid hooks configured', function () {
      const config = {
        hooks: {
          onUpdate: {
            postSync: [{ function: 'someFunction', options: {} }],
          },
        },
      };

      const result = (UsersService as any).hasPostSaveSyncTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.true;
    });
  });

  describe('checkAllTriggersSuccessOrFailure', function () {
    it('should return true when no additionalInfoFound', function () {
      const user = {};

      const result = (UsersService as any).checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return true when all triggers succeed', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: true }],
      };

      const result = (UsersService as any).checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return false when any trigger fails', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: false }],
      };

      const result = (UsersService as any).checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.false;
    });
  });

  describe('resolveHookResponse', function () {
    it('should resolve observable to promise', async function () {
      const observable = of({ result: 'success' });

      const result = await (UsersService as any).resolveHookResponse(observable);

      expect(result).to.deep.equal({ result: 'success' });
    });

    it('should return promise as-is for non-observable', async function () {
      const value = { result: 'direct' };

      const result = await (UsersService as any).resolveHookResponse(value);

      expect(result).to.deep.equal({ result: 'direct' });
    });
  });

  describe('triggerPostSaveTriggers', function () {
    const user = { username: 'test' };
    const configFor = (...runs: Array<() => unknown>) => ({
      hooks: {
        onUpdate: {
          post: runs.map(run => ({
            function: '(_user, options) => options.run()',
            options: { run },
          })),
        },
      },
    });

    it('bounds never-settling Promises and emitting infinite Observables with ordered nonfatal outcomes', async function () {
      const clock = sinon.useFakeTimers();
      const teardown = sinon.spy();
      try {
        const infinite = new Observable<string>(subscriber => {
          const interval = setInterval(() => subscriber.next('still running'), 5);
          return () => {
            clearInterval(interval);
            teardown();
          };
        });
        const completion = UsersService.triggerPostSaveTriggers(user, {
          ...configFor(
            () => new Promise(() => {}),
            () => infinite,
            () => 'success'
          ),
          postHookTimeoutMs: 20,
        });
        await clock.tickAsync(19);
        expect(teardown.called).to.be.false;
        await clock.tickAsync(1);
        const results = await completion;
        expect(results.map((result: PromiseSettledResult<unknown>) => result.status)).to.deep.equal([
          'rejected',
          'rejected',
          'fulfilled',
        ]);
        expect(results[0].reason.message).to.equal('User post-save hook timed out after 20ms');
        expect(results[1].reason.message).to.equal('User post-save hook timed out after 20ms');
        expect(results[2].value).to.equal('success');
        expect(teardown.calledOnce).to.be.true;
        expect(clock.countTimers()).to.equal(0);
      } finally {
        clock.restore();
      }
    });

    it('clears deadlines after success, rejection and Observable errors', async function () {
      const clock = sinon.useFakeTimers();
      try {
        const failure = new Error('failure');
        await UsersService.triggerPostSaveTriggers(
          user,
          configFor(
            () => of('done'),
            () => Promise.reject(failure),
            () => throwError(() => failure),
            () => EMPTY
          )
        );
        expect(clock.countTimers()).to.equal(0);
      } finally {
        clock.restore();
      }
    });

    it('handles a Promise rejection after its timeout without an unhandled rejection', async function () {
      let reject!: (error: Error) => void;
      const late = new Promise((_resolve, fail) => {
        reject = fail;
      });
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        await UsersService.triggerPostSaveTriggers(user, { ...configFor(() => late), postHookTimeoutMs: 1 });
        reject(new Error('late rejection'));
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled.called).to.be.false;
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    for (const postHookTimeoutMs of [undefined, 0, -1, NaN, Infinity, 1.5, 2147483648, '20']) {
      it(`uses the bounded default for invalid timeout ${postHookTimeoutMs}`, async function () {
        const clock = sinon.useFakeTimers();
        try {
          let completed = false;
          const completion = UsersService.triggerPostSaveTriggers(user, {
            ...configFor(() => new Promise(() => {})),
            postHookTimeoutMs,
          }).then((results: unknown) => {
            completed = true;
            return results;
          });
          await clock.tickAsync(29999);
          expect(completed).to.be.false;
          await clock.tickAsync(1);
          const results = await completion;
          expect(results[0].reason.message).to.include('30000ms');
          expect(clock.countTimers()).to.equal(0);
        } finally {
          clock.restore();
        }
      });
    }

    it('returns an empty result when hooks are absent or have no function', async function () {
      expect(await UsersService.triggerPostSaveTriggers(user, {})).to.deep.equal([]);
      expect(await UsersService.triggerPostSaveTriggers(user, { hooks: { onUpdate: { post: [{}] } } })).to.deep.equal(
        []
      );
    });

    it('waits for delayed hooks and returns results in configuration order', async function () {
      let finish!: (value: string) => void;
      const delayed = new Promise<string>(resolve => {
        finish = resolve;
      });
      const laterHook = sinon.stub().returns('immediate');
      let settled = false;
      const completion = UsersService.triggerPostSaveTriggers(
        user,
        configFor(() => delayed, laterHook)
      ).then((results: PromiseSettledResult<unknown>[]) => {
        settled = true;
        return results;
      });
      await new Promise(resolve => setImmediate(resolve));
      expect(laterHook.calledOnce).to.be.true;
      expect(settled).to.be.false;
      finish('delayed');
      expect(await completion).to.deep.equal([
        { status: 'fulfilled', value: 'delayed' },
        { status: 'fulfilled', value: 'immediate' },
      ]);
    });

    it('collects rejected promises and synchronous throws while allowing every hook to settle', async function () {
      const rejection = new Error('rejected');
      const thrown = new Error('thrown');
      let finish!: (value: string) => void;
      const delayed = new Promise<string>(resolve => {
        finish = resolve;
      });
      let settled = false;
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        const completion = UsersService.triggerPostSaveTriggers(
          user,
          configFor(
            () => Promise.reject(rejection),
            () => {
              throw thrown;
            },
            () => delayed
          )
        ).then((results: PromiseSettledResult<unknown>[]) => {
          settled = true;
          return results;
        });
        await new Promise(resolve => setImmediate(resolve));
        expect(settled).to.be.false;
        finish('last');
        expect(await completion).to.deep.equal([
          { status: 'rejected', reason: rejection },
          { status: 'rejected', reason: thrown },
          { status: 'fulfilled', value: 'last' },
        ]);
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled.called).to.be.false;
        expect(UsersService.updateChronicle.calledWith(sinon.match.object, [rejection])).to.be.true;
        expect(UsersService.updateChronicle.calledWith(sinon.match.object, [thrown])).to.be.true;
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    it('captures invalid function expressions without skipping later hooks', async function () {
      const config = configFor(() => 'later');
      config.hooks.onUpdate.post.unshift(
        { function: 'missingUserPostSaveHook', options: { run: () => null } },
        { function: '42', options: { run: () => null } }
      );
      const results = await UsersService.triggerPostSaveTriggers(user, config);
      expect(results[0].status).to.equal('rejected');
      expect(results[0].reason).to.be.instanceOf(ReferenceError);
      expect(results[1].status).to.equal('rejected');
      expect(results[1].reason).to.be.instanceOf(TypeError);
      expect(results[2]).to.deep.equal({ status: 'fulfilled', value: 'later' });
    });

    it('waits for Observable completion, returning its last value and retaining late errors', async function () {
      const success = new Subject<string>();
      const failure = new Subject<string>();
      const error = new Error('observable failed after emitting');
      let settled = false;
      const completion = UsersService.triggerPostSaveTriggers(
        user,
        configFor(
          () => success,
          () => failure
        )
      ).then((results: PromiseSettledResult<unknown>[]) => {
        settled = true;
        return results;
      });
      success.next('first');
      failure.next('before error');
      await new Promise(resolve => setImmediate(resolve));
      expect(settled).to.be.false;
      failure.error(error);
      success.next('last');
      success.complete();
      expect(await completion).to.deep.equal([
        { status: 'fulfilled', value: 'last' },
        { status: 'rejected', reason: error },
      ]);
    });

    it('supports empty Observables, void, plain values, and thenables with the selected mode and options', async function () {
      const run = sinon.stub().returns('created');
      const results = await UsersService.triggerPostSaveTriggers(
        user,
        {
          hooks: {
            onCreate: {
              post: [
                { function: '(_user, options) => options.run(_user, options.key)', options: { run, key: 'value' } },
              ],
            },
          },
        },
        'onCreate'
      );
      expect(run.calledOnceWithExactly(user, 'value')).to.be.true;
      expect(results).to.deep.equal([{ status: 'fulfilled', value: 'created' }]);
      expect(
        await UsersService.triggerPostSaveTriggers(
          user,
          configFor(
            () => EMPTY,
            () => undefined,
            () => ({ plain: true }),
            () => ({ then: (resolve: (value: string) => void) => resolve('thenable') })
          )
        )
      ).to.deep.equal([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: { plain: true } },
        { status: 'fulfilled', value: 'thenable' },
      ]);
    });
  });

  describe('provider callbacks with existing mixed-case rules', () => {
    for (const provider of ['aaf', 'oidc']) {
      for (const ruleType of ['domain', 'email', 'subdomain']) {
        it(`${provider} applies normalized ${ruleType} rules only when creating accounts`, async () => {
          const rules = { enabled: true, [ruleType === 'email' ? `emails${provider === 'aaf' ? 'Aaf' : 'Oidc'}` : `domains${provider === 'aaf' ? 'Aaf' : 'Oidc'}`]:
            [ruleType === 'email' ? ' Person@UNI.edu ' : ' UNI.edu. '] };
          mockSails.config.brandingAware.returns({ authorizedDomainsEmails: rules });
          const email = ruleType === 'subdomain' ? 'Person@Staff.UNI.edu' : 'Person@UNI.edu';
          const user = { id: 'user-1', username: 'person', email: email.toLowerCase(), roles: [] };
          configureModelMethod(mockUser.create, user);
          configureModelMethod(mockUser.update, [user]);
          sinon.stub(UsersService, 'resolveLinkedUserCandidate').resolves(user);
          let callback: Function;
          if (provider === 'aaf') {
            sinon.stub(UsersService, 'getAuthConfig').returns({ active: ['aaf'], aaf: { opts: { secretOrKey: 'key' }, attributesField: 'attributes' } });
            const use = sinon.stub(); mockSails.config.passport = { use };
            UsersService.aafAuthInit(); await mockSails.on.firstCall.args[1]();
            callback = done => use.firstCall.args[1]._verify({}, { sub: 'person', attributes: { mail: email } }, done);
          } else callback = done => UsersService.openIdConnectAuthVerifyCallback(
            { opts: {}, claimMappings: { username: 'sub', email: 'email' } }, {}, {}, {}, { sub: 'person', email }, done);
          for (const existing of [false, true]) {
            mockUser.findOne.callsFake((_query: unknown, cb: Function) => cb(null, existing ? user : null));
            const done = sinon.spy(); callback(done);
            await new Promise(resolve => setImmediate(resolve));
            expect(done.calledOnce).to.equal(true);
            if (!existing && ruleType === 'subdomain') expect(done.firstCall.args.slice(0, 2)).to.deep.equal(['authorized-email-denied', false]);
            else expect(done.firstCall.args[0]).to.equal(null);
          }
          expect(mockUser.create.called).to.equal(ruleType !== 'subdomain');
        });
      }
    }
  });

  describe('provider callbacks use the shared authorized-email evaluator', () => {
    for (const provider of ['aaf', 'oidc']) {
      for (const allowed of [true, false]) {
        it(`${provider} honors shared decision ${allowed} after lowercasing the claim`, async () => {
          const evaluate = sinon.stub(AuthorizedEmailAccess, 'evaluateAuthorizedEmail').returns({ allowed, reason: allowed ? 'unrestricted' : 'denied' });
          const user = { id: 'new-user', username: 'person', email: 'person@uni.edu' };
          mockUser.findOne.callsFake((_query: unknown, cb: Function) => cb(null, null));
          configureModelMethod(mockUser.create, user);
          sinon.stub(UsersService, 'resolveLinkedUserCandidate').resolves(user);
          const done = sinon.spy();
          if (provider === 'oidc') {
            UsersService.openIdConnectAuthVerifyCallback(
              { opts: {}, claimMappings: { username: 'sub', email: 'email' } }, {}, {}, {},
              { sub: 'person', email: 'Person@UNI.edu' }, done
            );
          } else {
            sinon.stub(UsersService, 'getAuthConfig').returns({ active: ['aaf'], aaf: { opts: { secretOrKey: 'key' }, attributesField: 'attributes' } });
            const use = sinon.stub();
            mockSails.config.passport = { use };
            UsersService.aafAuthInit();
            await mockSails.on.firstCall.args[1]();
            use.firstCall.args[1]._verify({}, { sub: 'person', attributes: { mail: 'Person@UNI.edu' } }, done);
          }
          await new Promise(resolve => setImmediate(resolve));
          expect(evaluate.calledOnce).to.equal(true);
          expect(evaluate.firstCall.args[0]).to.equal('person@uni.edu');
          expect(evaluate.firstCall.args[2]).to.equal(provider);
          expect(done.calledOnce).to.equal(true);
          if (allowed) {
            expect(done.firstCall.args[0]).to.equal(null);
            expect(mockUser.create.calledOnce).to.equal(true);
          } else {
            expect(done.firstCall.args.slice(0, 2)).to.deep.equal(['authorized-email-denied', false]);
            expect(mockUser.create.called).to.equal(false);
          }
        });
      }
    }
  });

  describe('login post-save hook completion', function () {
    for (const existingUser of [true, false]) {
      for (const hookScenario of [
        'normal',
        'dependency',
        'timeout',
        'timeoutObservable',
        ...(existingUser ? ['denied'] : []),
      ]) {
        for (const preHook of [true, false]) {
          it(`waits for OIDC ${existingUser ? 'update' : 'create'} hooks with pre hooks ${preHook ? 'enabled' : 'disabled'} and keeps failures nonfatal (${hookScenario})`, async function () {
            const savedUser = { id: 'user-1', username: 'person', name: 'Person', email: 'person@uni.edu', roles: [] };
            const mode = existingUser ? 'onUpdate' : 'onCreate';
            let finish!: () => void;
            const delayed = new Promise<void>(resolve => {
              finish = resolve;
            });
            const teardown = sinon.spy();
            const error = new Error('nonfatal hook failure');
            const config = {
              postHookTimeoutMs: hookScenario.startsWith('timeout') ? 100 : 1000,
              opts: {},
              claimMappings: { username: 'sub', name: 'name', email: 'email' },
              hooks: {
                [mode]: {
                  pre: preHook ? [{ function: 'user => user', options: {} }] : [],
                  postSync:
                    hookScenario === 'dependency'
                      ? [{ function: '(_user, options) => options.finish()', options: { finish } }]
                      : [],
                  post: [
                    {
                      function: '(_user, options) => options.run()',
                      options: {
                        run: () => (hookScenario === 'timeoutObservable' ? new Observable(() => teardown) : delayed),
                      },
                    },
                    { function: '(_user, options) => options.run()', options: { run: () => Promise.reject(error) } },
                  ],
                },
              },
            };
            mockUser.findOne.callsFake((_query: unknown, callback: (err: unknown, user: unknown) => void) => {
              callback(null, existingUser ? savedUser : null);
            });
            configureModelMethod(mockUser.update, [savedUser]);
            configureModelMethod(mockUser.create, savedUser);
            const authGate = sinon.stub(UsersService, 'assertAuthenticationAllowed');
            if (hookScenario === 'denied') authGate.rejects(new Error('Account is disabled'));
            else authGate.resolves();
            const regularHooks = sinon.spy(UsersService, 'triggerPostSaveTriggers');
            const syncHooks = sinon.spy(UsersService, 'triggerPostSaveSyncTriggers');
            sinon.stub(UsersService, 'resolveLinkedUserCandidate').resolves(savedUser);
            const done = sinon.spy();
            UsersService.openIdConnectAuthVerifyCallback(
              config,
              {},
              {},
              {},
              {
                sub: 'person',
                name: 'Person',
                email: 'person@uni.edu',
              },
              done
            );
            await new Promise(resolve => setImmediate(resolve));
            if (hookScenario === 'denied') {
              expect(done.calledOnceWithExactly(null, false, { message: 'Account is disabled' })).to.be.true;
              expect(regularHooks.called).to.be.false;
              expect(syncHooks.called).to.be.false;
              return;
            }
            if (hookScenario !== 'dependency') expect(done.called).to.be.false;
            if (hookScenario === 'normal') finish();
            if (hookScenario.startsWith('timeout')) await new Promise(resolve => setTimeout(resolve, 150));
            await new Promise(resolve => setImmediate(resolve));
            expect(done.calledOnceWithExactly(null, savedUser, undefined)).to.be.true;
            if (hookScenario === 'timeoutObservable') expect(teardown.calledOnce).to.be.true;
            expect(UsersService.updateChronicle.calledWith(sinon.match.object, [error])).to.be.true;
            finish();
            await new Promise(resolve => setImmediate(resolve));
            expect(done.calledOnce).to.be.true;
          });
        }
      }
    }
  });

  describe('local and AAF login post-save hook completion', function () {
    for (const provider of ['local', 'aaf']) {
      for (const existingUser of provider === 'local' ? [true] : [true, false]) {
        for (const hookScenario of [
          'normal',
          'dependency',
          'timeout',
          'timeoutObservable',
          ...(existingUser ? ['denied'] : []),
        ]) {
          for (const preHook of [true, false]) {
            it(`waits for ${provider} ${existingUser ? 'update' : 'create'} hooks with pre hooks ${preHook ? 'enabled' : 'disabled'} (${hookScenario})`, async function () {
              const savedUser = {
                id: 'user-1',
                username: 'person',
                name: 'Person',
                email: 'person@example.edu.au',
                roles: [],
                password: 'hash',
              };
              const mode = existingUser ? 'onUpdate' : 'onCreate';
              let finish!: () => void;
              const delayed = new Promise<void>(resolve => {
                finish = resolve;
              });
              const teardown = sinon.spy();
              const config = {
                postHookTimeoutMs: hookScenario.startsWith('timeout') ? 100 : 1000,
                opts: { secretOrKey: 'test-key' },
                attributesField: 'attributes',
                hooks: {
                  [mode]: {
                    pre: preHook ? [{ function: 'user => user', options: {} }] : [],
                    postSync:
                      hookScenario === 'dependency'
                        ? [{ function: '(_user, options) => options.finish()', options: { finish } }]
                        : [],
                    post: [
                      {
                        function: '(_user, options) => options.run()',
                        options: {
                          run: () => (hookScenario === 'timeoutObservable' ? new Observable(() => teardown) : delayed),
                        },
                      },
                    ],
                  },
                },
              };
              sinon.stub(UsersService, 'getAuthConfig').returns({ active: [provider], [provider]: config });
              const authGate = sinon.stub(UsersService, 'assertAuthenticationAllowed');
              if (hookScenario === 'denied') authGate.rejects(new Error('Account is disabled'));
              else authGate.resolves();
              const regularHooks = sinon.spy(UsersService, 'triggerPostSaveTriggers');
              const syncHooks = sinon.spy(UsersService, 'triggerPostSaveSyncTriggers');
              sinon.stub(UsersService, 'resolveLinkedUserCandidate').resolves(savedUser);
              configureModelMethod(mockUser.update, [savedUser]);
              configureModelMethod(mockUser.create, savedUser);
              const done = sinon.spy();
              if (provider === 'local') {
                configureModelMethod(mockUser.findOne, savedUser);
                const passport = require('passport');
                const use = sinon.stub(passport, 'use');
                sinon.stub(passport, 'serializeUser');
                sinon.stub(passport, 'deserializeUser');
                let bcrypt;
                try {
                  bcrypt = require('bcrypt');
                } catch {
                  bcrypt = require('bcryptjs');
                }
                sinon.stub(bcrypt, 'compare').callsArgWith(2, null, true);
                UsersService.localAuthInit();
                use.firstCall.args[1]._verify('person', 'password', done);
              } else {
                mockUser.findOne.callsFake((_query: unknown, callback: (err: unknown, user: unknown) => void) =>
                  callback(null, existingUser ? savedUser : null)
                );
                const use = sinon.stub();
                mockSails.config.passport = { use };
                UsersService.aafAuthInit();
                await mockSails.on.firstCall.args[1]();
                use.firstCall.args[1]._verify(
                  {},
                  { sub: 'person', attributes: { cn: 'Person', mail: 'person@example.edu.au' } },
                  done
                );
              }
              await new Promise(resolve => setImmediate(resolve));
              if (hookScenario === 'denied') {
                expect(done.calledOnceWithExactly(null, false, { message: 'Account is disabled' })).to.be.true;
                expect(regularHooks.called).to.be.false;
                expect(syncHooks.called).to.be.false;
                return;
              }
              if (hookScenario !== 'dependency') expect(done.called).to.be.false;
              if (hookScenario === 'normal') finish();
              if (hookScenario.startsWith('timeout')) await new Promise(resolve => setTimeout(resolve, 150));
              await new Promise(resolve => setImmediate(resolve));
              expect(done.calledOnce).to.be.true;
              expect(done.firstCall.args[0]).to.equal(null);
              if (hookScenario === 'timeoutObservable') expect(teardown.calledOnce).to.be.true;
              finish();
              await new Promise(resolve => setImmediate(resolve));
              expect(done.calledOnce).to.be.true;
            });
          }
        }
      }
    }
  });

  describe('triggerPostSaveSyncTriggers', function () {
    it('preserves the sequential response chain while login does not wait for it', async function () {
      let finish!: (value: string) => void;
      const response = new Promise<string>(resolve => {
        finish = resolve;
      });
      const second = sinon.spy((_user, _options, value) => value + '-second');
      const config = {
        hooks: {
          onUpdate: {
            postSync: [
              { function: '(_user, options) => options.run()', options: { run: () => response } },
              {
                function: '(_user, options, response) => options.run(_user, options, response)',
                options: { run: second },
              },
            ],
          },
        },
      };
      await UsersService.runLoginPostSaveTriggers({ username: 'test' }, config, 'onUpdate');
      expect(second.called).to.be.false;
      finish('first');
      await new Promise(resolve => setImmediate(resolve));
      expect(second.calledOnce).to.be.true;
      expect(second.firstCall.args[2]).to.equal('first');
    });

    it('handles background postSync failures without rejecting login or leaking rejections', async function () {
      const failure = new Error('background failure');
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        await UsersService.runLoginPostSaveTriggers(
          { username: 'test' },
          {
            hooks: {
              onUpdate: {
                postSync: [
                  { function: '(_user, options) => options.run()', options: { run: () => Promise.reject(failure) } },
                ],
              },
            },
          },
          'onUpdate'
        );
        await new Promise(resolve => setImmediate(resolve));
        expect(mockSails.log.error.calledWith(failure)).to.be.true;
        expect(unhandled.called).to.be.false;
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    it('should return response when no hooks configured', async function () {
      const user = { username: 'test' };
      const config = {};
      const response = { message: 'original' };

      const result = await UsersService.triggerPostSaveSyncTriggers(user, config, 'onUpdate', response);

      expect(result).to.deep.equal(response);
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = UsersService.exports();

      expect(exported).to.have.property('hasRole');
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('updateUserRoles');
      expect(exported).to.have.property('updateUserDetails');
      expect(exported).to.have.property('getUserWithId');
      expect(exported).to.have.property('getUserWithUsername');
      expect(exported).to.have.property('addLocalUser');
      expect(exported).to.have.property('setUserKey');
      expect(exported).to.have.property('findUsersWithName');
      expect(exported).to.have.property('findUsersWithEmail');
      expect(exported).to.have.property('findUsersWithQuery');
      expect(exported).to.have.property('findAndAssignAccessToRecords');
      expect(exported).to.have.property('getUsers');
      expect(exported).to.have.property('getUsersForBrand');
      expect(exported).to.have.property('getEffectiveUser');
      expect(exported).to.have.property('getLinkedAccounts');
      expect(exported).to.have.property('searchLinkCandidates');
      expect(exported).to.have.property('linkAccounts');
      expect(exported).to.have.property('addUserAuditEvent');
      expect(exported).to.have.property('checkAuthorizedEmail');
      expect(exported).to.have.property('enrichUsersWithEffectiveDisabledState');
      expect(exported).to.have.property('disableUser');
      expect(exported).to.have.property('enableUser');
      expect(exported).to.have.property('getUserAudit');
    });
  });

  describe('getUserAudit', function () {
    it('should merge, deduplicate, sort, redact, and summarize audit rows for a selected user', async function () {
      configureModelMethod(mockUser.findOne, {
        id: 'user-1',
        username: 'testuser',
        name: 'Test User',
        email: 'test@example.com',
      });
      mockUserAudit.find.onFirstCall().returns(
        createQueryObject([
          {
            id: 'audit-login-1',
            action: 'login',
            user: { id: 'user-1', username: 'testuser', name: 'Test User', email: 'test@example.com' },
            additionalContext: JSON.stringify({
              ip: '127.0.0.1',
              headers: {
                cookie: 'secret-cookie',
                authorization: 'Bearer secret',
                'x-forwarded-for': '10.0.0.1',
              },
              rawHeaders: [
                'Host',
                'localhost:1500',
                'Cookie',
                'secret-cookie',
                'Authorization',
                'Bearer secret',
                'X-Forwarded-For',
                '10.0.0.1',
              ],
              cookies: {
                lng: 'en',
                'redbox.sid': 'secret-session',
              },
              password: 'hidden',
            }),
            createdAt: '2026-03-27T10:00:00.000Z',
          },
          {
            id: 'audit-logout-1',
            action: 'logout',
            user: { id: 'someone-else', username: 'otheruser' },
            additionalContext: JSON.stringify({ ip: '127.0.0.2' }),
            createdAt: '2026-03-27T09:00:00.000Z',
          },
          {
            id: 'audit-shared',
            action: 'login',
            user: { id: 'user-1', username: 'testuser' },
            additionalContext: JSON.stringify({ ip: '127.0.0.3' }),
            createdAt: new Date('2026-03-27T08:00:00.000Z'),
          },
        ])
      );
      mockUserAudit.find.onSecondCall().returns(
        createQueryObject([
          {
            id: 'audit-disable-1',
            action: 'disable-user',
            user: { username: 'admin-user' },
            additionalContext: JSON.stringify({ userId: 'user-1', brandId: 'brand-1' }),
            createdAt: '2026-03-27T12:00:00.000Z',
          },
          {
            id: 'audit-enable-1',
            action: 'enable-user',
            user: { username: 'admin-user' },
            additionalContext: JSON.stringify({ userId: 'someone-else', brandId: 'brand-1' }),
            createdAt: '2026-03-27T11:00:00.000Z',
          },
          {
            id: 'audit-link-1',
            action: 'link-accounts',
            user: { username: 'admin-user' },
            additionalContext: JSON.stringify({ primaryUserId: 'user-1', secondaryUserId: 'alias-1' }),
            createdAt: '2026-03-27T13:00:00.000Z',
          },
          {
            id: 'audit-link-2',
            action: 'link-accounts',
            user: { username: 'admin-user' },
            additionalContext: '{"broken"',
            createdAt: '2026-03-27T07:00:00.000Z',
          },
          {
            id: 'audit-shared',
            action: 'disable-user',
            user: { username: 'admin-user' },
            additionalContext: JSON.stringify({ userId: 'user-1', brandId: 'brand-1' }),
            createdAt: '2026-03-27T08:30:00.000Z',
          },
        ])
      );

      const result = await UsersService.getUserAudit('user-1');

      expect(mockUserAudit.find.calledTwice).to.be.true;
      expect(mockUserAudit.find.firstCall.args[0]).to.deep.equal({
        action: ['login', 'logout'],
        or: [{ 'user.id': 'user-1' }, { 'user.username': 'testuser' }],
      });
      expect(mockUserAudit.find.secondCall.args[0]).to.deep.equal({
        action: ['disable-user', 'enable-user', 'link-accounts'],
        or: [
          {
            additionalContext: {
              contains: '"userId":"user-1"',
            },
          },
          {
            additionalContext: {
              contains: '"primaryUserId":"user-1"',
            },
          },
          {
            additionalContext: {
              contains: '"secondaryUserId":"user-1"',
            },
          },
        ],
      });
      expect(result.summary.returnedCount).to.equal(4);
      expect(result.summary.truncated).to.equal(false);
      expect(result.records.map((record: any) => record.id)).to.deep.equal([
        'audit-link-1',
        'audit-disable-1',
        'audit-login-1',
        'audit-shared',
      ]);
      expect(result.records[0].details).to.equal(
        'This account was chosen as the primary account during account linking'
      );
      expect(result.records[1].details).to.equal('Admin disabled this account');
      expect(result.records[2].details).to.equal('User logged in');
      expect(result.records[2].actor).to.deep.equal({
        username: 'testuser',
        name: 'Test User',
        email: 'test@example.com',
      });
      expect(result.records[2].parsedAdditionalContext).to.deep.equal({
        ip: '127.0.0.1',
        headers: {
          cookie: '[REDACTED]',
          authorization: '[REDACTED]',
          'x-forwarded-for': '[REDACTED]',
        },
        rawHeaders: [
          'Host',
          'localhost:1500',
          'Cookie',
          '[REDACTED]',
          'Authorization',
          '[REDACTED]',
          'X-Forwarded-For',
          '[REDACTED]',
        ],
        cookies: {
          lng: '[REDACTED]',
          'redbox.sid': '[REDACTED]',
        },
        password: '[REDACTED]',
      });
      expect(result.records[2].rawAdditionalContext).to.equal(
        JSON.stringify({
          ip: '127.0.0.1',
          headers: {
            cookie: '[REDACTED]',
            authorization: '[REDACTED]',
            'x-forwarded-for': '[REDACTED]',
          },
          rawHeaders: [
            'Host',
            'localhost:1500',
            'Cookie',
            '[REDACTED]',
            'Authorization',
            '[REDACTED]',
            'X-Forwarded-For',
            '[REDACTED]',
          ],
          cookies: {
            lng: '[REDACTED]',
            'redbox.sid': '[REDACTED]',
          },
          password: '[REDACTED]',
        })
      );
    });

    it('should fall back to the generic link summary for malformed or unmatched link context', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser' });
      mockUserAudit.find.onFirstCall().returns(createQueryObject([]));
      mockUserAudit.find.onSecondCall().returns(
        createQueryObject([
          {
            id: 'audit-link-1',
            action: 'link-accounts',
            user: { username: 'admin-user' },
            additionalContext: '{"broken"',
            createdAt: '2026-03-27T13:00:00.000Z',
          },
        ])
      );

      const result = await UsersService.getUserAudit('user-1');

      expect(result.records).to.deep.equal([]);
    });

    it('should truncate to the newest 100 rows', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser' });
      const directRows = Array.from({ length: 101 }, (_unused, index) => ({
        id: `audit-${index}`,
        action: 'login',
        user: { id: 'user-1', username: 'testuser' },
        additionalContext: JSON.stringify({ ip: `127.0.0.${index}` }),
        createdAt: new Date(Date.UTC(2026, 2, 27, 0, 0, index)).toISOString(),
      }));
      mockUserAudit.find.onFirstCall().returns(createQueryObject(directRows));
      mockUserAudit.find.onSecondCall().returns(createQueryObject([]));

      const result = await UsersService.getUserAudit('user-1');

      expect(result.records).to.have.length(100);
      expect(result.summary.returnedCount).to.equal(100);
      expect(result.summary.truncated).to.equal(true);
      expect(result.records[0].id).to.equal('audit-100');
    });
  });

  describe('disableUser', function () {
    it('should set loginDisabled to true and create audit event', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser', accountLinkState: 'active' });
      configureModelMethod(mockUser.update, [{ id: 'user-1', loginDisabled: true }]);
      configureModelMethod(mockUserAudit.create, { id: 'audit-1' });

      await UsersService.disableUser('user-1', 'admin', 'brand-1');

      expect(mockUser.update.calledOnce).to.be.true;
      expect(mockUser.update.firstCall.args[0]).to.deep.equal({ id: 'user-1' });
      expect(mockUserAudit.create.called).to.be.true;
    });

    it('should reject disabling a linked alias user', async function () {
      configureModelMethod(mockUser.findOne, {
        id: 'alias-1',
        username: 'alias',
        accountLinkState: 'linked-alias',
        linkedPrimaryUserId: 'primary-1',
      });

      try {
        await UsersService.disableUser('alias-1', 'admin', 'brand-1');
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Cannot disable a linked alias user');
      }
    });

    it('should reject disabling a non-existent user', async function () {
      configureModelMethod(mockUser.findOne, null);

      try {
        await UsersService.disableUser('no-such-user', 'admin', 'brand-1');
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('User not found');
      }
    });
  });

  describe('enableUser', function () {
    it('should set loginDisabled to false and create audit event', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser', accountLinkState: 'active' });
      configureModelMethod(mockUser.update, [{ id: 'user-1', loginDisabled: false }]);
      configureModelMethod(mockUserAudit.create, { id: 'audit-1' });

      await UsersService.enableUser('user-1', 'admin', 'brand-1');

      expect(mockUser.update.calledOnce).to.be.true;
      expect(mockUser.update.firstCall.args[0]).to.deep.equal({ id: 'user-1' });
      expect(mockUserAudit.create.called).to.be.true;
    });

    it('should reject enabling a linked alias user', async function () {
      configureModelMethod(mockUser.findOne, {
        id: 'alias-1',
        username: 'alias',
        accountLinkState: 'linked-alias',
        linkedPrimaryUserId: 'primary-1',
      });

      try {
        await UsersService.enableUser('alias-1', 'admin', 'brand-1');
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Cannot enable a linked alias user');
      }
    });
  });

  describe('enrichUsersWithEffectiveDisabledState', function () {
    it('should mark directly disabled users', async function () {
      const users = [{ id: 'user-1', username: 'test', loginDisabled: true }] as any[];
      configureModelMethod(mockUser.find, []);

      const result = await UsersService.enrichUsersWithEffectiveDisabledState(users);

      expect(result[0].effectiveLoginDisabled).to.be.true;
    });

    it('should mark users disabled via primary', async function () {
      const users = [
        { id: 'alias-1', username: 'alias', loginDisabled: false, linkedPrimaryUserId: 'primary-1' },
      ] as any[];
      configureModelMethod(mockUser.find, [{ id: 'primary-1', username: 'primary-user', loginDisabled: true }]);

      const result = await UsersService.enrichUsersWithEffectiveDisabledState(users);

      expect(result[0].effectiveLoginDisabled).to.be.true;
      expect(result[0].disabledByPrimaryUserId).to.equal('primary-1');
      expect(result[0].disabledByPrimaryUsername).to.equal('primary-user');
    });

    it('should mark enabled users as not disabled', async function () {
      const users = [{ id: 'user-1', username: 'test', loginDisabled: false }] as any[];
      configureModelMethod(mockUser.find, []);

      const result = await UsersService.enrichUsersWithEffectiveDisabledState(users);

      expect(result[0].effectiveLoginDisabled).to.be.false;
    });
  });
});
