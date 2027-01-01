import axios = require('axios');
import { Services } from '../../src/services/DoiService.js';
import * as configuration from '../../src/integrations/doi/config.js';
import { doiAudit } from '../../src/integrations/doi/audit.js';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { Buffer } from 'buffer';
import _ from 'lodash';
import { brandingConfigurationDefaults } from '../../src/config/brandingConfigurationDefaults.config.js';
import { createDefaultBinding, type DoiProfile } from '../../src/configmodels/DoiPublishing.js';
import { createDomainFixture } from './testHelper.js';

describe('DoiService', function () {
  let service: any;
  let fixture: any;
  let programs: any;
  let collaborators: any;
  let originalEnv: NodeJS.ProcessEnv;
  let axiosGetStub: sinon.SinonStub;
  const testDoiProfile: DoiProfile = {
    enabled: true,
    label: 'Data Publication',
    metadata: {
      prefix: createDefaultBinding('', '10.1234'),
      url: {
        kind: 'jsonata',
        expression: `'https://redboxresearchdata.com.au/published/' & oid`,
      },
      publicationYear: {
        kind: 'jsonata',
        expression: `record.metadata.citation_publication_date ? $substring(record.metadata.citation_publication_date, 0, 4) : $substring(now, 0, 4)`,
      },
      publisher: createDefaultBinding('record.metadata.citation_publisher'),
      creators: [
        {
          sourcePath: 'metadata.creators',
          itemMode: 'array',
          name: {
            kind: 'jsonata',
            expression: `item.text_full_name ? item.text_full_name : item.family_name & ', ' & item.given_name`,
          },
          nameType: createDefaultBinding('', 'Personal'),
          givenName: createDefaultBinding('item.given_name'),
          familyName: createDefaultBinding('item.family_name'),
        },
      ],
      titles: [
        {
          title: createDefaultBinding('record.metadata.citation_title'),
        },
      ],
      types: {
        resourceTypeGeneral: createDefaultBinding('', 'Dataset'),
        resourceType: createDefaultBinding('', 'Dataset'),
      },
    },
    writeBack: {
      citationUrlPath: 'metadata.citation_url',
      citationDoiPath: 'metadata.citation_doi',
      generatedCitationPath: 'metadata.citation_generated',
      citationString: {
        kind: 'jsonata',
        expression: `record.metadata.citation_title & ". " & record.metadata.citation_publisher & ". https://doi.org/" & record.metadata.citation_doi`,
      },
    },
    validation: {
      requireUrl: true,
      requirePublisher: true,
      requirePublicationYear: true,
      requireCreators: true,
      requireTitles: false,
    },
  };
  const baseDoiPublishing = {
    ..._.cloneDeep(brandingConfigurationDefaults.doiPublishing)!,
    defaultProfile: 'dataPublication',
    profiles: {
      dataPublication: testDoiProfile,
    },
  };

  function withBrand<T extends Record<string, unknown>>(record: T): T & { metaMetadata: { brandId: string } } {
    return {
      ...record,
      metaMetadata: { brandId: 'default' },
    };
  }

  function brandRecord(): { metaMetadata: { brandId: string }; metadata: Record<string, unknown> } {
    return withBrand({ metadata: {} });
  }

  beforeEach(function () {
    originalEnv = { ...process.env };
    fixture = createDomainFixture({
      config: {
        auth: {
          defaultBrand: 'default',
          defaultPortal: 'portal',
          roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
        },
        brandingAware: sinon.stub(),
        brandingConfigurationDefaults: {
          doiPublishing: {
            ..._.cloneDeep(baseDoiPublishing),
            connection: {
              ..._.cloneDeep(baseDoiPublishing.connection),
              username: 'user',
              password: 'pwd',
            },
            profiles: _.cloneDeep(baseDoiPublishing.profiles),
          },
        },
      },
    });
    collaborators = {};
    fixture.config.brandingAware.withArgs('default').returns(fixture.config.brandingConfigurationDefaults);

    collaborators.TranslationService = {
      t: sinon.stub().returnsArg(0),
    };
    collaborators.RecordsService = {
      updateMetaInternal: sinon.stub().resolves({ wasPersisted: () => true, isComplete: () => true }),
    };
    collaborators.IntegrationAuditService = {
      startAudit: sinon.stub().returns({}),
      completeAudit: sinon.stub(),
      failAudit: sinon.stub(),
    };
    collaborators.BrandingService = {
      getBrand: sinon.stub().returns({}),
      getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
    };

    programs = { create() {}, update() {}, delete() {}, changeState() {} };
    axiosGetStub = sinon.stub(axios, 'get');
    sinon.stub(programs, 'create').resolves({
      doi: '10.1234/5678',
      statusCode: 201,
      responseSummary: { id: '10.1234/5678' },
    });
    sinon.stub(programs, 'update').resolves({
      doi: '10.1234/5678',
      statusCode: 200,
      responseSummary: { id: '10.1234/5678' },
    });
    sinon.stub(programs, 'delete').resolves({
      statusCode: 204,
      responseSummary: {},
    });

    const input = {
      configuration: (name: string) => fixture.config.brandingAware(name).doiPublishing,
      brandById: (id: string) => collaborators.BrandingService.getBrandById(id),
      env: process.env,
    };
    service = new Services.Doi({
      log: fixture.log,
      programs,
      translate: (key: string) => collaborators.TranslationService.t(key),
      records: collaborators.RecordsService,
      audit: doiAudit(collaborators.IntegrationAuditService),
      configuration: {
        brandById: input.brandById,
        record: (record: Parameters<typeof configuration.resolveDoiPublishingConfig>[1]) =>
          configuration.resolveDoiPublishingConfig(input, record),
        brand: (brand: any) => configuration.resolveDoiPublishingConfigForBrand(input, brand),
      },
    });
  });

  afterEach(function () {
    process.env = originalEnv;
    delete collaborators.TranslationService;
    delete collaborators.RecordsService;
    delete collaborators.IntegrationAuditService;
    delete collaborators.BrandingService;
    sinon.restore();
  });

  describe('publishDoi', function () {
    it('should create DOI through the v2 runtime', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      const result = await service.publishDoi('oid1', record);

      expect(result).to.equal('10.1234/5678');
      expect((programs.create as sinon.SinonStub).calledOnce).to.be.true;
      const runtimeOptions = (programs.create as sinon.SinonStub).firstCall.args[3];
      expect(runtimeOptions.auditContext).to.exist;
      expect(runtimeOptions.requestSummary.action).to.equal('create');
      expect(collaborators.IntegrationAuditService.completeAudit.calledOnce).to.be.true;
      const auditDetails = collaborators.IntegrationAuditService.completeAudit.firstCall.args[1];
      expect(auditDetails.requestSummary.event).to.equal('publish');
      expect(auditDetails.requestSummary.action).to.equal('create');
      expect(auditDetails.requestSummary.profile).to.equal('dataPublication');
      expect(auditDetails.requestSummary.requestBody.data.type).to.equal('dois');
      expect(auditDetails.requestSummary.requestBody.data.attributes.titles[0].title).to.equal('My Title');
    });

    it('should skip DOI update when the stored DOI prefix does not match the configured profile prefix', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_doi: 'xxxxx/5678',
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      const result = await service.publishDoi('oid1', record, 'publish', 'update');

      expect(result).to.equal(null);
      expect((programs.update as sinon.SinonStub).called).to.be.false;
    });

    it('updates DOI metadata without requesting a state transition', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_doi: '10.1234/5678',
          citation_title: 'Updated title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      await service.publishDoi('oid1', record, 'publish', 'update', { metadataOnly: true });
      await service.publishDoi('oid1', record, 'publish', 'update', { metadataOnly: 'true' });

      const updateCalls = (programs.update as sinon.SinonStub).getCalls();
      expect(updateCalls).to.have.length(2);
      for (const updateCall of updateCalls) {
        expect(updateCall.args[3].data.attributes).to.not.have.property('event');
        expect(updateCall.args[3].data.attributes.titles).to.deep.equal([{ title: 'Updated title' }]);
        expect(updateCall.args[4].requestSummary).to.not.have.property('event');
      }
    });

    it('warns and keeps the event when metadataOnly is set on a DOI create', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'New title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      await service.publishDoi('oid1', record, 'draft', 'create', { metadataOnly: true });

      const createCall = (programs.create as sinon.SinonStub).firstCall;
      expect(createCall.args[2].data.attributes.event).to.equal('draft');
      expect((fixture.log.warn as sinon.SinonStub).calledWithMatch('Ignoring metadataOnly for oid oid1')).to.be.true;
    });

    it('keeps explicit and configured events on ordinary DOI updates', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_doi: '10.1234/5678',
          citation_title: 'Updated title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });
      fixture.config.brandingConfigurationDefaults.doiPublishing.operations.updateEvent = 'draft';

      await service.publishDoi('oid1', record, 'publish', 'update');
      await service.publishDoi('oid1', record, '', 'update');

      const updateCalls = (programs.update as sinon.SinonStub).getCalls();
      expect(updateCalls).to.have.length(2);
      expect(updateCalls[0].args[3].data.attributes.event).to.equal('publish');
      expect(updateCalls[1].args[3].data.attributes.event).to.equal('draft');
    });

    it('should include the DOI request body in failure audits when the downstream create call fails', async function () {
      (programs.create as sinon.SinonStub).rejects({
        statusCode: 422,
        responseBody: {
          errors: [{ title: 'Bad request' }],
        },
      });

      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      let thrown: unknown;
      try {
        await service.publishDoi('oid1', record);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).to.exist;
      expect(collaborators.IntegrationAuditService.failAudit.calledOnce).to.be.true;
      const auditDetails = collaborators.IntegrationAuditService.failAudit.firstCall.args[2];
      expect(auditDetails.requestSummary.requestBody.data.type).to.equal('dois');
      expect(auditDetails.requestSummary.requestBody.data.attributes.titles[0].title).to.equal('My Title');
      expect(auditDetails.responseSummary.errors[0].title).to.equal('Bad request');
    });

    it('should include the partial DOI request body in failure audits when payload validation fails', async function () {
      // Required-field validation only runs for findable ('publish') events, and the
      // require* flags default to off, so enable the title check explicitly here.
      fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication.validation.requireTitles = true;
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      let thrown: unknown;
      try {
        await service.publishDoi('oid1', record, 'publish');
      } catch (error) {
        thrown = error;
      }

      expect(thrown).to.exist;
      expect((programs.create as sinon.SinonStub).called).to.be.false;
      expect(collaborators.IntegrationAuditService.failAudit.calledOnce).to.be.true;
      const auditDetails = collaborators.IntegrationAuditService.failAudit.firstCall.args[2];
      expect(auditDetails.requestSummary.event).to.equal('publish');
      expect(auditDetails.requestSummary.action).to.equal('create');
      expect(auditDetails.requestSummary.requestBody.data.type).to.equal('dois');
      expect(auditDetails.requestSummary.requestBody.data.attributes.publisher).to.equal('My Publisher');
      expect(auditDetails.requestSummary.requestBody.data.attributes.publicationYear).to.equal('2023');
      expect(auditDetails.requestSummary.requestBody.data.attributes.creators[0].name).to.equal('Last, First');
      expect(auditDetails.requestSummary.requestBody.data.attributes.titles).to.equal(undefined);
      expect(auditDetails.responseSummary.displayErrors[0].code).to.equal('title-required');
    });

    it('should include a technical response summary when the DOI HTTP error has no response body', async function () {
      const transportError = new Error('socket hang up');
      (transportError as Error & { code?: string }).code = 'ECONNRESET';
      const doiHttpError = new Error('DOI HTTP request failed for post /dois');
      doiHttpError.name = 'DoiHttpError';
      Object.assign(doiHttpError, {
        statusCode: 502,
        cause: transportError,
      });
      (programs.create as sinon.SinonStub).rejects(doiHttpError);

      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      let thrown: unknown;
      try {
        await service.publishDoi('oid1', record, 'draft');
      } catch (error) {
        thrown = error;
      }

      expect(thrown).to.exist;
      expect(collaborators.IntegrationAuditService.failAudit.calledOnce).to.be.true;
      const auditDetails = collaborators.IntegrationAuditService.failAudit.firstCall.args[2];
      expect(auditDetails.requestSummary.requestBody.data.type).to.equal('dois');
      expect(auditDetails.responseSummary.errorType).to.equal('DoiHttpError');
      expect(auditDetails.responseSummary.message).to.equal('DOI HTTP request failed for post /dois');
      expect(auditDetails.responseSummary.statusCode).to.equal(502);
      expect(auditDetails.responseSummary.causeCode).to.equal('ECONNRESET');
      expect(auditDetails.responseSummary.causeMessage).to.equal('socket hang up');
    });
  });

  describe('related DOI mapping inputs', function () {
    const request = { relations: [{ relationId: 'activities', required: true }] };
    const user = { username: 'owner' };

    function recordForMapping() {
      return withBrand({
        redboxOid: 'oid1',
        revision: 7,
        metadata: {
          activities: ['unsaved-reference'],
          citation_title: 'Local title',
          citation_publisher: 'Local publisher',
          citation_publication_date: '2023-04-01',
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_doi: '10.1234/existing',
        },
      });
    }

    function configureRelatedMapping() {
      const profile = fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication;
      profile.metadata.publisher = createDefaultBinding('record.relatedMetadata.activities.records[0].metadata.title');
      profile.metadata.url = {
        kind: 'handlebars',
        template: 'https://example.org/{{record.relatedMetadata.activities.records.[0].metadata.title}}',
      };
      profile.metadata.publicationYear = {
        kind: 'jsonata',
        expression: 'record.relatedMetadata.activities.records[0].metadata.year',
      };
      profile.metadata.titles = [
        { sourcePath: 'relatedMetadata.activities.records', title: createDefaultBinding('item.metadata.title') },
      ];
      profile.writeBack.citationString = {
        kind: 'handlebars',
        template: '{{record.relatedMetadata.activities.records.[0].metadata.title}} {{record.metadata.citation_doi}}',
      };
      let generation = 0;
      const enrich = sinon.stub().callsFake(async (record: any) => ({
        ..._.cloneDeep(record),
        relatedMetadata: {
          activities: {
            status: 'resolved',
            issues: [],
            records: [{ metadata: { title: `Fresh${++generation}`, year: '2026' } }],
          },
        },
      }));
      collaborators.RecordsService.enrichWithRelatedMetadata = enrich;
      return enrich;
    }

    it('uses one fresh view for path, template, JSONata and array bindings on each create/update', async function () {
      const enrich = configureRelatedMapping();
      const record = recordForMapping();
      const before = _.cloneDeep(record);
      for (const [index, action] of ['create', 'update'].entries()) {
        await service.publishDoi('oid1', record, 'publish', action, { relatedMetadata: request, user });
        const run = action === 'create' ? programs.create : programs.update;
        const payload = (run as sinon.SinonStub).firstCall.args[action === 'create' ? 2 : 3];
        expect(payload.data.attributes).to.include({
          publisher: `Fresh${index + 1}`,
          publicationYear: '2026',
          url: `https://example.org/Fresh${index + 1}`,
        });
        expect(payload.data.attributes.titles).to.deep.equal([{ title: `Fresh${index + 1}` }]);
      }
      expect(enrich.callCount).to.equal(2);
      expect(enrich.firstCall.args).to.deep.equal([
        record,
        {
          brand: { id: 'brand-1', name: 'default' },
          user,
          audience: 'service',
          serviceId: 'DoiService',
        },
        request,
      ]);
      expect(record).to.deep.equal(before);
    });

    it('writes only DOI/citation deltas from the original revision and reuses mapping data', async function () {
      const enrich = configureRelatedMapping();
      const record = recordForMapping();
      const originalMetadata = _.cloneDeep(record.metadata);
      await service.publishDoiTrigger('oid1', record, { forceRun: true, relatedMetadata: request }, user);
      expect(enrich.calledOnce).to.equal(true);
      const write = collaborators.RecordsService.updateMetaInternal.firstCall.args[0];
      expect(write.record).to.equal(record);
      expect(write.record.revision).to.equal(7);
      expect(write.record).not.to.have.property('relatedMetadata');
      expect(write.metadata).to.deep.equal({
        citation_doi: '10.1234/5678',
        citation_url: 'https://example.org/Fresh1',
        citation_generated: 'Fresh1 10.1234/5678',
      });
      expect(record.metadata).to.deep.equal({ ...originalMetadata, ...write.metadata });
      expect(write.metadataMode).to.equal('pre-applied');
      expect(write.mutationClass).to.equal('external-side-effect');
    });

    it('rejects raw related-data path copies before HTTP or writeback', async function () {
      configureRelatedMapping();
      const profile = fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication;
      for (const sourcePath of [
        'relatedMetadata.activities.records[0].metadata',
        '["relatedMetadata"].activities.records[0].metadata',
        'relatedMetadata',
      ]) {
        profile.writeBack.extraFields = [{ sourcePath, targetPath: 'metadata.activityCopy' }];
        const record = recordForMapping();
        const before = _.cloneDeep(record);
        for (const execute of [
          () => service.publishDoiTrigger('oid1', record, { forceRun: true, relatedMetadata: request }, user),
          () => service.addDoiDataToRecord('oid1', record, '10.1234/5678'),
        ]) {
          let error: unknown;
          try {
            await execute();
          } catch (caught) {
            error = caught;
          }
          expect(String(error)).to.contain('Invalid DOI writeBack.extraFields sourcePath');
          expect(String(error)).to.contain('copying relatedMetadata is not permitted');
          expect(record).to.deep.equal(before);
        }
      }
      expect(collaborators.RecordsService.updateMetaInternal.called).to.equal(false);
      expect((programs.create as sinon.SinonStub).called).to.equal(false);
    });

    it('copies extra fields only from the original record while computing a related citation', async function () {
      const enrich = configureRelatedMapping();
      // Distinguish original local metadata from the detached mapping input.
      enrich.callsFake(async (record: any) => ({
        ..._.cloneDeep(record),
        metadata: { ...record.metadata, citation_title: 'Detached title' },
        relatedMetadata: {
          activities: {
            status: 'resolved',
            issues: [],
            records: [{ metadata: { title: 'Related title', year: '2026' } }],
          },
        },
      }));
      const profile = fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication;
      profile.writeBack.extraFields = [
        { sourcePath: 'metadata.citation_title', targetPath: 'metadata.localTitleCopy' },
        { sourcePath: 'metadata.citation_doi', targetPath: 'metadata.doiCopy' },
      ];
      const record = recordForMapping();
      await service.publishDoiTrigger('oid1', record, { forceRun: true, relatedMetadata: request }, user);
      const write = collaborators.RecordsService.updateMetaInternal.firstCall.args[0];
      expect(write.metadata.localTitleCopy).to.equal('Local title');
      expect(write.metadata.doiCopy).to.equal('10.1234/5678');
      expect(write.metadata.citation_generated).to.equal('Related title 10.1234/5678');
      expect(write.record).not.to.have.property('relatedMetadata');
    });

    it('preserves legacy extra-field copies without related resolution', async function () {
      const profile = fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication;
      profile.writeBack.extraFields = [
        { sourcePath: 'metadata.citation_title', targetPath: 'metadata.localTitleCopy' },
      ];
      const record = recordForMapping();
      const result = await service.addDoiDataToRecord('oid1', record, '10.1234/5678');
      expect(result).to.equal(record);
      expect(result.metadata.localTitleCopy).to.equal('Local title');
    });

    it('uses the sync hook principal and returns the original record', async function () {
      const enrich = configureRelatedMapping();
      const record = recordForMapping();
      const result = await service.publishDoiTriggerSync(
        'oid1',
        record,
        { forceRun: true, relatedMetadata: request },
        user
      );
      expect(result).to.equal(record);
      expect(enrich.calledOnce).to.equal(true);
      expect(enrich.firstCall.args[1].user).to.equal(user);
      expect(record).not.to.have.property('relatedMetadata');
    });

    it('fails through the existing audit path before HTTP when required resolution fails', async function () {
      const enrich = configureRelatedMapping();
      enrich.rejects(new Error('required related source unavailable'));
      let error: unknown;
      try {
        await service.publishDoi('oid1', recordForMapping(), 'publish', 'create', { relatedMetadata: request, user });
      } catch (caught) {
        error = caught;
      }
      expect(error).to.exist;
      expect((programs.create as sinon.SinonStub).called).to.equal(false);
      expect(collaborators.IntegrationAuditService.failAudit.calledOnce).to.equal(true);
    });

    it('requires read authority and explicitly rejects the option without enabled v2 publishing', async function () {
      const enrich = configureRelatedMapping();
      for (const enabled of [true, false]) {
        fixture.config.brandingConfigurationDefaults.doiPublishing.enabled = enabled;
        let error: unknown;
        try {
          await service.publishDoi('oid1', recordForMapping(), 'publish', 'create', { relatedMetadata: request });
        } catch (caught) {
          error = caught;
        }
        expect(error).to.exist;
      }
      expect(enrich.called).to.equal(false);
      expect((programs.create as sinon.SinonStub).called).to.equal(false);
      expect(await service.publishDoi('oid1', recordForMapping())).to.equal(null);
    });

    it('permits optional unavailable data through configured binding defaults', async function () {
      const profile = fixture.config.brandingConfigurationDefaults.doiPublishing.profiles.dataPublication;
      profile.metadata.publisher = createDefaultBinding(
        'record.relatedMetadata.activities.records[0].metadata.title',
        'Configured fallback'
      );
      collaborators.RecordsService.enrichWithRelatedMetadata = sinon.stub().callsFake(async (record: any) => ({
        ..._.cloneDeep(record),
        relatedMetadata: { activities: { status: 'unavailable', records: [], issues: [{ code: 'unavailable' }] } },
      }));
      await service.publishDoi('oid1', recordForMapping(), 'publish', 'create', {
        user,
        relatedMetadata: { relations: [{ relationId: 'activities' }] },
      });
      expect((programs.create as sinon.SinonStub).firstCall.args[2].data.attributes.publisher).to.equal(
        'Configured fallback'
      );
    });

    it('preserves normal writeback conflict failures after the external operation', async function () {
      configureRelatedMapping();
      collaborators.RecordsService.updateMetaInternal.resolves({ wasPersisted: () => false, outcome: 'conflict' });
      let error: unknown;
      try {
        await service.publishDoiTrigger('oid1', recordForMapping(), { forceRun: true, relatedMetadata: request }, user);
      } catch (caught) {
        error = caught;
      }
      expect(String(error)).to.contain('conflict');
      expect((programs.create as sinon.SinonStub).calledOnce).to.equal(true);
      expect(collaborators.IntegrationAuditService.failAudit.called).to.equal(true);
    });

    it('does not resolve additional data without the opt-in', async function () {
      const enrich = sinon.stub();
      collaborators.RecordsService.enrichWithRelatedMetadata = enrich;
      await service.publishDoi('oid1', recordForMapping());
      expect(enrich.called).to.equal(false);
    });
  });

  describe('lookupDataciteDois', function () {
    const request = {
      serviceId: 'dataciteDois',
      search: 'climate data',
      start: 0,
      rows: 25,
      branding: 'default',
      portal: 'rdmp',
      brand: { id: 'brand-1', name: 'default' },
      user: {},
      options: {
        baseUrl: 'https://api.datacite.org',
        timeoutMs: 10000,
        maxRows: 25,
        defaultParams: {
          'disable-facets': true,
          state: 'findable',
          sort: 'relevance',
        },
        fields: ['doi', 'titles', 'publisher', 'publicationYear', 'types', 'url'],
        valueField: 'doi',
        includeRaw: true,
        allowEmptySearch: false,
      },
    };

    it('sends expected DataCite request', async function () {
      axiosGetStub.resolves({ data: { data: [], meta: { total: 0, page: 1, totalPages: 0 } } });

      await service.lookupDataciteDois(request);

      expect(axiosGetStub.calledOnce).to.be.true;
      expect(axiosGetStub.firstCall.args[0]).to.equal('https://api.datacite.org/dois');
      const config = axiosGetStub.firstCall.args[1];
      expect(config.timeout).to.equal(10000);
      expect(config.headers).to.deep.equal({ Accept: 'application/vnd.api+json' });
      expect(config.params.get('query')).to.equal('climate data');
      expect(config.params.get('page[number]')).to.equal('1');
      expect(config.params.get('page[size]')).to.equal('25');
      expect(config.params.get('disable-facets')).to.equal('true');
      expect(config.params.get('state')).to.equal('findable');
      expect(config.params.get('sort')).to.equal('relevance');
      expect(config.params.get('fields[dois]')).to.equal('doi,titles,publisher,publicationYear,types,url');
    });

    it('maps DataCite DOI response to typeahead options', async function () {
      axiosGetStub.resolves({
        data: {
          data: [
            {
              id: '10.5438/0014',
              attributes: {
                doi: '10.5438/0014',
                titles: [
                  {
                    title:
                      'DataCite Metadata Schema Documentation for the Publication and Citation of Research Data v4.1',
                  },
                ],
                publisher: 'DataCite',
                publicationYear: 2017,
                url: 'https://schema.datacite.org/meta/kernel-4.1/',
              },
            },
          ],
          meta: { total: 1, page: 1, totalPages: 1 },
          links: { self: 'https://api.datacite.org/dois?page[number]=1' },
        },
      });

      const result = await service.lookupDataciteDois(request);

      expect(result).to.deep.equal({
        data: [
          {
            label:
              'DataCite Metadata Schema Documentation for the Publication and Citation of Research Data v4.1 (10.5438/0014) - DataCite, 2017',
            value: '10.5438/0014',
            sourceType: 'service',
            raw: {
              id: '10.5438/0014',
              attributes: {
                doi: '10.5438/0014',
                titles: [
                  {
                    title:
                      'DataCite Metadata Schema Documentation for the Publication and Citation of Research Data v4.1',
                  },
                ],
                publisher: 'DataCite',
                publicationYear: 2017,
                url: 'https://schema.datacite.org/meta/kernel-4.1/',
              },
            },
          },
        ],
        meta: {
          total: 1,
          totalPages: 1,
          page: 1,
          start: 0,
          rows: 25,
          source: 'datacite',
          links: { self: 'https://api.datacite.org/dois?page[number]=1' },
        },
      });
    });

    it('uses DOI fallback label when title is missing', async function () {
      axiosGetStub.resolves({
        data: {
          data: [
            {
              id: '10.1000/test',
              attributes: {
                doi: '10.1000/test',
              },
            },
          ],
        },
      });

      const result = await service.lookupDataciteDois(request);

      expect(result.data[0].label).to.equal('10.1000/test');
      expect(result.data[0].value).to.equal('10.1000/test');
    });

    it('skips invalid DOI items', async function () {
      axiosGetStub.resolves({
        data: {
          data: [
            { attributes: { titles: [{ title: 'Missing identifier' }] } },
            { id: '10.1000/valid', attributes: { doi: '10.1000/valid' } },
          ],
        },
      });

      const result = await service.lookupDataciteDois(request);

      expect(result.data).to.have.length(1);
      expect(result.data[0].value).to.equal('10.1000/valid');
    });

    it('returns empty result for empty search by default', async function () {
      const result = await service.lookupDataciteDois({
        ...request,
        search: '   ',
      });

      expect(result).to.deep.equal({
        data: [],
        meta: {
          total: 0,
          start: 0,
          rows: 25,
          source: 'datacite',
        },
      });
      expect(axiosGetStub.called).to.be.false;
    });

    it('allows empty search when configured', async function () {
      axiosGetStub.resolves({ data: { data: [] } });

      await service.lookupDataciteDois({
        ...request,
        search: '   ',
        options: {
          ...request.options,
          allowEmptySearch: true,
        },
      });

      expect(axiosGetStub.calledOnce).to.be.true;
      expect(axiosGetStub.firstCall.args[1].params.has('query')).to.equal(false);
    });

    it('caps rows to maxRows', async function () {
      axiosGetStub.resolves({ data: { data: [] } });

      await service.lookupDataciteDois({
        ...request,
        rows: 100,
      });

      expect(axiosGetStub.firstCall.args[1].params.get('page[size]')).to.equal('25');
    });

    it('converts start to DataCite page number', async function () {
      axiosGetStub.resolves({ data: { data: [] } });

      await service.lookupDataciteDois({
        ...request,
        start: 50,
      });

      expect(axiosGetStub.firstCall.args[1].params.get('page[number]')).to.equal('3');
    });

    it('supports custom filters', async function () {
      axiosGetStub.resolves({ data: { data: [] } });

      await service.lookupDataciteDois({
        ...request,
        options: {
          ...request.options,
          defaultParams: {
            'client-id': 'datacite.datacite',
            'resource-type-id': 'dataset',
          },
        },
      });

      expect(axiosGetStub.firstCall.args[1].params.get('client-id')).to.equal('datacite.datacite');
      expect(axiosGetStub.firstCall.args[1].params.get('resource-type-id')).to.equal('dataset');
    });

    it('wraps DataCite HTTP failures', async function () {
      axiosGetStub.rejects({
        isAxiosError: true,
        response: { status: 429 },
      });

      try {
        await service.lookupDataciteDois(request);
        throw new Error('Expected lookup to fail');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('datacite-lookup-failed');
        expect((error as { statusCode?: number }).statusCode).to.equal(429);
      }
    });

    it('exports lookupDataciteDois', function () {
      const exported = service;
      expect(service.exports).to.equal(undefined);
      expect(exported).to.have.property('lookupDataciteDois');
    });
  });

  describe('trigger audit nesting', function () {
    it('preserves metadata writeback failures without forwarding provider credentials to logs', async function () {
      const failure = new Error('private-doi-writeback-credential');
      collaborators.RecordsService.updateMetaInternal.rejects(failure);
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });
      let caught: unknown;
      try {
        await service.publishDoiTrigger('oid1', record, { forceRun: true });
      } catch (error) {
        caught = error;
      }
      expect(caught).to.equal(failure);
      const calls = (fixture.log.error as sinon.SinonStub).getCalls();
      expect(
        calls.some(call => call.args.some(arg => arg === failure || String(arg).includes(failure.message)))
      ).to.equal(false);
      expect(calls.some(call => String(call.args[0]).includes('Failed to persist DOI metadata'))).to.equal(true);
    });

    it('threads the initiating hook actor into the detached DOI metadata writeback', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      await service.publishDoiTrigger('oid1', record, { forceRun: true }, user);

      expect(collaborators.RecordsService.updateMetaInternal.calledOnce).to.equal(true);
      expect(collaborators.RecordsService.updateMetaInternal.firstCall.args[0]).to.deep.include({
        user,
        metadataMode: 'pre-applied',
      });
    });

    it('preserves a non-default record brand on the authoritative internal DOI writeback', async function () {
      const record = {
        metaMetadata: { brandId: 'brand-2' },
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      };

      await service.publishDoiTrigger('oid1', record, { forceRun: true }, { username: 'owner' });

      const writeback = collaborators.RecordsService.updateMetaInternal.firstCall.args[0];
      expect(writeback.record.metaMetadata.brandId).to.equal('brand-2');
      expect(writeback.authorization).to.deep.equal({ kind: 'service' });
    });

    it('should keep trigger and publish spans inside the same trace', async function () {
      collaborators.RecordsService.updateMetaInternal.resolves({
        outcome: 'saved-with-warnings',
        wasPersisted: () => true,
        isComplete: () => false,
      });
      collaborators.IntegrationAuditService.startAudit.onFirstCall().returns({
        traceId: 'trace-1',
        spanId: 'span-parent',
      });
      collaborators.IntegrationAuditService.startAudit.onSecondCall().returns({
        traceId: 'trace-1',
        spanId: 'span-child',
        parentSpanId: 'span-parent',
      });

      const record = withBrand({
        metadata: {
          creators: [{ given_name: 'First', family_name: 'Last' }],
          citation_title: 'My Title',
          citation_publisher: 'My Publisher',
          citation_publication_date: '2023-04-01',
        },
      });

      await service.publishDoiTriggerSync('oid1', record, { forceRun: true });

      expect(collaborators.IntegrationAuditService.startAudit.calledTwice).to.be.true;
      const childAuditOptions = collaborators.IntegrationAuditService.startAudit.secondCall.args[2];
      expect(childAuditOptions.traceId).to.equal('trace-1');
      expect(childAuditOptions.parentSpanId).to.equal('span-parent');
      expect(childAuditOptions.traceId).to.equal(
        collaborators.IntegrationAuditService.startAudit.firstCall.returnValue.traceId
      );
      const runtimeOptions = (programs.create as sinon.SinonStub).firstCall.args[3];
      expect(runtimeOptions.auditContext).to.equal(
        collaborators.IntegrationAuditService.startAudit.secondCall.returnValue
      );
    });
  });

  describe('deleteDoi', function () {
    it('should delete DOI through the v2 runtime for the provided brand', async function () {
      const result = await service.deleteDoi({ id: 'brand-1', name: 'default' }, '10.1234/5678');

      expect(result).to.be.true;
      expect((programs.delete as sinon.SinonStub).calledOnce).to.be.true;
    });
  });

  describe('changeDoiState', function () {
    it('should change DOI state through the v2 runtime for the provided brand', async function () {
      sinon.stub(programs, 'changeState').resolves({
        statusCode: 200,
        responseSummary: { changed: true, doi: '10.1234/5678', event: 'publish' },
      });

      const result = await service.changeDoiState({ id: 'brand-1', name: 'default' }, '10.1234/5678', 'publish');

      expect(result).to.be.true;
      expect((programs.changeState as sinon.SinonStub).calledOnce).to.be.true;
      expect((collaborators.IntegrationAuditService.startAudit as sinon.SinonStub).firstCall.args[0]).to.equal(
        '10.1234/5678'
      );
    });

    it('files the state change audit under the record oid when one is provided', async function () {
      sinon.stub(programs, 'changeState').resolves({
        statusCode: 200,
        responseSummary: { changed: true, doi: '10.1234/5678', event: 'register' },
      });

      await service.changeDoiState({ id: 'brand-1', name: 'default' }, '10.1234/5678', 'register', 'oid1');

      const startAudit = collaborators.IntegrationAuditService.startAudit as sinon.SinonStub;
      expect(startAudit.firstCall.args[0]).to.equal('oid1');
      expect(startAudit.firstCall.args[2].requestSummary).to.deep.equal({ doi: '10.1234/5678', event: 'register' });
      expect((programs.changeState as sinon.SinonStub).firstCall.args[1].recordOid).to.equal('oid1');
    });
  });

  describe('getAuthenticationString', function () {
    it('should return base64 encoded doiPublishing credentials', function () {
      const result = service.getAuthenticationString(brandRecord());
      const expected = Buffer.from('user:pwd').toString('base64');
      expect(result).to.equal(expected);
    });

    it('should respect the stored doiPublishing password when env fallbacks are set', function () {
      process.env.DOI_CONNECTION_PASSWORD = 'env-pwd';
      process.env.DATACITE_PASSWORD = 'legacy-env-pwd';

      const result = service.getAuthenticationString(brandRecord());
      const expected = Buffer.from('user:pwd').toString('base64');

      expect(result).to.equal(expected);
    });

    it('should resolve the doiPublishing password from an env var when no password is stored', function () {
      fixture.config.brandingConfigurationDefaults.doiPublishing.connection.password = '';
      process.env.DOI_CONNECTION_PASSWORD = 'env-pwd';

      const result = service.getAuthenticationString(brandRecord());
      const expected = Buffer.from('user:env-pwd').toString('base64');

      expect(result).to.equal(expected);
    });

    it('should resolve the doiPublishing password from an explicit env var reference', function () {
      fixture.config.brandingConfigurationDefaults.doiPublishing.connection.password = '$DOI_PASSWORD_FROM_ENV';
      process.env.DOI_PASSWORD_FROM_ENV = 'referenced-pwd';
      process.env.DOI_CONNECTION_PASSWORD = 'fallback-pwd';

      const result = service.getAuthenticationString(brandRecord());
      const expected = Buffer.from('user:referenced-pwd').toString('base64');

      expect(result).to.equal(expected);
    });

    it('should throw when no record brand is provided', function () {
      expect(() => service.getAuthenticationString()).to.throw(
        'Cannot resolve DOI publishing config: record does not have a brand'
      );
    });
  });

  describe('addDoiDataToRecord', function () {
    it('should add DOI data using doiPublishing write-back bindings', async function () {
      const record = withBrand({
        metadata: {
          creators: [{ family_name: 'Last', given_name: 'First' }],
          citation_title: 'Test Title',
          citation_publisher: 'Test Publisher',
          citation_publication_date: '2024-01-01',
        },
      });
      const doi = '10.1234/5678';
      const oid = 'oid-1';

      const result = await service.addDoiDataToRecord(oid, record, doi);

      expect(result.metadata.citation_doi).to.equal(doi);
      expect(result.metadata.citation_url).to.equal('https://redboxresearchdata.com.au/published/oid-1');
      expect(result.metadata.citation_generated).to.include('Test Title');
    });
  });

  describe('doiResponseToRBValidationError (private)', function () {
    it('should map status codes to error messages', function () {
      const check = (status: number, code: string) => {
        const err = (service as any).doiResponseToRBValidationError(status);
        expect(err.displayErrors[0].code).to.equal(code);
      };

      check(403, 'not-authorised');
      check(404, 'not-found');
      check(422, 'invalid-format');
      check(500, 'server-error');
      check(418, 'unknown-error');
    });
  });
});
