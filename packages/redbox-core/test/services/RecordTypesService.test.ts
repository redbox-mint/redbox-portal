import { referenceFixtures } from '../helpers/serviceRepositories';
import { repositoryFixtures } from '../helpers/repositoryFixtures';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { RecordTypeRecordSchemaConfigurationError, RecordTypes, Services, type RecordTypesDependencies } from '../../src/services/RecordTypesService';
import { createDomainFixture } from './testHelper';
import { firstValueFrom, of } from 'rxjs';
import { RecordTypeResponseModel } from '../../src/model/RecordTypeResponseModel';
import { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } from '../../src/RecordStorageConcurrency';

describe('RecordTypesService', function () {
  let service: RecordTypes;
  let dependencies: RecordTypesDependencies;
  let fixture: any;

  beforeEach(function () {
    fixture = createDomainFixture();
    fixture.config.recordtype = {
      dataset: {
        packageType: 'pt',
        searchCore: 'sc',
        searchFilters: [],
        hooks: {},
        transferResponsibility: false,
        relatedTo: [],
        searchable: true,
        dashboard: {},
        recordValidation: {
          mode: 'shadow',
          operations: {
            publish: { mode: 'enforce', enabledValidationGroups: ['publish'] },
          },
        },
        concurrentModification: { mode: 'observe' },
        recordSchema: { unknownProperties: 'declared' },
      },
    };
    fixture.config.appmode = { bootstrapAlways: false };
    fixture.config.storage = { serviceName: 'teststorage' };
    fixture.collaborators.teststorage = {
      getCapabilities: () => ({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      }),
    };


    // `.create()` only resolves to the created record when `.fetch()` is
    // chained, so the deferred mock mirrors that chain.
    const mockDeferred = (result: unknown) => {
      const deferred = {
        exec: sinon.stub().yields(null, result),
        fetch: () => deferred,
      };
      return deferred;
    };

    repositoryFixtures.RecordType = {
      find: sinon.stub().returns(mockDeferred([])),
      create: sinon.stub().returns(mockDeferred({})),
      destroy: sinon.stub().returns(mockDeferred([])),
      updateOne: sinon.stub(),
      findOne: sinon.stub().returns(mockDeferred({})),
    };

    dependencies = {
      repository: referenceFixtures().recordTypes,
      workflows: referenceFixtures().workflows,
      config: fixture.config,
      log: fixture.log,
      storageCapability: () => fixture.collaborators.teststorage,
    };
    service = new RecordTypes(dependencies);
  });

  afterEach(function () {
    delete repositoryFixtures.RecordType;
    sinon.restore();
  });

  describe('bootstrap', function () {
    it('should load existing record types', async function () {
      const brand = { id: 'brand1' };
      const existingTypes = [{ name: 'dataset', branding: 'brand1' }];

      const findStub = sinon.stub().resolves(existingTypes);
      repositoryFixtures.RecordType.find = findStub;

      const result = await service.bootstrap(brand as any);

      expect(result).to.deep.equal(existingTypes);
      expect(service.getAllCache()).to.deep.equal(existingTypes);
    });

    it('should create default record types if missing', async function () {
      const brand = { id: 'brand1' };

      const findStub = sinon.stub().resolves([]);
      repositoryFixtures.RecordType.find = findStub;

      const createDeferred = (data: unknown) => {
        const deferred = { exec: sinon.stub().yields(null, data), fetch: () => deferred };
        return deferred;
      };
      repositoryFixtures.RecordType.create.callsFake((data: unknown) => createDeferred(data));

      const result = await service.bootstrap(brand as any);

      expect(result).to.have.length(1);
      expect(result[0]).to.have.property('name', 'dataset');
      // The cache must hold the created types, not a list of `undefined`.
      expect(service.getAllCache()).to.deep.equal(result);
      expect(repositoryFixtures.RecordType.create.called).to.be.true;
      expect(repositoryFixtures.RecordType.create.firstCall.args[0].recordValidation).to.deep.equal({
        mode: 'shadow',
        operations: {
          publish: { mode: 'enforce', enabledValidationGroups: ['publish'] },
        },
      });
      expect(repositoryFixtures.RecordType.create.firstCall.args[0].concurrentModification).to.deep.equal({
        mode: 'observe',
      });
      expect(repositoryFixtures.RecordType.create.firstCall.args[0].recordSchema).to.deep.equal({
        unknownProperties: 'declared',
      });
    });

    it('should destroy and recreate if bootstrapAlways is true', async function () {
      fixture.config.appmode.bootstrapAlways = true;
      const brand = { id: 'brand1' };

      repositoryFixtures.RecordType.find.resolves([{ name: 'old' }]);
      repositoryFixtures.RecordType.destroy.resolves([]);

      const createDeferred = (data: unknown) => {
        const deferred = { exec: sinon.stub().yields(null, data), fetch: () => deferred };
        return deferred;
      };
      repositoryFixtures.RecordType.create.callsFake((data: unknown) => createDeferred(data));

      const result = await service.bootstrap(brand as Parameters<typeof service.bootstrap>[0]);

      expect(repositoryFixtures.RecordType.destroy.called).to.be.true;
      expect(repositoryFixtures.RecordType.create.called).to.be.true;
      expect(result).to.have.length(1);
    });

    it('refreshes current definitions and retains a removed type even with bootstrapAlways', async function () {
      const brand = { id: 'brand1' };
      const current = { id: 'dataset-id', name: 'dataset', key: 'brand1_dataset', branding: brand.id, recordSchema: null, definitionSettings: { removedOption: true } };
      const removed = { id: 'old-id', name: 'old', key: 'brand1_old', branding: brand.id };
      const types = repositoryFixtures.RecordType;
      types.find.resolves([current, removed]);
      const set = sinon.stub().callsFake(values => Promise.resolve({ ...current, ...values }));
      types.updateOne.returns({ set });
      types.destroy.resolves([]);
      fixture.config.recordSchema = { enabled: true };
      fixture.config.recordtype.dataset.extensionSetting = { enabled: true };
      fixture.config.appmode.refreshConfiguredDefinitions = true;

      const refreshed = await service.bootstrap(brand as any);
      expect(refreshed).to.have.length(2);
      expect(refreshed[0]).to.include({ id: current.id });
      expect(refreshed[0].definitionSettings).to.deep.equal({ extensionSetting: { enabled: true } });
      expect(service.getAllCache()).to.deep.equal(refreshed);
      expect(types.updateOne.calledWithExactly({ id: current.id })).to.equal(true);
      expect(types.destroy.called).to.equal(false);

      fixture.config.appmode.bootstrapAlways = true;
      expect(await service.bootstrap(brand as any)).to.have.length(2);
      expect(types.destroy.called).to.equal(false);
      expect(types.create.called).to.equal(false);
    });

    it('rejects an unsupported configured record-schema override before persistence when enabled', async function () {
      fixture.config.recordSchema = { enabled: true };
      fixture.config.recordtype = {
        valid: {
          ...fixture.config.recordtype.dataset,
          recordSchema: { unknownProperties: 'declared' },
        },
        dataset: {
          ...fixture.config.recordtype.dataset,
          recordSchema: { unknownProperties: 'strip' },
        },
      };
      repositoryFixtures.RecordType.find.resolves([]);

      let failure: unknown;
      try {
        await service.bootstrap({ id: 'brand1' } as any);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(RecordTypeRecordSchemaConfigurationError);
      expect((failure as RecordTypeRecordSchemaConfigurationError).problems).to.deep.equal([
        {
          code: 'record-schema.config-invalid',
          path: 'recordtype.dataset.recordSchema.unknownProperties',
          reason: 'unsupported-value',
        },
      ]);
      expect(repositoryFixtures.RecordType.create.notCalled).to.equal(true);
    });

    it('rejects an unsupported persisted record-schema override during enabled startup', async function () {
      fixture.config.recordSchema = { enabled: 'true' };
      repositoryFixtures.RecordType.find.resolves([
        { name: 'dataset', branding: 'brand1', recordSchema: { unknownProperties: 'strip' } },
      ]);

      let failure: unknown;
      try {
        await service.bootstrap({ id: 'brand1' } as any);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(RecordTypeRecordSchemaConfigurationError);
      expect((failure as RecordTypeRecordSchemaConfigurationError).problems[0]).to.deep.equal({
        code: 'record-schema.config-invalid',
        path: 'recordtype.dataset.recordSchema.unknownProperties',
        reason: 'unsupported-value',
      });
      expect(service.getAllCache()).to.equal(undefined);
    });
  });

  describe('create', function () {
    it('should create record type', async function () {
      const brand = { id: 'brand1' };
      const config = {
        packageType: 'pt',
        deleteRoles: ['Admin'],
        integrationStatus: { roles: ['Reviewer'], action: 'export' },
        workflowGuards: { initialStages: ['draft'], transitions: { draft: { review: true } } },
      };
      const expected = { name: 'newType', packageType: 'pt' };

      const execStub = sinon.stub().yields(null, expected);
      const created: Record<string, unknown> = { exec: execStub };
      created.fetch = () => created;
      repositoryFixtures.RecordType.create.returns(created);

      const result = await new Promise((resolve, reject) => {
        service.create(brand as any, 'newType', config as any).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.RecordType.create.firstCall.args[0]).to.deep.include(config);
      expect(repositoryFixtures.RecordType.create.firstCall.args[0].concurrentModification).to.deep.equal({
        mode: 'last-write-wins',
      });
    });

    it('should reject a malformed explicit concurrency mode', function () {
      const brand = { id: 'brand1' };
      expect(() =>
        service.create(brand as any, 'newType', {
          packageType: 'pt',
          concurrentModification: { mode: 'invalid' },
        } as any)
      ).to.throw(TypeError);
      expect(repositoryFixtures.RecordType.create.called).to.be.false;
    });
  });

  describe('get', function () {
    it('should find one record type', async function () {
      const brand = { id: 'brand1' };
      const expected = { name: 'type1' };

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.RecordType.findOne.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.get(brand as any, 'type1').subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
      expect(repositoryFixtures.RecordType.findOne.calledWith(sinon.match({ where: { name: 'type1' } }))).to.be.true;
      // Reads return the stored model verbatim: defaulting belongs to the
      // policy resolver and the discovery response, not to a read.
      expect((result as any).concurrentModification).to.equal(undefined);
    });
  });

  describe('concurrent modification policy', function () {
    it('normalizes discovery responses with the compatibility default', function () {
      const response = new RecordTypeResponseModel('dataset', 'pt', [], true);
      expect(response.concurrentModification).to.deep.equal({ mode: 'last-write-wins' });

      const strictResponse = new RecordTypeResponseModel('dataset', 'pt', [], true, [], { mode: 'strict' });
      expect(strictResponse.concurrentModification).to.deep.equal({ mode: 'strict' });
    });

    it('reports the default rather than failing discovery for corrupt stored policy', function () {
      // One unreadable stored policy must not break listing every record type;
      // the mutation boundary still refuses the same value.
      const response = new RecordTypeResponseModel('dataset', 'pt', [], true, [], { mode: 'permissive' });
      expect(response.concurrentModification).to.deep.equal({ mode: 'last-write-wins' });
    });

    it('resolves each request from the current persisted record type', async function () {
      const brand = { id: 'brand1' };
      let storedRecordType: Record<string, unknown> = {
        name: 'dataset',
        concurrentModification: { mode: 'observe' },
      };
      repositoryFixtures.RecordType.findOne.callsFake(() => ({
        exec: (callback: (error: unknown, result: unknown) => void) => callback(null, storedRecordType),
      }));

      expect(await firstValueFrom(service.resolveConcurrentModificationMode(brand as any, 'dataset'))).to.equal(
        'observe'
      );

      // Neither request/config candidates nor the record carry a copied mode;
      // changing the authoritative type therefore applies on the next lookup.
      fixture.config.recordtype.dataset.concurrentModification = { mode: 'strict' };
      storedRecordType = {
        name: 'dataset',
        concurrentModification: { mode: 'last-write-wins' },
      };
      expect(await firstValueFrom(service.resolveConcurrentModificationMode(brand as any, 'dataset'))).to.equal(
        'last-write-wins'
      );
      expect(repositoryFixtures.RecordType.findOne.callCount).to.equal(2);
      expect(
        repositoryFixtures.RecordType.findOne.alwaysCalledWith(
          sinon.match({
            where: { branding: 'brand1', name: 'dataset' },
          })
        )
      ).to.equal(true);
    });

    it('fails closed when persisted policy is malformed', async function () {
      repositoryFixtures.RecordType.findOne.returns({
        exec: (callback: (error: unknown, result: unknown) => void) =>
          callback(null, {
            name: 'dataset',
            concurrentModification: { mode: 'invalid' },
          }),
      });

      let failure: unknown;
      try {
        await firstValueFrom(service.resolveConcurrentModificationMode({ id: 'brand1' } as any, 'dataset'));
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(TypeError);
    });

    it('fails closed at runtime when a strict policy uses an unsupported adapter', async function () {
      fixture.collaborators.teststorage = {};
      repositoryFixtures.RecordType.findOne.returns({
        exec: (callback: (error: unknown, result: unknown) => void) =>
          callback(null, {
            name: 'dataset',
            concurrentModification: { mode: 'strict' },
          }),
      });

      let failure: any;
      try {
        await firstValueFrom(service.resolveConcurrentModificationMode({ id: 'brand1' } as any, 'dataset'));
      } catch (error) {
        failure = error;
      }
      expect(failure?.code).to.equal('record-concurrency-capability-unavailable');
    });
  });

  describe('storage capability startup gate', function () {
    it('rejects an existing strict type when the adapter declaration is absent', async function () {
      fixture.collaborators.teststorage = {};
      repositoryFixtures.RecordType.find.resolves([
        {
          name: 'dataset',
          concurrentModification: { mode: 'strict' },
        },
      ]);

      let failure: any;
      try {
        await service.bootstrap({ id: 'brand1' } as any);
      } catch (error) {
        failure = error;
      }
      expect(failure?.code).to.equal('record-concurrency-capability-unavailable');
    });

    it('accepts an existing strict type with the complete adapter declaration', async function () {
      const types = [{ name: 'dataset', concurrentModification: { mode: 'strict' } }];
      repositoryFixtures.RecordType.find.resolves(types);
      expect(await service.bootstrap({ id: 'brand1' } as any)).to.deep.equal(types);
    });
  });

  describe('field projection', function () {
    it('returns full rows for a wildcard selection and projects named fields', async function () {
      const brand = { id: 'brand1' };
      const row = { id: 'rt1', name: 'type1', packageType: 'rdmp', hooks: { onCreate: {} } };
      repositoryFixtures.RecordType.find.returns({ exec: sinon.stub().yields(null, [row]) });
      const all = await new Promise((resolve, reject) => service.getAll(brand as any, ['*']).subscribe(resolve, reject));
      expect(all).to.deep.equal([row]);
      repositoryFixtures.RecordType.find.returns({ exec: sinon.stub().yields(null, [row]) });
      const named = await new Promise((resolve, reject) => service.getAll(brand as any, ['name']).subscribe(resolve, reject));
      expect(named).to.deep.equal([{ id: 'rt1', name: 'type1' }]);
    });
  });

  describe('getAll', function () {
    it('should find all record types', async function () {
      const brand = { id: 'brand1' };
      const expected = [{ name: 'type1' }];

      const execStub = sinon.stub().yields(null, expected);
      repositoryFixtures.RecordType.find.returns({ exec: execStub });

      const result = await new Promise((resolve, reject) => {
        service.getAll(brand as any).subscribe(resolve, reject);
      });

      expect(result).to.deep.equal(expected);
    });
  });

  describe('public operations', function () {
    it('should export all public methods', function () {
      const exported = new Services.RecordTypes(dependencies);
      expect(Services.RecordTypes).to.equal(RecordTypes);
      expect(exported).to.be.instanceOf(RecordTypes);
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getAll');
      expect(exported).to.have.property('getAllCache');
      expect(exported).to.have.property('assertConcurrentModificationCapability');
      expect(exported).to.have.property('resolveConcurrentModificationMode');
      expect(exported).to.have.property('resolveConcurrentModificationPolicy');
    });


    it('should expose all required domain operations', function () {
      const exported = service;
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getAll');
      expect(exported).to.have.property('getAllCache');
      expect(exported).to.have.property('assertConcurrentModificationCapability');
      expect(exported).to.have.property('resolveConcurrentModificationMode');
      expect(exported).to.have.property('resolveConcurrentModificationPolicy');
    });
  });
});
