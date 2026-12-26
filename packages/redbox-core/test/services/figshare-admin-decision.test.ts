import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import {
  FigshareAdminError, parseFigshareAdminCommand, type FigshareAdminCommand,
  type FigshareAdminPrincipal, type RecordCommand
} from '../../src/services/figshare-v2/admin-decision';
import { previewFigshareAdmin } from '../../src/services/figshare-v2/admin-record';
import { adminOids as oid, installFigshareAdminFixture } from '../fixtures/figshare-admin.fixtures';
import { fc, budget } from './figshare-v2/properties';

describe('Figshare administration command validation', () => {
  const link = { action: 'link', oid: oid.noRow, articleId: '55' } as const;
  const file = { action: 'bind-file', oid: oid.upload, receipt: 'receipt', fileId: '91' } as const;
  function invalid(input: unknown) {
    assert.throws(() => parseFigshareAdminCommand(input), error =>
      error instanceof FigshareAdminError && error.code === 'invalid_input');
  }

  it('accepts only the closed action set and rejects CLI aliases and abandonment', async () => {
    const examples: FigshareAdminCommand[] = [
      { action: 'inspect', oid: oid.noRow }, { action: 'reconcile', oid: oid.draft },
      { action: 'resume', oid: oid.metadata }, { action: 'confirm-metadata-settlement', oid: oid.metadata, attempt: 'put' },
      { action: 'confirm-publication-return', oid: oid.publication }, link, { ...link, action: 'relink', ownerId: '101' },
      file, { ...file, action: 'resume-upload' }, { action: 'migrate' }, { action: 'migrate', ownerId: '101' }
    ];
    for (const input of examples) assert.deepEqual(parseFigshareAdminCommand(input), input);
    const actions = new Set<string>(examples.map(e => e.action));
    await fc.assert(fc.property(fc.string().filter(action => !actions.has(action)), action => invalid({ action, oid: oid.draft })), budget());
    for (const action of ['abandon', 'abandon-create', 'reset-publish', 'constructor', '__proto__']) invalid({ action, oid: oid.draft });
  });

  it('rejects extra fields and action-specific arguments on unrelated commands', async () => {
    const resume = { action: 'resume', oid: oid.draft };
    await fc.assert(fc.property(fc.string().filter(k => !['oid', 'action'].includes(k)), fc.jsonValue(),
      (key, value) => invalid({ ...resume, [key]: value })), budget());
    for (const field of ['apply', 'username', 'roles', 'brandId', 'receipt', 'ownerId', 'articleId', 'attempt', 'submittedAt', 'settledMetadata'])
      invalid({ ...resume, [field]: 'untrusted' });
    invalid({ ...resume, action: 'confirm-metadata-settlement' });
    invalid({ ...resume, action: 'migrate' });
    for (const value of [undefined, '', ' ', '\r', 'x\0', 1, {}, []]) {
      invalid({ ...resume, oid: value });
      invalid({ ...file, receipt: value });
    }
  });

  it('requires positive, bounded digit strings without coercing article, owner or file IDs', async () => {
    const checkInvalid = (value: unknown) => {
      invalid({ ...link, articleId: value });
      invalid({ ...link, ownerId: value });
      invalid({ action: 'migrate', ownerId: value });
      invalid({ ...file, fileId: value });
    };
    for (const value of ['9007199254740992', '9007199254740993', '99999999999999999999']) invalid({ ...link, articleId: value });
    for (const value of ['0', '-2', ' 7', '8\n', '1e2', '1.0', '1'.repeat(21), null, true, ['1'], 9]) checkInvalid(value);
    await fc.assert(fc.property(fc.oneof(fc.string(), fc.integer(), fc.stringMatching(/^[1-9][0-9]{0,25}$/)), value => {
      if (typeof value !== 'string' || value.length > 20 || !value.length || value[0] === '0' ||
          [...value].some(c => c < '0' || c > '9')) return checkInvalid(value);
      if (!Number.isSafeInteger(Number(value))) invalid({ ...link, articleId: value });
      else assert.equal(parseFigshareAdminCommand({ ...link, articleId: value }).action, 'link');
      for (const request of [{ ...link, ownerId: value }, { ...file, fileId: value }])
        assert.deepEqual(parseFigshareAdminCommand(request), request);
    }), budget());
  });
});

const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Figshare administration decisions', function () {
  this.timeout(20000);
  let mongo: MongoClient;
  let db: Db;
  let f: Awaited<ReturnType<typeof installFigshareAdminFixture>>;
  let principal: FigshareAdminPrincipal;
  before(async () => {
    mongo = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!);
    db = mongo.db(`figshare_decision_test_${randomUUID()}`);
  });
  beforeEach(async () => {
    f = await installFigshareAdminFixture(db);
    principal = { user: f.users.admin, brandId: f.home.id };
  });
  afterEach(async () => {
    await f.close();
    await db.dropDatabase();
    assert.ok(f.requests.every(request => request.method === 'GET'));
  });
  after(async () => { await mongo.close(); });

  const snapshot = () => Promise.all([
    f.store.collection.find().sort({ oid: 1 }).toArray(), f.records.find().sort({ redboxOid: 1 }).toArray()
  ]);
  async function preview(command: RecordCommand, actor = principal) {
    const before = await snapshot();
    const result = await previewFigshareAdmin(actor, command);
    assert.deepEqual(await snapshot(), before);
    return result;
  }

  it('uses the refreshed principal and requires the route brand, active role, view and edit before any provider read', async () => {
    const request = { action: 'reconcile', oid: oid.draft } as const;
    f.services.UsersService.getUserWithUsername = () => { throw new Error('Session must not use CLI lookup'); };
    for (const user of [f.users.disabled, f.users.researcher, { ...f.users.admin, effectiveLoginDisabled: true }]) {
      assert.deepEqual(await preview(request, { ...principal, user }), { ok: false, reason: 'forbidden_role' });
    }
    for (const actor of [{ ...principal, brandId: f.other.id }, { ...principal, user: f.users.viewer }])
      assert.deepEqual(await preview(request, actor), { ok: false, reason: 'record_not_found' });
    f.services.RecordsService.hasViewAccess = () => false;
    assert.deepEqual(await preview(request), { ok: false, reason: 'record_not_found' });
    assert.deepEqual(f.requests, []);
  });

  it('refuses an untrusted apply flag before loading or contacting the provider', async () => {
    const request = { action: 'resume', oid: oid.metadata, apply: true } as const;
    f.services.RecordsService.getMeta = async () => { throw new Error('No load expected'); };
    assert.deepEqual(await preview(request), { ok: false, reason: 'invalid_input' });
    assert.deepEqual(f.requests, []);
  });

  it('describes each permitted effect without leaking raw state, titles, credentials or policy bodies', async () => {
    f.remote.hidden = false;
    f.services.UsersService.getUserWithUsername = () => { throw new Error('Session must not use CLI lookup'); };
    const pending = await f.store.get(oid.metadata);
    const publication = await f.store.get(oid.publication);
    const requests: RecordCommand[] = [
      { action: 'inspect', oid: oid.noRow }, { action: 'reconcile', oid: oid.draft },
      { action: 'resume', oid: oid.metadata },
      { action: 'confirm-metadata-settlement', oid: oid.metadata, attempt: pending!.pendingMetadata!.attempt },
      { action: 'confirm-publication-return', oid: oid.publication, submittedAt: publication!.publish!.submittedAt },
      { action: 'link', oid: oid.noRow, articleId: '55' }, { action: 'relink', oid: oid.observed, articleId: '55' },
      { action: 'resume-upload', oid: oid.upload, receipt: f.receipt.key, fileId: '91' },
      { action: 'bind-file', oid: oid.upload, receipt: f.receipt.key, fileId: '91' }
    ];
    for (const request of requests) {
      if (request.action === 'bind-file') Object.assign(f.remote.file, { status: 'completed', computed_md5: f.receipt.md5 });
      const result = await preview(request);
      assert.ok(result.ok);
      const { target, ...facts } = result.decision;
      const row = await f.store.get(request.oid);
      assert.deepEqual(target, { oid: request.oid, brandId: f.home.id, recordVersion: 17,
        syncRevision: row?.revision ?? null, articleId: row?.binding?.articleId, sourceGeneration: row ? 17 : undefined });
      const action = request.action;
      switch (action) {
        case 'inspect':
          assert.deepEqual(facts, { action, work: 'none' });
          assert.deepEqual(f.requests, []);
          break;
        case 'reconcile':
          assert.deepEqual(facts, { action, work: 'none', candidateId: 50 });
          break;
        case 'resume':
          assert.deepEqual(facts, { action, work: 'sync', policyRequired: true, accountVerified: true });
          break;
        case 'confirm-metadata-settlement':
          assert.deepEqual(facts, { action, work: 'sync', policyRequired: true, accountVerified: true, clearPendingMetadata: true });
          break;
        case 'confirm-publication-return':
          assert.deepEqual(facts, { action, work: 'none', generation: 17, clearPublication: true, accountVerified: true,
            confirmationRequired: true, newerVersionVisible: false, curationLocked: false });
          break;
        case 'link': case 'relink':
          assert.deepEqual(facts, { action, work: 'observe', accountVerified: true, clearPublication: action === 'relink',
            articleId: 55, ownerId: '101', publication: false, embargoed: false });
          break;
        case 'resume-upload': case 'bind-file':
          assert.deepEqual(facts, { action, work: 'sync', accountVerified: true, policyRequired: true,
            receiptIndex: 0, file: { id: '91', available: action === 'bind-file' }, sizeMatches: true, checksumMatches: true });
          break;
      }
    }
  });

  it('returns closed reasons for local, duplicate, provider and unexpected failures', async () => {
    const link = { action: 'link', oid: oid.noRow, articleId: '51' } as const;
    assert.deepEqual(await preview({ action: 'resume', oid: oid.noRow }), { ok: false, reason: 'missing_sync_policy' });
    assert.deepEqual(await preview(link), { ok: false, reason: 'duplicate_binding' });
    assert.deepEqual(await preview({ ...link, articleId: '999' }), { ok: false, reason: 'article_inaccessible' });
    f.services.RecordsService.getMeta = async () => { throw new Error('private storage diagnostics'); };
    assert.deepEqual(await preview(link), { ok: false, reason: 'service_unavailable' });
  });

  it('refuses same-ID relinks and verifies the proposed owner for a different article', async () => {
    const command = { action: 'relink', oid: oid.observed, articleId: '53' } as const;
    assert.deepEqual(await preview(command), { ok: false, reason: 'same_article' });
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await preview({ ...command, articleId: '55', ownerId: '202' }), { ok: false, reason: 'owner_mismatch' });
    f.remote.articles.target.account_id = 202;
    const result = await preview({ ...command, articleId: '55' });
    assert.ok(result.ok && result.decision.action === 'relink');
    assert.equal(result.decision.ownerId, '202');
  });
});
