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
import { Services as Parties } from '../../src/services/PartyImportService';
import { EmailTemplateError, validateEmailLength } from '../../src/integrations/EmailTemplates';
import * as comparison from '../../src/services/EmailTemplateService';

describe('native domains and comparison shims', () => {
  it('keeps the native prototype chains independent from comparison service initialization', () => {
    for (const domain of [
      NativeRecords.Records, NativeEmail.Email, NativeFields.FieldDescriptions,
      NativeEditor.NamedQueryEditor, NativeParties.PartyImport,
    ]) {
      assert(!(domain.prototype instanceof Comparison.Core.Service));
      assert(!('registerSailsHook' in domain.prototype));
    }
  });

  it('keeps hook overrides on the receiver exported by the comparison adapter', () => {
    class ExtendedParties extends Parties.PartyImport {
      override async inspect(content: string) {
        const result = await super.inspect(content);
        return { ...result, receiver: this };
      }
    }
    const service = new ExtendedParties(nothingLogger);
    const inspect = service.exports().inspect;
    assert(typeof inspect === 'function');
    return inspect('Name,Email\nAda,ada@example.org').then((result: { receiver: unknown }) => {
      assert.equal(result.receiver, service);
    });
  });

  it('retains the comparison lifecycle and exported entrypoints', () => {
    for (const [service, names] of [
      [new Records.Records(nothingLogger), ['init', 'create', 'getMeta', 'resolveRelatedMetadata']],
      [new Email.Email(nothingLogger), ['sendMessage', 'buildFromTemplateAsync', 'sendRecordNotification']],
      [new Fields.FieldDescriptions(nothingLogger), ['describeFields', 'schemaTargets']],
      [new Editor.NamedQueryEditor(nothingLogger), ['savedExplorations', 'previewDraft', 'describeSaved']],
    ] as const) {
      assert(service instanceof Comparison.Core.Service);
      const methods = service.exports();
      for (const name of names) assert.equal(typeof methods[name], 'function', name);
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
