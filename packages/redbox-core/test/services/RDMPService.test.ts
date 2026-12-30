import { stubModule } from '../support/native-module-stubs.js';
import { createRequire } from 'node:module';
import { getIdentityRepositories as identityRepositories } from '../../src/persistence/identity/runtime.js';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);

const collaborators: any = {};
const hooks = new Map<string, unknown>();
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
import { installIdentityRepositoryMock } from '../helpers/identityMock.js';
import * as sinon from 'sinon';
import { of, firstValueFrom } from 'rxjs';
import {
  installRepositoryFixtures,
  restoreRepositoryFixtures,
  createDomainFixture,
  createQueryObject,
  configureModelMethod,
} from './testHelper.js';
import { createSinonStubLogger } from '../logger.test.js';

let expect: Chai.ExpectStatic;

describe('RDMPService', function () {
  let fixture: any;
  let RDMPService: any;
  let mockUser: any;
  let mockCounter: any;

  for (const field of ['onNotifySuccess', 'hooks', 'triggerConfiguration']) {
    it(`rejects an unregistered queued ${field} operation before invoking its parent`, async () => {
      const parent = sinon.stub().returns(of({}));
      hooks.set('email.sendRecordNotification', parent);
      const child = { function: 'removedInstitution.callback' };
      const configuration = {
        function: 'email.sendRecordNotification',
        options: { [field]: field === 'triggerConfiguration' ? child : [child] },
      };
      await assert.rejects(
        async () =>
          RDMPService.queuedTriggerSubscriptionHandler({
            attrs: { data: { oid: 'record', record: {}, triggerConfiguration: configuration, user: {} } },
          }),
        /operation|configuration/i
      );
      assert.equal(parent.callCount, 0);
    });
  }

  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    installIdentityRepositoryMock();
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        record: {
          processRecordCountersLogLevel: 'verbose',
          checkTotalSizeOfFilesInRecordLogLevel: 'verbose',
          maxUploadSize: 1073741824, // 1GB
        },
        queue: {
          serviceName: 'agendaqueueservice',
        },
      },
      log: createSinonStubLogger(sinon),
      collaborators: {
        agendaqueueservice: {
          now: sinon.stub().resolves({}),
        },
      },
    });

    mockUser = {
      find: sinon.stub().returns(createQueryObject([])),
      findOne: sinon.stub().returns(createQueryObject(null)),
    };

    mockCounter = {
      findOrCreate: sinon.stub().returns(createQueryObject([{ id: 'counter-1', name: 'rdmpId', value: 100 }])),
      updateOne: sinon.stub().returns(createQueryObject({ id: 'counter-1', value: 101 })),
    };

    installRepositoryFixtures();
    repositoryFixtures.User = mockUser;
    repositoryFixtures.Counter = mockCounter;
    stubModule(require('../../src/persistence/storage/runtime'), 'getStorageRepositories').returns({
      counters: { incrementGlobal: sinon.stub().resolves(101) },
    });
    repositoryFixtures.RecordType = {
      findOne: sinon.stub(),
    };
    collaborators.RecordsService = {
      getMeta: sinon.stub().resolves({}),
      updateMeta: sinon.stub().resolves({}),
      hasEditAccess: sinon.stub().returns(true),
      hasViewAccess: sinon.stub().returns(true),
    };
    collaborators.BrandingService = {
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
    };
    collaborators.UsersService = {
      hasRole: sinon.stub().returns(false),
      getEffectiveUser: sinon.stub().callsFake((user: unknown) => of(user)),
    };
    collaborators.RolesService = {
      getAdminFromBrand: sinon.stub().returns({ id: 'admin-role', name: 'Admin' }),
    };
    collaborators.WorkflowStepsService = {
      get: sinon.stub().resolves([]),
    };
    collaborators.TranslationService = {
      t: sinon.stub().callsFake((key: string) => key),
      tInter: sinon.stub().callsFake((msg: string, params: any) => msg),
    };
    collaborators.WorkspaceService = {
      addWorkspaceToRecord: sinon.stub().resolves({}),
      removeWorkspaceFromRecord: sinon.stub().resolves({}),
    };

    // Import after mocks are set up
    const { RecordTriggers } = require('../../src/services/RDMPService');
    RDMPService = new RecordTriggers({
      config: fixture.config.record,
      log: fixture.log,
      identities: identityRepositories(),
      counters: { incrementGlobal: async () => 101 },
      get queue() {
        return fixture.collaborators.agendaqueueservice;
      },
      effectiveUser: (user: any) => firstValueFrom(collaborators.UsersService.getEffectiveUser(user)),
      translate: (key: string) => collaborators.TranslationService.t(key),
      interpolate: (...args: any[]) => collaborators.TranslationService.tInter(...args),
      resolveHook: (name: string) => hooks.get(name),
      get workspaces() {
        return collaborators.WorkspaceService;
      },
    });
    RDMPService.queueService = fixture.collaborators.agendaqueueservice;
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete repositoryFixtures.User;
    delete repositoryFixtures.Counter;
    delete repositoryFixtures.RecordType;
    delete collaborators.RecordsService;
    delete collaborators.BrandingService;
    delete collaborators.UsersService;
    delete collaborators.RolesService;
    delete collaborators.WorkflowStepsService;
    delete collaborators.TranslationService;
    delete collaborators.WorkspaceService;
    sinon.restore();
  });

  describe('formatBytes', function () {
    it('should return 0 Bytes for 0', function () {
      const result = (RDMPService as any).formatBytes(0);
      expect(result).to.equal('0 Bytes');
    });

    it('should format bytes correctly', function () {
      const result = (RDMPService as any).formatBytes(500);
      expect(result).to.equal('500 Bytes');
    });

    it('should format kilobytes correctly', function () {
      const result = (RDMPService as any).formatBytes(1024);
      expect(result).to.equal('1 KB');
    });

    it('should format megabytes correctly', function () {
      const result = (RDMPService as any).formatBytes(1048576);
      expect(result).to.equal('1 MB');
    });

    it('should format gigabytes correctly', function () {
      const result = (RDMPService as any).formatBytes(1073741824);
      expect(result).to.equal('1 GB');
    });

    it('should format with custom decimals', function () {
      const result = (RDMPService as any).formatBytes(1536, 1);
      expect(result).to.equal('1.5 KB');
    });

    it('should handle large files (TB)', function () {
      const result = (RDMPService as any).formatBytes(1099511627776);
      expect(result).to.equal('1 TB');
    });
  });

  describe('addEmailToList', function () {
    it('should add email from contributor object', function () {
      const contributor = { email: 'user@test.com', name: 'Test User' };
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(contributor, 'email', emailList);

      expect(emailList).to.include('user@test.com');
    });

    it('should add email and convert to lowercase', function () {
      const contributor = { email: 'User@Test.COM', name: 'Test User' };
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(contributor, 'email', emailList);

      expect(emailList).to.include('user@test.com');
    });

    it('should handle email string directly', function () {
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList('direct@email.com', 'email', emailList);

      expect(emailList).to.include('direct@email.com');
    });

    it('should handle array of emails by taking first', function () {
      const contributor = { email: ['first@test.com', 'second@test.com'] };
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(contributor, 'email', emailList);

      expect(emailList).to.include('first@test.com');
      expect(emailList).to.not.include('second@test.com');
    });

    it('should not add null contributor', function () {
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(null, 'email', emailList);

      expect(emailList).to.be.empty;
    });

    it('should not add empty email', function () {
      const contributor = { email: '', name: 'Test' };
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(contributor, 'email', emailList);

      expect(emailList).to.be.empty;
    });

    it('should preserve case when lowerCaseEmailAddresses is false', function () {
      const contributor = { email: 'User@Test.COM' };
      const emailList: string[] = [];

      (RDMPService as any).addEmailToList(contributor, 'email', emailList, false);

      expect(emailList).to.include('User@Test.COM');
    });
  });

  describe('populateContribList', function () {
    it('should populate email list from contributor properties', function () {
      const record = {
        metadata: {
          contributors: [{ email: 'user1@test.com' }, { email: 'user2@test.com' }],
        },
      };
      const emailList: string[] = [];

      const result = (RDMPService as any).populateContribList(['metadata.contributors'], record, 'email', emailList);

      expect(result).to.include('user1@test.com');
      expect(result).to.include('user2@test.com');
    });

    it('should return unique emails', function () {
      const record = {
        metadata: {
          contributors: [{ email: 'same@test.com' }, { email: 'same@test.com' }],
        },
      };
      const emailList: string[] = [];

      const result = (RDMPService as any).populateContribList(['metadata.contributors'], record, 'email', emailList);

      expect(result).to.have.length(1);
    });

    it('should handle single contributor (not array)', function () {
      const record = {
        metadata: {
          owner: { email: 'owner@test.com' },
        },
      };
      const emailList: string[] = [];

      const result = (RDMPService as any).populateContribList(['metadata.owner'], record, 'email', emailList);

      expect(result).to.include('owner@test.com');
    });

    it('should handle missing contributor property', function () {
      const record = { metadata: {} };
      const emailList: string[] = [];

      const result = (RDMPService as any).populateContribList(['metadata.nonexistent'], record, 'email', emailList);

      expect(result).to.be.empty;
    });
  });

  describe('getContribListByRule', function () {
    it('should filter contributors by rule', function () {
      const record = {
        metadata: {
          contributors: [
            { email: 'editor@test.com', role: 'editor' },
            { email: 'viewer@test.com', role: 'viewer' },
          ],
        },
      };
      const emailList: string[] = [];
      const rule = '<%= role === "editor" %>';

      const result = (RDMPService as any).getContribListByRule(
        ['metadata.contributors'],
        record,
        rule,
        'email',
        emailList
      );

      expect(result).to.include('editor@test.com');
      expect(result).to.not.include('viewer@test.com');
    });

    it('should handle single contributor matching rule', function () {
      const record = {
        metadata: {
          owner: { email: 'owner@test.com', canEdit: true },
        },
      };
      const emailList: string[] = [];
      const rule = '<%= canEdit === true %>';

      const result = (RDMPService as any).getContribListByRule(['metadata.owner'], record, rule, 'email', emailList);

      expect(result).to.include('owner@test.com');
    });

    it('should return empty list when rule matches nothing', function () {
      const record = {
        metadata: {
          contributors: [{ email: 'user@test.com', role: 'viewer' }],
        },
      };
      const emailList: string[] = [];
      const rule = '<%= role === "admin" %>';

      const result = (RDMPService as any).getContribListByRule(
        ['metadata.contributors'],
        record,
        rule,
        'email',
        emailList
      );

      expect(result).to.be.empty;
    });
  });

  describe('filterPending', function () {
    it('should move found users to userList and remove from emails', function () {
      const users = [
        { username: 'user1', email: 'user1@test.com' },
        null,
        { username: 'user2', email: 'user2@test.com' },
      ];
      const userEmails = ['user1@test.com', 'user2@test.com', 'pending@test.com'];
      const userList: string[] = [];

      (RDMPService as any).filterPending(users, userEmails, userList);

      expect(userList).to.include('user1');
      expect(userList).to.include('user2');
      expect(userEmails).to.include('pending@test.com');
      expect(userEmails).to.not.include('user1@test.com');
    });
  });

  describe('processRecordCounters', function () {
    it('should increment global counter', async function () {
      const record = {
        metaMetadata: { brandId: 'brand-1' },
        metadata: {},
      };
      const options = {
        counters: [
          {
            field_name: 'rdmpId',
            strategy: 'global',
            prefix: 'RDMP-',
          },
        ],
      };

      const result = await RDMPService.processRecordCounters('oid-1', record, options, {});

      expect(result.metadata.rdmpId).to.equal('RDMP-101');
    });

    it('should increment field counter', async function () {
      const record = {
        metaMetadata: { brandId: 'brand-1' },
        metadata: { counter: '5' },
      };
      const options = {
        counters: [
          {
            field_name: 'counter',
            strategy: 'field',
            prefix: '',
          },
        ],
      };

      const result = await RDMPService.processRecordCounters('oid-1', record, options, {});

      expect(result.metadata.counter).to.equal('6');
    });

    it('should start field counter at 1 if empty', async function () {
      const record = {
        metaMetadata: { brandId: 'brand-1' },
        metadata: {},
      };
      const options = {
        counters: [
          {
            field_name: 'version',
            strategy: 'field',
            prefix: 'v',
          },
        ],
      };

      const result = await RDMPService.processRecordCounters('oid-1', record, options, {});

      expect(result.metadata.version).to.equal('v1');
    });

    it('should handle template in counter', async function () {
      const record = {
        metaMetadata: { brandId: 'brand-1' },
        metadata: {},
      };
      const options = {
        counters: [
          {
            field_name: 'formattedId',
            strategy: 'field',
            prefix: '',
            template: '<%= newVal.toString().padStart(5, "0") %>',
          },
        ],
      };

      const result = await RDMPService.processRecordCounters('oid-1', record, options, {});

      expect(result.metadata.formattedId).to.equal('00001');
    });
  });

  describe('checkTotalSizeOfFilesInRecord', function () {
    it('should pass when no data locations', function () {
      const record = { metadata: {} };

      const result = RDMPService.checkTotalSizeOfFilesInRecord('oid-1', record, {}, {});

      expect(result).to.deep.equal(record);
    });

    it('should pass when total size is under limit', function () {
      const record = {
        metadata: {
          dataLocations: [
            { type: 'attachment', size: '1000' },
            { type: 'attachment', size: '2000' },
          ],
        },
      };

      const result = RDMPService.checkTotalSizeOfFilesInRecord('oid-1', record, {}, {});

      expect(result).to.deep.equal(record);
    });

    it('should throw when total size exceeds limit', function () {
      fixture.config.record.maxUploadSize = 1000;

      const record = {
        metadata: {
          dataLocations: [
            { type: 'attachment', size: '600' },
            { type: 'attachment', size: '600' },
          ],
        },
      };

      expect(() => {
        RDMPService.checkTotalSizeOfFilesInRecord('oid-1', record, {}, {});
      }).to.throw();
    });

    it('should use custom error message code', function () {
      fixture.config.record.maxUploadSize = 1000;

      const record = {
        metadata: {
          dataLocations: [{ type: 'attachment', size: '2000' }],
        },
      };
      const options = {
        maxUploadSizeMessageCode: 'custom-error-key',
        replaceOrAppend: 'replace',
      };

      expect(() => {
        RDMPService.checkTotalSizeOfFilesInRecord('oid-1', record, options, {});
      }).to.throw();

      expect(collaborators.TranslationService.t.calledWith('custom-error-key')).to.be.true;
    });

    it('should skip records with no attachments', function () {
      const record = {
        metadata: {
          dataLocations: [{ type: 'url', size: '999999' }],
        },
      };

      // Should not throw because there are no attachments
      const result = RDMPService.checkTotalSizeOfFilesInRecord('oid-1', record, {}, {});
      expect(result).to.exist;
    });
  });

  describe('stripUserBasedPermissions', function () {
    it('should strip edit permissions', async function () {
      const record: any = {
        authorization: {
          edit: ['user1', 'user2'],
          editPending: ['pending@test.com'],
        },
      };
      const options = { permissionTypes: 'edit' };

      // Mock metTriggerCondition to return true
      sinon.stub(RDMPService, 'metTriggerCondition').returns('true');

      const result: any = await firstValueFrom(RDMPService.stripUserBasedPermissions('oid-1', record, options, {}));

      expect(result.authorization.edit).to.be.empty;
      expect(result.authorization.editPending).to.be.empty;
      expect(result.authorization.stored.edit).to.deep.equal(['user1', 'user2']);
    });

    it('should strip both view and edit permissions', async function () {
      const record: any = {
        authorization: {
          edit: ['editor'],
          view: ['viewer'],
          editPending: [],
          viewPending: [],
        },
      };
      const options = { permissionTypes: 'view&edit' };

      sinon.stub(RDMPService, 'metTriggerCondition').returns('true');

      const result: any = await firstValueFrom(RDMPService.stripUserBasedPermissions('oid-1', record, options, {}));

      expect(result.authorization.edit).to.be.empty;
      expect(result.authorization.view).to.be.empty;
    });
  });

  describe('restoreUserBasedPermissions', function () {
    it('should restore stored permissions', async function () {
      const record: any = {
        authorization: {
          edit: [],
          view: [],
          stored: {
            edit: ['user1', 'user2'],
            view: ['viewer1'],
          },
        },
      };
      const options = {};

      sinon.stub(RDMPService, 'metTriggerCondition').returns('true');

      const result: any = await firstValueFrom(RDMPService.restoreUserBasedPermissions('oid-1', record, options, {}));

      expect(result.authorization.edit).to.deep.equal(['user1', 'user2']);
      expect(result.authorization.view).to.deep.equal(['viewer1']);
      expect(result.authorization.stored).to.be.undefined;
    });

    it('should restore pending permissions', async function () {
      const record: any = {
        authorization: {
          edit: [],
          view: [],
          editPending: [],
          viewPending: [],
          stored: {
            edit: ['user1'],
            view: ['viewer1'],
            editPending: ['pending-edit@test.com'],
            viewPending: ['pending-view@test.com'],
          },
        },
      };
      const options = {};

      sinon.stub(RDMPService, 'metTriggerCondition').returns('true');

      const result: any = await firstValueFrom(RDMPService.restoreUserBasedPermissions('oid-1', record, options, {}));

      expect(result.authorization.editPending).to.deep.equal(['pending-edit@test.com']);
      expect(result.authorization.viewPending).to.deep.equal(['pending-view@test.com']);
    });
  });

  describe('runTemplates', function () {
    it('should run templates and set field values', async function () {
      const record: any = {
        metadata: { title: 'Test Title' },
      };
      const options = {
        templates: [
          {
            field: 'metadata.description',
            template: 'Record: <%= record.metadata.title %>',
          },
        ],
      };

      const result: any = await firstValueFrom(RDMPService.runTemplates('oid-1', record, options, {}));

      expect(result.metadata.description).to.equal('Record: Test Title');
    });

    it('should handle multiple templates', async function () {
      const record: any = {
        metadata: { name: 'Test' },
      };
      const options = {
        templates: [
          { field: 'metadata.field1', template: 'Value1: <%= record.metadata.name %>' },
          { field: 'metadata.field2', template: 'Value2: <%= record.metadata.name %>' },
        ],
      };

      const result: any = await firstValueFrom(RDMPService.runTemplates('oid-1', record, options, {}));

      expect(result.metadata.field1).to.equal('Value1: Test');
      expect(result.metadata.field2).to.equal('Value2: Test');
    });

    it('should parse JSON when parseObject is true', async function () {
      const record: any = { metadata: {} };
      const options = {
        parseObject: true,
        templates: [
          {
            field: 'metadata.config',
            template: '{"enabled": true, "count": 5}',
          },
        ],
      };

      const result: any = await firstValueFrom(RDMPService.runTemplates('oid-1', record, options, {}));

      expect(result.metadata.config).to.deep.equal({ enabled: true, count: 5 });
    });

    it('should throw error for invalid template', async function () {
      const record = { metadata: {} };
      const options = {
        templates: [
          {
            field: 'metadata.test',
            template: '<%= invalidVariable.property %>',
          },
        ],
      };

      try {
        await firstValueFrom(RDMPService.runTemplates('oid-1', record, options, {}));
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).to.exist;
      }
    });
  });

  describe('addWorkspaceToRecord', function () {
    it('should add workspace to record', async function () {
      const workspaceData = {
        metadata: { rdmpOid: 'rdmp-123' },
      };
      const response = {};
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      const result = await RDMPService.addWorkspaceToRecord('ws-1', workspaceData, {}, user, response);

      expect(collaborators.WorkspaceService.addWorkspaceToRecord.calledWith('rdmp-123', 'ws-1')).to.be.true;
      expect(collaborators.WorkspaceService.addWorkspaceToRecord.firstCall.args[4]).to.equal(user);
      expect(response).to.have.property('workspaceOid', 'ws-1');
    });

    it('should return workspace data when no rdmpOid', async function () {
      const workspaceData = {
        metadata: {},
      };
      const response = {};

      const result = await RDMPService.addWorkspaceToRecord('ws-1', workspaceData, {}, {}, response);

      expect(collaborators.WorkspaceService.addWorkspaceToRecord.called).to.be.false;
      expect(result).to.deep.equal(workspaceData);
    });

    it('should use custom rdmpOidField', async function () {
      const workspaceData = {
        metadata: { customRdmpField: 'rdmp-custom' },
      };
      const options = { rdmpOidField: 'customRdmpField' };
      const response = {};
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      await RDMPService.addWorkspaceToRecord('ws-1', workspaceData, options, user, response);

      expect(collaborators.WorkspaceService.addWorkspaceToRecord.calledWith('rdmp-custom', 'ws-1')).to.be.true;
      expect(collaborators.WorkspaceService.addWorkspaceToRecord.firstCall.args[4]).to.equal(user);
    });
  });

  describe('removeWorkspaceFromRecord', function () {
    it('should remove workspace from record', async function () {
      const workspaceData = {
        metadata: { rdmpOid: 'rdmp-123' },
      };
      const response = {};
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      const result = await RDMPService.removeWorkspaceFromRecord('ws-1', workspaceData, {}, user, response);

      expect(collaborators.WorkspaceService.removeWorkspaceFromRecord.calledWith('rdmp-123', 'ws-1')).to.be.true;
      expect(collaborators.WorkspaceService.removeWorkspaceFromRecord.firstCall.args[4]).to.equal(user);
      expect(response).to.have.property('workspaceOid', 'ws-1');
    });

    it('should return workspace data when no rdmpOid', async function () {
      const workspaceData = {
        metadata: {},
      };
      const response = {};

      const result = await RDMPService.removeWorkspaceFromRecord('ws-1', workspaceData, {}, {}, response);

      expect(collaborators.WorkspaceService.removeWorkspaceFromRecord.called).to.be.false;
      expect(result).to.deep.equal(workspaceData);
    });
  });

  describe('queueTriggerCall', function () {
    it('records enqueue success only after persistence and only once across subscribers', async function () {
      const diagnostics = sinon.spy(RDMPService, 'updateChronicle');
      let finish!: (value: unknown) => void;
      fixture.collaborators.agendaqueueservice.now.returns(new Promise(resolve => (finish = resolve)));
      const record = { metaMetadata: {} };
      const result = RDMPService.queueTriggerCall('one', record, { jobName: 'pdf' }, {});
      expect(diagnostics.called).to.equal(false);
      const first = firstValueFrom(result);
      const second = firstValueFrom(result);
      await new Promise(resolve => setImmediate(resolve));
      expect(diagnostics.args.map(args => args[0].rdmpTriggerPhase)).to.deep.equal(['enqueueing']);
      finish(undefined);
      await Promise.all([first, second]);
      expect(diagnostics.args.map(args => args[0].rdmpTriggerPhase)).to.deep.equal(['enqueueing', 'enqueued']);
    });

    it('records a failed enqueue without claiming success', async function () {
      const diagnostics = sinon.spy(RDMPService, 'updateChronicle');
      const failure = new Error('queue persistence failed');
      fixture.collaborators.agendaqueueservice.now.rejects(failure);
      const result = RDMPService.queueTriggerCall('one', { metaMetadata: {} }, { jobName: 'pdf' }, {});
      expect(
        await firstValueFrom(result).then(
          () => undefined,
          err => err
        )
      ).to.equal(failure);
      expect(diagnostics.args.map(args => args[0].rdmpTriggerPhase)).to.deep.equal(['enqueueing', 'enqueue-failed']);
      expect(diagnostics.lastCall.args[1]).to.deep.equal([failure]);
    });

    it('durably submits multiple bootstrap requests without waiting for ready', async function () {
      RDMPService.queueService = undefined;
      const first = { metaMetadata: {}, metadata: { title: 'first' } };
      const second = { metaMetadata: {}, metadata: { title: 'second' } };
      const options = { jobName: 'pdf', triggerConfiguration: { function: 'PDFService.createPDF' } };
      const one = RDMPService.queueTriggerCall('one', first, options, { username: 'admin' });
      const two = RDMPService.queueTriggerCall('two', second, options, {});
      const results = await Promise.all([firstValueFrom(one), firstValueFrom(two), firstValueFrom(one)]);
      expect(results).to.deep.equal([first, second, first]);
      expect(fixture.collaborators.agendaqueueservice.now.callCount).to.equal(2);
      expect(fixture.collaborators.agendaqueueservice.now.firstCall.args).to.deep.equal([
        'pdf',
        {
          oid: 'one',
          record: first,
          triggerConfiguration: options.triggerConfiguration,
          user: { username: 'admin' },
        },
      ]);
    });

    it('completes only after persistence, independently of job processing', async function () {
      let persist!: (value: unknown) => void;
      fixture.collaborators.agendaqueueservice.now.returns(new Promise(resolve => (persist = resolve)));
      const record = { metaMetadata: {}, metadata: {} };
      let completed = false;
      const result = firstValueFrom(RDMPService.queueTriggerCall('one', record, { jobName: 'pdf' }, {})).then(value => {
        completed = true;
        return value;
      });
      await Promise.resolve();
      expect(completed).to.equal(false);
      persist({ id: 'durable-job' });
      expect(await result).to.equal(record);
    });

    it('reports enqueue rejection to every subscriber and retries only on a new request', async function () {
      const failure = new Error('queue unavailable');
      fixture.collaborators.agendaqueueservice.now.onFirstCall().rejects(failure);
      const record = { metaMetadata: {}, metadata: {} };
      const result = RDMPService.queueTriggerCall('one', record, { jobName: 'pdf' }, {});
      for (let i = 0; i < 2; i++) {
        const error = await firstValueFrom(result).then(
          () => null,
          error => error
        );
        expect(error).to.equal(failure);
      }
      expect(fixture.collaborators.agendaqueueservice.now.callCount).to.equal(1);
      expect(await firstValueFrom(RDMPService.queueTriggerCall('one', record, { jobName: 'pdf' }, {}))).to.equal(
        record
      );
      expect(fixture.collaborators.agendaqueueservice.now.callCount).to.equal(2);
    });

    it('reports synchronous enqueue errors through the Observable', async function () {
      const failure = new Error('bad job configuration');
      fixture.collaborators.agendaqueueservice.now.throws(failure);
      const result = RDMPService.queueTriggerCall('one', { metaMetadata: {} }, { jobName: 'bad' }, {});
      expect(
        await firstValueFrom(result).then(
          () => null,
          error => error
        )
      ).to.equal(failure);
    });

    it('reports a missing configured queue as an Observable error', async function () {
      RDMPService.queueService = undefined;
      delete fixture.collaborators.agendaqueueservice;
      const result = RDMPService.queueTriggerCall('one', { metaMetadata: {} }, { jobName: 'pdf' }, {});
      const error = await firstValueFrom(result).then(
        () => null,
        error => error
      );
      expect(error.message).to.equal('Record trigger queue is unavailable.');
    });

    it('does not resolve the queue for an unmet condition', async function () {
      RDMPService.queueService = undefined;
      delete fixture.collaborators.agendaqueueservice;
      sinon.stub(RDMPService, 'metTriggerCondition').returns('false');
      const record = { metaMetadata: {} };
      expect(
        await firstValueFrom(RDMPService.queueTriggerCall('one', record, { triggerCondition: 'false' }, {}))
      ).to.equal(record);
    });
    it('should queue trigger when no condition', async function () {
      const record = { metadata: {} };
      const options = {
        jobName: 'testJob',
        triggerConfiguration: { function: 'testFn' },
      };

      const result = await firstValueFrom(RDMPService.queueTriggerCall('oid-1', record, options, {}));

      expect(fixture.collaborators.agendaqueueservice.now.calledWith('testJob')).to.be.true;
      expect(result).to.deep.equal(record);
    });

    it('should queue trigger when condition is met', async function () {
      const record = { metadata: {} };
      const options = {
        jobName: 'testJob',
        triggerConfiguration: {},
        triggerCondition: 'true',
      };

      sinon.stub(RDMPService, 'metTriggerCondition').returns('true');

      const result = await firstValueFrom(RDMPService.queueTriggerCall('oid-1', record, options, {}));

      expect(fixture.collaborators.agendaqueueservice.now.called).to.be.true;
    });
  });

  describe('assignPermissions', function () {
    it('keeps submitted grants alongside creator, resolved and pending contributor permissions when requested', async function () {
      sinon
        .stub(RDMPService, 'findPermissionUser')
        .callsFake((email: unknown) => of(email === 'known@example.test' ? { username: 'known', email } : null));
      const record = {
        metaMetadata: { createdBy: 'creator' },
        metadata: { contributors: [{ email: 'known@example.test' }, { email: 'pending@example.test' }] },
        authorization: {
          edit: ['known', 'explicit-editor'],
          view: 'explicit-viewer',
          editPending: ['explicit-editor@example.test'],
          viewPending: ['pending@example.test'],
        },
      };
      const options = {
        emailProperty: 'email',
        recordCreatorPermissions: 'view&edit',
        editContributorProperties: ['metadata.contributors'],
        viewContributorProperties: ['metadata.contributors'],
      };
      const enabled = await firstValueFrom<typeof record>(
        RDMPService.assignPermissions('example', structuredClone(record), {
          ...options,
          preserveSubmittedGrants: true,
        })
      );
      expect(enabled.authorization.edit).to.have.members(['explicit-editor', 'known', 'creator']);
      expect(enabled.authorization.view).to.have.members(['explicit-viewer', 'known', 'creator']);
      expect(enabled.authorization.editPending).to.have.members([
        'explicit-editor@example.test',
        'pending@example.test',
      ]);
      expect(enabled.authorization.viewPending).to.deep.equal(['pending@example.test']);
      const disabled = await firstValueFrom<typeof record>(
        RDMPService.assignPermissions('example', structuredClone(record), options)
      );
      expect(disabled.authorization.edit).to.have.members(['known', 'creator']);
      expect(disabled.authorization.view).to.have.members(['known', 'creator']);
    });

    it('should return record when trigger condition not met', async function () {
      const record = {
        metadata: {},
        authorization: {},
      };
      const options = {
        triggerCondition: 'false',
      };

      sinon.stub(RDMPService, 'metTriggerCondition').returns('false');

      const result = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result).to.deep.equal(record);
    });

    it('should assign both owner permissions when there are no contributors', async function () {
      const record: any = {
        metaMetadata: { createdBy: 'creator' },
        metadata: {},
        authorization: {},
      };
      const options = {
        recordCreatorPermissions: 'view&edit',
      };

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['creator']);
      expect(result.authorization.view).to.deep.equal(['creator']);
      expect(result.authorization.editPending).to.deep.equal([]);
      expect(result.authorization.viewPending).to.deep.equal([]);
      expect(mockUser.find.called).to.be.false;
    });

    it('should assign only the configured owner permission when there are no contributors', async function () {
      const record: any = {
        metaMetadata: { createdBy: 'creator' },
        metadata: {},
        authorization: {},
      };
      const options = {
        recordCreatorPermissions: 'view',
      };

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.be.undefined;
      expect(result.authorization.view).to.deep.equal(['creator']);
      expect(result.authorization.viewPending).to.deep.equal([]);
    });

    it('should assign permissions based on contributor properties', async function () {
      const record = {
        metadata: {
          editors: [{ email: 'editor@test.com' }],
          viewers: [{ email: 'viewer@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        viewContributorProperties: ['metadata.viewers'],
        emailProperty: 'email',
        recordCreatorPermissions: 'view&edit',
      };

      // Mock user lookups
      mockUser.find.onFirstCall().returns(createQueryObject([{ username: 'editorUser', email: 'editor@test.com' }]));
      mockUser.find.onSecondCall().returns(createQueryObject([{ username: 'viewerUser', email: 'viewer@test.com' }]));

      const result = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result).to.exist;
    });

    it('should resolve linked aliases to their effective primary usernames before assigning permissions', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'alias@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };

      configureModelMethod(mockUser.find, [
        { username: 'alias-user', email: 'alias@test.com', linkedPrimaryUserId: 'primary-1' },
      ]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .returns(of({ username: 'primary-user', email: 'alias@test.com' }));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.include('primary-user');
      expect(result.authorization.edit).to.not.include('alias-user');
    });

    it('should assign linked users when duplicate email matches resolve to one effective user', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'duplicate@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };
      const primaryUser = { username: 'primary-user', email: 'duplicate@test.com' };

      configureModelMethod(mockUser.find, [
        { username: 'alias-user', email: 'duplicate@test.com', linkedPrimaryUserId: 'primary-1' },
        primaryUser,
      ]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of(primaryUser))
        .onSecondCall()
        .returns(of(primaryUser));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['primary-user', 'creator']);
      expect(result.authorization.editPending).to.deep.equal([]);
    });

    it('should leave permissions pending when duplicate email matches are not linked', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'duplicate@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };

      configureModelMethod(mockUser.find, [
        { username: 'first-user', email: 'duplicate@test.com' },
        { username: 'second-user', email: 'duplicate@test.com' },
      ]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of({ username: 'first-user', email: 'duplicate@test.com' }))
        .onSecondCall()
        .returns(of({ username: 'second-user', email: 'duplicate@test.com' }));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['creator']);
      expect(result.authorization.editPending).to.deep.equal(['duplicate@test.com']);
    });

    it('should assign one permission when unlinked duplicate email matches have the same username', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'duplicate@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };
      const duplicateUser = { username: 'duplicate@test.com', email: 'duplicate@test.com' };

      configureModelMethod(mockUser.find, [duplicateUser, { ...duplicateUser }]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of(duplicateUser))
        .onSecondCall()
        .returns(of({ ...duplicateUser }));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['duplicate@test.com', 'creator']);
      expect(result.authorization.editPending).to.deep.equal([]);
    });

    it('should assign one permission when linked duplicate email matches have the same username', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'duplicate@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };
      const duplicateUser = { username: 'duplicate@test.com', email: 'duplicate@test.com' };

      configureModelMethod(mockUser.find, [{ ...duplicateUser, linkedPrimaryUserId: 'primary-1' }, duplicateUser]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of(duplicateUser))
        .onSecondCall()
        .returns(of(duplicateUser));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['duplicate@test.com', 'creator']);
      expect(result.authorization.editPending).to.deep.equal([]);
    });

    it('should short-circuit view resolution when there are no view contributors', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'editor@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        emailProperty: 'email',
        recordCreatorPermissions: 'edit',
      };

      configureModelMethod(mockUser.find, [{ username: 'editor-user', email: 'editor@test.com' }]);
      const getEffectiveUserStub = sinon.stub().returns(of({ username: 'editor-user', email: 'editor@test.com' }));
      collaborators.UsersService.getEffectiveUser = getEffectiveUserStub;

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(getEffectiveUserStub.calledOnce).to.be.true;
      expect(result.authorization.edit).to.deep.equal(['editor-user', 'creator']);
      expect(result.authorization.view).to.deep.equal([]);
    });

    it('should keep assigning permissions when effective user lookups fail and dedupe creator usernames', async function () {
      const record: any = {
        metadata: {
          editors: [{ email: 'creator@test.com' }],
          viewers: [{ email: 'viewer@test.com' }],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        editContributorProperties: ['metadata.editors'],
        viewContributorProperties: ['metadata.viewers'],
        emailProperty: 'email',
        recordCreatorPermissions: 'view&edit',
      };

      mockUser.find.onFirstCall().returns(createQueryObject([{ username: 'creator', email: 'creator@test.com' }]));
      mockUser.find.onSecondCall().returns(createQueryObject([{ username: 'viewer-user', email: 'viewer@test.com' }]));
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of({ username: 'creator', email: 'creator@test.com' }))
        .onSecondCall()
        .throws(new Error('lookup failed'));

      const result: any = await firstValueFrom(RDMPService.assignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['creator']);
      expect(result.authorization.view).to.deep.equal(['viewer-user', 'creator']);
    });
  });

  describe('complexAssignPermissions', function () {
    it('should return record when trigger condition not met', async function () {
      const record = {
        metadata: {},
        authorization: {},
      };
      const options = {
        triggerCondition: 'false',
      };

      sinon.stub(RDMPService, 'metTriggerCondition').returns('false');

      const result = await firstValueFrom(RDMPService.complexAssignPermissions('oid-1', record, options));

      expect(result).to.deep.equal(record);
    });

    it('should assign permissions based on rules', async function () {
      const record = {
        metadata: {
          contributors: [
            { email: 'editor@test.com', role: 'editor' },
            { email: 'viewer@test.com', role: 'viewer' },
          ],
        },
        metaMetadata: { createdBy: 'creator' },
        authorization: {},
      };
      const options = {
        userProperties: ['metadata.contributors'],
        editPermissionRule: '<%= role === "editor" %>',
        viewPermissionRule: '<%= role === "viewer" %>',
        emailProperty: 'email',
      };

      const result = await firstValueFrom(RDMPService.complexAssignPermissions('oid-1', record, options));

      expect(result).to.exist;
    });

    it('should assign linked users when duplicate email matches resolve to one effective user', async function () {
      const record: any = {
        metadata: {
          contributors: [{ email: 'duplicate@test.com', role: 'editor' }],
        },
        authorization: {},
      };
      const options = {
        userProperties: ['metadata.contributors'],
        editPermissionRule: '<%= role === "editor" %>',
        viewPermissionRule: '<%= false %>',
        emailProperty: 'email',
      };
      const primaryUser = { username: 'primary-user', email: 'duplicate@test.com' };

      configureModelMethod(mockUser.find, [
        { username: 'alias-user', email: 'duplicate@test.com', linkedPrimaryUserId: 'primary-1' },
        primaryUser,
      ]);
      collaborators.UsersService.getEffectiveUser = sinon
        .stub()
        .onFirstCall()
        .returns(of(primaryUser))
        .onSecondCall()
        .returns(of(primaryUser));

      const result: any = await firstValueFrom(RDMPService.complexAssignPermissions('oid-1', record, options));

      expect(result.authorization.edit).to.deep.equal(['primary-user']);
      expect(result.authorization.editPending).to.deep.equal([]);
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = RDMPService;

      expect(exported).to.have.property('assignPermissions');
      expect(exported).to.have.property('complexAssignPermissions');
      expect(exported).to.have.property('processRecordCounters');
      expect(exported).to.have.property('stripUserBasedPermissions');
      expect(exported).to.have.property('restoreUserBasedPermissions');
      expect(exported).to.have.property('runTemplates');
      expect(exported).to.have.property('addWorkspaceToRecord');
      expect(exported).to.have.property('removeWorkspaceFromRecord');
      expect(exported).to.have.property('queueTriggerCall');
      expect(exported).to.have.property('queuedTriggerSubscriptionHandler');
      expect(exported).to.have.property('checkTotalSizeOfFilesInRecord');
    });
  });
});
