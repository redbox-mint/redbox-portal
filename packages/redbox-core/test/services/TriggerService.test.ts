import { historicalActionNames } from '../configuration/legacyInventoryTypes';
import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import i18next from 'i18next';
import { of, from, firstValueFrom } from 'rxjs';
import { portalRecordOperations } from '../../src/application/portal/recordOperations';
import { rejects } from 'node:assert/strict';
import { Services as AuditServices } from '../../src/services/IntegrationAuditService';
import { RBValidationError } from '../../src/model/RBValidationError';

describe('TriggerService', function () {
  let fixture: any;
  let RecordsService: any, TranslationService: any, BrandingService: any;
  let resolveHook: (name: string) => unknown;
  let TriggerService: any;

  beforeEach(function () {
    fixture = { log: createSinonStubLogger(sinon), services: {}, config: {} };
    const registry = portalRecordOperations({
      workflows: () => TriggerService,
      triggers: () => fixture.services.rdmpservice,
      records: () => fixture.services.recordsservice,
      email: () => fixture.services.emailservice,
      doi: sinon.stub(), raid: sinon.stub(), oni: sinon.stub(), figshare: sinon.stub(),
    });
    resolveHook = name => name === 'pdf.create'
      ? fixture.services.pdfservice.createPDF.bind(fixture.services.pdfservice)
      : registry.resolveHook(name);

    RecordsService = {
      getMeta: sinon.stub(),
      updateMetaInternal: sinon.stub().resolves({ wasPersisted: () => true, isComplete: () => true }),
    };
    TranslationService = {
      t: sinon.stub().callsFake(key => key),
      tInter: sinon.stub().callsFake(key => key),
    };
    BrandingService = {
      getBrandById: sinon.stub().returns({}),
    };

    const { Services } = require('../../src/services/TriggerService');
    TriggerService = new Services.Trigger({
      log: fixture.log, records: RecordsService, translation: TranslationService,
      brand: (id: string) => BrandingService.getBrandById(id), resolveHook,
      get calendarTimeZone() { return fixture.config.record?.calendarTimeZone; },
      get defaultPortal() { return fixture.config.auth?.defaultPortal; },
      get integrationAudit() { return fixture.services.integrationauditservice; },
    });
  });

  afterEach(function () {
    sinon.restore();
  });

  describe('synchronous portal bindings', () => {
    it('plans nested email and workflow operations, then runs only direct hooks in order', async () => {
      const record = {};
      const actor = {};
      const response = {};
      const context = { operation: 'create' };
      const notification = sinon.stub().returns(of(record));
      const completion = sinon.stub().resolves(record);
      const transition = sinon.stub(TriggerService, 'transitionWorkflow').returns(of(record));
      fixture.services.emailservice = { sendRecordNotification: notification };
      fixture.services.recordsservice = { updateNotificationLog: completion };
      const email = Object.freeze({ onNotifySuccess: [{ function: 'record.updateNotificationLog' }] });
      const hooks = [
        { function: 'workflow.runHooksSync', options: { hooks: [
          { function: 'email.sendRecordNotification', options: email },
          { function: 'workflow.transition', options: { starting: true } },
        ] } },
        { function: 'email.sendRecordNotification', options: {} },
      ];
      const result = TriggerService.runHooksSync('record', record, { hooks }, actor, response, context);
      sinon.assert.notCalled(notification);
      expect(await firstValueFrom(result)).to.equal(record);
      sinon.assert.calledTwice(notification);
      sinon.assert.calledOn(notification, fixture.services.emailservice);
      expect(notification.firstCall.args).to.deep.equal(['record', record, email, actor, response, context]);
      sinon.assert.calledOnceWithExactly(transition, 'record', record, { starting: true }, actor, response, context);
      expect(notification.firstCall.calledBefore(transition.firstCall)).to.equal(true);
      expect(notification.lastCall.calledAfter(transition.firstCall)).to.equal(true);
      sinon.assert.notCalled(completion);
    });

    it('preflights queued callbacks and binds the selected record service receiver', async () => {
      const record = {};
      const triggerConfiguration = { function: 'pdf.create', options: {} };
      const queue = sinon.stub().returns(of(record));
      const createPDF = sinon.stub().resolves(record);
      fixture.services.rdmpservice = { queueTriggerCall: queue };
      fixture.services.pdfservice = { createPDF };
      const hooks = [{ function: 'record.queueTriggerCall', options: { triggerConfiguration } }];
      await firstValueFrom(TriggerService.runHooksSync('record', record, { hooks }, {}));
      sinon.assert.calledOn(queue, fixture.services.rdmpservice);
      expect(queue.firstCall.args[2].triggerConfiguration).to.equal(triggerConfiguration);
      sinon.assert.notCalled(createPDF);
      const { Services } = require('../../src/services/RDMPService');
      const worker = new Services.RDMPS({
        log: fixture.log, config: {}, resolveHook, queue: { now: sinon.stub() },
      identities: { list: sinon.stub().resolves([]) },
      counters: { incrementGlobal: sinon.stub() },
      effectiveUser: async (user: unknown) => user, translate: (key: string) => key, interpolate: (message: string) => message,
      workspaces: { addWorkspaceToRecord: sinon.stub(), removeWorkspaceFromRecord: sinon.stub() },
      });
      const data = { oid: 'record', record, triggerConfiguration: { function: 'pdf.create', options: {} }, user: {} };
      expect(await worker.queuedTriggerSubscriptionHandler({ attrs: { data } })).to.equal(record);
      sinon.assert.calledOnceWithExactly(createPDF, 'record', record, {}, data.user);
      sinon.assert.calledOn(createPDF, fixture.services.pdfservice);
    });

    it('rejects unknown or inherited declarations throughout the group before dispatch', () => {
      const notify = sinon.stub().returns(of({}));
      fixture.services.emailservice = { sendRecordNotification: notify };
      const valid = { function: 'email.sendRecordNotification' };
      for (const invalid of [
        { function: 'constructor' }, { function: 'workflow.toString' },
        { function: historicalActionNames.inheritedEmail }, { function: 'unknown.operation' },
        Object.create({ function: 'email.sendRecordNotification' }),
      ]) {
        for (const options of [{ hooks: [invalid] }, { onNotifySuccess: [invalid] }, { triggerConfiguration: invalid }]) {
          const hooks = [valid, { ...valid, options }];
          expect(() => TriggerService.runHooksSync('record', {}, { hooks }, {})).to.throw();
        }
      }
      sinon.assert.notCalled(notify);
    });
  });

  it('renders readable English errors for workspace triggers without custom language codes', async function () {
    const english = require('../../../../language-defaults/en/translation.json');
    const metadata = require('../../../../language-defaults/meta.json');
    const translator = i18next.createInstance();
    await translator.init({ lng: 'en', resources: { en: { translation: english } } });
    (TranslationService.t as sinon.SinonStub).callsFake((key: string) => translator.t(key));

    for (const [method, key] of [
      ['rejectOperation', '@record-operation-rejected'],
      ['requireRelatedRecordEditAccess', '@related-record-edit-access-denied'],
      ['hydrateFromRelatedRecord', '@related-record-access-denied'],
      ['preserveSavedFields', '@record-unavailable'],
    ]) {
      await rejects(TriggerService[method]('ws-1', {}, {}, {}), (error: unknown) => {
        if (!RBValidationError.isRBValidationError(error)) return false;
        const { title, detail } = error.displayErrors[0];
        expect(title).to.equal(key);
        expect(detail).to.be.a('string').and.match(/^[^@\s]/);
        expect(detail).to.equal(english[key]);
        expect(metadata[key].contentFormat).to.equal('plain');
        return true;
      });
    }

    await rejects(
      TriggerService.requireRelatedRecordEditAccess('ws-1', {}, { errorLanguageCode: 'Select a plan.' }, {}),
      (error: unknown) => {
        if (!RBValidationError.isRBValidationError(error)) return false;
        const { title, detail } = error.displayErrors[0];
        expect(title).to.equal('@record-save-authorization-failed');
        expect(translator.t(title ?? '')).to.match(/^[^@\s]/);
        expect(detail).to.equal('Select a plan.');
        return true;
      }
    );
  });

  it('patches fields using the saved record and normalizes legacy timestamps to calendar dates', async function () {
    fixture.config.record = { calendarTimeZone: 'Australia/Sydney' };
    const metaMetadata = { brandId: 'brand-1', type: 'publication' };
    const record = { metaMetadata, metadata: { embargoUntil: null as string | null, citation: 'submitted' } };
    (RecordsService.getMeta as sinon.SinonStub).resolves({
      redboxOid: 'fixture', metaMetadata, metadata: { date: '2026-11-26T13:00:00Z' },
    });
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

  describe('user-dependent trigger conditions', function () {
    const admin = { username: 'admin' };
    const researcher = { username: 'researcher' };
    const triggerCondition = "  <%= user.username !== 'admin' %>  ";

    for (const method of ['rejectOperation', 'patchRecordFields', 'validateFieldUsingRegex']) {
      it(`rejects invalid conditions in ${method} before changing the candidate`, async function () {
        const record = { metadata: { title: 'untouched' } };
        for (const triggerCondition of ['yes', '   ', '<%= null %>', '<%= missing.value %>', false]) {
          await rejects(
            TriggerService[method]('oid', record, { triggerCondition, unset: ['metadata.title'] }, researcher),
            (error: unknown) => RBValidationError.isRBValidationError(error) &&
              error.displayErrors[0].code === 'invalid-hook-configuration'
          );
        }
        expect(record.metadata.title).to.equal('untouched');
      });
    }

    it('only applies conditional patches to the initiating user who matches', async function () {
      const options = { triggerCondition, patch: '{"metadata.status":"pending"}' };
      const record = { metadata: { status: 'approved' } };
      await TriggerService.patchRecordFields('oid', record, options, admin);
      expect(record.metadata.status).to.equal('approved');
      await TriggerService.patchRecordFields('oid', record, options, researcher);
      expect(record.metadata.status).to.equal('pending');
    });

    it('only validates the field for the initiating user who matches', async function () {
      const options = { triggerCondition, fieldDBName: 'metadata.title', regexPattern: '^Valid$' };
      const record = { metadata: { title: 'Invalid' } };
      expect(await TriggerService.validateFieldUsingRegex('oid', record, options, admin)).to.equal(record);
      await rejects(TriggerService.validateFieldUsingRegex('oid', record, options, researcher), RBValidationError);
    });
  });

  describe('validateFieldUsingRegex', function () {
    it('retains a safe field error code and escaped pointer when translation returns prose', async function () {
      const translation = TranslationService as { t: sinon.SinonStub };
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

    it('should reject array values on scalar configs including empty arrays', async function () {
      for (const allowNulls of [true, false]) {
        const options = {
          fieldDBName: 'metadata.field',
          regexPattern: '^test',
          allowNulls,
          errorLanguageCode: '@invalid-scalar',
        };
        for (const value of [['test'], []]) {
          await rejects(
            TriggerService.validateFieldUsingRegex('oid', { metadata: { field: value } }, options),
            (error: unknown) => {
              if (!RBValidationError.isRBValidationError(error)) return false;
              expect(error.displayErrors[0].detail).to.equal('@invalid-scalar');
              return true;
            }
          );
        }
      }
    });

    it('should reject non-array values when arrayObjFieldDBName is configured', async function () {
      const options = {
        fieldDBName: 'metadata.list',
        arrayObjFieldDBName: 'val',
        regexPattern: '^test',
        errorLanguageCode: '@invalid-list',
      };
      await rejects(
        TriggerService.validateFieldUsingRegex('oid', { metadata: { list: 'test1' } }, options),
        (error: unknown) => RBValidationError.isRBValidationError(error)
      );
    });

    it('preserves allowed null and blank positions when trimming without stripping entries', async function () {
      const record = { metadata: { list: [' valid ', null, '  ', undefined, 'another'] } };
      await TriggerService.validateFieldUsingRegex('oid', record, {
        fieldDBName: 'metadata.list',
        arrayOfStrings: true,
        regexPattern: '^[a-z]+$',
        allowNulls: true,
        stripBlankEntries: false,
        trimLeadingAndTrailingSpacesBeforeValidation: true,
      });
      expect(record.metadata.list).to.deep.equal(['valid', null, '', undefined, 'another']);
    });

    it('should validate raw array of strings when arrayOfStrings is enabled with stripBlankEntries', async function () {
      const record = {
        metadata: {
          emails: ['one@uts.edu.au', ' two@STUDENT.UTS.EDU.AU ', '', '   ', null, undefined],
        },
      };
      const options = {
        fieldDBName: 'metadata.emails',
        regexPattern: '^[^\\s@]+@(uts\\.edu\\.au|student\\.uts\\.edu\\.au)$',
        caseSensitive: false,
        allowNulls: false,
        arrayOfStrings: true,
        stripBlankEntries: true,
        trimLeadingAndTrailingSpacesBeforeValidation: true,
        errorLanguageCode: '@invalid-email',
      };

      const result = await TriggerService.validateFieldUsingRegex('oid', record, options);
      expect(result.metadata.emails).to.deep.equal(['one@uts.edu.au', 'two@STUDENT.UTS.EDU.AU']);
    });

    it('should fail raw array of strings when value is not an array, an entry fails regex, or is not a string', async function () {
      const options = {
        fieldDBName: 'metadata.emails',
        regexPattern: '^[^\\s@]+@(uts\\.edu\\.au|student\\.uts\\.edu\\.au)$',
        caseSensitive: false,
        allowNulls: false,
        arrayOfStrings: true,
        stripBlankEntries: true,
        errorLanguageCode: '@invalid-email',
        emptyErrorLanguageCode: '@emails-required',
      };

      await rejects(
        TriggerService.validateFieldUsingRegex('oid', { metadata: { emails: 'one@uts.edu.au' } }, options),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(error.displayErrors[0].detail).to.equal('@emails-required');
          return true;
        }
      );

      for (const bad of [['outside@example.test'], ['one@uts.edu.au', 'outside@example.test'], [{}]]) {
        await rejects(
          TriggerService.validateFieldUsingRegex('oid', { metadata: { emails: bad } }, options),
          (error: unknown) => {
            if (!RBValidationError.isRBValidationError(error)) return false;
            expect(error.displayErrors[0].detail).to.equal('@invalid-email');
            return true;
          }
        );
      }
    });

    it('should enforce allowNulls: false when no non-blank entries remain in raw array of strings', async function () {
      const options = {
        fieldDBName: 'metadata.emails',
        regexPattern: '^[^\\s@]+@uts\\.edu\\.au$',
        allowNulls: false,
        arrayOfStrings: true,
        stripBlankEntries: true,
        errorLanguageCode: '@invalid-email',
        emptyErrorLanguageCode: '@emails-required',
      };

      for (const empty of [[], ['', '   ', null, undefined]]) {
        await rejects(
          TriggerService.validateFieldUsingRegex('oid', { metadata: { emails: empty } }, options),
          (error: unknown) => {
            if (!RBValidationError.isRBValidationError(error)) return false;
            expect(error.displayErrors[0].detail).to.equal('@emails-required');
            return true;
          }
        );
      }
    });

    it('should respect triggerCondition on validateFieldUsingRegex', async function () {
      const options = {
        fieldDBName: 'metadata.access_offsite',
        regexPattern: '^(Yes|No)$',
        allowNulls: false,
        triggerCondition: "<%= record.metadata.share_type === 'SMB' %>",
        errorLanguageCode: '@offsite-required',
      };

      await TriggerService.validateFieldUsingRegex('oid', { metadata: { share_type: 'NFS' } }, options);
      await rejects(
        TriggerService.validateFieldUsingRegex('oid', { metadata: { share_type: 'SMB' } }, options),
        (error: unknown) => RBValidationError.isRBValidationError(error)
      );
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
    it('should validate using template', async function () {
      const record = { metadata: { field: 'value' } };
      const options = {
        template:
          '<% var errorFieldList = []; if (record.metadata.field !== "value") { addError(errorFieldList, "field", "Label", "Error"); } return errorFieldList; %>',
        triggerCondition: 'true',
      };
      sinon.stub(TriggerService, 'metTriggerCondition').returns('true');

      expect(await TriggerService.validateFieldsUsingTemplate('oid', record, options)).to.equal(record);
    });

    it('should throw if template returns errors', async function () {
      const record = { metadata: { field: 'invalid' } };
      const options = {
        template:
          '<% var errorFieldList = []; if (record.metadata.field !== "value") { addError(errorFieldList, "field", "Label", "Error"); } return errorFieldList; %>',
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
      (BrandingService.getBrandById as sinon.SinonStub).returns({ id: 'brand-1' });
      RecordsService.getMeta.resolves(relatedMeta);
      RecordsService.updateMetaInternal.resolves({
        outcome: 'saved-with-warnings',
        wasPersisted: () => true,
        isComplete: () => false,
      });

      await TriggerService.runTemplatesOnRelatedRecord('oid', relatedRecord, options, {});

      expect(RecordsService.updateMetaInternal.called).to.be.true;
      const updateOptions = RecordsService.updateMetaInternal.firstCall.args[0];
      expect(updateOptions.oid).to.equal('related-oid');
      expect(updateOptions.record.metadata.updated).to.equal('true');
      expect(updateOptions.metadataMode).to.equal('pre-applied');
      expect(updateOptions.metadata).to.deep.equal({ updated: 'true' });
    });
  });

  describe('requireRelatedRecordEditAccess', function () {
    const brand = { id: 'brand-1', name: 'default' };
    const user = { username: 'alice', roles: [{ name: 'Researcher' }] };
    const parent = {
      redboxOid: 'parent-1',
      metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      metadata: { title: 'Parent Plan' },
    };

    beforeEach(function () {
      BrandingService.getBrandById.withArgs('brand-1').returns(brand);
      RecordsService.getMeta.withArgs('parent-1').resolves(parent);
      RecordsService.hasEditAccess = sinon.stub().returns(true);
    });

    it('allows create when caller has edit access on same-brand parent at primary or fallback path', async function () {
      const options = {
        parentOidPaths: ['metadata.rdmpOid', 'metadata.rdmp.oid'],
        parentRecordType: 'rdmp',
        errorLanguageCode: '@parent-access-denied',
      };

      const direct = { metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'parent-1' } };
      const nested = { metaMetadata: { brandId: 'brand-1' }, metadata: { rdmp: { oid: 'parent-1' } } };

      expect(await TriggerService.requireRelatedRecordEditAccess('ws-1', direct, options, user)).to.equal(direct);
      expect(await TriggerService.requireRelatedRecordEditAccess('ws-2', nested, options, user)).to.equal(nested);
    });

    it('rejects with authorization RBValidationError when caller lacks edit access, parent is wrong brand/type, or missing', async function () {
      const options = {
        parentOidPaths: ['metadata.rdmpOid', 'metadata.rdmp.oid'],
        parentRecordType: 'rdmp',
        errorLanguageCode: '@parent-access-denied',
      };

      const expectDenied = async (rec: any) => {
        await rejects(
          TriggerService.requireRelatedRecordEditAccess('ws-1', rec, options, user),
          (error: unknown) => {
            if (!RBValidationError.isRBValidationError(error)) return false;
            expect(RBValidationError.classify(error)).to.equal('authorization');
            expect(error.displayErrors[0].detail).to.equal('@parent-access-denied');
            return true;
          }
        );
      };

      // Missing parent OID
      await expectDenied({ metaMetadata: { brandId: 'brand-1' }, metadata: {} });

      // Non-existent parent
      RecordsService.getMeta.withArgs('missing').resolves(undefined);
      await expectDenied({ metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'missing' } });

      // Wrong brand
      RecordsService.getMeta.withArgs('other-brand').resolves({
        metaMetadata: { brandId: 'brand-2', type: 'rdmp' },
      });
      await expectDenied({ metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'other-brand' } });

      // Wrong type
      RecordsService.getMeta.withArgs('wrong-type').resolves({
        metaMetadata: { brandId: 'brand-1', type: 'dataRecord' },
      });
      await expectDenied({ metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'wrong-type' } });

      // No edit access
      RecordsService.hasEditAccess.returns(false);
      await expectDenied({ metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'parent-1' } });
    });

    it('allows missing parent when requireParent is false', async function () {
      const rec = { metaMetadata: { brandId: 'brand-1' }, metadata: {} };
      const result = await TriggerService.requireRelatedRecordEditAccess(
        'ws-1',
        rec,
        { parentOidPaths: ['metadata.rdmpOid'], requireParent: false },
        user
      );
      expect(result).to.equal(rec);
    });
  });

  describe('linkChildToParentRecord', function () {
    const brand = { id: 'brand-1', name: 'default' };
    const user = { username: 'alice', roles: [{ name: 'Researcher' }] };

    it('appends child idempotently with triggers disabled, normalizes string entries, and skips no-op writes', async function () {
      let storedParent: any = {
        redboxOid: 'parent-1',
        metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
        metadata: {
          workspaces: ['ws-string'],
        },
      };
      let mutateCalls = 0;

      BrandingService.getBrandById.withArgs('brand-1').returns(brand);
      RecordsService.getMeta.callsFake(async (oid: string) =>
        oid === 'parent-1' ? structuredClone(storedParent) : { ...child, redboxOid: oid }
      );
      RecordsService.hasEditAccess = sinon.stub().returns(true);
      RecordsService.mutateMetaInternal = sinon.stub().callsFake(async (opts: any) => {
        mutateCalls += 1;
        expect(opts.triggerPreSaveTriggers).to.equal(false);
        expect(opts.triggerPostSaveTriggers).to.equal(false);
        storedParent = opts.mutate(structuredClone(storedParent));
        return { wasPersisted: () => true };
      });

      const options = {
        parentOidPaths: ['metadata.rdmpOid', 'metadata.rdmp.oid'],
        parentRecordType: 'rdmp',
        parentArrayPath: 'metadata.workspaces',
      };
      const child = { metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'parent-1' } };

      // 1. Appends new child
      await TriggerService.linkChildToParentRecord('ws-new', child, options, user);
      expect(mutateCalls).to.equal(1);
      expect(storedParent.metadata.workspaces).to.deep.equal(['ws-string', { id: 'ws-new' }]);

      // 2. Second call is a no-op (no extra write)
      await TriggerService.linkChildToParentRecord('ws-new', child, options, user);
      expect(mutateCalls).to.equal(1);

      // 3. Normalizes bare string entry
      await TriggerService.linkChildToParentRecord('ws-string', child, options, user);
      expect(mutateCalls).to.equal(2);
      expect(storedParent.metadata.workspaces[0]).to.deep.equal({ id: 'ws-string' });

      // 4. Normalizes a legacy { oid } entry in place instead of appending a duplicate
      storedParent.metadata.workspaces.push({ oid: 'ws-legacy', title: 'Legacy' });
      await TriggerService.linkChildToParentRecord('ws-legacy', child, options, user);
      expect(mutateCalls).to.equal(3);
      expect(storedParent.metadata.workspaces.filter((entry: any) => entry.id === 'ws-legacy' || entry.oid === 'ws-legacy'))
        .to.deep.equal([{ oid: 'ws-legacy', title: 'Legacy', id: 'ws-legacy' }]);
    });

    it('audits failure when the initiating user lacks edit access', async function () {
      const auditFailures: any[] = [];
      fixture.services = {
        integrationauditservice: {
          startAudit: (oid: string, action: string, opts: any) => ({ oid, action, opts }),
          failAudit: (ctx: any, error: any, details: any) => auditFailures.push({ ctx, error, details }),
        },
      };

      BrandingService.getBrandById.withArgs('brand-1').returns(brand);
      RecordsService.getMeta.resolves({
        redboxOid: 'parent-1',
        metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
        metadata: { workspaces: [] },
      });
      RecordsService.hasEditAccess = sinon.stub().returns(false);
      RecordsService.mutateMetaInternal = sinon.stub();

      const options = {
        parentOidPaths: ['metadata.rdmpOid'],
        parentRecordType: 'rdmp',
        parentArrayPath: 'metadata.workspaces',
      };
      await TriggerService.linkChildToParentRecord(
        'ws-unauth',
        { metaMetadata: { brandId: 'brand-1' }, metadata: { rdmpOid: 'parent-1' } },
        options,
        user
      );

      expect(RecordsService.mutateMetaInternal.called).to.be.false;
      expect(auditFailures).to.have.length(1);
      expect(auditFailures[0].ctx.oid).to.equal('ws-unauth');
      expect(auditFailures[0].details.responseSummary.parentOid).to.equal('parent-1');
    });

    it('persists the mutation outcome and problems through IntegrationAuditService', async function () {
      const createIntegrationAudit = sinon.stub().resolves({ success: true });
      const audit = new AuditServices.IntegrationAuditService({
        environment: 'integrationtest', log: fixture.log, enqueue: sinon.stub(),
        storage: { createIntegrationAudit, getIntegrationAudit: sinon.stub(), countIntegrationAudit: sinon.stub() },
      });
      fixture.services.integrationauditservice = audit;
      const problems = [{ kind: 'conflict', issues: [{ code: 'record-revision-stale' }] }];
      const branding = BrandingService;
      branding.getBrandById.returns(brand);
      Object.assign(RecordsService, {
        getMeta: sinon.stub().callsFake(async (oid: string) => ({
          redboxOid: oid, metaMetadata: { brandId: brand.id }, metadata: { parentOid: 'parent-1' },
        })),
        hasEditAccess: sinon.stub().returns(true),
        mutateMetaInternal: sinon.stub().resolves({ outcome: 'not-saved', problems, wasPersisted: () => false }),
      });
      const child = { metaMetadata: { brandId: brand.id }, metadata: { parentOid: 'parent-1' } };

      expect(await TriggerService.linkChildToParentRecord('child-1', child, {}, user)).to.equal(child);

      const entry = createIntegrationAudit.lastCall.args[0];
      expect(entry.status).to.equal('failed');
      expect(entry.integrationName).to.equal('trigger-service');
      expect(entry.integrationAction).to.equal('related-record-link');
      expect(entry.responseSummary).to.deep.equal({
        parentOid: 'parent-1', childOid: 'child-1', brandId: brand.id, outcome: 'not-saved', problems,
      });
    });
  });

  describe('preserveSavedFields', function () {
    it('restores present fields and unsets absent fields on update, and skips on create', async function () {
      RecordsService.getMeta.withArgs('ws-1').resolves({
        redboxOid: 'ws-1',
        metaMetadata: { brandId: 'brand-1', type: 'genericWorkspace' },
        metadata: { rdmpOid: 'rdmp-1', rdmpTitle: 'Plan 1' },
      });

      const candidate: any = {
        metaMetadata: { brandId: 'brand-1', type: 'genericWorkspace' },
        metadata: { title: 'Edited', rdmpOid: 'rdmp-2', rdmp: { oid: 'rdmp-2' } },
      };
      const options = { fields: ['metadata.rdmpOid', 'metadata.rdmpTitle', 'metadata.rdmp'] };

      // Skips on create
      const onCreate = structuredClone(candidate);
      await TriggerService.preserveSavedFields('ws-1', onCreate, options, {}, undefined, { operation: 'create' });
      expect(onCreate.metadata.rdmpOid).to.equal('rdmp-2');

      // Restores & unsets on update
      await TriggerService.preserveSavedFields('ws-1', candidate, options, {}, undefined, { operation: 'update' });
      expect(candidate.metadata.rdmpOid).to.equal('rdmp-1');
      expect(candidate.metadata.rdmpTitle).to.equal('Plan 1');
      expect(candidate.metadata).not.to.have.property('rdmp');
      expect(candidate.metadata.title).to.equal('Edited');
    });

    it('rejects when the saved record and candidate both lack brand or type', async function () {
      RecordsService.getMeta.withArgs('ws-blank').resolves({ redboxOid: 'ws-blank', metaMetadata: {}, metadata: {} });
      await rejects(
        TriggerService.preserveSavedFields(
          'ws-blank',
          { metaMetadata: {}, metadata: {} },
          { fields: ['metadata.rdmpOid'], unavailableErrorLanguageCode: '@ws-unavailable' },
          {},
          undefined,
          { operation: 'update' }
        ),
        (error: unknown) => RBValidationError.isRBValidationError(error) && RBValidationError.classify(error) === 'processing'
      );
    });

    it('rejects with processing error when saved record brand or type mismatches', async function () {
      RecordsService.getMeta.withArgs('ws-1').resolves({
        redboxOid: 'ws-1',
        metaMetadata: { brandId: 'brand-other', type: 'genericWorkspace' },
        metadata: {},
      });
      await rejects(
        TriggerService.preserveSavedFields(
          'ws-1',
          { metaMetadata: { brandId: 'brand-1', type: 'genericWorkspace' }, metadata: {} },
          { fields: ['metadata.rdmpOid'], unavailableErrorLanguageCode: '@ws-unavailable' },
          {},
          undefined,
          { operation: 'update' }
        ),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(RBValidationError.classify(error)).to.equal('processing');
          expect(error.displayErrors[0].detail).to.equal('@ws-unavailable');
          return true;
        }
      );
    });
  });

  describe('hydrateFromRelatedRecord', function () {
    const brand = { id: 'brand-1', name: 'default' };
    const viewer = { username: 'viewer', roles: [{ name: 'Researcher' }] };
    const editor = { username: 'editor', roles: [{ name: 'Researcher' }] };
    const parent = {
      metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      metadata: {
        title: 'My Plan',
        contributor_data_manager: { email: ' dm@uts.edu.au ', text_full_name: 'Data Manager' },
        contributor_ci: { email: 'ci@uts.edu.au' },
      },
    };
    const baseOptions = {
      parentOidPaths: ['metadata.rdmpOid'],
      parentRecordType: 'rdmp',
      errorLanguageCode: '@parent-access-denied',
      mappings: [
        { to: 'metadata.rdmpTitle', from: 'metadata.title' },
        { to: 'metadata.contributor_data_manager', from: 'metadata.contributor_data_manager.email', trim: true },
        {
          to: 'metadata.contributor_data_manager_name',
          from: ['metadata.contributor_data_manager.name', 'metadata.contributor_data_manager.text_full_name'],
          trim: true,
        },
        { to: 'metadata.type', value: 'storage' },
        {
          to: 'metadata.rdmpLink',
          template:
            '/<%= encodeURIComponent(brand.name) %>/<%= encodeURIComponent(defaultPortal) %>/record/view/<%= encodeURIComponent(parentOid) %>',
        },
      ],
    };

    beforeEach(function () {
      BrandingService.getBrandById.withArgs('brand-1').returns(brand);
      RecordsService.getMeta.withArgs('rdmp-1').resolves(parent);
      RecordsService.hasViewAccess = sinon
        .stub()
        .callsFake((_b: any, u: any) => u?.username === 'viewer' || u?.username === 'editor');
      RecordsService.hasEditAccess = sinon
        .stub()
        .callsFake((_b: any, u: any) => u?.username === 'editor');
      fixture.config = { auth: { defaultPortal: 'rdmp' } };
    });

    it('rejects invalid requiredAccess values before looking up a parent', async function () {
      const record = { metaMetadata: { brandId: brand.id }, metadata: { rdmpOid: 'rdmp-1' } };
      for (const requiredAccess of ['write', 'Edit', 'editor', '', ' edit ', null, false, undefined]) {
        await rejects(
          TriggerService.hydrateFromRelatedRecord('ws-1', record, { ...baseOptions, requiredAccess }, viewer),
          (error: unknown) => RBValidationError.isRBValidationError(error) &&
            RBValidationError.classify(error) === 'processing' &&
            error.displayErrors[0].code === 'invalid-hook-configuration'
        );
      }
      expect(RecordsService.getMeta.notCalled).to.equal(true);
    });

    it('prevents hydration from a different brand even when view access would pass', async function () {
      const record = { metaMetadata: { brandId: 'other-brand' }, metadata: { rdmpOid: 'rdmp-1' } };
      BrandingService.getBrandById.withArgs('other-brand').returns({ id: 'other-brand' });
      await rejects(
        TriggerService.hydrateFromRelatedRecord('ws-1', record, { ...baseOptions, requiredAccess: 'view' }, viewer),
        (error: unknown) => RBValidationError.isRBValidationError(error) &&
          RBValidationError.classify(error) === 'authorization'
      );
      expect(record.metadata).to.deep.equal({ rdmpOid: 'rdmp-1' });
    });

    it('hydrates mapped fields, static values, and templates when caller has view access (default)', async function () {
      const record: any = {
        metaMetadata: { brandId: 'brand-1', type: 'servicenow-catalog-storage-isilon' },
        metadata: { rdmpOid: 'rdmp-1' },
      };

      await TriggerService.hydrateFromRelatedRecord('ws-1', record, baseOptions, viewer);

      expect(record.metadata).to.deep.include({
        rdmpTitle: 'My Plan',
        contributor_data_manager: 'dm@uts.edu.au',
        contributor_data_manager_name: 'Data Manager',
        type: 'storage',
        rdmpLink: '/default/rdmp/record/view/rdmp-1',
      });
    });

    it('rejects with authorization RBValidationError when caller lacks view access', async function () {
      const stranger = { username: 'stranger', roles: [{ name: 'Researcher' }] };
      const record: any = {
        metaMetadata: { brandId: 'brand-1', type: 'servicenow-catalog-storage-isilon' },
        metadata: { rdmpOid: 'rdmp-1' },
      };

      await rejects(
        TriggerService.hydrateFromRelatedRecord('ws-1', record, baseOptions, stranger),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(RBValidationError.classify(error)).to.equal('authorization');
          expect(error.displayErrors[0].detail).to.equal('@parent-access-denied');
          return true;
        }
      );
      expect(record.metadata).not.to.have.property('rdmpTitle');
    });

    it('enforces edit access when requiredAccess is edit', async function () {
      const editOptions = { ...baseOptions, requiredAccess: 'edit' };
      const viewerRecord: any = {
        metaMetadata: { brandId: 'brand-1', type: 'servicenow-catalog-storage-isilon' },
        metadata: { rdmpOid: 'rdmp-1' },
      };

      await rejects(
        TriggerService.hydrateFromRelatedRecord('ws-1', viewerRecord, editOptions, viewer),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(RBValidationError.classify(error)).to.equal('authorization');
          return true;
        }
      );
      expect(viewerRecord.metadata).not.to.have.property('rdmpTitle');

      const editorRecord: any = {
        metaMetadata: { brandId: 'brand-1', type: 'servicenow-catalog-storage-isilon' },
        metadata: { rdmpOid: 'rdmp-1' },
      };
      await TriggerService.hydrateFromRelatedRecord('ws-1', editorRecord, editOptions, editor);
      expect(editorRecord.metadata.rdmpTitle).to.equal('My Plan');
    });
  });

  describe('patchRecordFields', function () {
    it('unsets configured fields unconditionally or when triggerCondition matches', async function () {
      const record: any = {
        metadata: { share_type: 'NFS', access_offsite: 'Yes', servicenow_sys_id: 'forged', keep: 'ok' },
      };

      await TriggerService.patchRecordFields('ws-1', record, { unset: ['metadata.servicenow_sys_id'] });
      expect(record.metadata).not.to.have.property('servicenow_sys_id');
      expect(record.metadata.access_offsite).to.equal('Yes');

      await TriggerService.patchRecordFields('ws-1', record, {
        unset: ['metadata.access_offsite'],
        triggerCondition: "<%= record.metadata.share_type === 'SMB' %>",
      });
      expect(record.metadata.access_offsite).to.equal('Yes');

      await TriggerService.patchRecordFields('ws-1', record, {
        unset: ['metadata.access_offsite'],
        triggerCondition: "<%= record.metadata.share_type === 'NFS' %>",
      });
      expect(record.metadata).not.to.have.property('access_offsite');
      expect(record.metadata.keep).to.equal('ok');
    });

    it('withholds missing or mismatched saved records from patch templates', async function () {
      const metaMetadata = { brandId: 'brand-1', type: 'publication' };
      const record = { redboxOid: 'pub-1', metaMetadata, metadata: { title: 'T' } };
      for (const saved of [
        undefined,
        { redboxOid: 'other', metaMetadata },
        { redboxOid: 'pub-1', metaMetadata: { ...metaMetadata, brandId: 'other' } },
        { redboxOid: 'pub-1', metaMetadata: { ...metaMetadata, type: 'other' } },
        { redboxOid: 'pub-1', metaMetadata: {} },
      ]) {
        (RecordsService.getMeta as sinon.SinonStub).resolves(saved);
        await rejects(
          TriggerService.patchRecordFields('pub-1', record, {
            readSavedRecord: true,
            patch: '<%= JSON.stringify({ "metadata.copy": original }) %>',
            unset: ['metadata.title'],
          }, {}, undefined, { operation: 'update' }),
          (error: unknown) => RBValidationError.isRBValidationError(error) &&
            error.displayErrors[0].code === 'record-unavailable'
        );
        expect(record.metadata).to.deep.equal({ title: 'T' });
      }
    });

    it('applies a templated patch using the saved record when readSavedRecord is set', async function () {
      const metaMetadata = { brandId: 'brand-1', type: 'publication' };
      (RecordsService.getMeta as sinon.SinonStub).withArgs('pub-1').resolves({
        redboxOid: 'pub-1', metaMetadata, metadata: { embargoUntil: '2027-01-01' },
      });
      const record = { metaMetadata, metadata: { title: 'T' } };
      await TriggerService.patchRecordFields('pub-1', record, {
        readSavedRecord: true,
        patch: '<%= JSON.stringify({ "metadata.embargoUntil": original.metadata.embargoUntil }) %>',
      });
      expect(record.metadata).to.deep.equal({ title: 'T', embargoUntil: '2027-01-01' });
    });
  });

  describe('rejectOperation', function () {
    it('rejects unconditionally when no triggerCondition is supplied', async function () {
      await rejects(
        TriggerService.rejectOperation('oid', {}, { errorLanguageCode: '@legacy-disabled', errorCode: 'legacy' }),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(error.displayErrors[0].detail).to.equal('@legacy-disabled');
          expect(error.displayErrors[0].code).to.equal('legacy');
          return true;
        }
      );
    });

    it('rejects only when triggerCondition evaluates to true', async function () {
      const options = {
        triggerCondition: "<%= record.workflow.stage === 'provisioned' %>",
        errorLanguageCode: '@transition-requires-confirmation',
      };
      await TriggerService.rejectOperation('oid', { workflow: { stage: 'draft' } }, options);
      await rejects(
        TriggerService.rejectOperation('oid', { workflow: { stage: 'provisioned' } }, options),
        (error: unknown) => {
          if (!RBValidationError.isRBValidationError(error)) return false;
          expect(error.displayErrors[0].detail).to.equal('@transition-requires-confirmation');
          return true;
        }
      );
    });
  });
});
