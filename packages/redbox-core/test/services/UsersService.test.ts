import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { compareSync } from 'bcryptjs';
import { bootstrapDefaultAdministrator } from '../../src/identity/bootstrap.js';
import { AuthenticationAccounts } from '../../src/authentication/Accounts.js';
import { getIdentityRepositories } from '../../src/persistence/identity/runtime.js';
import { getStorageRepositories } from '../../src/persistence/storage/runtime.js';
import { recordServiceChronicle } from '../../src/utilities/serviceChronicle.js';
const require = createRequire(import.meta.url);

const collaborators: any = {};
const hooks = new Map<string, (...args: unknown[]) => unknown>();
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
import { installStorageRecordMock } from '../helpers/storageRecordMock.js';
import { installIdentityRepositoryMock } from '../helpers/identityMock.js';
import * as sinon from 'sinon';
import { of, throwError, EMPTY, Subject, Observable } from 'rxjs';
import {
  installRepositoryFixtures,
  restoreRepositoryFixtures,
  createDomainFixture,
  createQueryObject,
  configureModelMethod,
} from './testHelper.js';
import { createSinonStubLogger } from '../logger.test.js';

let expect: Chai.ExpectStatic;

describe('UsersService', function () {
  let fixture: any;
  let UsersService: any;
  let mockUser: any;
  let mockUserAudit: any;
  let mockUserLink: any;
  let mockRecord: any;
  let mockRole: any;

  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    installStorageRecordMock();
    installIdentityRepositoryMock();
    fixture = createDomainFixture({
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

    installRepositoryFixtures();
    repositoryFixtures.User = mockUser;
    repositoryFixtures.UserAudit = mockUserAudit;
    repositoryFixtures.UserLink = mockUserLink;
    repositoryFixtures.Record = mockRecord;
    repositoryFixtures.Role = mockRole;
    collaborators.RolesService = {
      getRoleByName: sinon.stub().returns({ id: 'role-1', name: 'Admin' }),
      getAdminFromRoles: sinon.stub().returns({ id: 'role-admin', name: 'Admin', users: [] }),
      getAdminFromBrand: sinon.stub().returns({ id: 'role-admin', name: 'Admin' }),
      getDefAuthenticatedRole: sinon.stub().returns({ id: 'role-auth', name: 'Researcher' }),
      getNestedRoles: sinon.stub().returns([{ id: 'role-1' }]),
    };
    collaborators.BrandingService = {
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default', roles: [] }),
      getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'default', roles: [] }),
      getDefault: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getBrandNameFromReq: sinon.stub().returns('default'),
    };
    collaborators.ConfigService = {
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
    collaborators.RecordsService = {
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
    collaborators.FormVocabularyService = {};
    collaborators.SecurityEventService = {
      emitFromUserAudit: sinon.stub().resolves(null),
    };

    // Import after mocks are set up
    const { Services } = require('../../src/services/UsersService');
    const accounts = new AuthenticationAccounts({
      repository: getIdentityRepositories(),
      log: fixture.log,
      get postLogoutRedirect() {
        return fixture.config.auth.postLogoutRedir;
      },
      defaultBrand: () => collaborators.BrandingService.getDefault(),
      getBrand: name => collaborators.BrandingService.getBrand(name),
      authConfig: name => collaborators.ConfigService.getBrand(name),
      defaultAuthenticatedRole: brand => collaborators.RolesService.getDefAuthenticatedRole(brand),
      nestedRoles: (name, roles) => collaborators.RolesService.getNestedRoles(name, roles),
      authorizedEmails: brand => fixture.config.brandingAware(brand)?.authorizedDomainsEmails ?? {},
      resolveHook: name => hooks.get(name)!,
      event: (info, errors, level) => recordServiceChronicle(fixture.log, info, errors, level),
    });
    UsersService = new Services.Users({
      repository: getIdentityRepositories(),
      accounts,
      log: fixture.log,
      defaultBrand: () => collaborators.BrandingService.getDefault(),
      recordAccess: {
        storage: getStorageRepositories(),
        get records() {
          return collaborators.RecordsService;
        },
      },
      emitSecurityEvent: (...args: any[]) =>
        collaborators.SecurityEventService?.emitFromUserAudit(...args) ?? Promise.resolve(),
    });
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete repositoryFixtures.User;
    delete repositoryFixtures.UserAudit;
    delete repositoryFixtures.UserLink;
    delete repositoryFixtures.Record;
    delete repositoryFixtures.Role;
    delete collaborators.RolesService;
    delete collaborators.BrandingService;
    delete collaborators.ConfigService;
    delete collaborators.RecordsService;
    delete collaborators.FormVocabularyService;
    delete collaborators.SecurityEventService;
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
      fixture.config.brandingAware.returns({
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
      fixture.config.brandingAware.returns({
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
      expect(collaborators.RecordsService.provideUserAccessAndRemovePendingAccess.callCount).to.equal(2);
      expect(result).to.equal(2);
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

  describe('getUsersForBrand', function () {
    it('should return users for specific brand', async function () {
      const users = [
        { id: 'user-1', username: 'user1', roles: [{ branding: 'brand-1' }] },
        { id: 'user-2', username: 'user2', roles: [{ branding: 'brand-2' }] },
      ];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.getUsersForBrand('brand-1').toPromise();

      expect(result).to.have.length(1);
      expect(result[0].id).to.equal('user-1');
    });

    it('should return empty array for empty brand', async function () {
      const result = await UsersService.getUsersForBrand('').toPromise();

      expect(result).to.be.an('array').that.is.empty;
    });

    it('should accept brand object', async function () {
      const users = [{ id: 'user-1', username: 'user1', roles: [{ branding: 'brand-1' }] }];
      configureModelMethod(mockUser.find, users);

      const result = await UsersService.getUsersForBrand({ id: 'brand-1', name: 'default' }).toPromise();

      expect(result).to.have.length(1);
    });

    it('uses one active-link read and reuses primary rows already in the admin list', async function () {
      configureModelMethod(mockUser.find, [
        { id: 'primary', username: 'owner', loginDisabled: true, roles: [{ branding: 'brand-1' }] },
        { id: 'alias', username: 'alias', linkedPrimaryUserId: 'primary', roles: [] },
      ]);
      configureModelMethod(mockUserLink.find, [
        { primaryUserId: 'primary', secondaryUserId: 'alias', brandId: 'brand-1', status: 'active' },
      ]);
      const users = await UsersService.getUsersForBrand('brand-1', undefined, {
        includeAccountState: true,
      }).toPromise();
      sinon.assert.calledOnce(mockUserLink.find);
      sinon.assert.calledOnce(mockUser.find);
      expect(users[0].linkedAccountCount).to.equal(1);
      expect(users[1]).to.deep.include({
        effectivePrimaryUsername: 'owner',
        effectiveLoginDisabled: true,
        disabledByPrimaryUsername: 'owner',
      });
    });

    it('loads missing primaries once in bounded batches when filtering the admin list by sign-in method', async function () {
      const ids = Array.from({ length: 5001 }, (_, index) => String(index + 1));
      const users = ids.map(id => ({ id: 'alias-' + id, username: 'alias-' + id, linkedPrimaryUserId: id, roles: [] }));
      users.push({ ...users[0], id: 'second-alias' });
      configureModelMethod(
        mockUserLink.find,
        users.map(user => ({
          brandId: 'brand-1',
          status: 'active',
          primaryUserId: user.linkedPrimaryUserId,
          secondaryUserId: user.id,
        }))
      );
      mockUser.find.onFirstCall().returns(createQueryObject(users));
      mockUser.find.onSecondCall().returns(createQueryObject([{ id: '1', username: 'owner', loginDisabled: true }]));
      mockUser.find.onThirdCall().returns(createQueryObject([{ id: '5001', username: 'end' }]));
      const result = await UsersService.getUsersForBrand('brand-1', 'aaf', { includeAccountState: true }).toPromise();
      sinon.assert.calledOnce(mockUserLink.find);
      sinon.assert.calledThrice(mockUser.find);
      expect(mockUser.find.firstCall.args[0]).to.deep.equal({ type: 'aaf' });
      expect(mockUser.find.secondCall.args[0]).to.deep.equal({ id: ids.slice(0, 5000) });
      expect(mockUser.find.thirdCall.args[0]).to.deep.equal({ id: ['5001'] });
      expect(result[5000].effectivePrimaryUsername).to.equal('end');
      expect(result[5001].effectiveLoginDisabled).to.equal(true);
      expect(result[5001].effectivePrimaryUsername).to.equal('owner');
    });

    it('should include linked alias users for the brand even when they no longer have brand roles', async function () {
      configureModelMethod(mockUser.find, [
        { id: 'primary-1', username: 'primary', roles: [{ branding: 'brand-1' }] },
        { id: 'alias-1', username: 'alias', linkedPrimaryUserId: 'primary-1', roles: [] },
      ]);
      configureModelMethod(mockUserLink.find, [
        { primaryUserId: 'primary-1', secondaryUserId: 'alias-1', brandId: 'brand-1', status: 'active' },
      ]);

      const result = await UsersService.getUsersForBrand('brand-1').toPromise();

      expect(result).to.have.length(2);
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
      expect(UsersService).to.have.property('getLinkedAccounts');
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
          roles: [{ branding: 'brand-1' }],
        },
        {
          id: 'user-2',
          username: 'orphan',
          name: 'Orphan User',
          email: 'orphan@test.com',
          accountLinkState: 'active',
          roles: [],
        },
        {
          id: 'user-3',
          username: 'linked',
          name: 'Linked User',
          email: 'linked@test.com',
          accountLinkState: 'linked-alias',
          roles: [{ branding: 'brand-1' }],
        },
        {
          id: 'user-4',
          username: 'other',
          name: 'Other User',
          email: 'other@test.com',
          accountLinkState: 'active',
          roles: [{ branding: 'brand-2' }],
        },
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
      collaborators.RecordsService.mutateMetaInternal.resolves({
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
      expect(collaborators.RecordsService.mutateMetaInternal.calledOnce).to.be.true;
      expect(result.impact?.rolesMerged).to.equal(1);
      expect(result.impact?.recordsRewritten).to.equal(1);
    });

    it('rejects a shared primary before linking a locally controlled alias to foreign permissions', async () => {
      mockUser.findOne.onFirstCall().returns(
        createQueryObject({
          id: 'primary',
          username: 'shared-primary',
          accountLinkState: 'active',
          roles: [
            { id: 'local', branding: 'brand-1' },
            { id: 'foreign-admin', branding: { id: 'brand-2' } },
          ],
        })
      );
      mockUser.findOne.onSecondCall().returns(
        createQueryObject({
          id: 'secondary',
          username: 'local-alias',
          accountLinkState: 'active',
          roles: [{ id: 'local', branding: 'brand-1' }],
        })
      );
      try {
        await UsersService.linkAccounts('primary', 'secondary', 'local-admin', 'brand-1').toPromise();
        expect.fail('Expected shared primary rejection');
      } catch (error) {
        expect((error as Error).message).to.equal(
          'Primary user belongs to a different brand and cannot be linked here'
        );
      }
      expect(mockUserLink.create.called).to.equal(false);
      expect(mockUser.update.called).to.equal(false);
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

    for (const key of ['', null])
      it(`clears the stored token for ${JSON.stringify(key)}`, async function () {
        const user = { id: 'user-1', username: 'testuser', roles: [] };
        configureModelMethod(mockUser.findOne, user);
        configureModelMethod(mockUser.update, [user]);

        const result = await UsersService.setUserKey('user-1', key).toPromise();

        expect(result).to.exist;
        expect(mockUser.update.firstCall.args[1]).to.deep.equal({ token: null });
      });

    it('propagates an update failure', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', roles: [] });
      configureModelMethod(mockUser.update, null, new Error('update failed'));
      await require('node:assert/strict').rejects(UsersService.setUserKey('user-1', null).toPromise(), /update failed/);
    });

    it('fails if the user disappears before the update', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', roles: [] });
      configureModelMethod(mockUser.update, []);
      await require('node:assert/strict').rejects(UsersService.setUserKey('user-1', null).toPromise(), /No such user/);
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

    it('hashes the password with bcryptjs when native bcrypt is missing', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [] };
      configureModelMethod(mockUser.findOne, user);
      configureModelMethod(mockUser.update, [{ id: 'user-1', name: 'Name', password: 'hashedpw' }]);

      const missing = Object.assign(new Error('Missing native bcrypt'), { code: 'MODULE_NOT_FOUND' });
      let nativeAttempts = 0;
      const loader = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'bcrypt') {
            nativeAttempts++;
            throw missing;
          }
          return nextResolve(specifier, context);
        },
      });
      try {
        const result = await UsersService.updateUserDetails('user-1', 'Name', '', 'newpassword').toPromise();

        expect(result).to.exist;
        assert.equal(nativeAttempts, 1);
        assert.equal(compareSync('newpassword', mockUser.update.firstCall.args[1].password), true);
      } finally {
        loader.deregister();
      }
    });

    it('propagates a missing bcryptjs fallback without updating the user', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser', roles: [] });
      const fallbackPath = require.resolve('bcryptjs');
      const cachedFallback = require.cache[fallbackPath];
      // Force resolution through the hook even after a successful load in another test.
      delete require.cache[fallbackPath];
      const missing = Object.assign(new Error('Missing bcryptjs fallback'), { code: 'MODULE_NOT_FOUND' });
      const loader = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'bcrypt' || specifier === 'bcryptjs') throw missing;
          return nextResolve(specifier, context);
        },
      });
      try {
        await assert.rejects(
          UsersService.updateUserDetails('user-1', 'Name', '', 'newpassword').toPromise(),
          error => error === missing
        );
        assert.equal(mockUser.update.callCount, 0);
      } finally {
        loader.deregister();
        if (cachedFallback) require.cache[fallbackPath] = cachedFallback;
      }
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

  describe('AuthenticationAccounts attribute mapping', function () {
    it('should map additional attributes from profile', function () {
      const profile = {
        department: 'IT',
        employeeId: '12345',
        customField: 'value',
      };
      const mappings = {
        department: 'dept',
        employeeId: 'empId',
      };

      const result = UsersService.input.accounts.mapAdditionalAttributes(profile, mappings);

      expect(result).to.have.property('department', 'IT');
      expect(result).to.have.property('employeeId', '12345');
    });
  });

  describe('trigger configuration checks', function () {
    it('hasPreSaveTriggerConfigured should return false when no hooks configured', function () {
      const config = {};

      const result = UsersService.input.accounts.hasPreSaveTriggerConfigured(config, 'onUpdate');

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

      const result = UsersService.input.accounts.hasPreSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.true;
    });
  });

  describe('checkAllTriggersSuccessOrFailure', function () {
    it('should return true when no additionalInfoFound', function () {
      const user = {};

      const result = UsersService.input.accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return true when all triggers succeed', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: true }],
      };

      const result = UsersService.input.accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return false when any trigger fails', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: false }],
      };

      const result = UsersService.input.accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.false;
    });
  });

  describe('resolveHookResponse', function () {
    it('should resolve observable to promise', async function () {
      const observable = of({ result: 'success' });

      const result = await UsersService.input.accounts.resolveHookResponse(observable);

      expect(result).to.deep.equal({ result: 'success' });
    });

    it('should return promise as-is for non-observable', async function () {
      const value = { result: 'direct' };

      const result = await UsersService.input.accounts.resolveHookResponse(value);

      expect(result).to.deep.equal({ result: 'direct' });
    });
  });

  describe('triggerPostSaveTriggers', function () {
    const user = { username: 'test' };
    beforeEach(() => {
      hooks.set('testPost', (_user, options: any) => options.run());
      hooks.set('testCreate', (user, options: any) => options.run(user, options.key));
    });
    afterEach(() => hooks.clear());
    const configFor = (...runs: Array<() => unknown>) => ({
      hooks: {
        onUpdate: {
          post: runs.map(run => ({
            function: 'testPost',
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
        const completion = UsersService.input.accounts.triggerPostSaveTriggers(user, {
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
        await UsersService.input.accounts.triggerPostSaveTriggers(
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
        await UsersService.input.accounts.triggerPostSaveTriggers(user, {
          ...configFor(() => late),
          postHookTimeoutMs: 1,
        });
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
          const completion = UsersService.input.accounts
            .triggerPostSaveTriggers(user, {
              ...configFor(() => new Promise(() => {})),
              postHookTimeoutMs,
            })
            .then((results: unknown) => {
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
      expect(await UsersService.input.accounts.triggerPostSaveTriggers(user, {})).to.deep.equal([]);
      expect(
        await UsersService.input.accounts.triggerPostSaveTriggers(user, { hooks: { onUpdate: { post: [{}] } } })
      ).to.deep.equal([]);
    });

    it('waits for delayed hooks and returns results in configuration order', async function () {
      let finish!: (value: string) => void;
      const delayed = new Promise<string>(resolve => {
        finish = resolve;
      });
      const laterHook = sinon.stub().returns('immediate');
      let settled = false;
      const completion = UsersService.input.accounts
        .triggerPostSaveTriggers(
          user,
          configFor(() => delayed, laterHook)
        )
        .then((results: PromiseSettledResult<unknown>[]) => {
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
        const completion = UsersService.input.accounts
          .triggerPostSaveTriggers(
            user,
            configFor(
              () => Promise.reject(rejection),
              () => {
                throw thrown;
              },
              () => delayed
            )
          )
          .then((results: PromiseSettledResult<unknown>[]) => {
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
        expect(fixture.log.error.calledTwice).to.be.true;
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    it('captures unregistered hook names without skipping later hooks', async function () {
      const config = configFor(() => 'later');
      config.hooks.onUpdate.post.unshift(
        { function: 'missingUserPostSaveHook', options: { run: () => null } },
        { function: '42', options: { run: () => null } }
      );
      const results = await UsersService.input.accounts.triggerPostSaveTriggers(user, config);
      expect(results[0].status).to.equal('rejected');
      expect(results[0].reason).to.be.instanceOf(TypeError);
      expect(results[1].status).to.equal('rejected');
      expect(results[1].reason).to.be.instanceOf(TypeError);
      expect(results[2]).to.deep.equal({ status: 'fulfilled', value: 'later' });
    });

    it('waits for Observable completion, returning its last value and retaining late errors', async function () {
      const success = new Subject<string>();
      const failure = new Subject<string>();
      const error = new Error('observable failed after emitting');
      let settled = false;
      const completion = UsersService.input.accounts
        .triggerPostSaveTriggers(
          user,
          configFor(
            () => success,
            () => failure
          )
        )
        .then((results: PromiseSettledResult<unknown>[]) => {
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
      const results = await UsersService.input.accounts.triggerPostSaveTriggers(
        user,
        {
          hooks: {
            onCreate: {
              post: [{ function: 'testCreate', options: { run, key: 'value' } }],
            },
          },
        },
        'onCreate'
      );
      expect(run.calledOnceWithExactly(user, 'value')).to.be.true;
      expect(results).to.deep.equal([{ status: 'fulfilled', value: 'created' }]);
      expect(
        await UsersService.input.accounts.triggerPostSaveTriggers(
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

    it('awaits regular login work while retaining a sequential postSync chain through shutdown', async function () {
      const accounts = UsersService.input.accounts;
      const input = accounts.input;
      const account = { id: 'fixture', type: 'local', username: 'test' };
      input.repository = {
        one: sinon.stub().resolves(account),
        verifyPassword: sinon.stub().resolves(true),
        update: sinon.stub().resolves([account]),
      };
      input.defaultBrand = () => ({ name: 'default' });
      input.authConfig = () => ({
        local: {
          hooks: {
            onUpdate: {
              post: [{ function: 'regular' }, { function: 'failed' }],
              postSync: [{ function: 'sync1' }, { function: 'sync2' }],
            },
          },
        },
      });
      const regular = Promise.withResolvers<void>();
      const background = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const retain = sinon.spy();
      input.retainFollowup = retain;
      const events: string[] = [];
      hooks.set('regular', () => {
        events.push('regular');
        return regular.promise;
      });
      hooks.set('failed', () => Promise.reject(new Error('regular failure')));
      hooks.set('sync1', () => {
        events.push('sync1');
        return 'next';
      });
      hooks.set('sync2', (_user, _options, previous) => {
        events.push(String(previous));
        started.resolve();
        return background.promise;
      });
      sinon.stub(accounts, 'resolveLinkedUserCandidate').resolves(account);
      let issued = false;
      const login = accounts.authenticateLocal('test', 'example').then((saved: unknown) => {
        issued = true;
        return saved;
      });
      await started.promise;
      assert.deepEqual(events, ['regular', 'sync1', 'next']);
      assert.equal(issued, false);
      regular.resolve();
      assert.deepEqual(await login, account);
      assert.equal(retain.callCount, 1);
      background.reject(new Error('background failure'));
      await retain.firstCall.args[0];
    });
  });

  describe('triggerPostSaveSyncTriggers', function () {
    it('should return response when no hooks configured', async function () {
      const user = { username: 'test' };
      const config = {};
      const response = { message: 'original' };

      const result = await UsersService.input.accounts.triggerPostSaveSyncTriggers(user, config, 'onUpdate', response);

      expect(result).to.deep.equal(response);
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = UsersService;

      expect(exported).to.have.property('hasRole');
      expect(exported).not.to.have.property('bootstrap');
      expect(bootstrapDefaultAdministrator).to.be.a('function');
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
      const safeContext = { ip: '127.0.0.1', headers: {}, rawHeaders: ['Host', 'localhost:1500'] };
      expect(result.records[2].parsedAdditionalContext).to.deep.equal(safeContext);
      expect(result.records[2].rawAdditionalContext).to.equal(JSON.stringify(safeContext));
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

    it('scopes shared-account history before truncation and omits rows without a trusted brand', async function () {
      configureModelMethod(mockUser.findOne, { id: 'user-1', username: 'testuser' });
      const event = (id: string, context: unknown, time: number) => ({
        id,
        action: 'login',
        user: { id: 'user-1', username: 'testuser' },
        additionalContext: typeof context === 'string' ? context : JSON.stringify(context),
        createdAt: new Date(time).toISOString(),
      });
      mockUserAudit.find
        .onFirstCall()
        .returns(
          createQueryObject([
            event('own', { brandId: 'brand-1' }, 0),
            ...Array.from({ length: 101 }, (_, index) => event(`foreign-${index}`, { brandId: 'brand-2' }, index + 1)),
            event('old', {}, 1000),
            event('invalid', '{broken', 1001),
          ])
        );
      mockUserAudit.find.onSecondCall().returns(createQueryObject([]));
      const result = await UsersService.getUserAudit('user-1', 'brand-1');
      expect(result.records.map((record: Record<string, any>) => record.id)).to.deep.equal(['own']);
      expect(result.summary).to.deep.equal({ returnedCount: 1, truncated: false });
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
