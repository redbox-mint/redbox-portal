import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { emailnotification } from '../../src/config/emailnotification.config';
import { Services as Comparison } from '../../src/CoreService';
import { Services as NativeRecords } from '../../src/records/Records';
import { Services as NativeEmail } from '../../src/integrations/Email';
import { Services as NativeFields } from '../../src/queries/FieldDescriptions';
import { Services as NativeEditor } from '../../src/queries/NamedQueryEditor';
import { Services as NativeParties } from '../../src/records/PartyImport';
import { Services as Records } from '../../src/services/RecordsService';
import { Services as Email } from '../../src/services/EmailService';
import { Services as Fields } from '../../src/services/FieldDescriptionsService';
import { Services as Editor } from '../../src/services/NamedQueryEditorService';
import { portalDomain } from '../../src/application/portal/domain';
import { relatedPipeline } from '../related-records/ownedRecords';
import { createQueryExplorer } from '../../src/queries/QueryExplorer';
import { stub } from 'sinon';
import { EmailTemplateError, validateEmailLength } from '../../src/integrations/EmailTemplates';
import * as comparison from '../../src/services/EmailTemplateService';

describe('native domains and service entrypoints', () => {
  it('keeps the native prototype chains independent from comparison service initialization', () => {
    for (const domain of [
      NativeRecords.Records, NativeEmail.Email, NativeFields.FieldDescriptions,
      NativeEditor.NamedQueryEditor, NativeParties.PartyImport,
    ]) {
      assert(!(domain.prototype instanceof Comparison.Core.Service));
      assert(!('registerSailsHook' in domain.prototype));
    }
  });

  it('keeps party inspection overrides on the explicitly bound owner', () => {
    class ExtendedParties extends NativeParties.PartyImport {
      override async inspect(content: string) {
        const result = await super.inspect(content);
        return { ...result, receiver: this };
      }
    }
    const service = new ExtendedParties({
      records: { getRecords: stub(), create: stub() },
      types: { get: stub() },
    });
    const inspect = service.inspect.bind(service);
    assert(typeof inspect === 'function');
    return inspect('Name,Email\nAda,ada@example.org').then((result: { receiver: unknown }) => {
      assert.equal(result.receiver, service);
    });
  });

  it('binds public entrypoints to explicit domains and closes owned records', async () => {
    const input = relatedPipeline();
    const plan = portalDomain(
      'records', ['storage', 'datastream', 'search', 'users', 'recordSchema'],
      (ports: typeof input) => new Records.Records(ports),
      value => ({ initialize: async () => {}, drain: () => value.drain(), close: () => value.close() }),
      (value): value is Records.Records => value instanceof Records.Records,
      () => input,
    );
    assert.throws(() => plan.get(), /unavailable before module initialization/);
    const resource = plan.declaration.create(input);
    const records = resource.value;
    try {
      await resource.initialize();
      const email = new Email.Email({
        config: emailnotification, log: nothingLogger, templateContext: { auth: input.config.auth },
        brand: input.branding.getBrandById, enrich: records.enrichWithRelatedMetadata.bind(records),
        resolveTemplate: stub(), sanitize: stub(), resolveHook: stub(),
      });
      const fields = new Fields.FieldDescriptions({
        config: {}, types: { get: input.recordTypes.get, getAll: stub() },
        workflows: input.workflows, forms: input.forms, records,
      });
      const editor = new Editor.NamedQueryEditor({
        fields, graph: { execute: stub(), getReadSchema: stub() },
        queries: { resolveBrandScope: stub(), getNamedQueryConfig: stub(), performNamedQueryFromConfig: stub() },
      });
      const explorer = createQueryExplorer({
        grids: () => ({ list: stub(), read: stub() }), listForBrand: stub(),
        label: type => type, graph: { execute: stub() },
      });
      for (const [domain, native, names] of [
        [records, NativeRecords.Records, ['drain', 'close', 'create', 'getMeta', 'resolveRelatedMetadata']],
        [email, NativeEmail.Email, ['sendMessage', 'buildFromTemplateAsync', 'sendRecordNotification']],
        [fields, NativeFields.FieldDescriptions, ['describeFields', 'schemaTargets']],
        [editor, NativeEditor.NamedQueryEditor, ['previewDraft', 'describeSaved']],
      ] as const) {
        assert(domain instanceof native);
        assert(!(domain instanceof Comparison.Core.Service));
        for (const name of names) assert.equal(typeof Reflect.get(domain, name), 'function', name);
      }
      assert.equal(typeof explorer.savedExplorations, 'function');
    } finally {
      try { await resource.drain!({}); } finally { await resource.close(); }
    }
  });

  it('uses the supplied byte limits and shares typed errors across both entrypoints', () => {
    const config = { ...emailnotification, settings: { ...emailnotification.settings, maxSubjectBytes: 3 } };
    assert.equal(comparison.EmailTemplateError, EmailTemplateError);
    for (const validate of [validateEmailLength, comparison.validateEmailLength]) {
      validate('éa', 'subject', config);
      assert.throws(() => validate('éé', 'subject', config),
        error => error instanceof EmailTemplateError && error.code === 'LENGTH_LIMIT');
    }
  });
});
