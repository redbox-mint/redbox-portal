import { Services as Sanitizer } from '../../src/forms/DomSanitizer';
import { dompurify } from '../../src/config/dompurify.config';
import { readEmailTemplateDefault } from '../../src/integrations/EmailTemplates';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { of } from 'rxjs';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services as Email } from '../../src/integrations/Email';
import { emailnotification } from '../../src/config/emailnotification.config';
import { migrateRecordHooks } from '../../src/recordTypes';
import { getBrandingRepository } from '../../src/persistence/branding/runtime';
import { getReferenceRepositories } from '../../src/persistence/reference/runtime';
import { recordWriteFixture } from './recordWriteFixture';

describe('released-v5 notification hook upgrade on Mongo', function () {
  this.timeout(45000);
  it('migrates publication callbacks, sends the follow-up and persists notification state', async () => {
    const f = await recordWriteFixture();
    const sanitizer = new Sanitizer.DomSanitizer({ config: { dompurify }, log: nothingLogger });
    const pending: Promise<unknown>[] = [];
    try {
      const fixture = JSON.parse(
        await readFile(
          path.resolve('../../test/fixtures/sails-retirement/released-v5-upgrade-fixture.json'),
          'utf8'
        )
      );
      const publication = fixture.collections
        .find((item: { collection: string }) => item.collection === 'recordtype')
        .documents.find((item: { name: string }) => item.name === 'dataPublication');
      assert(publication?.hooks?.onUpdate?.post);
      const types = getReferenceRepositories(f.owner).recordTypes;
      await types.createDefinition({
        name: 'releasedPublication',
        branding: f.brand.id,
        packageType: 'releasedPublication',
        hooks: publication.hooks,
      });
      assert.equal((await migrateRecordHooks({ brands: getBrandingRepository(f.owner), types })).changed, 1);
      assert.equal((await migrateRecordHooks({ brands: getBrandingRepository(f.owner), types })).changed, 0);
      const migrated = await types.findByName(f.brand.id, 'releasedPublication');
      const hook = (migrated!.hooks as typeof publication.hooks).onUpdate.post.find(
        (item: { options?: { template?: string } }) => item.options?.template === 'publicationStaged'
      );
      assert(hook);
      const created = await fetch(f.url + '/default/rdmp/api/records/metadata/dataRecord', {
        method: 'POST',
        headers: { ...f.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Notification repair' }),
      });
      assert.equal(created.status, 201);
      const saved = await created.json();
      const oid = saved.oid;
      assert(oid);
      const events: string[] = [];
      const email: Email.Email = new Email.Email({
        config: emailnotification,
        log: nothingLogger,
        templateContext: {},
        brand: id => id === f.brand.id ? Object.assign(new BrandingModel(), f.brand) : undefined,
        resolveTemplate: async name => readEmailTemplateDefault(name, emailnotification),
        enrich: f.writer.enrichWithRelatedMetadata.bind(f.writer),
        sanitize: body => sanitizer.sanitizeEmail(body),
        resolveHook: name => {
          events.push(name);
          if (name === 'email.sendRecordNotification')
            return (...args) => email.sendRecordNotification(...args as Parameters<Email.Email['sendRecordNotification']>);
          if (name === 'record.updateNotificationLog')
            return (...args) => f.writer.updateNotificationLog(...args as Parameters<typeof f.writer.updateNotificationLog>);
          throw new Error('Unregistered notification operation');
        },
        retainFollowup: work => {
          pending.push(work);
        },
      });
      // Render and normalize the released recipient expressions. Keep body I/O and delivery local.
      const templates = sinon.stub(email, 'buildFromTemplate').callsFake(name =>
        of({ status: 200, body: 'Rendered ' + name })
      );
      const messages = sinon.stub(email, 'sendMessage').callsFake(to => {
        events.push('send:' + to);
        return of({ success: true, msg: 'sent' });
      });
      const record = await f.storage.getMeta(oid);
      record.metadata = {
        ...record.metadata,
        contributor_ci: { email: 'ci@example.invalid' },
        contributor_data_manager: { email: 'manager@example.invalid' },
        contributor_supervisor: { email: 'supervisor@example.invalid' },
      };
      record.notification = { state: 'draft' };
      record.workflow = { ...record.workflow, stage: 'queued' };
      await email.sendRecordNotification(oid, record, hook.options, {}, {});
      while (pending.length) await Promise.all(pending.splice(0));
      assert.deepEqual(templates.getCalls().map(call => call.args[0]), ['publicationStaged', 'publicationReview']);
      for (const call of templates.getCalls()) {
        assert.equal(call.args[1]?.oid, oid);
        assert.equal(call.args[2]?.brandId, f.brand.id);
      }
      const contributors = 'ci@example.invalid,manager@example.invalid,supervisor@example.invalid';
      assert.deepEqual(events, [
        'send:' + contributors,
        'email.sendRecordNotification',
        'send:synthetic@example.invalid',
        'record.updateNotificationLog',
      ]);
      assert.equal(messages.callCount, 2);
      assert.equal(messages.firstCall.args[0], contributors);
      assert.equal(messages.firstCall.args[1], 'Rendered publicationStaged');
      assert.equal(messages.firstCall.args[2], 'A publication has been staged for review.');
      assert.equal(messages.secondCall.args[0], 'synthetic@example.invalid');
      assert.equal(messages.secondCall.args[1], 'Rendered publicationReview');
      assert.equal(messages.secondCall.args[2], 'Data publication ready for review');
      const notified = await f.storage.getMeta(oid);
      const notification = notified.notification as { state: string; log: { reviewing: unknown[] } };
      assert.equal(notification.state, 'emailed-reviewing');
      assert.equal(notification.log.reviewing.length, 1);
      assert.match((notification.log.reviewing[0] as { date: string }).date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
      assert.equal(typeof Reflect.get(globalThis, 'sails'), 'undefined');
    } finally {
      await Promise.allSettled(pending);
      sinon.restore();
      await sanitizer.close();
      await f.close();
    }
  });
});
