import { expect } from 'chai';
import * as sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import { createSinonStubLogger } from '../logger.test';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { Services } from '../../src/workspaces/Workspaces';

describe('WorkspaceService', function () {
  const config = {
    brandingAndPortalUrl: 'https://workspace.invalid/default/portal',
    redboxHeaders: { Authorization: 'Bearer token' },
  };
  let WorkspaceService: Services.WorkspaceService;
  let records: ReturnType<typeof recordStubs>;
  let one: sinon.SinonStub;

  function recordStubs() {
    return {
      getMeta: sinon.stub().resolves({}),
      appendToRecord: sinon.stub().resolves({}),
      removeFromRecord: sinon.stub().resolves({}),
    };
  }

  beforeEach(function () {
    records = recordStubs();
    one = sinon.stub();
    WorkspaceService = new Services.WorkspaceService({
      identities: { one, update: sinon.stub(), remove: sinon.stub(), findOrCreateWorkspace: sinon.stub() },
      records, log: createSinonStubLogger(sinon),
    });
  });

  afterEach(() => { sinon.restore(); });

  function captureRequest(data: unknown) {
    const adapter = sinon.stub().callsFake(async (request: InternalAxiosRequestConfig) => ({
      data, status: 200, statusText: 'OK', headers: {}, config: request,
    }));
    sinon.stub(axios.defaults, 'adapter').value(adapter);
    return (method: string, id: string, body?: unknown) => {
      expect(adapter.calledOnce).to.be.true;
      const request: InternalAxiosRequestConfig = adapter.firstCall.args[0];
      expect(request.method).to.equal(method);
      expect(request.url).to.equal(config.brandingAndPortalUrl + '/api/records/metadata/' + id);
      expect(request.headers.get('Authorization')).to.equal(config.redboxHeaders.Authorization);
      if (body === undefined) expect(request.data).to.be.undefined;
      else expect(JSON.parse(request.data)).to.deep.equal(body);
    };
  }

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

      expect(records.appendToRecord.calledOnce).to.be.true;
      const args = records.appendToRecord.firstCall.args;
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

      const args = records.appendToRecord.firstCall.args;
      expect(args[1].id).to.equal(workspaceOid);
    });
  });

  describe('removeWorkspaceFromRecord', function () {
    it('should remove workspace from record metadata', async function () {
      const targetRecordOid = 'record-123';
      const workspaceOid = 'workspace-456';
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      await WorkspaceService.removeWorkspaceFromRecord(targetRecordOid, workspaceOid, {}, undefined, user);

      expect(records.removeFromRecord.calledOnce).to.be.true;
      const args = records.removeFromRecord.firstCall.args;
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
      expect(result).to.have.length(2);
      expect(records.getMeta.args).to.deep.equal([['ws-1'], ['ws-2']]);
    });

    it('should retrieve record if not provided', async function () {
      const targetRecordOid = 'record-123';
      records.getMeta.resolves({
        metadata: { workspaces: [] },
      });

      const result = await WorkspaceService.getWorkspaces(targetRecordOid);

      expect(result).to.deep.equal([]);
      expect(records.getMeta.calledWith(targetRecordOid)).to.be.true;
    });
  });

  describe('createWorkspaceRecord', function () {
    it('should create workspace record via API', async function () {
      const project = { name: 'Test Project' };
      const verify = captureRequest({ oid: 'new-record-123' });
      const response = await firstValueFrom(
        WorkspaceService.createWorkspaceRecord(config, 'testuser', project, 'workspace', 'draft')
      );
      verify('post', 'workspace', {
        authorization: { edit: ['testuser'], view: ['testuser'], editPending: [], viewPending: [] },
        metadata: project, workflowStage: 'draft',
      });
      expect(response.data).to.deep.equal({ oid: 'new-record-123' });
    });
  });

  describe('getRecordMeta', function () {
    it('should get record metadata via API', async function () {
      const verify = captureRequest({ oid: 'record-123', metadata: {} });
      const response = await firstValueFrom(WorkspaceService.getRecordMeta(config, 'record-123'));
      verify('get', 'record-123');
      expect(response.data).to.deep.equal({ oid: 'record-123', metadata: {} });
    });
  });

  describe('updateRecordMeta', function () {
    it('should update record metadata via API', async function () {
      const record = { metadata: { name: 'Updated' } };
      const verify = captureRequest({ success: true });
      const response = await firstValueFrom(WorkspaceService.updateRecordMeta(config, record, 'record-123'));
      verify('put', 'record-123', record);
      expect(response.data).to.deep.equal({ success: true });
    });
  });

  describe('userInfo', function () {
    it('should return user information', async function () {
      const userId = 'user-123';
      const userData = { id: userId, username: 'testuser', email: 'test@example.com' };
      one.resolves(userData);
      const result = await firstValueFrom(WorkspaceService.userInfo(userId));
      expect(one.calledOnceWithExactly('user', { id: userId })).to.be.true;
      expect(result).to.deep.equal(userData);
    });
  });

  describe('provisionerUser', function () {
    it('should find user by username', async function () {
      const username = 'testuser';
      const userData = { id: 'user-123', username };
      one.resolves(userData);
      const result = await firstValueFrom(WorkspaceService.provisionerUser(username));
      expect(one.calledOnceWithExactly('user', { username })).to.be.true;
      expect(result).to.deep.equal(userData);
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
