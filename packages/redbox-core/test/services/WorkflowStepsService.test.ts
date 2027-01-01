import { referenceFixtures } from '../helpers/serviceRepositories.js';
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { Services } from '../../src/services/WorkflowStepsService.js';
import { installRepositoryFixtures, restoreRepositoryFixtures, createDomainFixture } from './testHelper.js';
import { of } from 'rxjs';

describe('WorkflowStepsService', function () {
  let service: Services.WorkflowSteps;
  let fixture: any;

  beforeEach(function () {
    fixture = createDomainFixture();
    fixture.config.workflow = {
      dataset: {
        draft: {
          config: { form: 'form1' },
          starting: true,
          hidden: false,
        },
      },
    };
    fixture.config.appmode = { bootstrapAlways: false };

    installRepositoryFixtures();

    const mockDeferred = (result: unknown) => ({
      exec: sinon.stub().yields(null, result),
    });

    repositoryFixtures.WorkflowStep = {
      find: sinon.stub().returns(mockDeferred([])),
      create: sinon.stub().returns(mockDeferred({})),
      destroy: sinon.stub().returns(mockDeferred([])),
      findOne: sinon.stub().returns(mockDeferred({})),
    };

    service = new Services.WorkflowSteps({
      references: referenceFixtures(),
      config: fixture.config,
      log: fixture.log,
    } as ConstructorParameters<typeof Services.WorkflowSteps>[0]);
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete repositoryFixtures.WorkflowStep;
    sinon.restore();
  });

  describe('bootstrap', function () {
    it('should load existing workflow steps', async function () {
      const recordTypes = [{ name: 'dataset', id: 'rt1' }];
      const existingSteps = [{ name: 'draft' }];

      const findStub = sinon.stub().resolves(existingSteps);
      repositoryFixtures.WorkflowStep.find = findStub;

      const result = await service.bootstrap(recordTypes);

      expect(result).to.deep.equal(existingSteps);
    });

    it('should create steps from config if missing', async function () {
      const recordTypes = [{ name: 'dataset', id: 'rt1' }];

      const findStub = sinon.stub().resolves([]);
      repositoryFixtures.WorkflowStep.find = findStub;

      const createDeferred = (data: unknown) => ({
        exec: sinon.stub().yields(null, data),
      });
      repositoryFixtures.WorkflowStep.create.callsFake((data: unknown) => createDeferred(data));

      const result = await service.bootstrap(recordTypes);

      expect(result).to.have.length(1);
      expect(repositoryFixtures.WorkflowStep.create.called).to.be.true;
    });

    it('should preserve workflow-stage validation operation restrictions', async function () {
      const recordTypes = [{ name: 'dataset', id: 'rt1' }];
      const recordValidation = {
        operations: {
          publish: {
            enabledValidationGroups: ['publish'],
            roles: ['Librarians'],
            allowedTargetSteps: ['published'],
          },
        },
      };
      fixture.config.workflow.dataset.draft.config.recordValidation = recordValidation;
      repositoryFixtures.WorkflowStep.find = sinon.stub().resolves([]);
      repositoryFixtures.WorkflowStep.create.callsFake((data: unknown) => ({
        exec: sinon.stub().yields(null, data),
      }));

      await service.bootstrap(recordTypes);

      expect(repositoryFixtures.WorkflowStep.create.firstCall.args[0].config.recordValidation).to.deep.equal(
        recordValidation
      );
    });
  });

  describe('create', function () {
    it('should create workflow step', async function () {
      const recordType = { id: 'rt1' };
      const config = { form: 'form1' };
      const expected = { name: 'draft' };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.create.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.create(recordType, 'draft', config, true, false).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(
        repositoryFixtures.WorkflowStep.create.calledWith(
          sinon.match({
            name: 'draft',
            recordType: 'rt1',
            starting: true,
          })
        )
      ).to.be.true;
    });
  });

  describe('get', function () {
    it('should find one step', async function () {
      const recordType = { id: 'rt1' };
      const expected = { name: 'draft' };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.findOne.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.get(recordType, 'draft').subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(
        repositoryFixtures.WorkflowStep.findOne.calledWith(
          sinon.match({
            recordType: 'rt1',
            name: 'draft',
          })
        )
      ).to.be.true;
    });
  });

  describe('getAllForRecordType', function () {
    it('should find all steps for record type', async function () {
      const recordType = { id: 'rt1' };
      const expected = [{ name: 'draft' }];

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.find.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.getAllForRecordType(recordType).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(
        repositoryFixtures.WorkflowStep.find.calledWith(
          sinon.match({
            recordType: 'rt1',
            hidden: { '!=': true },
          })
        )
      ).to.be.true;
    });

    it('should return empty array when record type is missing', async function () {
      const result = await new Promise((resolve, reject) => {
        service.getAllForRecordType(undefined).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal([]);
      expect(repositoryFixtures.WorkflowStep.find.called).to.be.false;
    });
  });

  describe('getFirst', function () {
    it('should find starting step', async function () {
      const recordType = { id: 'rt1' };
      const expected = { name: 'draft', starting: true };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.findOne.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.getFirst(recordType).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(
        repositoryFixtures.WorkflowStep.findOne.calledWith(
          sinon.match({
            recordType: 'rt1',
            starting: true,
          })
        )
      ).to.be.true;
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = service;
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getFirst');
      expect(exported).to.have.property('getAllForRecordType');
    });
  });
});
