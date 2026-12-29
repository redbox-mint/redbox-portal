import { repositoryFixtures } from '../helpers/repositoryFixtures';
let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { Services } from '../../src/services/WorkflowStepsService';
import { referenceFixtures } from '../helpers/serviceRepositories';
import { createSinonStubLogger } from '../logger.test';
import { of } from 'rxjs';

describe('WorkflowStepsService', function() {
  let service: Services.WorkflowSteps;
  let fixture: any;

  beforeEach(function() {
    fixture = { config: { recordtype: {} } };
    fixture.config.workflow = {
      'dataset': {
        'draft': {
          config: { form: 'form1' },
          starting: true,
          hidden: false
        }
      }
    };
    fixture.config.appmode = { bootstrapAlways: false };


    const mockDeferred = (result: unknown) => ({
      exec: sinon.stub().yields(null, result)
    });

    repositoryFixtures.WorkflowStep = {
      find: sinon.stub().returns(mockDeferred([])),
      create: sinon.stub().returns(mockDeferred({})),
      destroy: sinon.stub().returns(mockDeferred([])),
      findOne: sinon.stub().returns(mockDeferred({}))
    };

    service = new Services.WorkflowSteps({
      config: fixture.config, references: referenceFixtures(), log: createSinonStubLogger(sinon),
      initialiseDashboardSettings: sinon.stub().resolves(),
    });
  });

  afterEach(function() {
    delete repositoryFixtures.WorkflowStep;
    sinon.restore();
  });

  describe('bootstrap', function() {
    it('should load existing workflow steps', async function() {
      const recordTypes = [{ name: 'dataset', id: 'rt1' }];
      const existingSteps = [{ name: 'draft' }];

      const findStub = sinon.stub().resolves(existingSteps);
      repositoryFixtures.WorkflowStep.find = findStub;

      const result = await service.bootstrap(recordTypes);

      expect(result).to.deep.equal(existingSteps);
    });

    it('loads only the supplied record types\' steps on an ordinary lift', async function() {
      // Another brand's steps must not reach this brand's form reconciliation.
      fixture.config.appmode = { bootstrapAlways: false, refreshConfiguredDefinitions: false };
      const findStub = sinon.stub().resolves([{ name: 'draft', recordType: 'rt1' }]);
      repositoryFixtures.WorkflowStep.find = findStub;

      await service.bootstrap([{ name: 'dataset', id: 'rt1' }]);

      expect(findStub.calledOnceWithExactly({ recordType: { in: ['rt1'] } })).to.equal(true);
    });

    it('should create steps from config if missing', async function() {
      const recordTypes = [{ name: 'dataset', id: 'rt1' }];

      const findStub = sinon.stub().resolves([]);
      repositoryFixtures.WorkflowStep.find = findStub;

      const createDeferred = (data: unknown) => ({
        exec: sinon.stub().yields(null, data)
      });
      repositoryFixtures.WorkflowStep.create.callsFake((data: unknown) => createDeferred(data));

      const result = await service.bootstrap(recordTypes);

      expect(result).to.have.length(1);
      expect(repositoryFixtures.WorkflowStep.create.called).to.be.true;
    });

    it('updates the configured stage and retains a removed stage and its form link', async function () {
      const steps = repositoryFixtures.WorkflowStep;
      const draft = { id: 'step-1', recordType: 'rt1', name: 'draft', config: { form: 'old' }, starting: false, form: 'form-id' };
      const removed = { id: 'step-2', recordType: 'rt1', name: 'removed', starting: true, form: 'old-form-id' };
      steps.find.resolves([draft, removed]);
      const set = sinon.stub().callsFake(values => Promise.resolve({ ...draft, ...values }));
      steps.updateOne = sinon.stub().returns({ set });
      steps.destroy.resolves([]);
      fixture.config.appmode = { bootstrapAlways: true, refreshConfiguredDefinitions: true };
      fixture.config.recordtype = { dataset: {} };

      const result = await service.bootstrap([{ name: 'dataset', id: 'rt1' }]);
      expect(result).to.deep.equal([{ ...draft, config: { form: 'form1' }, starting: true, hidden: false }, { ...removed, starting: false }]);
      expect(steps.find.calledWithExactly({ recordType: { in: ['rt1'] } })).to.equal(true);
      expect(steps.updateOne.calledWithExactly({ id: draft.id })).to.equal(true);
      expect(steps.updateOne.calledWithExactly({ id: removed.id })).to.equal(true);
      expect(steps.destroy.notCalled).to.equal(true);
      expect(steps.create.called).to.equal(false);
    });

    it('should preserve workflow-stage validation operation restrictions', async function() {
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
        exec: sinon.stub().yields(null, data)
      }));

      await service.bootstrap(recordTypes);

      expect(repositoryFixtures.WorkflowStep.create.firstCall.args[0].config.recordValidation)
        .to.deep.equal(recordValidation);
    });
  });

  describe('create', function() {
    it('should create workflow step', async function() {
      const recordType = { id: 'rt1' };
      const config = { form: 'form1' };
      const expected = { name: 'draft' };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.create.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.create(recordType, 'draft', config, true, false).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.WorkflowStep.create.calledWith(sinon.match({
        name: 'draft',
        recordType: 'rt1',
        starting: true
      }))).to.be.true;
    });
  });

  describe('get', function() {
    it('should find one step', async function() {
      const recordType = { id: 'rt1' };
      const expected = { name: 'draft' };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.findOne.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.get(recordType, 'draft').subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.WorkflowStep.findOne.calledWith(sinon.match({
        recordType: 'rt1',
        name: 'draft'
      }))).to.be.true;
    });
  });

  describe('getAllForRecordType', function() {
    it('should find all steps for record type', async function() {
      const recordType = { id: 'rt1' };
      const expected = [{ name: 'draft' }];

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.find.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.getAllForRecordType(recordType).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.WorkflowStep.find.calledWith(sinon.match({
        recordType: 'rt1',
        hidden: { '!=': true }
      }))).to.be.true;
    });

    it('should return empty array when record type is missing', async function() {
      const result = await new Promise((resolve, reject) => {
        service.getAllForRecordType(undefined).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal([]);
      expect(repositoryFixtures.WorkflowStep.find.called).to.be.false;
    });
  });

  describe('getFirst', function() {
    it('should find starting step', async function() {
      const recordType = { id: 'rt1' };
      const expected = { name: 'draft', starting: true };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.WorkflowStep.findOne.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.getFirst(recordType).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.WorkflowStep.findOne.calledWith(sinon.match({
        recordType: 'rt1',
        starting: true
      }))).to.be.true;
    });
  });

  describe('exports', function() {
    it('should export all public methods', function() {
      const exported = service;
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getFirst');
      expect(exported).to.have.property('getAllForRecordType');
    });
  });
});
