import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { emailnotification } from '../../src/config/emailnotification.config.js';
import { dompurify } from '../../src/config/dompurify.config.js';
import { Services as Sanitizer } from '../../src/forms/DomSanitizer.js';
import { Services, normalizeRecipientAddresses, projectEmailConfig } from '../../src/integrations/Email.js';
import {
  EmailTemplateError,
  validateEmailTemplate,
  hardenEmailSubject,
} from '../../src/integrations/EmailTemplatePolicy.js';
import { emailPreviewFrames, EMAIL_PREVIEW_TTL_MS } from '../../src/utilities/EmailPreviewFrame.js';
import { formMetadataSchema } from '../../src/recordSchema/FieldDescriptions.js';

describe('Email display and rendering boundaries', () => {
  it('projects only selected plain display values, reports absent paths, and rejects accessors', () => {
    const config = structuredClone(emailnotification);
    const source = { appUrl: 'https://example.invalid', mail: { label: { title: 'Example' }, secret: 'private' } };
    config.settings.exposedConfigPaths = ['mail.label', 'unconfigured'];
    const warnings: string[] = [];
    const result = projectEmailConfig(source, config, key => warnings.push(key));
    assert.deepEqual(warnings, ['unconfigured']);
    assert.deepEqual(result, { appUrl: source.appUrl, mail: { label: { title: 'Example' } } });
    assert.notEqual((result.mail as typeof source.mail).label, source.mail.label);
    config.settings.exposedConfigPaths = ['mail.__proto__.label'];
    assert.throws(() => projectEmailConfig(source, config, () => {}));
    let read = false;
    config.settings.exposedConfigPaths = ['detail'];
    assert.throws(() =>
      projectEmailConfig(
        {
          get detail() {
            read = true;
            return 'private';
          },
        },
        config,
        () => {}
      )
    );
    assert.equal(read, false);
  });
  it('uses a trusted brand, preserves three-argument hooks, and projects the same record through both aliases', async () => {
    const read: string[] = [];
    class Hook extends Services.Email {
      override async buildFromTemplateAsync(
        name: string,
        data: Record<string, unknown> = {},
        response: Record<string, unknown> = {}
      ) {
        assert.equal(arguments.length, 3);
        data.name = 'hook';
        return super.buildFromTemplateAsync(name, data, response);
      }
    }
    const email = new Hook({
      config: emailnotification,
      log: nothingLogger,
      templateContext: { appUrl: 'https://example.invalid', secret: 'private' },
      resolveHook: () => () => {},
      retainFollowup() {},
      brandName: id => (id === 'a' ? 'brand' : 'foreign'),
      defaultPortal: 'rdmp',
      rootContext: '/root',
      async resolveTemplate(templateId, brandId) {
        read.push(brandId);
        return {
          source: 'override',
          templateId,
          brandId,
          revision: 1,
          body: '{{record.metadata.title}} {{imports.record.oid}} {{portal.brandUrl}} {{name}}',
          format: 'text',
          subject: 'Live {{oid}}',
        };
      },
    });
    const data = {
      record: {
        redboxOid: 'item',
        authorization: { edit: ['actor'] },
        revision: 4,
        metadata: { title: 'Original' },
        metaMetadata: { brandId: 'b', secret: 'hidden' },
      },
      imports: { secret: 'private' },
      sailsConfig: { secret: 'forged' },
      portal: { brandUrl: 'forged' },
    };
    const original = structuredClone(data);
    const result = await firstValueFrom(
      email.buildFromTemplate('test', data, { brandId: 'a', defaultSubject: 'runtime' })
    );
    assert.equal(result.status, 200);
    assert.equal(result.body, 'Original item https://example.invalid/root/brand/rdmp hook');
    assert.equal(result.subject, 'Live item');
    const second = await firstValueFrom(
      email.buildFromTemplate('test', data, { brandId: 'a', subject: 'Caller\r\n{{oid}}', format: 'html' })
    );
    assert.equal(second.subject, 'Calleritem');
    assert.equal(second.format, 'html');
    assert.deepEqual(read, ['a', 'a']);
    const display = await email.buildPreviewContext('test', data, 'a');
    assert.deepEqual(display.sailsConfig, { appUrl: 'https://example.invalid' });
    assert(!('authorization' in (display.record as object)));
    assert(!('revision' in (display.record as object)));
    assert.deepEqual(display.imports, { record: display.record, oid: 'item' });
    assert.deepEqual(data, original);
  });
  it('checks bytes, syntax complexity and authoring roots without printing content', () => {
    const config = structuredClone(emailnotification);
    const content = { subject: 'Hi', body: '{{unknown.private}}', format: 'html' as const };
    assert.throws(
      () => validateEmailTemplate(config, content),
      (error: unknown) =>
        error instanceof EmailTemplateError &&
        error.diagnostic?.reason === 'UNKNOWN_CONTEXT_ROOT' &&
        !error.message.includes('private')
    );
    config.settings.additionalContextRoots = ['unknown'];
    validateEmailTemplate(config, content);
    config.settings.maxTemplateExpressions = 1;
    assert.throws(() => validateEmailTemplate(config, { ...content, body: '{{oid}}{{oid}}' }), { code: 'TOO_COMPLEX' });
    config.settings.maxSubjectBytes = 3;
    assert.throws(() => hardenEmailSubject(config, '🌷'), { code: 'LENGTH_LIMIT' });
    assert.equal(hardenEmailSubject(emailnotification, 'A\r\nB\u2028\u0085C'), 'ABC');
  });
  it('reports stripped unsafe markup without returning payloads and keeps safe remote links', async () => {
    const sanitizer = new Sanitizer.DomSanitizer({ config: { dompurify }, log: nothingLogger });
    try {
      const unsafe = sanitizer.sanitizeEmail(
        '<p onclick="sensitive()">Hello</p><img src="data:private"><a href="/relative">link</a>',
        true
      );
      assert(unsafe.removed);
      assert(!JSON.stringify(unsafe).includes('sensitive'));
      assert(!unsafe.sanitized.includes('src='));
      assert(!unsafe.sanitized.includes('href='));
      const safe = sanitizer.sanitizeEmail(
        '<img src="https://example.invalid/a"><a href="mailto:test@example.invalid">Mail</a>'
      );
      assert.equal(safe.removed, false);
      assert(safe.sanitized.includes('mailto:'));
    } finally {
      await sanitizer.close();
    }
  });
  it('deduplicates recipient mailboxes and keeps the first display name', () => {
    assert.equal(
      normalizeRecipientAddresses([
        ' Ada <ada@example.invalid>,, ',
        { address: 'ADA@example.invalid' },
        'b@example.invalid',
      ]),
      '"Ada" <ada@example.invalid>,b@example.invalid'
    );
  });
  it('binds previews to one application, brand, actor and session and limits lifetime and reads', () => {
    const frames = emailPreviewFrames(),
      token = frames.issue('brand', 'actor', 'session', '<p>Rendered</p>', 0);
    for (const args of [
      ['wrong', 'actor', 'session'],
      ['brand', 'other', 'session'],
      ['brand', 'actor', 'other'],
    ]) {
      assert.throws(() => frames.read(token, args[0], args[1], args[2], 1), { code: 'PREVIEW_FRAME_UNAVAILABLE' });
    }
    assert.throws(() => emailPreviewFrames().read(token, 'brand', 'actor', 'session', 1));
    for (let i = 0; i < 4; i++) assert.match(frames.read(token, 'brand', 'actor', 'session', 1), /Rendered/);
    assert.throws(() => frames.read(token, 'brand', 'actor', 'session', 2));
    const expired = frames.issue('brand', 'actor', 'session', 'message', 0);
    assert.throws(() => frames.read(expired, 'brand', 'actor', 'session', EMAIL_PREVIEW_TTL_MS));
  });
  it('discovers repeatable namespaced field names without model values or prototype keys', () => {
    const schema = formMetadataSchema({
      fields: [
        {
          name: 'dc:people',
          model: { class: 'RepeatableModel' },
          component: {
            config: { elementTemplate: { fields: [{ name: 'name', label: 'Contributor', value: 'Private' }] } },
          },
        },
        { name: '__proto__.test' },
      ],
    });
    assert.equal(schema.properties?.['dc:people'].items?.properties?.name.title, 'Contributor');
    assert(!JSON.stringify(schema).includes('Private'));
    assert(!Object.hasOwn(schema.properties ?? {}, '__proto__'));
  });
});
