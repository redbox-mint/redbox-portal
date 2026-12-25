import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import * as nodemailer from 'nodemailer';
import { portalEmailPreview } from '../../src/application/portal/emailTemplates';
import type { portalDataPlan } from '../../src/application/portal/data';
import type { portalProviderPlan } from '../../src/application/portal/providers';
import { emailnotification } from '../../src/config/emailnotification.config';
import { dompurify } from '../../src/config/dompurify.config';
import { Services as Sanitizers } from '../../src/forms/DomSanitizer';
import { Services as Mail } from '../../src/integrations/Email';
import { EmailTemplatePreview, filterEmailPreviewContext } from '../../src/integrations/EmailTemplatePreview';
import { EmailTemplatePreview as AdminPreview, filterEmailPreviewContext as comparison } from '../../src/services/EmailTemplateAdminService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { createSinonStubLogger } from '../logger.test';

type Args = Parameters<typeof portalEmailPreview>;
const bind: (owner: Args[0], config: Args[1], data: ReturnType<typeof portalDataPlan>,
  providers: ReturnType<typeof portalProviderPlan>) => ReturnType<typeof portalEmailPreview> = portalEmailPreview;
const supplied = { subject: 'Default', format: 'text' as const,
  body: '{{summary}}|{{redboxOid}}|{{portal.brandUrl}}|{{#if record}}wrong{{/if}}{{#if imports}}wrong{{/if}}' };
const user = Object.assign(new UserModel(), { username: 'reader', roles: [new RoleModel()] });
const row = (i: number, brandId = 'a') => ({ redboxOid: String(i).padStart(3, '0'),
  metaMetadata: { brandId, type: 'plan', secret: 'PRIVATE' }, metadata: { title: 'Title ' + i }, revision: 'PRIVATE' });

describe('Owned email template previews', () => {
  let dir: string;
  let sanitizer: Sanitizers.DomSanitizer;
  let transport: sinon.SinonStub;
  let repository: sinon.SinonStub;
  const first = { config: {}, log: { warn: sinon.spy() } };
  const second = { config: {}, log: { warn: sinon.spy() } };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'email-preview-'));
    writeFileSync(join(dir, 'notice.hbs'), supplied.body);
    sanitizer = new Sanitizers.DomSanitizer({ config: { dompurify }, log: createSinonStubLogger(sinon) });
    transport = sinon.stub(nodemailer, 'createTransport').throws(new Error('Unexpected delivery'));
    repository = sinon.stub(require('../../src/persistence/email/runtime'), 'getEmailRepository').throws();
    sinon.stub(require('../../src/persistence/branding/runtime'), 'getBrandingRepository')
      .callsFake((owner: unknown) => ({ getBrand: async ({ id }: { id: string }) =>
        owner === first && id === 'a' || owner === second && id === 'b' ? { id } : null }));
  });
  afterEach(() => {
    sanitizer.close();
    sinon.restore();
    rmSync(dir, { recursive: true, force: true });
    assert.equal(transport.callCount, 0);
    assert.equal(repository.callCount, 0);
  });

  function setup(owner = first) {
    const brand = Object.assign(new BrandingModel(), { id: owner === first ? 'a' : 'b' });
    brand.name = brand.id;
    const config = { ...emailnotification, settings: { ...emailnotification.settings, templateDir: dir,
      additionalContextRoots: ['custom'], maxPreviewContextBytes: 2048, maxSubjectBytes: 64, maxBodyBytes: 512 },
      templates: { notice: { template: 'notice', subject: supplied.subject, format: supplied.format } } };
    const getMeta = sinon.stub().resolves(row(1));
    const hasViewAccess = sinon.stub().returns(true);
    const getRecords = sinon.stub();
    const storage = sinon.stub().returns({ getRecords });
    const load = sinon.stub().resolves({});
    const getBrandById = sinon.stub().returns(brand);
    class Hook extends Mail.Email {
      suffix = '|footer';
      subjectSuffix = '';
      override async buildFromTemplateAsync(name: string, data: Record<string, unknown>, response: Record<string, unknown>) {
        const result = await super.buildFromTemplateAsync(name, { ...data, custom: brand.id, summary: 'injected',
          ignored: 'PRIVATE' }, response);
        if (result.body) result.body += this.suffix;
        if (result.subject) result.subject += this.subjectSuffix;
        return result;
      }
    }
    const fail = () => assert.fail('Unexpected live operation');
    const email = new Hook({ config, log: createSinonStubLogger(sinon), brand: getBrandById,
      templateContext: { appUrl: 'https://portal.example', auth: { defaultPortal: 'rdmp' }, http: { rootContext: '/root/' } },
      resolveTemplate: fail, enrich: fail, sanitize: fail, resolveHook: fail });
    const get = sinon.stub().returns(email);
    const api = portalEmailPreview(owner, { emailnotification: config,
      recordtype: { plan: { packageType: 'plan', labels: { name: '@plan', namePlural: '@plans' } } } },
    { records: { get: () => ({ getMeta, hasViewAccess }) }, storage, reference: {
      branding: { get: () => ({ getBrandById }) }, sanitizer: { get: () => sanitizer },
      appConfigs: { get: () => ({ getAppConfigByBrandAndKey: load }) },
    } }, { email: { get } });
    return { api, brand, email, get, getBrandById, getMeta, hasViewAccess, getRecords, storage, load };
  }

  it('binds the portal plans lazily and exposes only the three shared operations', async () => {
    const a = setup();
    const b = setup(second);
    assert.equal(bind, portalEmailPreview);
    assert.deepEqual(Object.keys(a.api).sort(), ['preview', 'previewContextFromRecord', 'searchPreviewRecords']);
    for (const key of Object.keys(a.api) as (keyof typeof a.api)[]) {
      assert.equal(AdminPreview.prototype[key], EmailTemplatePreview.prototype[key]);
    }
    assert.equal(a.getBrandById.callCount + a.storage.callCount + a.get.callCount + a.load.callCount, 0);
    await assert.rejects(a.api.preview('b', 'notice', supplied, '{}'), { code: 'UNKNOWN_BRAND' });
    await b.api.preview('b', 'notice', { ...supplied, body: 'B' }, '{}');
    sinon.assert.calledWithExactly(b.load, 'b', 'integrationNotification');
    assert.equal(a.load.callCount + a.get.callCount, 0);
    a.getBrandById.returns(undefined);
    await assert.rejects(a.api.searchPreviewRecords('a', user, ''), { code: 'UNKNOWN_BRAND' });
    assert.equal(a.storage.callCount, 0);
  });

  it('checks access before hooks and returns indistinguishable denials', async () => {
    const p = setup();
    for (const failure of ['missing', 'foreign', 'denied', 'throw']) {
      p.getMeta.resetBehavior();
      if (failure === 'missing') p.getMeta.rejects(new Error('PRIVATE'));
      else p.getMeta.resolves(row(1, failure === 'foreign' ? 'b' : 'a'));
      if (failure === 'throw') p.hasViewAccess.throws(new Error('PRIVATE'));
      else p.hasViewAccess.returns(failure !== 'denied');
      await assert.rejects(p.api.previewContextFromRecord('a', '001', user, 'notice'),
        { code: 'FORBIDDEN', message: 'Preview record is unavailable.' });
    }
    assert.equal(p.hasViewAccess.callCount, 2);
    assert.equal(p.get.callCount, 0);
  });

  it('curates hook data and rebuilds imports from edited record context', async () => {
    const p = setup();
    const hook = sinon.spy(p.email, 'buildPreviewContext');
    const { context } = await p.api.previewContextFromRecord('a', 'oid /', user, 'notice');
    assert.equal(hook.firstCall.args[3], user);
    assert.equal(context.custom, 'a');
    assert.equal(context.imports, undefined);
    assert.ok(!JSON.stringify(context).includes('PRIVATE'));
    const record = context.record as Record<string, unknown>;
    assert.equal(record.viewUrl, 'https://portal.example/root/a/rdmp/record/view/oid%20%2F');
    record.metadata = { title: 'Edited' };
    const content = { ...supplied, body: '{{record.metadata.title}}|{{imports.record.metadata.title}}|{{custom}}' };
    const result = await p.api.preview('a', 'notice', content, JSON.stringify({ ...context, custom: 'Edit',
      imports: { record: { metadata: { title: 'wrong' } } } }));
    assert.equal(result.text, 'Edited|Edited|Edit|footer');
  });

  it('uses the effective integration context and requires exact default content for the title fallback', async () => {
    const p = setup();
    p.load.resolves({ channels: [{ type: 'email', template: 'notice' }] });
    const data = JSON.stringify({ title: 'Title', summary: 'Edited', redboxOid: 'oid', record: {}, imports: {},
      portal: { brandUrl: 'PRIVATE' }, sailsConfig: { appUrl: 'PRIVATE' } });
    const result = await p.api.preview('a', 'notice', supplied, data, 'default');
    assert.equal(result.subject, 'Title');
    assert.equal(result.text, 'Edited|oid|https://portal.example/root/a/rdmp||footer');
    for (const source of ['override', undefined] as const) {
      assert.equal((await p.api.preview('a', 'notice', supplied, data, source)).subject, 'Default');
    }
    assert.equal((await p.api.preview('a', 'notice', { ...supplied, body: 'Changed' }, data, 'default')).subject, 'Default');
    assert.equal(p.getMeta.callCount, 0);
  });

  it('rejects oversized UTF-8, accessors and deep input and strips prototype keys', async () => {
    const p = setup();
    await assert.rejects(p.api.preview('a', 'notice', supplied, 'ü'.repeat(1025)), { code: 'LENGTH_LIMIT' });
    await assert.rejects(p.api.preview('a', 'notice', supplied, '[]'), { code: 'INVALID_CONTEXT' });
    const roots = new Set(['record']);
    const data = JSON.parse('{"record":{"constructor":1,"prototype":2,"__proto__":3,"title":"ok"}}');
    assert.deepEqual(filterEmailPreviewContext(data, roots), comparison(data, roots));
    assert.equal(JSON.stringify(comparison(data, roots)), '{"record":{"title":"ok"}}');
    const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get: () => assert.fail() });
    assert.throws(() => comparison({ record: accessor }, roots), { code: 'INVALID_CONTEXT' });
    assert.throws(() => comparison({ record: JSON.parse('['.repeat(66) + ']'.repeat(66)) }, roots), { code: 'INVALID_CONTEXT' });
    assert.equal(p.get.callCount, 0);
  });

  it('checks final hook output, sanitizes only HTML and keeps failures private', async () => {
    const p = setup();
    const sanitize = sinon.spy(sanitizer, 'sanitizeEmail');
    const run = () => p.api.preview('a', 'notice', { ...supplied, body: 'Text' }, '{}');
    p.email.subjectSuffix = 'ü'.repeat(40);
    await assert.rejects(run(), { code: 'LENGTH_LIMIT' });
    p.email.subjectSuffix = '';
    p.email.suffix = 'ü'.repeat(300);
    await assert.rejects(run(), { code: 'LENGTH_LIMIT' });
    assert.equal(sanitize.callCount, 0);
    p.email.suffix = '<script>PRIVATE</script>';
    const html = () => p.api.preview('a', 'notice', { ...supplied, body: '<p>Safe</p>', format: 'html' }, '{}');
    const result = await html();
    assert.equal(sanitize.firstCall.args[1], true);
    assert.ok(result.html?.includes('Safe') && result.sanitiserRemovals.length);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    sanitize.restore();
    sinon.stub(sanitizer, 'sanitizeEmail').throws(new Error('PRIVATE'));
    await assert.rejects(html(), { code: 'SANITISATION_FAILED', message: 'Unable to sanitise email HTML.' });
  });

  it('counts authorized rows only across denied batches and stops at one visible lookahead', async () => {
    const p = setup();
    const rows = Array.from({ length: 113 }, (_, i) => row(i, i === 100 ? 'b' : 'a'));
    p.getRecords.callsFake(async (...args) => ({ success: true,
      items: rows.filter(r => !args[14].afterOid || r.redboxOid > args[14].afterOid).slice(0, args[3]) }));
    p.hasViewAccess.callsFake((_brand, _actor, _roles, record) => {
      if (record.redboxOid < '100') throw new Error('PRIVATE');
      return true;
    });
    const page = await p.api.searchPreviewRecords('a', user, '  *:* ');
    assert.equal(page.hasMore, true);
    assert.equal(page.records.length, 10);
    assert.deepEqual(page.records[0], { oid: '101', title: 'Title 101', recordTypeLabel: 'plan', recordTypeLabelKey: '@plan' });
    assert.equal(p.hasViewAccess.callCount, 111);
    assert.deepEqual(p.getRecords.secondCall.args.slice(2, 7), [0, 100, user.username, user.roles, p.brand]);
    assert.deepEqual(p.getRecords.secondCall.args[14], { afterOid: '099', count: false, authorization: 'record-view',
      anyOf: [{ field: 'metadata.title', value: '*:*', match: 'contains' }, { field: 'redboxOid', value: '*:*', match: 'exact' }] });
    const next = await p.api.searchPreviewRecords('a', user, '*:*', 2);
    assert.deepEqual(next.records.map(r => r.oid), ['111', '112']);
    assert.equal(next.hasMore, false);
    assert.equal(p.getMeta.callCount, 0);
  });

  it('fails safely on disabled storage, private errors and repeated cursors', async () => {
    const p = setup();
    const search = () => p.api.searchPreviewRecords('a', user, '');
    p.getRecords.resolves({ success: true, items: [row(1), row(1)] });
    await assert.rejects(search(), { code: 'PERSISTENCE' });
    p.getRecords.rejects(new Error('PRIVATE'));
    await assert.rejects(search(), { code: 'PERSISTENCE', message: 'Email template storage operation failed.' });
    p.storage.throws(new Error('PRIVATE'));
    await assert.rejects(search(), { code: 'PERSISTENCE', message: 'Email template storage operation failed.' });
  });
});
