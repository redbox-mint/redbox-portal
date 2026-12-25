import _ from 'lodash';
const collaborators: any = {};
import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { Effect, Layer } from 'effect';
import { createDomainFixture } from './testHelper';
import { RaidApi } from '@researchdatabox/raido-openapi-generated-node';
import { RaidRecordRepositoryTag } from '../../src/services/raid-v2/tags';
import type { RaidRecordRepository } from '../../src/services/raid-v2/types';

describe('RaidService', function () {
  let fixture: any;
  let RaidService: any;

  beforeEach(function () {
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        raid: {
          enabled: true,
          basePath: 'https://api.raid.org.au',
          token: 'test-token',
          servicePointId: 12345,
          orcidBaseUrl: 'https://orcid.org/',
          raidFieldName: 'raidUrl',
          saveBodyInMeta: true,
          retryJobName: 'MintRaidRetry',
          retryJobSchedule: 'in 5 minutes',
          retryJobMaxAttempts: 3,
          oauth: {
            url: 'https://auth.raid.org/token',
            client_id: 'test-client',
            username: 'test-user',
            password: 'test-password',
          },
          types: {
            contributor: {
              position: {
                'chief-investigator': {
                  schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/326',
                  id: 'https://vocabulary.raid.org/contributor.position.schema/326',
                },
                investigator: {
                  schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/327',
                  id: 'https://vocabulary.raid.org/contributor.position.schema/327',
                },
              },
              roles: {
                schemaUri: 'https://credit.niso.org/',
                types: {
                  Supervision: 'supervision',
                  Investigation: 'investigation',
                },
              },
              hiearchy: {
                position: ['chief-investigator', 'investigator', 'other'],
              },
              flags: {
                leader: ['chief-investigator'],
                contact: ['chief-investigator'],
              },
            },
            subject: {
              'anzsrc-for': {
                id: 'https://linked.data.gov.au/def/anzsrc-for/2020/',
                schemaUri: 'https://linked.data.gov.au/def/anzsrc-for/2020/',
              },
            },
          },
        },
      },
      log: createSinonStubLogger(sinon),
    });

    const { RaidPublishing } = require('../../src/configmodels/RaidPublishing');
    const configuration = new RaidPublishing();
    Object.assign(configuration, { enabled: true, saveBodyInMeta: true, types: fixture.config.raid.types });
    configuration.connection.baseUrl = 'https://api.raid.org.au';
    configuration.connection.token = 'test-token';
    configuration.durableRetry = { jobName: 'MintRaidRetry', schedule: 'in 5 minutes', maxAttempts: 3 };
    fixture.config.raid = configuration;
    collaborators.RecordsService = {
      getMeta: sinon.stub().resolves({ metadata: {} }),
      updateMeta: sinon.stub().resolves({}),
      appendToRecord: sinon.stub().resolves({ isSuccessful: () => true }),
    };
    collaborators.TranslationService = {
      t: sinon.stub().callsFake((key: string) => key),
    };
    collaborators.AgendaQueueService = {
      now: sinon.stub(),
      schedule: sinon.stub(),
    };
    collaborators.BrandingService = {
      getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'brand-one' }),
      getBrand: sinon.stub(),
      getDefault: sinon.stub().returns({ id: 'default', name: 'default' }),
    };
    collaborators.AppConfigService = {
      getAppConfigurationForBrand: sinon.stub().returns({}),
    };

    collaborators.IntegrationAuditService = {
      startAudit: sinon.stub().callsFake((_oid, action) => ({ id: action, traceId: 'trace', spanId: action })),
      completeAudit: sinon.stub().resolves(),
      failAudit: sinon.stub().resolves(),
    };

    // Import after mocks are set up
    const { Services } = require('../../src/integrations/Raid');
    RaidService = new Services.Raid({
      log: fixture.log,
      brand: (id: string) =>
        collaborators.BrandingService.getBrandById(id) ?? collaborators.BrandingService.getBrand(id),
      configuration: (name: string) => collaborators.AppConfigService.getAppConfigurationForBrand(name)?.raidPublishing,
      defaultConfiguration: () => fixture.config.raid,
      get records() {
        return collaborators.RecordsService;
      },
      get queue() {
        return collaborators.AgendaQueueService;
      },
      audit: {
        startAudit: (...args: unknown[]) => collaborators.IntegrationAuditService?.startAudit(...args),
        completeAudit: (...args: unknown[]) => collaborators.IntegrationAuditService?.completeAudit(...args),
        failAudit: (...args: unknown[]) => collaborators.IntegrationAuditService?.failAudit(...args),
      },
    });
  });

  afterEach(function () {
    delete collaborators.RecordsService;
    delete collaborators.TranslationService;
    delete collaborators.AgendaQueueService;
    delete collaborators.BrandingService;
    delete collaborators.AppConfigService;
    delete collaborators.IntegrationAuditService;
    sinon.restore();
  });

  describe('constructor', function () {
    it('should set logHeader', function () {
      expect(RaidService.logHeader).to.equal('RaidService::');
    });
  });

  describe('resolveConfig', function () {
    const record = { metaMetadata: { brandId: 'brand-1' } };

    it('retains explicit JSONata mapping expressions', function () {
      fixture.config.raid.mapping = {
        dmp: {
          title: { dest: 'title[0].text', engine: 'jsonata', expression: 'record.metadata.title' },
          identifier: { dest: 'id', engine: 'jsonata', expression: 'record.metadata["dc:identifier"]' },
        },
      };

      const resolved = (RaidService as any).resolveConfig(record);

      expect(resolved.config.mapping.dmp.title).to.include({
        engine: 'jsonata',
        expression: 'record.metadata.title',
      });
      expect(resolved.config.mapping.dmp.identifier.engine).to.equal('jsonata');
    });

    it('does not reuse the default brand saved credentials', function () {
      collaborators.AppConfigService.getAppConfigurationForBrand.callsFake((brandName: string) =>
        brandName === 'default'
          ? { raidPublishing: { connection: { baseUrl: 'https://wrong.example', token: 'wrong' } } }
          : {}
      );

      const resolved = (RaidService as any).resolveConfig(record);

      expect(resolved.config.connection.baseUrl).to.equal('https://api.raid.org.au');
      expect(resolved.config.connection.token).to.equal('test-token');
    });
  });

  describe('getContributorId (private, test via buildContribVal)', function () {
    it('should validate ORCID format', function () {
      // Test via buildContribVal
      const contributors: Record<string, any> = {};
      const contribVal = {
        text_full_name: 'Test User',
        orcid: 'https://orcid.org/0000-0002-1234-5678',
      };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
      };

      expect(() => {
        RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');
      }).to.not.throw();
    });

    it('should reject invalid ORCID', function () {
      const contributors: Record<string, any> = {};
      const contribVal = {
        text_full_name: 'Test User',
        orcid: 'invalid-orcid',
      };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
        requireOrcid: true,
      };

      expect(() => {
        RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');
      }).to.throw();
    });
  });

  describe('buildContribVal', function () {
    it('should ignore blank records', function () {
      const contributors: Record<string, any> = {};
      const contribVal = { text_full_name: '' };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
      };

      RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');

      expect(Object.keys(contributors)).to.have.length(0);
    });

    it('should create contributor with valid ORCID', function () {
      const contributors: Record<string, any> = {};
      const orcidId = '0000-0002-1234-5678';
      const contribVal = {
        text_full_name: 'Test User',
        orcid: `https://orcid.org/${orcidId}`,
      };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
      };

      RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');

      const fullOrcidUrl = `https://orcid.org/${orcidId}`;
      expect(contributors).to.have.property(fullOrcidUrl);
      expect(contributors[fullOrcidUrl]).to.have.property('id', fullOrcidUrl);
    });

    it('should append role to existing contributor', function () {
      const orcidId = '0000-0002-1234-5678';
      const fullOrcidUrl = `https://orcid.org/${orcidId}`;
      const contributors: any = {
        [fullOrcidUrl]: {
          id: fullOrcidUrl,
          schemaUri: 'https://orcid.org/',
          position: [{ id: 'pos-1' }],
          role: [{ id: 'role-1' }],
        },
      };

      const contribVal = {
        text_full_name: 'Test User',
        orcid: fullOrcidUrl,
      };
      const contribConfig = {
        position: 'investigator',
        role: 'Investigation',
        fieldMap: { id: 'orcid' },
      };

      RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');

      expect(contributors[fullOrcidUrl].role).to.have.length(2);
    });

    it('should not require ORCID when requireOrcid is false', function () {
      const contributors: Record<string, any> = {};
      const contribVal = {
        text_full_name: 'Test User',
        orcid: '',
      };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
        requireOrcid: false,
      };

      expect(() => {
        RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');
      }).to.not.throw();
    });
  });

  describe('getSubject', function () {
    it('should return subjects array', function () {
      const subjects: any[] = [];
      const subjectData = [
        { notation: '0601', label: 'Biochemistry and Cell Biology' },
        { notation: '0602', label: 'Ecology' },
      ];
      const fieldConfig = { dest: 'subjects' };

      const result = RaidService.getSubject({}, {}, fieldConfig, subjects, 'anzsrc-for', subjectData);

      expect(result).to.have.length(2);
      expect(result[0]).to.have.property('id');
      expect(result[0]).to.have.property('schemaUri');
      expect(result[0].keyword).to.have.length(1);
    });

    it('should handle empty subject data', function () {
      const subjects: any[] = [];

      const result = RaidService.getSubject({}, {}, { dest: 'subjects' }, subjects, 'anzsrc-for', []);

      expect(result).to.have.length(0);
    });

    it('should handle null subject data', function () {
      const subjects: any[] = [];

      const result = RaidService.getSubject({}, {}, { dest: 'subjects' }, subjects, 'anzsrc-for', null);

      expect(result).to.have.length(0);
    });
  });

  describe('getContributors', function () {
    const field = {
      dest: 'contributor', engine: 'jsonata', expression: '$contributors()',
      contributorMap: {
        investigators: {
          fieldMap: { id: 'identity.orcid' }, position: 'chief-investigator',
          role: 'Supervision', requireOrcid: true,
        },
      },
    };
    const date = { startDate: '2024-01-01', endDate: '2024-12-31' };
    const first = { text_full_name: 'First Investigator', identity: { orcid: '0000-0002-1234-5678' } };
    const expected = {
      id: 'https://orcid.org/0000-0002-1234-5678',
      schemaUri: 'https://orcid.org/',
      position: [{
        schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/326',
        id: 'https://vocabulary.raid.org/contributor.position.schema/326',
        ...date,
      }],
      role: [{ schemaUri: 'https://credit.niso.org/', id: 'https://credit.niso.org/contributor-roles/supervision/' }],
      leader: true, contact: true,
    };

    it('should build contributors from record (requires complex config)', function () {
      const record = { metadata: { investigators: first } };
      expect(RaidService.getContributors(record, {}, field, { date })).to.deep.equal([expected]);
    });

    it('should handle array of contributors (requires complex config)', function () {
      const id = 'https://orcid.org/0000-0001-2345-678X';
      const second = { text_full_name: 'Second Investigator', identity: { orcid: id } };
      const record = { metadata: { investigators: [first, second, first] } };
      expect(RaidService.getContributors(record, {}, field, { date })).to.deep.equal([expected, { ...expected, id }]);
    });
  });

  describe('mintTrigger', function () {
    it('audits a successful mint through the supplied integration audit adapter', async function () {
      sinon
        .stub(RaidApi.prototype, 'mintRaid')
        .resolves({ status: 201, data: { identifier: { id: 'raid-minted' } } } as any);
      const record = { metadata: {}, metaMetadata: { brandId: 'brand-1' } };
      await RaidService.mintTrigger('oid-1', record, { forceRun: true, request: { mint: { fields: {} } } });
      expect(record.metadata).to.have.property('raidUrl', 'raid-minted');
      const audit = collaborators.IntegrationAuditService;
      expect(audit.startAudit.calledWith('oid-1', 'mintRaid', sinon.match({ brandId: 'brand-1' }))).to.equal(true);
      expect(
        audit.completeAudit.calledWith(
          sinon.match({ id: 'mintRaid' }),
          sinon.match({ responseSummary: { oid: 'oid-1', raid: 'raid-minted' } })
        )
      ).to.equal(true);
      expect(audit.failAudit.called).to.equal(false);
    });

    it('audits failed mint orchestration through the supplied integration audit adapter', async function () {
      const record = { metadata: {}, metaMetadata: { brandId: 'brand-1' } };
      let failed = false;
      try {
        await RaidService.mintTrigger('oid-1', record, { forceRun: true, request: { mappingProfile: 'missing' } });
      } catch {
        failed = true;
      }
      expect(failed).to.equal(true);
      const audit = collaborators.IntegrationAuditService;
      expect(audit.startAudit.calledWith('oid-1', 'mintRaid')).to.equal(true);
      expect(audit.failAudit.calledWith(sinon.match({ id: 'mintRaid' }), sinon.match.has('message'))).to.equal(true);
      expect(audit.completeAudit.calledWith(sinon.match({ id: 'mintRaid' }))).to.equal(false);
    });

    it('should skip minting when trigger condition not met', async function () {
      const record = { metadata: { raidUrl: 'existing-raid' } };
      const options = { triggerCondition: '<%= _.isEmpty(record.metadata.raidUrl) %>' };

      sinon.stub(RaidService, 'metTriggerCondition').returns('false');

      const result = await RaidService.mintTrigger('oid-1', record, options);

      expect(result).to.deep.equal(record);
    });

    it('threads the initiating hook actor into the RAiD orchestration context', async function () {
      const record = { metadata: {}, metaMetadata: { brandId: 'brand-1' } };
      const options = { forceRun: true };
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };
      sinon.stub(RaidService, 'metTriggerCondition').returns('true');
      const mintRaid = sinon.stub(RaidService as any, 'mintRaid').resolves(record);

      await RaidService.mintTrigger('oid-1', record, options, user);

      expect(mintRaid.calledOnce).to.equal(true);
      expect(mintRaid.firstCall.args[4]).to.equal(user);
    });

    it('passes only the initiating actor identity through associated-record append writebacks', async function () {
      const initiatingActor = {
        username: 'owner',
        roles: [{ id: 'role-researcher', name: 'Researcher' }],
      };
      const record = { metadata: {}, metaMetadata: { brandId: 'brand-1' } };
      const config = (RaidService as any).resolveConfig(record).config;
      const layer: Layer.Layer<RaidRecordRepository> = RaidService.buildLayer({
        record,
        options: {},
        config,
        context: {
          oid: 'oid-1',
          brandId: 'brand-1',
          brandName: 'brand-one',
          triggerSource: 'mintTrigger',
          attemptCount: 0,
          initiatingActor,
        },
      });

      await Effect.runPromise(
        Effect.gen(function* () {
          const records = yield* RaidRecordRepositoryTag;
          yield* records.appendToRecord('associated-1', 'raid-1', 'metadata.raid');
        }).pipe(Effect.provide(layer))
      );

      const args = collaborators.RecordsService.appendToRecord.firstCall.args;
      expect(args.slice(0, 3)).to.deep.equal(['associated-1', 'raid-1', 'metadata.raid']);
      expect(args[5]).to.equal(initiatingActor);
    });
  });

  describe('mintPostCreateRetryHandler', function () {
    it('should schedule retry when attemptCount > 0', async function () {
      const oid = 'record-123';
      const record = {
        metaMetadata: {
          raid: {
            attemptCount: 1,
            options: { request: {} },
          },
        },
      };

      await RaidService.mintPostCreateRetryHandler(
        oid,
        record,
        {},
        {
          username: 'owner',
          roles: [{ id: 'role-researcher', name: 'Researcher' }],
        }
      );

      expect(collaborators.AgendaQueueService.schedule.called).to.be.true;
      expect(collaborators.AgendaQueueService.schedule.firstCall.args[2].initiatingActor).to.deep.equal({
        username: 'owner',
        roles: [{ id: 'role-researcher', name: 'Researcher' }],
      });
    });

    it('should not schedule when oid is empty', async function () {
      const record = {
        metaMetadata: {
          raid: { attemptCount: 1 },
        },
      };

      await RaidService.mintPostCreateRetryHandler('', record, {});

      expect(collaborators.AgendaQueueService.schedule.called).to.be.false;
    });

    it('should not schedule when attemptCount is 0', async function () {
      const record = {
        metaMetadata: {
          raid: { attemptCount: 0 },
        },
      };

      await RaidService.mintPostCreateRetryHandler('oid-1', record, {});

      expect(collaborators.AgendaQueueService.schedule.called).to.be.false;
    });
  });

  describe('mintRetryJob', function () {
    it('should call mintRaid with job data', async function () {
      const job = {
        attrs: {
          data: {
            oid: 'record-123',
            options: {},
            attemptCount: 2,
            initiatingActor: {
              username: 'owner',
              roles: [{ id: 'role-researcher', name: 'Researcher' }],
            },
          },
        },
      };

      collaborators.RecordsService.getMeta.resolves({ metadata: {} });
      const mintRaidStub = sinon.stub(RaidService as any, 'mintRaid').resolves({});

      await RaidService.mintRetryJob(job);

      expect(mintRaidStub.called).to.be.true;
      expect(mintRaidStub.firstCall.args[0]).to.equal('record-123');
      expect(mintRaidStub.firstCall.args[3]).to.equal(2); // attemptCount
      expect(mintRaidStub.firstCall.args[4]).to.equal(job.attrs.data.initiatingActor);
    });
  });

  describe('setContributorFlags (private, test via buildContribVal)', function () {
    it('should set leader flag for chief-investigator', function () {
      const contributors: Record<string, any> = {};
      const contribVal = {
        text_full_name: 'Test User',
        orcid: 'https://orcid.org/0000-0002-1234-5678',
      };
      const contribConfig = {
        position: 'chief-investigator',
        role: 'Supervision',
        fieldMap: { id: 'orcid' },
      };

      RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');

      const fullOrcidUrl = 'https://orcid.org/0000-0002-1234-5678';
      expect(contributors[fullOrcidUrl]).to.have.property('leader', true);
      expect(contributors[fullOrcidUrl]).to.have.property('contact', true);
    });

    it('should not set leader flag for investigator', function () {
      const contributors: Record<string, any> = {};
      const contribVal = {
        text_full_name: 'Test User',
        orcid: 'https://orcid.org/0000-0002-1234-5678',
      };
      const contribConfig = {
        position: 'investigator',
        role: 'Investigation',
        fieldMap: { id: 'orcid' },
      };

      RaidService.buildContribVal(contributors, contribVal, contribConfig, '2024-01-01', '2024-12-31');

      const fullOrcidUrl = 'https://orcid.org/0000-0002-1234-5678';
      expect(contributors[fullOrcidUrl]).to.not.have.property('leader');
    });
  });

  describe('public methods', function () {
    it('should export all public methods', function () {
      const exported = RaidService;

      expect(exported).to.have.property('mintTrigger');
      expect(exported).to.have.property('buildContribVal');
      expect(exported).to.have.property('mintPostCreateRetryHandler');
      expect(exported).to.have.property('mintRetryJob');
    });
  });
});
