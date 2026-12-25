import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import { portalEmailEditor } from '../../src/application/portal/emailTemplates';
import { emailnotification, type EmailNotificationConfig } from '../../src/config/emailnotification.config';
import { EmailTemplateEditor } from '../../src/integrations/EmailTemplateEditor';
import { EmailTemplateConflictError, type EmailTemplateAsts } from '../../src/integrations/EmailTemplates';
import { integrationEmailTemplateIds } from '../../src/integrations/EmailTemplateContext';
import { Services as Admin } from '../../src/services/EmailTemplateAdminService';
import { Services as Live } from '../../src/services/EmailTemplateService';
import { integrationEmailContextSchema } from '../../src/utilities/EmailContextSchema';
import { EmailMongoFake } from '../helpers/EmailMongoFake';
import { cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

const actor = { id: 'editor', name: 'Editor' };
const scope = { brandId: 'a', templateId: 'notice' };
const content = { subject: 'Subject', body: 'Edited', format: 'text' as const };
const channels = {
  enabled: false,
  channels: [{ type: 'email', enabled: false, template: 'notice' }, { type: 'webhook', template: 'other' }],
  perIntegration: { DOI: { channels: [{ type: 'email', template: 'file-only' }] } },
};
const load = async (id: string) => id === 'a' ? channels : {};

describe('Owned email template editor', () => {
  let directory: string;
  let config: EmailNotificationConfig;
  let repo: ReturnType<EmailMongoFake['repository']>;
  let editor: EmailTemplateEditor;
  let warnings: string[];
  const save = (revision: number | null = null) => editor.saveDraft('a', 'notice', content, revision, actor);

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'email-editor-'));
    for (const id of ['notice', 'file-only']) writeFileSync(join(directory, id + '.hbs'), 'Supplied');
    config = { ...emailnotification,
      settings: { ...emailnotification.settings, templateDir: directory, additionalContextRoots: ['custom'] },
      templates: { notice: { template: 'notice', subject: 'Default', description: 'Purpose' } } };
    repo = new EmailMongoFake().repository();
    warnings = [];
    editor = new EmailTemplateEditor({
      config, repository: () => repo, brand: async id => ['a', 'b'].includes(id), warn: value => warnings.push(value),
    }, { integrationConfig: load, cleanupFailed: () => warnings.push('cleanup') });
  });

  afterEach(() => {
    sinon.restore();
    rmSync(directory, { recursive: true, force: true });
  });

  it('binds lazy repository and effective app config reads to the owning portal and route brand', async () => {
    const first = { config: {}, log: { warn: sinon.spy() } };
    const second = { config: {}, log: { warn: sinon.spy() } };
    const other = new EmailMongoFake().repository();
    const email = sinon.stub(require('../../src/persistence/email/runtime'), 'getEmailRepository')
      .callsFake((owner: unknown) => owner === first ? repo : owner === second ? other : assert.fail('Unexpected owner'));
    const lookups: { owner: unknown; lookup: { id: string } }[] = [];
    const checkBrand = (owner: unknown, id: string) => {
      assert.ok(lookups.length > 0);
      for (const request of lookups.splice(0)) {
        assert.equal(request.owner, owner);
        assert.deepEqual(request.lookup, { id });
      }
    };
    const brand = sinon.stub(require('../../src/persistence/branding/runtime'), 'getBrandingRepository')
      .callsFake((owner: unknown) => ({
        async getBrand(lookup: { id: string }) {
          lookups.push({ owner, lookup });
          const ids = owner === first ? ['a', 'b'] : owner === second ? ['a'] : [];
          return ids.includes(lookup.id) ? { id: lookup.id } : null;
        },
      }));
    const read = sinon.spy(async (id: string, key: string) => {
      assert.equal(key, 'integrationNotification');
      return load(id);
    });
    const configs = sinon.spy(() => ({ getAppConfigByBrandAndKey: read }));
    const left = portalEmailEditor(first, config, configs);
    const otherRead = sinon.spy(async (_id: string, _key: string) => ({}));
    const otherConfigs = sinon.spy(() => ({ getAppConfigByBrandAndKey: otherRead }));
    const right = portalEmailEditor(second, config, otherConfigs);
    assert.equal(otherConfigs.called, false);
    assert.equal(email.called || brand.called || configs.called, false);
    assert.equal('reconcileTransition' in left, false);
    await left.saveDraft('a', 'notice', content, null, actor);
    checkBrand(first, 'a');
    assert.equal((await left.getEditorState('a', 'notice')).contextKind, 'integration');
    checkBrand(first, 'a');
    assert.equal((await left.getEditorState('b', 'notice')).draft, null);
    checkBrand(first, 'b');
    assert.equal((await right.getEditorState('a', 'notice')).draft, null);
    checkBrand(second, 'a');
    assert.equal((await right.getEditorState('a', 'notice')).contextKind, 'record');
    checkBrand(second, 'a');
    assert.deepEqual(read.args, [['a', 'integrationNotification'], ['b', 'integrationNotification']]);
    assert.ok(brand.calledWithExactly(second) && email.calledWithExactly(second));
    assert.deepEqual(otherRead.args, [['a', 'integrationNotification'], ['a', 'integrationNotification']]);

    const reads = () => [email.callCount, configs.callCount, otherConfigs.callCount, read.callCount, otherRead.callCount];
    const before = reads();
    await assert.rejects(right.getEditorState('b', 'notice'), { code: 'UNKNOWN_BRAND' });
    checkBrand(second, 'b');
    assert.deepEqual(reads(), before);
    await assert.rejects(left.getEditorState('unknown', 'notice'), { code: 'UNKNOWN_BRAND' });
    checkBrand(first, 'unknown');
    assert.deepEqual(reads(), before);
  });

  it('classifies disabled and overridden channels without seeding or disclosing config', async () => {
    assert.deepEqual([...await integrationEmailTemplateIds('a', load)],
      ['integrationFailure', 'integrationRecovery', 'notice', 'file-only']);
    assert.deepEqual([...await integrationEmailTemplateIds('a', async () => { throw new Error('Private'); })],
      ['integrationFailure', 'integrationRecovery']);
    const entries = await editor.catalogue('a');
    assert.deepEqual(entries.map(row => row.templateId), ['file-only', 'notice']);
    assert.ok(entries.every(row => row.contextKind === 'integration'));
    assert.equal(entries[1].description, 'Purpose');
    const state = await editor.getEditorState('a', 'notice');
    assert.ok(state.help.contextRoots.includes('custom') && !state.help.contextRoots.includes('record'));
    const record = await editor.getEditorState('b', 'notice');
    assert.ok(record.help.contextRoots.includes('record') && record.help.contextRoots.includes('custom'));
    assert.equal(await repo.head(scope), null);
    assert.equal(await repo.draft(scope), null);
    assert.equal(await repo.live(scope), null);
    assert.deepEqual(await repo.history(scope), []);
    assert.equal((await save()).draft.draftRevision, 1);
    assert.deepEqual(warnings, []);
  });

  it('keeps invalid drafts editable but rejects invalid structure, oversize content and invalid publication', async () => {
    const parsed: EmailTemplateAsts = {};
    assert.deepEqual(editor.validate(content, parsed), []);
    assert.ok(parsed.subject && parsed.body);
    const invalid = await editor.saveDraft('a', 'notice', { ...content, body: '{{#if' }, null, actor);
    assert.equal(invalid.diagnostics[0].field, 'body');
    assert.equal((await repo.draft(scope))?.body, '{{#if');
    await assert.rejects(editor.publish('a', 'notice', invalid.draft.draftRevision, null, actor), { code: 'INVALID_TEMPLATE' });
    assert.equal(await repo.live(scope), null);
    assert.throws(() => editor.validate({ ...content, subject: 'é'.repeat(500) }), { code: 'LENGTH_LIMIT' });
    assert.throws(() => editor.validate(Object.assign({}, content, { format: null })), { code: 'INVALID_TEMPLATE' });
    writeFileSync(join(directory, 'notice.hbs'), '{{#if');
    assert.equal((await editor.catalogue('a')).find(row => row.templateId === 'notice')?.invalid, true);
  });

  it('keeps the initial draft token and rejects stale autosaves and stale publication after a race', async () => {
    const live = await editor.create('a', 'notice', content);
    const first = await save();
    const next = await editor.update('a', 'notice', content, live);
    const race = await Promise.allSettled([save(first.draft.draftRevision), save(first.draft.draftRevision)]);
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(race.some(r => r.status === 'rejected' && r.reason instanceof EmailTemplateConflictError));
    const draft = await repo.draft(scope);
    assert.ok(draft);
    assert.deepEqual(draft.baseVersion, { id: live.id, revision: live.revision });
    await assert.rejects(editor.publish('a', 'notice', draft.draftRevision, draft.baseVersion, actor), EmailTemplateConflictError);
    await editor.discardDraft('a', 'notice', draft.draftRevision);
    const fresh = await save();
    assert.ok(fresh.draft.draftRevision > draft.draftRevision);
    assert.equal(fresh.draft.baseVersion?.revision, next.revision);
    await assert.rejects(editor.discardDraft('a', 'notice', draft.draftRevision), EmailTemplateConflictError);
  });

  it('retains a newer autosave and reports an uncertain cleanup without exposing the exception', async () => {
    const initial = await save();
    const discard = repo.discardDraft.bind(repo);
    const cleanup = sinon.stub(repo, 'discardDraft').callsFake(async expected => {
      await save(expected.draftRevision);
      return discard(expected);
    });
    const published = await editor.publish('a', 'notice', initial.draft.draftRevision, null, actor);
    assert.ok(published.draftRetained && published.state.draft && published.state.live);
    assert.ok(published.state.draft.draftRevision > initial.draft.draftRevision);
    cleanup.resetBehavior();
    cleanup.rejects(new Error('Private draft payload'));
    const again = await editor.publish('a', 'notice', published.state.draft.draftRevision, published.state.live.token, actor);
    assert.equal(again.draftRetained, true);
    assert.equal(again.state.live?.token.revision, 2);
    assert.deepEqual(warnings, ['storage', 'cleanup']);
    assert.equal(again.state.consistency[0].code, 'PUBLISHED_DRAFT_RETAINED');
  });

  it('restores applied history into drafts, preserving provenance and excluding reset and rolled-back versions', async () => {
    const failure = sinon.stub(repo, 'insertLive').rejects(new Error('Private'));
    await assert.rejects(editor.create('a', 'notice', content), { code: 'PERSISTENCE' });
    failure.restore();
    await editor.reconcileTransition('a', 'notice', { action: 'rollback', expectedVersion: 1, writersQuiesced: true, actor });
    const live = await editor.create('a', 'notice', content);
    await assert.rejects(editor.restoreToDraft('a', 'notice', 1, null, actor), { code: 'INCOMPLETE_TRANSITION' });
    const restored = await editor.restoreToDraft('a', 'notice', live.revision, null, actor);
    assert.equal(restored.draft.restoredFromVersion, 2);
    const reset = await editor.resetToDefault('a', 'notice', live, actor);
    assert.equal(reset.state.draft?.draftRevision, restored.draft.draftRevision);
    await assert.rejects(editor.restoreToDraft('a', 'notice', 3, restored.draft.draftRevision, actor), { code: 'INVALID_TEMPLATE' });
    const result = await editor.publish('a', 'notice', restored.draft.draftRevision, null, actor);
    assert.equal(result.state.live?.token.revision, 4);
    const rows = await editor.listHistory('a', 'notice');
    assert.deepEqual(rows.map(row => [row.version, row.live, row.applied]), [[4, true, true], [3, false, true],
      [2, false, true], [1, false, false]]);
    assert.equal(rows[0].event, 'restore-published');
    assert.equal(rows[0].restoredFromVersion, 2);
    assert.equal(rows[0].actorId, actor.id);
    assert.equal('previousLiveToken' in rows[0], false);
    const restart = await editor.startDraftFromDefault('a', 'notice', null, actor);
    assert.equal(restart.draft.restoredFromVersion, null);
    assert.ok(restart.draft.draftRevision > restored.draft.draftRevision);
  });

  it('shares comparisons, validation and context help while preserving hook receiver dispatch', async () => {
    setupServiceTestGlobals(createMockSails({ config: { emailnotification: config } }));
    try {
      sinon.stub(require('../../src/persistence/email/runtime'), 'getEmailRepository').returns(repo);
      class Hook extends Admin.EmailTemplateAdmin {
        protected override async validateBrand(id: string) { assert.equal(id, 'a'); }
        calls = 0;
        override validate(value: typeof content) {
          this.calls++;
          return super.validate(value);
        }
      }
      const hook = new Hook();
      assert.ok(hook instanceof Live.EmailTemplates);
      assert.equal(Admin.EmailTemplateAdmin.prototype.validate, EmailTemplateEditor.prototype.validate);
      assert.deepEqual(hook.validate(content), editor.validate(content));
      const saved = await hook.saveDraft('a', 'notice', content, null, actor);
      assert.equal(hook.calls, 2);
      const state = await editor.getEditorState('a', 'notice');
      assert.deepEqual(state.draft, saved.draft);
      assert.deepEqual((await hook.getEditorState('a', 'notice')).draft, state.draft);
      await editor.publish('a', 'notice', saved.draft.draftRevision, null, actor);
      assert.deepEqual(await hook.listHistory('a', 'notice'), await editor.listHistory('a', 'notice'));
      const originalMode = process.env.sails_redbox__mochaTesting;
      try {
        delete process.env.sails_redbox__mochaTesting;
        assert.equal(Object.hasOwn(hook.exports(), 'reconcileTransition'), false);
        assert.equal(typeof hook.exports().saveDraft, 'function');
        process.env.sails_redbox__mochaTesting = 'true';
        assert.equal(typeof hook.exports().reconcileTransition, 'function');
      } finally {
        if (originalMode === undefined) delete process.env.sails_redbox__mochaTesting;
        else process.env.sails_redbox__mochaTesting = originalMode;
      }
      assert.deepEqual((await editor.getEditorState('a', 'notice')).help.contextRoots,
        Object.keys(integrationEmailContextSchema('notice', 'a').properties!).sort());
    } finally {
      cleanupServiceTestGlobals();
    }
  });
});
