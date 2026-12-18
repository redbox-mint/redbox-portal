
const collaborators: any = {};
let fixture: any;
import * as sinon from 'sinon';
import { of, throwError, firstValueFrom } from 'rxjs';
import { Services, EmailChannel, IntegrationNotificationPayload } from '../../src/integrations/IntegrationNotifications';
import { restoreRepositoryFixtures, createDomainFixture, installRepositoryFixtures } from './testHelper';
import {createSinonStubLogger} from "../logger.test";

let expect!: Chai.ExpectStatic;

describe('IntegrationNotificationService', function () {
  let service: InstanceType<typeof Services.IntegrationNotificationService>;
  let mockAppConfigService: Record<string, sinon.SinonStub>;
  let mockBrandingService: Record<string, sinon.SinonStub>;
  let mockCacheService: Record<string, sinon.SinonStub>;
  let mockEmailService: Record<string, sinon.SinonStub>;

  const defaultBrandConfig = {
    enabled: true,
    statuses: ['failed'],
    recipients: ['admin@example.com'],
    recordUrlBase: 'http://example.com/record',
    throttle: { enabled: false, windowSeconds: 300 },
    recoveryAlerts: false,
    channels: [
      { type: 'email', enabled: true, recipients: ['admin@example.com'] },
    ],
    perIntegration: {},
  };

  function setupServiceTestConfig(customBrandConfig: Record<string, unknown> = defaultBrandConfig) {
    mockAppConfigService = {
      getAppConfigByBrandAndKey: sinon.stub().resolves(customBrandConfig),
    };
    mockBrandingService = {
      getBrandById: sinon.stub().returns({ name: 'default', id: 'brand-1' }),
      getDefault: sinon.stub().returns({ name: 'default', id: 'default-brand-id' }),
    };
    mockCacheService = {
      get: sinon.stub().returns(of(null)),
      set: sinon.stub(),
    };
    mockEmailService = {
      buildFromTemplate: sinon.stub().returns(of({ status: 200, body: '<html>test</html>' })),
      sendMessage: sinon.stub().returns(of({ success: true, msg: 'Sent' })),
    };

    fixture = createDomainFixture({
      config: {
        emailnotification: {
          settings: { enabled: true, templateDir: 'views/emailTemplates/' },
          defaults: { subject: 'Test', from: 'test@example.com', format: 'html' },
        },
      },
      log: createSinonStubLogger(sinon),
    });

    installRepositoryFixtures();
    collaborators.AppConfigService = mockAppConfigService;
    collaborators.BrandingService = mockBrandingService;
    collaborators.CacheService = mockCacheService;
    collaborators.EmailService = mockEmailService;
    service = new Services.IntegrationNotificationService({ get log() { return fixture.log; }, get email() { return collaborators.EmailService; }, configuration: async brandId => collaborators.AppConfigService.getAppConfigByBrandAndKey(brandId ?? collaborators.BrandingService.getDefault().id, 'integrationNotification'), state: { get: key => firstValueFrom(collaborators.CacheService.get(key)), set: (key, value, expiry) => collaborators.CacheService.set(key, value, expiry) } });
  }

  afterEach(function () {
    restoreRepositoryFixtures();
    delete collaborators.AppConfigService;
    delete collaborators.BrandingService;
    delete collaborators.CacheService;
    delete collaborators.EmailService;
    sinon.restore();
  });

  describe('dispatch - status gating', function () {
    beforeEach(function () {
      setupServiceTestConfig();
    });

    it('resolves the current transport and logger on a cached email channel', async () => {
      const job = { redboxOid: 'fixture', brandId: 'brand-1', integrationName: 'figshare', status: 'failed' };
      const originalLog = fixture.log;
      await service.dispatch({ attrs: job });
      expect(mockEmailService.sendMessage.calledOnce).to.equal(true);

      const replacement = {
        buildFromTemplate: sinon.stub().returns(of({ status: 200, subject: 'updated', body: 'rendered', format: 'text' })),
        sendMessage: sinon.stub().returns(of({ success: false })),
      };
      collaborators.EmailService = replacement;
      fixture.log = createSinonStubLogger(sinon);
      await service.dispatch({ attrs: job });

      expect(mockEmailService.buildFromTemplate.calledOnce).to.equal(true);
      expect(mockEmailService.sendMessage.calledOnce).to.equal(true);
      expect(replacement.buildFromTemplate.calledOnce).to.equal(true);
      const [template, context, options] = replacement.buildFromTemplate.firstCall.args;
      expect(template).to.equal('integrationFailure');
      expect(options).to.deep.equal({ brandId: job.brandId, defaultSubject: context.title });
      expect(replacement.sendMessage.calledOnce).to.equal(true);
      expect(replacement.sendMessage.firstCall.args).to.deep.equal([
        mockEmailService.sendMessage.firstCall.args[0], 'rendered', 'updated', undefined, 'text',
      ]);
      expect(fixture.log.error.calledWithExactly('EmailChannel:: Failed to send email.')).to.equal(true);
      expect(originalLog.error.called).to.equal(false);
    });

    it('dispatches notification for failed status', async function () {
      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
            message: 'Connection refused',
            errorDetail: 'Error: Connection refused',
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      const templateName = mockEmailService.buildFromTemplate.firstCall.args[0];
      expect(templateName).to.equal('integrationFailure');
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
    });

    it('looks up notification config by brand id, not brand name', async function () {
      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockAppConfigService.getAppConfigByBrandAndKey.calledOnce).to.be.true;
      expect(mockAppConfigService.getAppConfigByBrandAndKey.firstCall.args[0]).to.equal('brand-1');
    });

    it('falls back to the default brand id when no brandId is provided', async function () {
      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockAppConfigService.getAppConfigByBrandAndKey.calledOnce).to.be.true;
      expect(mockAppConfigService.getAppConfigByBrandAndKey.firstCall.args[0]).to.equal('default-brand-id');
    });

    it('does not dispatch notification for started status', async function () {
      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'started',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });

    it('does not dispatch notification for success without prior failure', async function () {
      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });

    it('dispatches recovery notification for success when prior failure exists and recoveryAlerts is on', async function () {
      const configWithRecovery = {
        ...defaultBrandConfig,
        recoveryAlerts: true,
        statuses: ['failed', 'success'],
      };
      setupServiceTestConfig(configWithRecovery);

      const cacheKey = `intnotif:none:oid-1:figshare`;
      mockCacheService.get = sinon.stub().callsFake((key: string) => {
        if (key === cacheKey) {
          return of({ failedAt: new Date().toISOString() });
        }
        return of(null);
      });

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: undefined,
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      const templateName = mockEmailService.buildFromTemplate.firstCall.args[0];
      expect(templateName).to.equal('integrationRecovery');
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      expect(mockCacheService.set.calledWith(cacheKey, null, 0)).to.be.true;
    });
  });

  describe('dispatch - config disabled/no config', function () {
    it('does not call any channel when config is disabled', async function () {
      const disabledConfig = { ...defaultBrandConfig, enabled: false };
      setupServiceTestConfig(disabledConfig);

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });

    it('does not call any channel when no brand config exists', async function () {
      setupServiceTestConfig();
      mockAppConfigService.getAppConfigByBrandAndKey.resolves({});

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });
  });

  describe('EmailChannel', function () {
    beforeEach(function () {
      setupServiceTestConfig();
    });

    it('calls buildFromTemplate with correct template and sendMessage with joined recipients', async function () {
      const payload: IntegrationNotificationPayload = {
        kind: 'failure',
        title: 'Test Failure',
        summary: 'Test summary',
        severity: 'error',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: new Date().toISOString(),
        timestamp: new Date().toISOString(),
      };

      const emailChannel = new EmailChannel({ email: mockEmailService as any, log: fixture.log });
      await emailChannel.send(payload, {
        recipients: ['admin@example.com', 'ops@example.com'],
        channelConfig: {},
      });

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      expect(mockEmailService.buildFromTemplate.firstCall.args[0]).to.equal('integrationFailure');

      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      expect(mockEmailService.sendMessage.firstCall.args[0]).to.equal('admin@example.com,ops@example.com');
    });

    it('warns and does not send when recipients are empty', async function () {
      const payload: IntegrationNotificationPayload = {
        kind: 'failure',
        title: 'Test Failure',
        summary: 'Test summary',
        severity: 'error',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: new Date().toISOString(),
        timestamp: new Date().toISOString(),
      };

      const emailChannel = new EmailChannel({ email: mockEmailService as any, log: fixture.log });
      await emailChannel.send(payload, {
        recipients: [],
        channelConfig: {},
      });

      expect(mockEmailService.sendMessage.called).to.be.false;
      expect(fixture.log.warn.called).to.be.true;
    });

    it('uses custom template name when specified in channel config', async function () {
      const payload: IntegrationNotificationPayload = {
        kind: 'failure',
        title: 'Test Failure',
        summary: 'Test summary',
        severity: 'error',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: new Date().toISOString(),
        timestamp: new Date().toISOString(),
      };

      const emailChannel = new EmailChannel({ email: mockEmailService as any, log: fixture.log });
      await emailChannel.send(payload, {
        recipients: ['admin@example.com'],
        channelConfig: { template: 'customTemplate' },
      });

      expect(mockEmailService.buildFromTemplate.firstCall.args[0]).to.equal('customTemplate');
    });
  });

  describe('dispatch - throttle', function () {
    beforeEach(function () {
      const configWithThrottle = {
        ...defaultBrandConfig,
        throttle: { enabled: true, windowSeconds: 300 },
      };
      setupServiceTestConfig(configWithThrottle);
    });

    it('suppresses second failure within throttle window', async function () {
      const cacheKey = `intnotif:brand-1:oid-1:figshare`;
      mockCacheService.get = sinon.stub().callsFake((key: string) => {
        if (key === cacheKey) {
          return of({ failedAt: new Date().toISOString() });
        }
        return of(null);
      });

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });

    it('sends notification again after throttle window expires', async function () {
      mockCacheService.get = sinon.stub().returns(of(null));

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      const throttleState = mockCacheService.set.firstCall.args[1];
      expect(throttleState).to.have.property('failedAt');
      expect(throttleState).to.have.property('expiresAt');
      expect(Date.parse(throttleState.expiresAt)).to.be.greaterThan(Date.parse(throttleState.failedAt));
    });

    it('ignores stale persisted throttle state after the configured window', async function () {
      const cacheKey = `intnotif:brand-1:oid-1:figshare`;
      mockCacheService.get = sinon.stub().callsFake((key: string) => {
        if (key === cacheKey) {
          return of({
            failedAt: new Date(Date.now() - 301_000).toISOString(),
            expiresAt: new Date(Date.now() - 1_000).toISOString(),
          });
        }
        return of(null);
      });

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      expect(mockCacheService.set.firstCall.calledWith(cacheKey, null, 0)).to.be.true;
    });

    it('does not write throttle state when every channel send fails', async function () {
      mockEmailService.sendMessage = sinon.stub().returns(throwError(() => new Error('smtp down')));

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      expect(mockCacheService.set.called).to.be.false;
    });
  });

  describe('dispatch - recovery', function () {
    beforeEach(function () {
      const configWithRecovery = {
        ...defaultBrandConfig,
        recoveryAlerts: true,
        statuses: ['failed', 'success'],
      };
      setupServiceTestConfig(configWithRecovery);
    });

    it('sends recovery notification after failure followed by success', async function () {
      const cacheKey = `intnotif:none:oid-1:figshare`;

      const getStub = sinon.stub();
      getStub.withArgs(cacheKey).returns(of({ failedAt: new Date().toISOString() }));
      mockCacheService.get = getStub;

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.calledOnce).to.be.true;
      expect(mockEmailService.buildFromTemplate.firstCall.args[0]).to.equal('integrationRecovery');
      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      expect(mockCacheService.set.calledWith(cacheKey, null, 0)).to.be.true;
    });

    it('does nothing for success with no prior failure', async function () {
      mockCacheService.get = sinon.stub().returns(of(null));

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.buildFromTemplate.called).to.be.false;
      expect(mockEmailService.sendMessage.called).to.be.false;
    });
  });

  describe('dispatch - perIntegration override', function () {
    it('applies perIntegration override for specific integration', async function () {
      const configWithOverride = {
        ...defaultBrandConfig,
        recipients: ['global@example.com'],
        channels: [{ type: 'email', enabled: true, recipients: ['global@example.com'] }],
        perIntegration: {
          doi: {
            recipients: ['doi-specific@example.com'],
            channels: [{ type: 'email', enabled: true, recipients: ['doi-specific@example.com'] }],
          },
        },
      };
      setupServiceTestConfig(configWithOverride);

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'doi',
            integrationAction: 'publishDoi',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      const recipients = mockEmailService.sendMessage.firstCall.args[0];
      expect(recipients).to.equal('doi-specific@example.com');
    });

    it('uses global config for integrations without override', async function () {
      const configWithOverride = {
        ...defaultBrandConfig,
        recipients: ['global@example.com'],
        channels: [{ type: 'email', enabled: true, recipients: ['global@example.com'] }],
        perIntegration: {
          doi: {
            recipients: ['doi-specific@example.com'],
          },
        },
      };
      setupServiceTestConfig(configWithOverride);

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);

      expect(mockEmailService.sendMessage.calledOnce).to.be.true;
      const recipients = mockEmailService.sendMessage.firstCall.args[0];
      expect(recipients).to.equal('global@example.com');
    });
  });

  describe('dispatch - error isolation', function () {
    it('does not throw when a channel send rejects', async function () {
      setupServiceTestConfig();
      mockEmailService.buildFromTemplate.throws(new Error('Template error'));

      const job = {
        attrs: {
          data: {
            redboxOid: 'oid-1',
            brandId: 'brand-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'failed',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      };

      await service.dispatch(job);
    });
  });
});

before(async function () {
  ({ expect } = await import('chai'));
});
