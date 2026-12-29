import assert from 'node:assert/strict';
import { portalEmailPreviewFrames } from '../../src/application/portal/emailTemplates';
import { EMAIL_PREVIEW_CSP, EMAIL_PREVIEW_TTL_MS } from '../../src/integrations/EmailPreviewFrame';
import { EmailTemplateError } from '../../src/integrations/EmailTemplates';
import type { PersistenceResource } from '../../src/persistence/types';
import * as frames from '../../src/integrations/EmailPreviewFrame';

const unavailable = { code: 'PREVIEW_FRAME_UNAVAILABLE', message: 'Preview frame is unavailable.' };
const rendered = '<p style="color:red">Safe</p>';
const wrapped = '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light">' +
  '<style>html{background:#fff}body{margin:0;padding:20px 24px;color:#1f2328;font:14px/1.55 sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>' +
  '</head><body>' + rendered + '</body></html>';

describe('Host-owned email preview frames', () => {
  it('shares the comparison contract and sandbox policy without sharing frames', async () => {
    const comparison = frames.createEmailPreviewFrames();
    const host = portalEmailPreviewFrames();
    const resource: PersistenceResource = host;
    const token = comparison.issueEmailPreviewFrame('a', 'frame-admin', 'comparison', rendered);
    const local = host.issueEmailPreviewFrame('a', 'frame-admin', 'comparison', rendered);
    assert.match(token, /^[\w-]{43}$/);
    assert.match(local, /^[\w-]{43}$/);
    assert.equal(Buffer.from(local, 'base64url').length, 32);
    assert.equal(EMAIL_PREVIEW_TTL_MS, 60000);
    assert.equal(frames.EMAIL_PREVIEW_TTL_MS, EMAIL_PREVIEW_TTL_MS);
    assert.equal(frames.EMAIL_PREVIEW_CSP, EMAIL_PREVIEW_CSP);
    assert.equal(EMAIL_PREVIEW_CSP,
      "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; font-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox");
    assert.throws(() => host.readEmailPreviewFrame(token, 'a', 'frame-admin', 'comparison'), unavailable);
    assert.throws(() => comparison.readEmailPreviewFrame(local, 'a', 'frame-admin', 'comparison'), unavailable);
    assert.equal(host.readEmailPreviewFrame(local, 'a', 'frame-admin', 'comparison'), wrapped);
    await resource.close();
    assert.equal(comparison.readEmailPreviewFrame(token, 'a', 'frame-admin', 'comparison'), wrapped);
    await comparison.close();
  });

  it('rejects invalid credentials and tokens uniformly without consuming any successful reads', () => {
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = portalEmailPreviewFrames();
    const token = issue('a', 'owner', 'session', rendered, 0);
    for (const [user, session] of [['', 'session'], ['owner', ''], ['', '']]) {
      assert.throws(() => issue('a', user, session, rendered, 0), { code: 'FORBIDDEN' });
      assert.throws(() => read(token, 'a', user, session, 1), unavailable);
    }
    for (const [brand, user, session] of [['b', 'owner', 'session'], ['a', 'other', 'session'],
      ['a', 'owner', 'other'], ['a', 'owners', 'ession']]) {
      assert.throws(() => read(token, brand, user, session, 1), unavailable);
    }
    for (const invalid of ['', token.slice(1), token + 'a', '!' + token.slice(1), rendered, '0'.repeat(43)]) {
      assert.throws(() => read(invalid, 'a', 'owner', 'session', 1), unavailable);
    }
    for (let i = 0; i < 4; i++) assert.equal(read(token, 'a', 'owner', 'session', 2 + i), wrapped);
    assert.throws(() => read(token, 'a', 'owner', 'session', 6), unavailable);
  });

  it('expires at exactly 60 seconds without extending on reads and prunes expired entries on issue', () => {
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = portalEmailPreviewFrames();
    const token = issue('a', 'u', 's', rendered, 100);
    assert.equal(read(token, 'a', 'u', 's', 60099), wrapped);
    assert.throws(() => read(token, 'a', 'u', 's', 60100), unavailable);
    const expired = issue('a', 'u', 's', rendered, 62000);
    const fresh = issue('a', 'u', 's', rendered, 122000);
    // Looking back before expiry distinguishes removal from an expiry check on read.
    assert.throws(() => read(expired, 'a', 'u', 's', 121999), unavailable);
    assert.equal(read(fresh, 'a', 'u', 's', 122001), wrapped);
  });

  it('evicts the oldest of four for the same user and session across brands', () => {
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = portalEmailPreviewFrames();
    const other = issue('a', 'u', 'other', rendered, 0);
    const oldest = issue('a', 'u', 's', rendered, 1);
    const next = issue('b', 'u', 's', rendered, 2);
    for (let i = 0; i < 2; i++) issue('b', 'u', 's', rendered, 3 + i);
    assert.equal(read(oldest, 'a', 'u', 's', 5), wrapped);
    issue('b', 'u', 's', rendered, 6);
    assert.throws(() => read(oldest, 'a', 'u', 's', 7), unavailable);
    assert.equal(read(next, 'b', 'u', 's', 7), wrapped);
    assert.equal(read(other, 'a', 'u', 'other', 7), wrapped);
  });

  it('keeps 64 frames per host and evicts by insertion order across owners', () => {
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = portalEmailPreviewFrames();
    const tokens = Array.from({ length: 64 }, (_, i) => issue('a', String(i), 's', rendered, i));
    assert.equal(read(tokens[0], 'a', '0', 's', 64), wrapped);
    const last = issue('a', '64', 's', rendered, 65);
    assert.throws(() => read(tokens[0], 'a', '0', 's', 66), unavailable);
    assert.equal(read(tokens[1], 'a', '1', 's', 66), wrapped);
    assert.equal(read(last, 'a', '64', 's', 66), wrapped);
  });

  it('counts UTF-8 bytes, accepts exactly 8 MiB and rejects oversize before eviction', () => {
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = portalEmailPreviewFrames();
    const limit = 8 * 1024 * 1024;
    const full = 'ü'.repeat(limit / 2);
    const first = issue('a', 'u', 's', 'X', 0);
    const second = issue('a', 'v', 's', full.slice(1) + 'Y', 1);
    assert.throws(() => issue('a', 'u', 's', full + 'Z', 2), { code: 'LENGTH_LIMIT' });
    assert.ok(read(first, 'a', 'u', 's', 3).includes('<body>X</body>'));
    issue('a', 'w', 's', 'Z', 4);
    assert.throws(() => read(first, 'a', 'u', 's', 5), unavailable);
    assert.ok(read(second, 'a', 'v', 's', 5).endsWith('Y</body></html>'));
    const exact = issue('a', 'u', 's', full, 6);
    assert.throws(() => read(second, 'a', 'v', 's', 7), unavailable);
    assert.ok(read(exact, 'a', 'u', 's', 7).startsWith('<!doctype html>'));
  });

  it('isolates hosts and permanently invalidates retained operations on idempotent close', async () => {
    const a = portalEmailPreviewFrames();
    const b = portalEmailPreviewFrames();
    const { issueEmailPreviewFrame: issue, readEmailPreviewFrame: read } = a;
    const first = issue('a', 'u', 's', rendered, 0);
    const second = b.issueEmailPreviewFrame('a', 'u', 's', rendered, 0);
    assert.throws(() => b.readEmailPreviewFrame(first, 'a', 'u', 's', 1), unavailable);
    assert.throws(() => read(second, 'a', 'u', 's', 1), unavailable);
    await a.close();
    await a.close();
    assert.throws(() => read(first, 'a', 'u', 's', 2), unavailable);
    assert.throws(() => issue('a', 'u', 's', rendered, 2), unavailable);
    assert.equal(b.readEmailPreviewFrame(second, 'a', 'u', 's', 2), wrapped);
    await b.close();
    assert.throws(() => b.readEmailPreviewFrame(second, 'a', 'u', 's', 3), EmailTemplateError);
  });
});
