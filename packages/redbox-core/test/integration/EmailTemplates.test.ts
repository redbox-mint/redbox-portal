import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { emailnotification } from '../../src/config/emailnotification.config.js';
import { EmailTemplateAdmin } from '../../src/integrations/EmailTemplateAdmin.js';
import { EmailTemplateConflictError, EmailTemplateError } from '../../src/integrations/EmailTemplatePolicy.js';
import { initializePersistence, cleanupPersistence } from '../../src/persistence/runtime.js';
import { initializeEmailPersistence, getEmailStore } from '../../src/persistence/email/runtime.js';
import { ensureEmailPersistenceIndexes } from '../../src/persistence/email/preflight.js';
import { sourceDirectory } from '../support/source-paths.js';

for (const adapter of ['mongodb', 'postgresql']) {
  const url =
    adapter === 'mongodb' ? process.env.HTTP_PILOT_TEST_MONGO_URL : process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL;
  (url ? describe : describe.skip)('Email template lifecycle on ' + adapter, () => {
    it('protects competing drafts and live writes, preserves generations through publish, reset, restore, and pruning', async function () {
      this.timeout(60000);
      const connection = new URL(url!);
      if (adapter === 'mongodb') connection.pathname = '/redbox_email_templates_test';
      else assert.equal(connection.pathname, '/redbox_prisma_test');
      const owner = {
        config: {
          datastores: {
            [adapter]: {
              url: connection.toString(),
              ...(adapter === 'postgresql' ? { groups: ['emailTemplates'] } : {}),
            },
          },
        },
        log: nothingLogger,
      };
      try {
        await initializePersistence(owner);
        await ensureEmailPersistenceIndexes(owner);
        await initializeEmailPersistence(owner);
        const brand = randomUUID(),
          id = 'test',
          actor = { id: 'admin', name: 'Editor' };
        const config = structuredClone(emailnotification);
        config.settings.templateDir = resolve(sourceDirectory(import.meta.dirname), '../../../../views/emailTemplates');
        config.settings.historyMaxVersions = 2;
        const store = getEmailStore(owner);
        const service = new EmailTemplateAdmin(
          { config, log: nothingLogger, brandExists: key => key === brand, store: () => store },
          { configuration: async () => ({}) } as unknown as ConstructorParameters<typeof EmailTemplateAdmin>[1]
        );
        assert.equal((await service.getEditorState(brand, id)).live, null);
        assert.equal(await store.heads.find({ brandId: brand, templateId: id }), null);
        const content = { subject: 'Hello {{name}}', format: 'html' as const, body: '<p>{{name}}</p>' };
        const { draft: invalid, diagnostics } = await service.saveDraft(
          brand,
          id,
          { ...content, body: '{{#if x}}' },
          null,
          actor
        );
        assert(diagnostics.length);
        await assert.rejects(service.publish(brand, id, invalid.draftRevision, null, actor), EmailTemplateError);
        await service.discardDraft(brand, id, invalid.draftRevision);
        const { draft } = await service.saveDraft(brand, id, content, null, actor);
        assert(draft.draftRevision > invalid.draftRevision);
        await assert.rejects(service.discardDraft(brand, id, invalid.draftRevision), EmailTemplateConflictError);
        const competing = await Promise.allSettled(
          [1, 2].map(() => service.saveDraft(brand, id, content, draft.draftRevision, actor))
        );
        assert.equal(competing.filter(v => v.status === 'fulfilled').length, 1);
        const current = await service.getEditorState(brand, id);
        const published = await service.publish(brand, id, current.draft!.draftRevision, null, actor);
        assert.equal(published.draftRetained, false);
        assert.equal((await service.resolve(id, brand)).source, 'override');
        assert.equal((await service.resolve(id)).source, 'default');
        const token = published.state.live!.token;
        assert.equal(token.revision, 1);
        const reset = await service.resetToDefault(brand, id, token, actor);
        assert.equal(reset.state.latestVersion, 2);
        await assert.rejects(service.resetToDefault(brand, id, token, actor), EmailTemplateConflictError);
        const restored = await service.restoreToDraft(brand, id, 1, null, actor);
        assert.equal(restored.draft.restoredFromVersion, 1);
        const replacement = await service.publish(brand, id, restored.draft.draftRevision, null, actor);
        assert.notEqual(replacement.state.live!.token.id, token.id);
        assert.equal(replacement.state.live!.token.revision, 3);
        assert.deepEqual(
          (await service.listHistory(brand, id)).map(v => v.event),
          ['restore-published', 'reset']
        );
        assert.deepEqual(await service.reportInconsistencies(brand), []);
        assert.deepEqual(await service.reportInvalidOverrides(brand), []);
        // Simulate a writer that stopped after reservation, before appending history.
        await store.heads.update({ brandId: brand, templateId: id, version: 3 }, { version: 4, reservation: 4 });
        assert.equal((await service.reconcileTransition(brand, id)).outcome, 'incomplete');
        await assert.rejects(
          service.update(brand, id, content, replacement.state.live!.token),
          EmailTemplateConflictError
        );
        await assert.rejects(
          service.reconcileTransition(brand, id, { action: 'rollback', actor, expectedVersion: 4 }),
          EmailTemplateError
        );
        await service.reconcileTransition(brand, id, {
          action: 'rollback',
          actor,
          expectedVersion: 4,
          writersQuiesced: true,
        });
        assert.equal((await store.decisions.find({ brandId: brand, templateId: id, version: 4 }))?.actorId, actor.id);
        assert.equal((await service.update(brand, id, content, replacement.state.live!.token)).revision, 5);
      } finally {
        await cleanupPersistence(owner);
      }
    });
  });
}
