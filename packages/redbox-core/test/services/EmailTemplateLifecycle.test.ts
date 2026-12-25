import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { portalEmailTemplates } from '../../src/application/portal/emailTemplates';
import { emailnotification, type EmailNotificationConfig } from '../../src/config/emailnotification.config';
import { EmailTemplateLifecycle, emailAdminSetting } from '../../src/integrations/EmailTemplateLifecycle';
import { EmailTemplateConflictError, EmailTemplateError, emailDefaultHash } from '../../src/integrations/EmailTemplates';
import * as comparison from '../../src/services/EmailTemplateService';
import { EmailMongoFake } from '../helpers/EmailMongoFake';

const scope = { brandId: 'a', templateId: 'notice' };
const actor = { id: 'operator', name: 'Operator' };
const content = { subject: 'Private subject', body: 'Private body', format: 'text' as const };
const recovery = { actor, writersQuiesced: true, expectedVersion: 1, action: 'complete' as const };

class Lifecycle extends EmailTemplateLifecycle {
  prune(version: number) { return this.pruneHistory('a', 'notice', version); }
  publish(draftRevision: number) {
    return this.commitLive('a', 'notice', content, null, actor, { draftRevision });
  }
}

describe('Owned email template lifecycle', () => {
  let config: EmailNotificationConfig;
  let directory: string;
  let mongo: EmailMongoFake;
  let repo: ReturnType<EmailMongoFake['repository']>;
  let service: Lifecycle;
  let warnings: string[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'email-lifecycle-'));
    writeFileSync(join(directory, 'notice.hbs'), 'Supplied');
    config = { ...emailnotification, templates: {}, settings: { ...emailnotification.settings, templateDir: directory } };
    mongo = new EmailMongoFake();
    repo = mongo.repository();
    warnings = [];
    service = new Lifecycle({ config, repository: () => repo, brand: async id => id === 'a',
      warn: event => warnings.push(event) });
  });

  afterEach(() => {
    sinon.restore();
    rmSync(directory, { recursive: true, force: true });
  });

  it('looks up each portal owner lazily and never infers a brand for legacy callers', async () => {
    const left = { config: {}, log: { warn: sinon.spy() } };
    const right = { config: {}, log: { warn: sinon.spy() } };
    const other = new EmailMongoFake().repository();
    const email = sinon.stub(require('../../src/persistence/email/runtime'), 'getEmailRepository')
      .callsFake((owner: unknown) => owner === left ? repo : owner === right ? other : assert.fail('Unexpected owner'));
    const brands = sinon.stub(require('../../src/persistence/branding/runtime'), 'getBrandingRepository')
      .callsFake((owner: unknown) => ({ getBrand: async () => owner === left || owner === right ? { id: 'a' } : null }));
    const first = portalEmailTemplates(left, config);
    const second = portalEmailTemplates(right, config);
    await first.bootstrap();
    assert.equal((await first.resolve('notice')).body, 'Supplied');
    assert.equal(email.called || brands.called, false);
    const live = await first.create('a', 'notice', content);
    assert.equal(live.defaultHash, emailDefaultHash(await first.resolve('notice')));
    assert.equal((await first.resolve('notice', 'a')).body, content.body);
    assert.equal((await second.resolve('notice', 'a')).body, 'Supplied');
    assert.equal((await first.resolve('notice')).body, 'Supplied');
    assert.ok(brands.calledWithExactly(right) && email.calledWithExactly(right));
    await first.update('a', 'notice', { ...content, body: 'Edited' }, live);
    assert.equal((await first.resolve('notice', 'a')).body, 'Edited');
    sinon.stub(repo, 'live').resolves({ ...live, uid: 'wrong' });
    await assert.rejects(first.resolve('notice', 'a'), { code: 'INVALID_TEMPLATE' });
  });

  it('inspects without initializing a head and fences racing writers and previous lifetimes', async () => {
    assert.equal((await service.reconcileTransition('a', 'notice')).outcome, 'consistent');
    assert.equal(await repo.head(scope), null);
    assert.deepEqual(await repo.history(scope), []);
    await assert.rejects(service.get('foreign', 'notice'), { code: 'UNKNOWN_BRAND' });
    const initial = await service.upsert('a', 'notice', content, null);
    const attempts = await Promise.allSettled([1, 2].map(() => service.update('a', 'notice', content, initial)));
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(attempts.some(r => r.status === 'rejected' && r.reason instanceof EmailTemplateConflictError));
    const current = await service.get('a', 'notice');
    assert.ok(current);
    await service.reset('a', 'notice', current);
    const next = await service.create('a', 'notice', content);
    assert.equal(next.revision, 4);
    assert.notEqual(next.id, initial.id);
    await assert.rejects(service.update('a', 'notice', content, initial), EmailTemplateConflictError);
    await assert.rejects(service.reset('a', 'notice', { id: initial.id, revision: next.revision }), EmailTemplateConflictError);
  });

  it('keeps failed history reservations private and consumes the rolled back version', async () => {
    const append = sinon.stub(repo, 'appendHistory').rejects(new Error('Private payload'));
    await assert.rejects(service.create('a', 'notice', content), error => {
      assert.ok(error instanceof EmailTemplateError && error.code === 'PERSISTENCE');
      assert.doesNotMatch(inspect(error), /Private/);
      return true;
    });
    assert.deepEqual(warnings, ['storage']);
    assert.equal((await service.reconcileTransition('a', 'notice')).pendingVersion, 1);
    await assert.rejects(service.create('a', 'notice', content), EmailTemplateConflictError);
    await assert.rejects(service.reconcileTransition('a', 'notice', recovery), { code: 'INCOMPLETE_TRANSITION' });
    append.restore();
    const result = await service.reconcileTransition('a', 'notice', { ...recovery, action: 'rollback' });
    assert.equal(result.outcome, 'rolled-back');
    assert.equal((await service.create('a', 'notice', content)).revision, 2);
  });

  it('recognizes an applied write after lost acknowledgement and retains a newer draft', async () => {
    const insert = repo.insertLive.bind(repo);
    sinon.stub(repo, 'insertLive').callsFake(async row => {
      await insert(row);
      throw new Error('Private acknowledgement');
    });
    await assert.rejects(service.publish(1), { code: 'PERSISTENCE' });
    await repo.insertDraft({ ...scope, ...content, uid: JSON.stringify(['a', 'notice']), draftRevision: 2,
      baseVersion: null, restoredFromVersion: null, updatedBy: actor.id, updatedByName: actor.name,
      createdAt: 'now', updatedAt: 'now' });
    const result = await service.reconcileTransition('a', 'notice', { ...recovery, action: 'rollback' });
    assert.equal(result.outcome, 'completed');
    assert.equal(result.draftRetained, true);
    assert.equal((await repo.draft(scope))?.draftRevision, 2);
    assert.equal((await repo.audit({ ...scope, version: 1 }))?.outcome, 'completed');
    assert.equal((await service.resolve('notice', 'a')).source, 'override');
  });

  it('protects live and pending history from delayed pruning', async () => {
    const one = await service.create('a', 'notice', content);
    const two = await service.update('a', 'notice', content, one);
    sinon.stub(repo, 'replaceLive').rejects(new Error('Private failure'));
    await assert.rejects(service.update('a', 'notice', content, two), { code: 'PERSISTENCE' });
    config.settings.historyMaxVersions = 1;
    await service.prune(1);
    assert.deepEqual((await repo.history(scope)).map(r => r.version), [3, 2, 1]);
    await service.prune(2);
    assert.deepEqual((await repo.history(scope)).map(r => r.version), [3, 2]);
    assert.equal((await repo.head(scope))?.reservation, 3);
  });

  it('retains the committed live version when pruning fails and reports only the outcome', async () => {
    config.settings.historyMaxVersions = 1;
    const initial = await service.create('a', 'notice', content);
    sinon.stub(repo, 'prune').rejects(new Error('Private storage payload'));
    const edited = await service.update('a', 'notice', content, initial);
    assert.equal(edited.revision, 2);
    assert.equal((await repo.head(scope))?.committedVersion, 2);
    assert.equal((await repo.head(scope))?.reservation, null);
    assert.deepEqual(warnings, ['storage', 'pruning']);
  });

  it('preserves safe limits and comparison error and receiver identities', async () => {
    delete config.settings.historyMaxVersions;
    delete config.settings.maxPreviewContextBytes;
    assert.equal(emailAdminSetting('historyMaxVersions', config), 50);
    assert.equal(emailAdminSetting('maxPreviewContextBytes', config), 262144);
    for (const invalid of [0, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      config.settings.historyMaxVersions = invalid;
      await assert.rejects(service.bootstrap(), EmailTemplateError);
    }
    assert.equal(comparison.EmailTemplateError, EmailTemplateError);
    assert.equal(comparison.EmailTemplateConflictError, EmailTemplateConflictError);
    class Hook extends comparison.Services.EmailTemplates {
      override async get() { return service.get('a', 'notice'); }
    }
    config.settings.historyMaxVersions = 1;
    await service.create('a', 'notice', content);
    assert.equal((await new Hook({
      config, repository: () => repo, brand: async id => id === 'a', warn: event => warnings.push(event),
    }).resolve('notice', 'a')).body, content.body);
  });
});
