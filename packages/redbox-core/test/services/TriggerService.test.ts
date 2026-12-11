import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { of, from } from 'rxjs';
import { setupServiceTestGlobals, cleanupServiceTestGlobals, createMockSails } from './testHelper';
import { rejects } from 'node:assert/strict';
import { RBValidationError } from '../../src/model/RBValidationError';

describe('TriggerService', function () {
  let mockSails: any;
  let TriggerService: any;

  beforeEach(function () {
    mockSails = createMockSails({
      log: createSinonStubLogger(sinon),
    });

    setupServiceTestGlobals(mockSails);

    (global as any).RecordsService = {
      getMeta: sinon.stub(),
      updateMetaInternal: sinon.stub().resolves({ wasPersisted: () => true, isComplete: () => true }),
    };
    (global as any).TranslationService = {
      t: sinon.stub().callsFake(key => key),
    };
    (global as any).BrandingService = {
      getBrandById: sinon.stub().returns({}),
    };

    const { Services } = require('../../src/services/TriggerService');
    TriggerService = new Services.Trigger();
  });

  afterEach(function () {
    cleanupServiceTestGlobals();
    delete (global as any).RecordsService;
    delete (global as any).TranslationService;
    delete (global as any).BrandingService;
    sinon.restore();
  });

  it('patches fields using the saved record and normalizes legacy timestamps to calendar dates', async function () {
    mockSails.config.record = { calendarTimeZone: 'Australia/Sydney' };
    const record = { metadata: { embargoUntil: null, citation: 'submitted' } };
    (RecordsService.getMeta as sinon.SinonStub).resolves({ metadata: { date: '2026-11-26T13:00:00Z' } });
    await TriggerService.patchRecordFields('fixture', record, {
      readSavedRecord: true,
      patch: '<%= JSON.stringify({ "metadata.embargoUntil": original.metadata.date }) %>',
      unset: ['metadata.citation'],
    });
    const options = { fields: ['metadata.embargoUntil'], errorCode: '@invalid-calendar-date' };
    TriggerService.normalizeDateOnlyFields('fixture', record, options);
    expect(record.metadata).to.deep.equal({ embargoUntil: '2026-11-27' });
    record.metadata.embargoUntil = '2026-02-30';
    expect(() => TriggerService.normalizeDateOnlyFields('fixture', record, options)).to.throw(RBValidationError);
  });

  it('applies patchRecordFields only when its triggerCondition evaluates to true', async function () {
    const record: any = { metadata: { share_type: 'NFS', access_offsite: 'Yes' } };
    await TriggerService.patchRecordFields('fixture', record, {
      unset: ['metadata.access_offsite'], triggerCondition: "<%= record.metadata.share_type === 'SMB' %>",
    });
    expect(record.metadata.access_offsite).to.equal('Yes');
    await TriggerService.patchRecordFields('fixture', record, {
      unset: ['metadata.access_offsite'], triggerCondition: "<%= record.metadata.share_type === 'NFS' %>",
    });
    expect(record.metadata).to.deep.equal({ share_type: 'NFS' });
  });

  it('evaluates patch conditions with the user acting on the record', async function () {
    const options = { triggerCondition: "<%= user.username === 'reviewer' %>", unset: ['metadata.pending'] };
    const record = { metadata: { pending: true } };
    await TriggerService.patchRecordFields('fixture', record, options, { username: 'author' });
    expect(record.metadata.pending).to.equal(true);
    await TriggerService.patchRecordFields('fixture', record, options, { username: 'reviewer' });
    expect(record.metadata).not.to.have.property('pending');
  });

  it('allows unchanged links and checks new links for same-brand view access', async function () {
    const options = { field: 'metadata.source', recordType: 'dataset', requiredErrorCode: '@source-required',
      errorCode: '@source-unavailable', skipIfUnchanged: true };
    const makeRecord = (source: unknown) => ({ metadata: { source }, metaMetadata: { brandId: 'brand-1' } });
    (BrandingService.getBrandById as sinon.SinonStub).returns({ id: 'brand-1' });
    const getMeta = RecordsService.getMeta as sinon.SinonStub;
    getMeta.withArgs('fixture').resolves(makeRecord({ oid: 'existing' }));
    getMeta.withArgs('viewable').resolves({ metaMetadata: { brandId: 'brand-1', type: 'dataset' } });
    getMeta.withArgs('foreign').resolves({ metaMetadata: { brandId: 'other', type: 'dataset' } });
    const view = sinon.stub().returns(true);
    Object.assign(RecordsService, { hasViewAccess: view });
    await TriggerService.validateRelatedRecordAccess('fixture', makeRecord('existing'), options, {});
    expect(getMeta.calledWith('existing')).to.equal(false);
    await TriggerService.validateRelatedRecordAccess('fixture', makeRecord({ redboxOid: 'viewable' }), options, {});
    expect(view.calledOnce).to.equal(true);
    await rejects(TriggerService.validateRelatedRecordAccess('fixture', makeRecord('foreign'), options, {}),
      (error: RBValidationError) => RBValidationError.classify(error) === 'authorization');
    getMeta.withArgs('empty').resolves(makeRecord(null));
    await rejects(TriggerService.validateRelatedRecordAccess('empty', makeRecord('  '), options, {}),
      (error: RBValidationError) => error.displayErrors[0]?.code === 'source-required');
    await rejects(TriggerService.validateRelatedRecordAccess('fixture', makeRecord(null), options, {}),
      (error: RBValidationError) => RBValidationError.classify(error) === 'validation');
  });

  describe('transitionWorkflow', function () {
    it('should transition workflow if condition met', async function () {
      const record = {
        metaMetadata: { form: 'old-form' },
        workflow: { stage: 'draft', stageLabel: 'Draft' },
      };
      const options = {
        triggerCondition: 'true',
        targetWorkflowStageName: 'published',
        targetWorkflowStageLabel: 'Published',
        targetForm: 'new-form',
      };

      const result = await TriggerService.transitionWorkflow('oid', record, options).toPromise();

      expect(result.workflow.stage).to.equal('published');
      expect(result.workflow.stageLabel).to.equal('Published');
      expect(result.metaMetadata.form).to.equal('new-form');
    });

    it('should not transition if condition not met', async function () {
      const record = {
        workflow: { stage: 'draft' },
      };
      const options = {
        triggerCondition: 'false',
        targetWorkflowStageName: 'published',
      };

      const result = await TriggerService.transitionWorkflow('oid', record, options).toPromise();

      expect(result.workflow.stage).to.equal('draft');
    });
  });

  describe('validateFieldUsingRegex', function () {
    it('retains a safe field error code and escaped pointer when translation returns prose', async function () {
      const translation = Reflect.get(globalThis, 'TranslationService') as { t: sinon.SinonStub };
      translation.t.returns('Translated validation message');
      await rejects(
        TriggerService.validateFieldUsingRegex(
          'oid',
          { metadata: { 'a/b~c': null } },
          {
            fieldDBName: 'metadata["a/b~c"]',
            regexPattern: '(?!)',
            allowNulls: false,
            errorLanguageCode: '@test-invalid-field',
          }
        ),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(RBValidationError.classify(error)).to.equal('validation');
          expect(error.displayErrors[0]).to.deep.include({
            code: 'field-validation',
            title: '@test-invalid-field',
            detail: 'Translated validation message',
            source: { pointer: '/metadata/a~1b~0c' },
          });
          return true;
        }
      );
    });

    it('should validate field matching regex', async function () {
      const record = { metadata: { field: 'test value' } };
      const options = {
        fieldDBName: 'metadata.field',
        regexPattern: '^test',
        errorLanguageCode: 'error',
      };

      await TriggerService.validateFieldUsingRegex('oid', record, options);
      // Should not throw
    });

    it('should throw error if validation fails', async function () {
      const record = { metadata: { field: 'invalid' } };
      const options = {
        fieldDBName: 'metadata.field',
        regexPattern: '^test',
        errorLanguageCode: 'error',
      };

      try {
        await TriggerService.validateFieldUsingRegex('oid', record, options);
        expect.fail('Should have thrown');
      } catch (e: any) {
        expect(e.message).to.include('Failed validating field');
      }
    });

    it('should handle null values if allowed', async function () {
      const record = { metadata: { field: null } };
      const options = {
        fieldDBName: 'metadata.field',
        allowNulls: true,
        regexPattern: '^test',
      };

      await TriggerService.validateFieldUsingRegex('oid', record, options);
    });

    it('should throw if null not allowed', async function () {
      const record = { metadata: { field: null } };
      const options = {
        fieldDBName: 'metadata.field',
        allowNulls: false,
        regexPattern: '^test',
        errorLanguageCode: 'error',
      };

      try {
        await TriggerService.validateFieldUsingRegex('oid', record, options);
        expect.fail('Should have thrown');
      } catch (e: any) {
        expect(e.message).to.include('Failed validating field');
      }
    });

    it('should handle array fields', async function () {
      const record = { metadata: { list: [{ val: 'test1' }, { val: 'test2' }] } };
      const options = {
        fieldDBName: 'metadata.list',
        arrayObjFieldDBName: 'val',
        regexPattern: '^test',
        errorLanguageCode: 'error',
      };

      await TriggerService.validateFieldUsingRegex('oid', record, options);
    });

    it('should fail if any array item fails', async function () {
      const record = { metadata: { list: [{ val: 'test1' }, { val: 'invalid' }] } };
      const options = {
        fieldDBName: 'metadata.list',
        arrayObjFieldDBName: 'val',
        regexPattern: '^test',
        errorLanguageCode: 'error',
      };

      try {
        await TriggerService.validateFieldUsingRegex('oid', record, options);
        expect.fail('Should have thrown');
      } catch (e: any) {
        expect(e.message).to.include('Failed validating field');
      }
    });
  });

  describe('validateFieldMapUsingRegex', function () {
    it('should validate multiple fields', async function () {
      const record = {
        metadata: {
          field1: 'test',
          field2: 'valid',
        },
      };
      const options = {
        fieldObjectList: [
          { name: 'field1', regexPattern: '^test', label: 'Field 1', errorLabel: 'Error 1' },
          { name: 'field2', regexPattern: '^valid', label: 'Field 2', errorLabel: 'Error 2' },
        ],
        triggerCondition: 'true',
      };
      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');

      await TriggerService.validateFieldMapUsingRegex('oid', record, options);
    });

    it('should throw if any field invalid', async function () {
      const record = {
        metadata: {
          field1: 'invalid',
          field2: 'valid',
        },
      };
      const options = {
        fieldObjectList: [{ name: 'field1', regexPattern: '^test', label: 'Field 1', errorLabel: 'Error 1' }],
        triggerCondition: 'true',
      };
      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');

      try {
        await TriggerService.validateFieldMapUsingRegex('oid', record, options);
        expect.fail('Should have thrown');
      } catch (e: any) {
        expect(e.message).to.include('Field map validation using regex failed');
      }
    });
  });

  describe('validateFieldsUsingTemplate', function () {
    it.skip('should validate using template', async function () {
      const record = { metadata: { field: 'value' } };
      const options = {
        template:
          '<% var errorFieldList = []; if (record.metadata.field !== "value") { addError(errorFieldList, "field", "Label", "Error"); } %>',
        triggerCondition: 'true',
      };
      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');

      await TriggerService.validateFieldsUsingTemplate('oid', record, options);
    });

    it.skip('should throw if template returns errors', async function () {
      const record = { metadata: { field: 'invalid' } };
      const options = {
        template:
          '<% var errorFieldList = []; if (record.metadata.field !== "value") { addError(errorFieldList, "field", "Label", "Error"); } %>',
        triggerCondition: 'true',
      };
      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');

      try {
        await TriggerService.validateFieldsUsingTemplate('oid', record, options);
        expect.fail('Should have thrown');
      } catch (e: any) {
        expect(e.message).to.include('Field validation using template failed');
      }
    });
  });

  describe('runTemplatesOnRelatedRecord', function () {
    it('should update related record', async function () {
      const relatedRecord = { metadata: { relatedOid: 'related-oid' } };
      const relatedMeta = { metaMetadata: { brandId: 'brand-1' }, metadata: {} };

      const options = {
        pathToRelatedOid: 'metadata.relatedOid',
        templates: [{ field: 'metadata.updated', template: 'true' }],
        triggerCondition: 'true',
      };

      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');
      (global as any).RecordsService.getMeta.resolves(relatedMeta);
      (global as any).RecordsService.updateMetaInternal.resolves({
        outcome: 'saved-with-warnings',
        wasPersisted: () => true,
        isComplete: () => false,
      });

      await TriggerService.runTemplatesOnRelatedRecord('oid', relatedRecord, options, {});

      expect((global as any).RecordsService.updateMetaInternal.called).to.be.true;
      const updateOptions = (global as any).RecordsService.updateMetaInternal.firstCall.args[0];
      expect(updateOptions.oid).to.equal('related-oid');
      expect(updateOptions.record.metadata.updated).to.equal('true');
      expect(updateOptions.metadataMode).to.equal('pre-applied');
      expect(updateOptions.metadata).to.deep.equal({ updated: 'true' });
    });
  });
});
