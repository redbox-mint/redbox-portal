import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Controllers } from '../../src/controllers/RecordAuditController';
import { createSinonStubLogger } from '../logger.test';
import { RecordAuditActionType } from '../../src/model/storage/RecordAuditModel';
import { Services as BrandingServices } from '../../src/services/BrandingService';

describe('RecordAuditController', () => {
  let controller: Controllers.RecordAudit;
  let originalSails: any;
  let originalBrandingService: any;
  let originalFormsService: any;
  let originalFormRecordConsistencyService: any;
  let originalIntegrationAuditService: any;
  let originalTranslationService: any;
  let originalUnderscore: any;

  beforeEach(() => {
    originalSails = (global as any).sails;
    originalBrandingService = (global as any).BrandingService;
    originalFormsService = (global as any).FormsService;
    originalFormRecordConsistencyService = (global as any).FormRecordConsistencyService;
    originalIntegrationAuditService = (global as any).IntegrationAuditService;
    originalTranslationService = (global as any).TranslationService;
    originalUnderscore = (global as any)._;

    (global as any).sails = {
      config: {
        http: { rootContext: '' },
        brandingAware: sinon.stub().callsFake(() => ({
          doiPublishing: {
            writeBack: {
              citationDoiPath: 'metadata.citation_doi',
            },
          },
        })),
      },
      log: createSinonStubLogger(sinon),
      services: {
        recordsservice: {
          getMeta: sinon.stub().resolves({
            redboxOid: 'oid-1',
            metaMetadata: { form: 'rdmp-form', brandId: 'brand-1' },
            metadata: { contributors: [{ name: 'New Name' }] },
          }),
          hasViewAccess: sinon.stub().returns(true),
          getRecordAudit: sinon.stub().resolves([
            {
              id: 'audit-1',
              redboxOid: 'oid-1',
              action: 'created',
              createdAt: '2026-03-01T00:00:00Z',
              record: { workflow: { stageLabel: 'Draft' }, metadata: { contributors: [{ name: 'Old Name' }] } },
              user: {},
            },
            {
              id: 'audit-2',
              redboxOid: 'oid-1',
              action: 'updated',
              createdAt: '2026-03-02T00:00:00Z',
              record: { workflow: { stageLabel: 'Review' }, metadata: { contributors: [{ name: 'New Name' }] } },
              user: { username: 'editor', name: 'Editor', email: 'editor@example.com' },
            },
          ]),
          getResolvedPermissionsSummary: sinon.stub().resolves({
            edit: [{ username: 'editor', name: 'Editor', email: 'editor@example.com' }],
            view: [],
            editPending: [],
            viewPending: [],
            editRoles: ['Admin'],
            viewRoles: ['Researcher'],
          }),
        },
      },
    };
    (global as any)._ = require('lodash');
    (global as any).BrandingService = {
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getDefault: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getRootContext: BrandingServices.Branding.prototype.getRootContext,
    };
    (global as any).FormsService = {
      getFormByName: sinon.stub().returns(
        of({
          configuration: [
            {
              name: 'contributors',
              component: { config: { label: 'Contributors' } },
              children: [{ name: 'name', component: { config: { label: 'Contributor Name' } } }],
            },
          ],
        })
      ),
    };
    (global as any).FormRecordConsistencyService = {
      compareRecords: sinon.stub().returns([
        {
          kind: 'change',
          path: ['metadata', 'contributors', 0, 'name'],
          original: 'Old Name',
          changed: 'New Name',
        },
      ]),
    };
    (global as any).IntegrationAuditService = {
      getTraceAuditLog: sinon.stub().resolves({
        total: 1,
        rows: [
          {
            id: 'trace-1',
            traceId: 'trace-1',
            startedAt: '2026-03-03T00:00:00Z',
            completedAt: '2026-03-03T00:01:00Z',
            durationMs: 60000,
            status: 'success',
            actions: ['publish'],
            eventCount: 1,
            events: [
              {
                id: 'integration-1',
                redboxOid: 'oid-1',
                startedAt: '2026-03-03T00:00:00Z',
                status: 'success',
                integrationAction: 'publish',
                traceId: 'trace-1',
                spanId: 'span-1',
                depth: 0,
                hasChildren: false,
              },
            ],
          },
        ],
      }),
      getStatusSummaryWithOutcomes: sinon.stub().resolves([]),
    };
    (global as any).TranslationService = {
      t: sinon.stub().callsFake((key: string) => key),
    };

    controller = new Controllers.RecordAudit();
    controller.init();
  });

  afterEach(() => {
    sinon.restore();
    (global as any).sails = originalSails;
    (global as any).BrandingService = originalBrandingService;
    (global as any).FormsService = originalFormsService;
    (global as any).FormRecordConsistencyService = originalFormRecordConsistencyService;
    (global as any).IntegrationAuditService = originalIntegrationAuditService;
    (global as any).TranslationService = originalTranslationService;
    (global as any)._ = originalUnderscore;
  });

  it('returns 400 from render when oid is missing', async () => {
    const req = {
      param: sinon.stub().returns(''),
      options: { locals: {} },
      session: { branding: 'default' },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.render(req, res);

    assert.equal(sendResp.calledOnce, true);
    assert.equal(sendResp.firstCall.args[2]?.status, 400);
  });

  it('renders the host view for users with view access', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    const req = {
      param,
      options: { locals: { branding: 'default', portal: 'rdmp' } },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendView = sinon.stub(controller as any, 'sendView');

    await controller.render(req, res);

    assert.equal(sendView.calledOnce, true);
    assert.equal((req as any).options.locals.oid, 'oid-1');
    assert.equal((req as any).options.locals.appName, 'record-audit');
    assert.equal((req as any).options.locals.isAdmin, true);
  });

  it('returns audit rows with diff metadata and wrapper data', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('branding').returns('default');
    param.withArgs('portal').returns('rdmp');
    param.withArgs('dateFrom').returns('');
    param.withArgs('dateTo').returns('');
    param.withArgs('action').returns('');
    param.withArgs('workflowState').returns('');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default', portal: 'rdmp' },
      user: { roles: [] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getAuditData(req, res);

    assert.equal(sendResp.calledOnce, true);
    const payload = sendResp.firstCall.args[2];
    assert.equal(payload?.data?.summary?.returnedCount, 2);
    assert.equal(payload?.data?.rawAuditUrl, '/default/rdmp/api/records/audit/oid-1');
    assert.equal(payload?.data?.records?.[0]?.actionLabelKey, '@record-audit-action-updated');
    assert.equal(payload?.data?.records?.[0]?.changeSummary?.changes?.[0]?.displayName, 'Contributor Name');
    assert.equal(payload?.data?.records?.[0]?.actor?.displayName, 'Editor');
    assert.equal(payload?.data?.records?.[1]?.changeSummary?.note, '@record-audit-note-update-only');
  });

  it('maps validation bypass audit actions to registered language-default keys', () => {
    const metadata = require('../../../../language-defaults/meta.json');
    const english = require('../../../../language-defaults/en/translation.json');
    const actions = [RecordAuditActionType.validationBypassed, RecordAuditActionType.batchValidationBypassed];

    for (const action of actions) {
      const key = (controller as any).getActionLabelKey(action);
      assert.equal(key, `@record-audit-action-${action}`);
      assert.equal(metadata[key]?.contentFormat, 'plain');
      assert.equal(typeof english[key], 'string');
      assert.notEqual(english[key].trim(), '');
    }
  });
  for (const { rootContext, expectedPrefix } of [
    { rootContext: '', expectedPrefix: '' },
    { rootContext: '/', expectedPrefix: '' },
    { rootContext: 'research', expectedPrefix: '/research' },
    { rootContext: '/research/', expectedPrefix: '/research' },
    { rootContext: 'research/portal/', expectedPrefix: '/research/portal' },
    { rootContext: '/research/portal', expectedPrefix: '/research/portal' },
  ]) {
    it(`serializes the raw audit URL with configured root ${JSON.stringify(rootContext)}`, async () => {
      sails.config.http.rootContext = rootContext;
      const oid = 'ark:/123/a b?query#fragment%2F/\u00e9';
      const param = sinon.stub();
      param.withArgs('oid').returns(oid);
      param.withArgs('branding').returns('test-brand_2');
      param.withArgs('portal').returns('data_portal-2');
      const req = {
        param,
        options: { locals: {} },
        session: { branding: 'default', portal: 'rdmp' },
        user: { roles: [] },
      } as unknown as Sails.Req;
      const res = {
        set: sinon.stub().returnsThis(),
        status: sinon.stub().returnsThis(),
        json: sinon.stub().returnsThis(),
      };

      await controller.getAuditData(req, res as unknown as Sails.Res);

      sinon.assert.calledOnceWithExactly(res.status, 200);
      sinon.assert.calledOnce(res.json);
      const url = res.json.firstCall.args[0].rawAuditUrl;
      assert.equal(
        url,
        `${expectedPrefix}/test-brand_2/data_portal-2/api/records/audit/ark%3A%2F123%2Fa%20b%3Fquery%23fragment%252F%2F%C3%A9`
      );
      assert.equal(decodeURIComponent(url.slice(url.lastIndexOf('/') + 1)), oid);
    });
  }

  it('passes action and workflow filters through without insertion date bounds', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('branding').returns('default');
    param.withArgs('portal').returns('rdmp');
    param.withArgs('dateFrom').returns('2026-03-01');
    param.withArgs('dateTo').returns('2026-03-31');
    param.withArgs('action').returns('updated');
    param.withArgs('workflowState').returns('Draft');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default', portal: 'rdmp' },
      user: { roles: [] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getAuditData(req, res);

    assert.equal((global as any).sails.services.recordsservice.getRecordAudit.calledOnce, true);
    assert.equal((global as any).sails.services.recordsservice.getRecordAudit.firstCall.args[0]?.action, 'updated');
    assert.equal(
      (global as any).sails.services.recordsservice.getRecordAudit.firstCall.args[0]?.workflowState,
      'Draft'
    );
    assert.equal((global as any).sails.services.recordsservice.getRecordAudit.firstCall.args[0]?.dateFrom, undefined);
    assert.equal((global as any).sails.services.recordsservice.getRecordAudit.firstCall.args[0]?.dateTo, undefined);
    assert.equal(sendResp.calledOnce, true);
  });

  it('displays, sorts and filters by event time when queue insertion is delayed', async () => {
    const oldTime = new Date(2026, 1, 28, 12).toISOString();
    const legacyTime = new Date(2026, 2, 1, 12).toISOString();
    const newTime = new Date(2026, 2, 2, 12).toISOString();
    const audit = (global as any).sails.services.recordsservice.getRecordAudit;
    audit.resolves([
      {
        id: 'old',
        action: 'created',
        occurredAt: oldTime,
        createdAt: '2026-03-03T00:00:00Z',
        record: { metadata: { title: 'Old' } },
      },
      {
        id: 'legacy',
        action: 'updated',
        createdAt: '2026-03-05T00:00:00Z',
        record: { lastSaveDate: legacyTime, metaMetadata: { lastSaveDate: oldTime }, metadata: { title: 'Legacy' } },
      },
      {
        id: 'new',
        action: 'updated',
        occurredAt: newTime,
        createdAt: '2026-03-04T00:00:00Z',
        record: { metadata: { title: 'New' } },
      },
    ]);
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('dateFrom').returns('2026-03-01');
    param.withArgs('dateTo').returns('2026-03-02');
    const req = { param, options: { locals: {} }, session: {}, user: { roles: [] } } as unknown as Sails.Req;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getAuditData(req, {} as Sails.Res);

    const records = sendResp.firstCall.args[2].data.records;
    assert.deepEqual(
      records.map((row: { id: string }) => row.id),
      ['new', 'legacy']
    );
    assert.equal(records[0].timestamp, newTime);
    assert.equal(records[1].timestamp, legacyTime);
    assert.equal(records[1].changeSummary.available, true);
    assert.equal((global as any).FormRecordConsistencyService.compareRecords.firstCall.args[0].title, 'Old');
  });

  for (const bounds of [
    { name: 'no bounds', dateFrom: '', dateTo: '', includeUndated: true },
    { name: 'a start bound', dateFrom: '2026-03-01', dateTo: '', includeUndated: false },
    { name: 'an end bound', dateFrom: '', dateTo: '2026-03-02', includeUndated: false },
    { name: 'both bounds', dateFrom: '2026-03-01', dateTo: '2026-03-02', includeUndated: false },
  ]) {
    it(`handles missing and invalid event dates with ${bounds.name}`, async () => {
      (global as any).sails.services.recordsservice.getRecordAudit.resolves([
        { id: 'missing', action: 'created', record: {} },
        { id: 'invalid', action: 'created', occurredAt: 'invalid', createdAt: 'invalid', record: {} },
        { id: 'dated', action: 'created', occurredAt: new Date(2026, 2, 1, 12).toISOString(), record: {} },
      ]);
      const param = sinon.stub();
      param.withArgs('oid').returns('oid-1');
      param.withArgs('dateFrom').returns(bounds.dateFrom);
      param.withArgs('dateTo').returns(bounds.dateTo);
      const req = { param, options: { locals: {} }, session: {}, user: { roles: [] } } as unknown as Sails.Req;
      const sendResp = sinon.stub(controller as any, 'sendResp');

      await controller.getAuditData(req, {} as Sails.Res);

      const records = sendResp.firstCall.args[2].data.records;
      assert.deepEqual(
        records.map((row: { id: string }) => row.id),
        bounds.includeUndated ? ['dated', 'missing', 'invalid'] : ['dated']
      );
    });
  }

  it('rejects invalid audit date filters', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('branding').returns('default');
    param.withArgs('portal').returns('rdmp');
    param.withArgs('dateFrom').returns('bad-date');
    param.withArgs('dateTo').returns('');
    param.withArgs('action').returns('');
    param.withArgs('workflowState').returns('');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default', portal: 'rdmp' },
      user: { roles: [] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getAuditData(req, res);

    assert.deepEqual(sendResp.firstCall.args[2], {
      status: 400,
      displayErrors: [{ detail: 'Invalid audit start date.' }],
    });
  });

  it('falls back to safe route segments when building the raw audit url', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('branding').returns('../bad-brand');
    param.withArgs('portal').returns('rdmp');
    const req = {
      param,
      options: { locals: { branding: 'default' } },
      session: { branding: 'default', portal: 'rdmp' },
      user: { roles: [] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getAuditData(req, res);

    assert.equal(sendResp.firstCall.args[2]?.data?.rawAuditUrl, '/default/rdmp/api/records/audit/oid-1');
  });

  it('blocks admin-only data for non-admin users', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Researcher', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getPermissionsData(req, res);

    assert.equal(sendResp.calledOnce, true);
    assert.equal(sendResp.firstCall.args[2]?.status, 403);
  });

  it('denies raw integration audits for foreign and unbranded records before querying traces', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: 'brand-1' }] },
    } as unknown as Sails.Req;
    const sendResp = sinon.stub(controller as any, 'sendResp');
    for (const brandId of ['brand-2', undefined]) {
      sails.services.recordsservice.getMeta.resolves({ redboxOid: 'oid-1', metaMetadata: { brandId } });
      await controller.getIntegrationAuditData(req, {} as Sails.Res);
      assert.equal(sendResp.lastCall.args[2]?.status, 403);
    }
    assert.equal((global as any).IntegrationAuditService.getTraceAuditLog.called, false);
  });

  it('returns paginated integration audit data for admins', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('page').returns('2');
    param.withArgs('pageSize').returns('10');
    param.withArgs('status').returns('success');
    param.withArgs('integrationName').returns('figshare');
    param.withArgs('dateFrom').returns('2026-03-01');
    param.withArgs('dateTo').returns('2026-03-31');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getIntegrationAuditData(req, res);

    assert.equal((global as any).IntegrationAuditService.getTraceAuditLog.calledOnce, true);
    assert.equal(
      (global as any).IntegrationAuditService.getTraceAuditLog.firstCall.args[0]?.integrationName,
      'figshare'
    );
    assert.equal((global as any).IntegrationAuditService.getTraceAuditLog.firstCall.args[0]?.status, 'success');
    assert.equal(
      (global as any).IntegrationAuditService.getTraceAuditLog.firstCall.args[0]?.dateFrom?.toISOString(),
      new Date(2026, 2, 1, 0, 0, 0, 0).toISOString()
    );
    assert.equal(
      (global as any).IntegrationAuditService.getTraceAuditLog.firstCall.args[0]?.dateTo?.toISOString(),
      new Date(2026, 2, 31, 23, 59, 59, 999).toISOString()
    );
    assert.equal(sendResp.firstCall.args[2]?.data?.summary?.page, 2);
    assert.equal(sendResp.firstCall.args[2]?.data?.summary?.pageSize, 10);
  });

  it('requires a role ID in the record brand and applies its configured task action', async () => {
    const globalStubs = {
      RecordTypesService: { get: sinon.stub().returns(of({ integrationStatus: { roles: ['Reviewer'], action: 'export' } })) },
      RolesService: { getRole: sinon.stub().returns({ id: 'site-reviewer' }) },
    };
    const originals = Object.keys(globalStubs).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    Object.assign(globalThis, globalStubs);
    try {
      sails.services.recordsservice.getMeta.resolves({
        redboxOid: 'oid-1', metaMetadata: { type: 'dataset', brandId: 'brand-1' }, metadata: {},
      });
      const param = sinon.stub();
      param.withArgs('oid').returns('oid-1');
      param.withArgs('integrationName').returns('storage');
      param.withArgs('integrationAction').returns('other-action');
      const req = {
        param, session: { branding: 'default', portal: 'rdmp' }, options: { locals: {} },
        user: { roles: [{ name: 'Reviewer', id: 'foreign-reviewer' }] },
      } as unknown as Sails.Req;
      const sendResp = sinon.stub(controller as any, 'sendResp');
      await controller.getIntegrationStatusData(req, {} as Sails.Res);
      assert.equal(sendResp.firstCall.args[2]?.status, 403);
      assert.equal((IntegrationAuditService.getStatusSummaryWithOutcomes as sinon.SinonStub).notCalled, true);

      (req.user!.roles[0] as { id: string }).id = 'site-reviewer';
      await controller.getIntegrationStatusData(req, {} as Sails.Res);
      const params = (IntegrationAuditService.getStatusSummaryWithOutcomes as sinon.SinonStub).firstCall.args[0];
      assert.equal(params.oid, 'oid-1');
      assert.equal(params.brandId, 'brand-1');
      assert.equal(params.integrationName, 'storage');
      assert.equal(params.integrationAction, 'export');
    } finally {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  it('uses the brand-specific DOI write-back path when building integration status context', async () => {
    (global as any).sails.config.brandingAware = sinon.stub().callsFake(() => ({
      doiPublishing: {
        writeBack: {
          citationDoiPath: 'metadata.alternate_doi',
        },
      },
    }));
    (global as any).sails.services.recordsservice.getMeta.resolves({
      redboxOid: 'oid-1',
      metaMetadata: { form: 'rdmp-form', brandId: 'brand-1' },
      metadata: { alternate_doi: '10.1234/custom-doi' },
    });
    (global as any).IntegrationAuditService.getStatusSummaryWithOutcomes.resolves([]);

    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default', portal: 'rdmp' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getIntegrationStatusData(req, res);

    assert.equal((global as any).IntegrationAuditService.getStatusSummaryWithOutcomes.calledOnce, true);
    assert.equal(
      (global as any).IntegrationAuditService.getStatusSummaryWithOutcomes.firstCall.args[1]?.citationDoi,
      '10.1234/custom-doi'
    );
    assert.equal(sendResp.calledOnce, true);
  });

  it('preserves the fallback integration audit id when a row id is missing', async () => {
    (global as any).IntegrationAuditService.getTraceAuditLog.resolves({
      total: 1,
      rows: [
        {
          id: undefined,
          traceId: 'trace-1',
          startedAt: '2026-03-03T00:00:00Z',
          status: 'success',
          actions: ['publish'],
          eventCount: 1,
          events: [
            {
              id: undefined,
              redboxOid: 'oid-1',
              startedAt: '2026-03-03T00:00:00Z',
              status: 'success',
              integrationAction: 'publish',
              traceId: 'trace-1',
              spanId: 'span-1',
              depth: 0,
              hasChildren: false,
            },
          ],
        },
      ],
    });

    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('page').returns('2');
    param.withArgs('pageSize').returns('10');
    param.withArgs('status').returns('success');
    param.withArgs('integrationName').returns('');
    param.withArgs('dateFrom').returns('');
    param.withArgs('dateTo').returns('');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getIntegrationAuditData(req, res);

    assert.equal(sendResp.firstCall.args[2]?.data?.records?.[0]?.id, 'trace-1');
    assert.equal(sendResp.firstCall.args[2]?.data?.records?.[0]?.events?.[0]?.id, 'trace-1:event:0');
  });

  it('rejects invalid integration audit statuses', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('page').returns('1');
    param.withArgs('pageSize').returns('10');
    param.withArgs('status').returns('invalid-status');
    param.withArgs('integrationName').returns('');
    param.withArgs('dateFrom').returns('');
    param.withArgs('dateTo').returns('');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getIntegrationAuditData(req, res);

    assert.equal((global as any).IntegrationAuditService.getTraceAuditLog.called, false);
    assert.deepEqual(sendResp.firstCall.args[2], {
      status: 400,
      displayErrors: [{ detail: 'Invalid integration audit status.' }],
    });
  });

  it('rejects invalid integration audit date filters', async () => {
    const param = sinon.stub();
    param.withArgs('oid').returns('oid-1');
    param.withArgs('page').returns('1');
    param.withArgs('pageSize').returns('10');
    param.withArgs('status').returns('');
    param.withArgs('integrationName').returns('');
    param.withArgs('dateFrom').returns('not-a-date');
    param.withArgs('dateTo').returns('');
    const req = {
      param,
      options: { locals: {} },
      session: { branding: 'default' },
      user: { roles: [{ name: 'Admin', branding: { id: 'brand-1' } }] },
    } as unknown as Sails.Req;
    const res = {} as Sails.Res;
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.getIntegrationAuditData(req, res);

    assert.equal((global as any).IntegrationAuditService.getTraceAuditLog.called, false);
    assert.deepEqual(sendResp.firstCall.args[2], {
      status: 400,
      displayErrors: [{ detail: 'Invalid integration audit start date.' }],
    });
  });
});
