import { createRequire } from 'node:module';
import { sourcePath } from '../support/source-paths.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';

import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import { UserModel } from '../../src/model/storage/UserModel.js';
import { RoleModel } from '../../src/model/storage/RoleModel.js';
import { auditActionLabelKey, RecordAuditViews } from '../../src/queries/RecordAuditViews.js';
import { RecordAuditActionType } from '../../src/model/storage/RecordAuditModel.js';
const require = createRequire(import.meta.url);

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));

describe('Record audit views through owned HTTP and domain composition', function () {
  it('maps validation bypass audit actions to registered language-default keys', () => {
    const metadata = require(sourcePath(import.meta.dirname, '../../../../language-defaults/meta.json'));
    const english = require(sourcePath(import.meta.dirname, '../../../../language-defaults/en/translation.json'));
    const actions = [RecordAuditActionType.validationBypassed, RecordAuditActionType.batchValidationBypassed];

    for (const action of actions) {
      const key = auditActionLabelKey(action);
      assert.equal(key, `@record-audit-action-${action}`);
      assert.equal(metadata[key]?.contentFormat, 'plain');
      assert.equal(typeof english[key], 'string');
      assert.notEqual(english[key].trim(), '');
    }
  });
  function integrationViews() {
    const brand = Object.assign(new BrandingModel(), { id: 'brand-1', name: 'default' });
    const reviewer = Object.assign(new RoleModel(), { id: 'site-reviewer', name: 'Reviewer', branding: brand });
    brand.roles = [reviewer];
    const getMeta = sinon.stub();
    const getTraceAuditLog = sinon.stub();
    const getStatusSummaryWithOutcomes = sinon.stub().resolves([]);
    const figshareStatus = sinon.stub().resolves(null);
    const views = new RecordAuditViews({
      records: { getMeta, getRecordAudit: sinon.stub(), getResolvedPermissionsSummary: sinon.stub() },
      forms: { getFormByName: sinon.stub() },
      integrations: { getAuditLog: sinon.stub(), getTraceAuditLog, getStatusSummaryWithOutcomes },
      integrationScope: async () => ({ roles: ['Reviewer'], action: 'export' }),
      canView: async () => true,
      compareRecords: () => [],
      configuration: () => ({}),
      figshareStatus,
    });
    return { views, brand, reviewer, getMeta, getTraceAuditLog, getStatusSummaryWithOutcomes, figshareStatus };
  }

  it('denies raw integration audits for foreign and unbranded records before querying traces', async () => {
    const { views, brand, getMeta, getTraceAuditLog } = integrationViews();
    const user = new UserModel();
    user.roles = [Object.assign(new RoleModel(), { name: 'Admin', branding: brand })];
    for (const brandId of ['brand-2', undefined]) {
      getMeta.resolves({ redboxOid: 'oid-1', metaMetadata: { brandId } });
      await assert.rejects(views.integrationAudit(brand, user, 'oid-1', {}), { status: 403 });
    }
    sinon.assert.notCalled(getTraceAuditLog);
  });

  it('checks the brand role ID and uses the configured integration action for status', async () => {
    const { views, brand, reviewer, getMeta, getStatusSummaryWithOutcomes, figshareStatus } = integrationViews();
    getMeta.resolves({ redboxOid: 'oid-1', metaMetadata: { brandId: brand.id, type: 'dataset' } });
    const user = new UserModel();
    user.roles = [Object.assign(new RoleModel(), reviewer, { id: 'foreign-reviewer' })];
    const filters = { integrationName: 'figshare', integrationAction: 'other-action' };
    await assert.rejects(views.integrationStatus(brand, user, 'oid-1', filters), { status: 403 });
    sinon.assert.notCalled(getStatusSummaryWithOutcomes);

    user.roles = [reviewer];
    await views.integrationStatus(brand, user, 'oid-1', filters);
    sinon.assert.calledOnceWithMatch(getStatusSummaryWithOutcomes, {
      oid: 'oid-1',
      brandId: brand.id,
      integrationName: 'figshare',
      integrationAction: 'export',
    });
    sinon.assert.notCalled(figshareStatus);
  });

  afterEach(() => sinon.restore());
});
