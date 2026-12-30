import { firstValueFrom } from 'rxjs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { sourceDirectory } from '../../support/source-paths.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { emailTemplateDeclarations } from '../../../src/http/emailRoutes.js';
import { EMAIL_PREVIEW_CSP } from '../../../src/utilities/EmailPreviewFrame.js';

describe('Native email template administration', function () {
  this.timeout(120000);
  it('keeps the admin session, CSRF, revision, schema, record picker and isolated preview contracts', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: emailTemplateDeclarations,
      configuration: {
        emailnotification: {
          settings: {
            templateDir: resolve(sourceDirectory(import.meta.dirname), '../../../../../views/emailTemplates'),
          },
        },
      },
    });
    try {
      const auth = await session(f);
      const base = f.url + '/default/rdmp/app/email-templates';
      const send = async (path: string, method = 'GET', body?: unknown, status = 200) => {
        const response = await wire(
          base + path,
          method,
          { ...auth, Origin: referenceOrigin, 'Content-Type': 'application/json' },
          body ? JSON.stringify(body) : ''
        );
        assert.equal(response.status, status, path + ' ' + response.text.slice(0, 250));
        assert.match(String(response.headers['cache-control']), /no-store/);
        return JSON.parse(response.text);
      };
      const path = '/templates/test';
      const content = { subject: 'Hello {{name}}', body: '<p>{{name}}</p><script>alert(1)</script>', format: 'html' };
      const anonymous = await wire(base + '/catalogue', 'GET', { 'X-Source': 'jsclient', Accept: 'application/json' });
      assert.equal(anonymous.status, 401, anonymous.text);
      assert.equal(JSON.parse(anonymous.text).message, 'Authentication required', anonymous.text);
      assert.equal(
        (
          await wire(
            base + path + '/draft',
            'PUT',
            { Cookie: auth.Cookie, 'Content-Type': 'application/json' },
            JSON.stringify({ content, expectedDraftRevision: null })
          )
        ).status,
        403
      );
      assert(
        (await send('/catalogue')).templates.some(
          (v: { id: string; templateId: string }) => v.templateId === 'test' || v.id === 'test'
        )
      );
      assert.equal((await send(path)).live, null);
      assert(Array.isArray((await send('/schema-targets')).recordTypes));
      assert.equal((await send('/context-schema?templateId=integrationFailure')).contextKind, 'integration');
      const found = await send('/preview-records?q=Reference');
      assert.equal(found.records[0]?.oid, 'reference-record');
      assert.equal(
        (await send('/preview-records/reference-record/context?templateId=test')).context.record.oid,
        'reference-record'
      );
      await send('/preview-records/foreign-record/context?templateId=test', 'GET', undefined, 403);
      assert.equal((await send(path + '/validate', 'POST', { content })).diagnostics.length, 0);
      // Escaped JSON can exceed 1 MiB while decoded content fits the template limit.
      await send(path + '/validate', 'POST', { content: { ...content, body: '"'.repeat(530000) } });
      await send(path + '/validate', 'POST', { content: { ...content, body: 'x'.repeat(1048577) } }, 413);
      const preview = await send(path + '/preview', 'POST', { content, context: JSON.stringify({ name: 'Reader' }) });
      assert.equal(preview.subject, 'Hello Reader');
      assert.equal(preview.html, '<p>Reader</p>');
      const frameUrl = new URL(preview.frameUrl, f.url).toString();
      const unavailable = async (url: string, headers = auth) => {
        const response = await wire(url, 'GET', { ...headers, Accept: 'application/json', 'X-Source': 'jsclient' });
        assert.equal(response.status, 404, response.text);
        assert.match(String(response.headers['content-type']), /^application\/json\b/);
        assert.match(String(response.headers['cache-control']), /no-store/);
        assert.equal(response.headers['content-security-policy'], EMAIL_PREVIEW_CSP);
        assert.deepEqual(JSON.parse(response.text), {
          error: { code: 'PREVIEW_FRAME_UNAVAILABLE', message: 'Preview expired; render the preview again.' },
          diagnostics: [],
        });
      };
      await unavailable(base + '/preview-frame/' + 'x'.repeat(43));
      await unavailable(base + '/preview-frame/invalid');
      await unavailable(frameUrl, await session(f));
      for (let read = 0; read < 4; read++) {
        const frame = await wire(frameUrl, 'GET', auth);
        assert.equal(frame.status, 200);
        assert.match(String(frame.headers['content-type']), /^text\/html\b/);
        assert.equal(frame.headers['content-security-policy'], EMAIL_PREVIEW_CSP);
        assert(frame.text.includes('<p>Reader</p>'));
        assert(!frame.text.includes('alert(1)'));
      }
      await unavailable(frameUrl);
      const saved = await send(path + '/draft', 'PUT', { content, expectedDraftRevision: null });
      await send(path + '/draft', 'PUT', { content, expectedDraftRevision: null }, 409);
      const published = await send(path + '/publish', 'POST', {
        expectedDraftRevision: saved.draft.draftRevision,
        expectedLiveToken: null,
      });
      assert.equal(published.state.live.token.revision, 1);
      const email = f.portal.providers.email.get();
      const rendered = await firstValueFrom(
        email.buildFromTemplate('test', { name: 'Reader', brandId: f.otherBrand.id }, { brandId: f.brand.id })
      );
      assert.equal(rendered.subject, 'Hello Reader');
      assert.equal(rendered.source, 'override');
      const missing = await firstValueFrom(email.buildFromTemplate('test', { name: 'Reader' }, { brandId: 'unknown' }));
      assert.equal(missing.status, 500);
      assert.equal((await send(path + '/history')).versions.length, 1);
      assert.equal((await send(path + '/history/1')).event, 'publish');
      await send(path + '/reset', 'POST', { expectedLiveToken: published.state.live.token });
      const reset = await firstValueFrom(
        email.buildFromTemplate('test', { name: 'Reader', data: 'Sample' }, { brandId: f.brand.id })
      );
      assert.equal(reset.source, 'default');
      const restored = await send(path + '/history/1/restore', 'POST', { expectedDraftRevision: null });
      await send(path + '/draft', 'DELETE', { expectedDraftRevision: restored.draft.draftRevision });
      assert((await send(path + '/draft/from-default', 'POST', { expectedDraftRevision: null })).draft);
    } finally {
      await f.close();
    }
  });
});
