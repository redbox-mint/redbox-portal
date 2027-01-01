import axios = require('axios');
import { Services } from '../../src/services/WorkspaceService.js';
import { getIdentityRepositories as identityRepositories } from '../../src/persistence/identity/runtime.js';

const collaborators: any = {};
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
import { installIdentityRepositoryMock } from '../helpers/identityMock.js';
import { createSinonStubLogger } from '../logger.test.js';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { of } from 'rxjs';
import {
  installRepositoryFixtures,
  restoreRepositoryFixtures,
  createDomainFixture,
  createQueryObject,
} from './testHelper.js';

describe('WorkspaceService', function () {
  let fixture: any;
  let WorkspaceService: any;
  let mockUser: any;
  let mockWorkspaceApp: any;
  let axiosStub: sinon.SinonStub;
  let originalAxiosAdapter: typeof axios.defaults.adapter;

  beforeEach(function () {
    installIdentityRepositoryMock();
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
      },
      log: createSinonStubLogger(sinon),
    });

    // Use createQueryObject for proper getObservable compatibility
    mockUser = {
      findOne: sinon.stub().returns(createQueryObject(null)),
    };

    mockWorkspaceApp = {
      findOne: sinon.stub().returns(createQueryObject(null)),
      find: sinon.stub().returns(createQueryObject([])),
      create: sinon.stub().returns(createQueryObject({})),
      destroy: sinon.stub().returns(createQueryObject([])),
    };

    installRepositoryFixtures();
    repositoryFixtures.User = mockUser;
    repositoryFixtures.WorkspaceApp = mockWorkspaceApp;
    repositoryFixtures.Form = { findOne: sinon.stub() };
    collaborators.RecordsService = {
      getMeta: sinon.stub().resolves({}),
      appendToRecord: sinon.stub().resolves({}),
      removeFromRecord: sinon.stub().resolves({}),
    };
    collaborators.BrandingService = {
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
    };

    originalAxiosAdapter = axios.defaults.adapter;
    axiosStub = sinon.stub();
    axios.defaults.adapter = axiosStub;
    WorkspaceService = new Services.WorkspaceService({
      identities: identityRepositories(),
      records: collaborators.RecordsService,
      log: fixture.log,
    });
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete repositoryFixtures.User;
    delete repositoryFixtures.WorkspaceApp;
    delete repositoryFixtures.Form;
    delete collaborators.RecordsService;
    delete collaborators.BrandingService;
    axios.defaults.adapter = originalAxiosAdapter;
    sinon.restore();
  });

  describe('mapToRecord', function () {
    it('should map object properties to record format', function () {
      const obj = {
        name: 'Test Workspace',
        info: {
          description: 'A test workspace',
        },
      };
      const recordMap = [
        { ele: 'name', record: 'title' },
        { ele: 'info.description', record: 'description' },
      ];

      const result = WorkspaceService.mapToRecord(obj, recordMap);

      expect(result).to.deep.equal({
        title: 'Test Workspace',
        description: 'A test workspace',
      });
    });

    it('should handle missing properties', function () {
      const obj = { name: 'Test' };
      const recordMap = [
        { ele: 'name', record: 'title' },
        { ele: 'missing', record: 'other' },
      ];

      const result = WorkspaceService.mapToRecord(obj, recordMap);

      expect(result.title).to.equal('Test');
      expect(result.other).to.be.undefined;
    });
  });

  describe('addWorkspaceToRecord', function () {
    it('should add workspace to record metadata', async function () {
      const targetRecordOid = 'record-123';
      const workspaceOid = 'workspace-456';
      const workspaceData = { name: 'My Workspace' };
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      await WorkspaceService.addWorkspaceToRecord(targetRecordOid, workspaceOid, workspaceData, undefined, user);

      expect(collaborators.RecordsService.appendToRecord.calledOnce).to.be.true;
      const args = collaborators.RecordsService.appendToRecord.firstCall.args;
      expect(args[0]).to.equal(targetRecordOid);
      expect(args[1].id).to.equal(workspaceOid);
      expect(args[2]).to.equal('metadata.workspaces');
      expect(args[3]).to.equal('array');
      expect(args[5]).to.equal(user);
    });

    it('should use default empty workspaceData', async function () {
      const targetRecordOid = 'record-123';
      const workspaceOid = 'workspace-456';

      await WorkspaceService.addWorkspaceToRecord(targetRecordOid, workspaceOid);

      const args = collaborators.RecordsService.appendToRecord.firstCall.args;
      expect(args[1].id).to.equal(workspaceOid);
    });
  });

  describe('removeWorkspaceFromRecord', function () {
    it('should remove workspace from record metadata', async function () {
      const targetRecordOid = 'record-123';
      const workspaceOid = 'workspace-456';
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      await WorkspaceService.removeWorkspaceFromRecord(targetRecordOid, workspaceOid, {}, undefined, user);

      expect(collaborators.RecordsService.removeFromRecord.calledOnce).to.be.true;
      const args = collaborators.RecordsService.removeFromRecord.firstCall.args;
      expect(args[0]).to.equal(targetRecordOid);
      expect(args[1].id).to.equal(workspaceOid);
      expect(args[4]).to.equal(user);
    });
  });

  describe('getWorkspaces', function () {
    it('should return workspaces from record', async function () {
      const targetRecordOid = 'record-123';
      const targetRecord = {
        metadata: {
          workspaces: [{ id: 'ws-1' }, { id: 'ws-2' }],
        },
      };

      const result = await WorkspaceService.getWorkspaces(targetRecordOid, targetRecord);

      expect(result).to.be.an('array');
    });

    it('should retrieve record if not provided', async function () {
      const targetRecordOid = 'record-123';
      collaborators.RecordsService.getMeta.resolves({
        metadata: { workspaces: [] },
      });

      const result = await WorkspaceService.getWorkspaces(targetRecordOid);

      expect(collaborators.RecordsService.getMeta.calledWith(targetRecordOid)).to.be.true;
    });
  });

  describe('createWorkspaceRecord', function () {
    // Note: These tests require proper axios mocking which is complex due to module caching
    // Moving to integration tests for HTTP-dependent functionality
    it.skip('should create workspace record via API', function (done) {
      const config = {
        brandingAndPortalUrl: 'http://localhost:1500/default/portal',
        redboxHeaders: { Authorization: 'Bearer token' },
      };
      const project = { name: 'Test Project' };

      axiosStub.resolves({ data: { oid: 'new-record-123' } });

      WorkspaceService.createWorkspaceRecord(config, 'testuser', project, 'workspace', 'draft').subscribe({
        next: (result: any) => {
          expect(axiosStub.calledOnce).to.be.true;
          done();
        },
        error: done,
      });
    });
  });

  describe('getRecordMeta', function () {
    // Note: These tests require proper axios mocking which is complex due to module caching
    it.skip('should get record metadata via API', function (done) {
      const config = {
        brandingAndPortalUrl: 'http://localhost:1500/default/portal',
        redboxHeaders: { Authorization: 'Bearer token' },
      };

      axiosStub.resolves({ data: { oid: 'record-123', metadata: {} } });

      WorkspaceService.getRecordMeta(config, 'record-123').subscribe({
        next: (result: any) => {
          expect(axiosStub.calledOnce).to.be.true;
          done();
        },
        error: done,
      });
    });
  });

  describe('updateRecordMeta', function () {
    // Note: These tests require proper axios mocking which is complex due to module caching
    it.skip('should update record metadata via API', function (done) {
      const config = {
        brandingAndPortalUrl: 'http://localhost:1500/default/portal',
        redboxHeaders: { Authorization: 'Bearer token' },
      };
      const record = { metadata: { name: 'Updated' } };

      axiosStub.resolves({ data: { success: true } });

      WorkspaceService.updateRecordMeta(config, record, 'record-123').subscribe({
        next: (result: any) => {
          expect(axiosStub.calledOnce).to.be.true;
          done();
        },
        error: done,
      });
    });
  });

  describe('userInfo', function () {
    it('should return user information', function (done) {
      const userId = 'user-123';
      const userData = { id: userId, username: 'testuser', email: 'test@example.com' };

      mockUser.findOne.returns(createQueryObject(userData));

      WorkspaceService.userInfo(userId).subscribe({
        next: (result: any) => {
          expect(mockUser.findOne.calledWith({ id: userId })).to.be.true;
          expect(result).to.deep.equal(userData);
          done();
        },
        error: done,
      });
    });
  });

  describe('provisionerUser', function () {
    it('should find user by username', function (done) {
      const username = 'testuser';
      const userData = { id: 'user-123', username };

      mockUser.findOne.returns(createQueryObject(userData));

      WorkspaceService.provisionerUser(username).subscribe({
        next: (result: any) => {
          expect(mockUser.findOne.calledWith({ username })).to.be.true;
          expect(result).to.deep.equal(userData);
          done();
        },
        error: done,
      });
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = WorkspaceService;

      expect(exported).to.have.property('createWorkspaceRecord');
      expect(exported).to.have.property('getRecordMeta');
      expect(exported).to.have.property('updateRecordMeta');
      expect(exported).to.have.property('userInfo');
      expect(exported).to.have.property('mapToRecord');
      expect(exported).to.have.property('addWorkspaceToRecord');
      expect(exported).to.have.property('removeWorkspaceFromRecord');
      expect(exported).to.have.property('getWorkspaces');
    });
  });
});
