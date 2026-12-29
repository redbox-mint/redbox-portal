import assert from 'node:assert/strict';
import { request } from 'node:http';
import * as sinon from 'sinon';
import type { Fixture, Wire } from './mutationDifferentialSupport';
import { FigshareAdminError } from '../../../src/services/figshare-v2/admin-decision';
import { inspectionSchema, reviewSchema, outcomeSchema, reconciliationSchema } from '../../../src/services/figshare-v2/admin-panel';
import { ReportingError } from '../../../src/reporting/types';
import { reporting } from '../../../src/config/reporting.config';

const snapshot = 's'.repeat(86);
const previewId = 'p'.repeat(43);
const oid = 'reference-record';
export const logo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
export function panelBody(action: string) {
  if (action === 'preview') return { action: 'resume', reason: 'private-review-marker', arguments: {}, acknowledgements: {}, snapshot };
  if (action === 'reconcile') return { snapshot };
  return { previewId };
}

// Only the last service calls are doubled. Both hosts still authenticate, resolve
// tenant/path grants, parse the live contract and serialize the domain response.
export function localPorts(f: Fixture) {
  const sandbox = sinon.createSandbox();
  const calls: string[] = [];
  let scenario = '';
  const checks: (() => void)[] = [];
  const panel = f.portal.providers.figshare.get().webAdministration;
  const service = f.data.reporting.service;
  function enter(action: string, actor: { userId: string; username: string; brandId: string; brandName: string }, id?: string) {
    calls.push(action);
    checks.push(() => assert.deepEqual(actor, { userId: '000000000000000000000015', username: 'pilot-admin', brandId: f.brand.id, brandName: 'default' }));
    if (id && id !== oid) throw new FigshareAdminError('record_not_found');
    if (scenario === 'typed-failure') throw new FigshareAdminError('stale_snapshot');
    if (scenario === 'masked-failure') throw new Error('private-provider-marker');
  }
  const state = { status: 'failed', syncRequested: 1, pendingCreation: false, pendingPublication: false,
    pendingMetadata: false, fileReceipts: 0 };
  const applied = outcomeSchema.parse({ state: 'applied', correctionRef: previewId, effect: 'sync_queued', refresh: true });
  const inspection = inspectionSchema.parse({
    snapshot, summary: { oid, title: 'Reference', hasSyncRow: true, status: 'failed', articleId: null, ownerId: null,
      ownerIdRequiredForLink: false, publication: 'unknown', embargoed: null, accessible: null, observedAt: null,
      nextCheckAt: null, leaseActive: false, leaseUntil: null, sourceIntent: 'none', sourceGeneration: null,
      blockingReason: 'failed', nextAction: 'resume' },
    publish: null, pendingMetadata: false, metadata: null, availableActions: ['inspect', 'resume'], receipts: [],
    actionBlocks: { inspect: null, reconcile: null, resume: null, 'confirm-publication-return': null,
      'confirm-metadata-settlement': null, link: null, relink: null, 'bind-file': null, 'resume-upload': null },
    history: { limit: 50, corrections: [], workerObservation: null },
  });
  const review = reviewSchema.parse({
    actor: 'pilot-admin', target: { oid, title: 'Reference', articleId: null }, action: 'resume', before: state,
    after: { ...state, status: 'queued', syncRequested: 2 }, checks: ['record_access'], warnings: [],
    work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker', previewId, expiresAt: '2030-01-01T00:10:00.000Z',
  });
  sandbox.stub(panel, 'queue').callsFake(async (actor, filters) => {
    enter('queue', actor);
    assert.deepEqual(filters, {});
    return { rows: [], partial: false, nextCursor: null };
  });
  sandbox.stub(panel, 'inspect').callsFake(async (actor, id) => { enter('inspect', actor, id); return inspection; });
  sandbox.stub(panel, 'reconcile').callsFake(async (actor, id, token) => {
    enter('reconcile', actor, id);
    assert.equal(token, snapshot);
    return reconciliationSchema.parse({ outcome: 'none' });
  });
  sandbox.stub(panel, 'preview').callsFake(async (actor, id, input) => {
    enter('preview', actor, id);
    assert.deepEqual(input, panelBody('preview'));
    return review;
  });
  for (const action of ['apply', 'outcome'] as const)
    sandbox.stub(panel, action).callsFake(async (actor, id, input) => {
      enter(action, actor, id);
      assert.deepEqual(input, { previewId });
      return applied;
    });
  function report(action: string, id: string, channel?: string) {
    calls.push(action);
    checks.push(() => {
      assert.equal(id, '000000000000000000000015');
      assert.equal(channel, 'rest');
    });
    if (scenario === 'typed-failure') throw new ReportingError('LIMIT_EXCEEDED');
    if (scenario === 'masked-failure') throw new Error('private-provider-marker');
  }
  sandbox.stub(service, 'getReportingSchema').callsFake(async (principal, input, audit) => {
    report('schema', principal.user.id, audit?.channel);
    if (input.recordType !== 'dataRecord') throw new ReportingError('NOT_FOUND');
    return { recordType: input.recordType, fields: [], limits: reporting.limits, dateSemantics: 'UTC', metadataFormCoverage: [] };
  });
  sandbox.stub(service, 'execute').callsFake(async (principal, input, audit) => {
    report('query', principal.user.id, audit?.channel);
    assert.deepEqual(input, { operation: 'count', recordType: 'dataRecord' });
    return { count: 1 };
  });
  sandbox.stub(f.data.reference.branding.get(), 'draftImage').callsFake(async (brand, kind) => {
    calls.push('draftImage');
    assert.equal(brand, 'default');
    assert.equal(kind, 'logo');
    return { buffer: Buffer.from(logo), contentType: 'image/png' };
  });
  return {
    calls,
    reset(value: string) { scenario = value; calls.length = 0; checks.length = 0; },
    verify() { for (const check of checks) check(); },
    restore: () => sandbox.restore(),
  };
}

// Preserve binary bytes and verify framing before the common UTF-8 normalizer.
export async function imageWire(
  url: string,
  method: string,
  headers: Record<string, string> = {},
  body = '',
  timeoutMs = 30000
): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const outgoing = body ? { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } : headers;
    const req = request(url, { method, headers: outgoing, agent: false }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => {
        try {
          const bytes = Buffer.concat(chunks);
          const status = res.statusCode!;
          if (status === 200) {
            assert.equal(res.headers['content-type'], 'image/png');
            assert.equal(res.headers['x-content-type-options'], 'nosniff');
            assert.equal(res.headers['cache-control'], 'no-store');
            if (res.headers.etag?.startsWith('W/')) assert.equal(res.headers.etag, require('etag')(logo));
            assert.deepEqual(bytes, method === 'HEAD' ? Buffer.alloc(0) : logo);
            assert.equal(Number(res.headers['content-length']), logo.length);
          }
          resolve({ status, headers: res.headers, text: bytes.toString(status === 200 ? 'latin1' : 'utf8') });
        } catch (error) { reject(error); }
      });
    });
    req.once('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Image request timeout')));
    req.end(body);
  });
}
