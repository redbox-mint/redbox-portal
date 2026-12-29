import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { MongoClient, type Db } from 'mongodb';
import { figshareAdminPreviewInput } from '../../src/api-routes/groups/figshare-admin';
import type { FigshareSyncModel } from '../../src/model/storage/FigshareSyncModel';
import { MongoFigshareAdminPreviewStore } from '../../src/services/figshare-v2/admin-preview-store';
import { adminOids as oid, installFigshareAdminFixture } from './figshare-v2/administration';

const directory = path.resolve(__dirname, '../../../../support/figshare');
const filename = path.join(directory, 'admin.js');
type Admin = Awaited<ReturnType<typeof installFigshareAdminFixture>>['operations']['figshareAdmin'];
const { run } = require(filename);

async function invokeCli(args: string[], figshareAdmin: Admin) {
  const env: NodeJS.ProcessEnv = {};
  let opened = false;
  let output = '';
  const events: string[] = [];
  const code = await run(args, env, {
    log(value: string) { output = value; },
    error(message: string) { assert.fail(message); },
  }, async () => {
    opened = true;
    return {
      application: {
        async initialize() { events.push('initialize'); },
        async stop() { events.push('stop'); },
      },
      providers: { figshare: { get: () => ({ administration: { figshareAdmin } }) } },
    };
  }).catch((error: unknown) => {
    if (args.includes('--unknown')) {
      assert.equal(opened, false);
      assert.deepEqual(events, []);
      assert.ok(error instanceof Error && 'code' in error && error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION');
    } else {
      assert.equal(opened, true);
      assert.deepEqual(events, ['initialize', 'stop']);
    }
    assert.equal(output, '');
    throw error;
  });
  assert.equal(env.REDBOX_FIGSHARE_ADMIN, 'true');
  if (code !== 0) {
    assert.equal(code, 1);
    assert.deepEqual(events, []);
    throw new Error('CLI exited with status ' + code);
  }
  assert.deepEqual(events, ['initialize', 'stop']);
  assert.equal(code, 0);
  return JSON.parse(output);
}

describe('Figshare administration command ownership', () => {
  it('prints help in a fresh process without opening the application', () => {
    const child = spawnSync(process.execPath, [filename, '--help'], { encoding: 'utf8', env: {} });
    assert.equal(child.status, 0);
    assert.equal(child.stderr, '');
    assert.match(child.stdout, /Changes default to dry-run/);
  });

  for (const failure of ['none', 'initialize', 'command', 'stop', 'both']) {
    it('owns initialization and shutdown in a fresh process: ' + failure, () => {
      const child = spawnSync(process.execPath, ['-e', `
        const assert = require('node:assert/strict');
        const { run } = require(process.argv[1]);
        const failure = process.argv[2];
        const events = [];
        const output = [];
        const errors = [];
        const env = { REDBOX_LOCAL_CONFIG: 'local-file' };
        run(['inspect', '--username', 'actor', '--oid', 'target'], env, {
          log: value => output.push(value), error: value => errors.push(value)
        }, async options => {
          assert.equal(options.environment, 'production');
          assert.equal(options.files.local, 'local-file');
          assert.equal(options.env.REDBOX_LOCAL_CONFIG, undefined);
          assert.deepEqual(options.argv, []);
          return {
            application: {
              async initialize() {
                events.push('initialize');
                if (failure === 'initialize') throw Error('initialize');
              },
              async stop() {
                events.push('stop');
                if (failure === 'stop' || failure === 'both') throw Error('stop');
              },
            },
            providers: { figshare: { get: () => ({ administration: {
              async figshareAdmin(command) {
                events.push('command');
                assert.equal(command.apply, false);
                assert.equal(command.username, 'actor');
                assert.equal(command.oid, 'target');
                if (failure === 'command' || failure === 'both') throw Error('command');
                return { dryRun: true };
              }
            } }) } }
          };
        }).then(code => {
          assert.equal(code, 0);
          assert.equal(failure, 'none');
          assert.deepEqual(JSON.parse(output[0]), { dryRun: true });
        }, error => {
          assert.notEqual(failure, 'none');
          assert.equal(output.length, 0);
          if (failure === 'stop') assert.match(error.message, /shutdown failed/);
          else assert.equal(error.message, failure === 'both' ? 'command' : failure);
        }).then(() => {
          assert.equal(errors.length, failure === 'both' ? 1 : 0);
          assert.deepEqual(events, failure === 'initialize' ? ['initialize', 'stop'] : ['initialize', 'command', 'stop']);
          process.stdout.write('ok');
        });
      `, filename, failure], { encoding: 'utf8', env: {} });
      assert.equal(child.status, 0);
      assert.equal(child.stderr, '');
      assert.equal(child.stdout, 'ok');
    });
  }
});

const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Figshare administration CLI baseline', function () {
  this.timeout(20000);
  let mongo: MongoClient;
  let db: Db;
  let f: Awaited<ReturnType<typeof installFigshareAdminFixture>>;
  const cli = (args: string[]) => invokeCli(args, f.operations.figshareAdmin);
  before(async () => {
    mongo = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!);
    db = mongo.db(`figshare_admin_test_${randomUUID()}`);
  });
  beforeEach(async () => { f = await installFigshareAdminFixture(db); });
  afterEach(async () => {
    await f.close();
    await db.dropDatabase();
    assert.deepEqual(f.requests.filter(r => r.method !== 'GET'), [], 'CLI must never mutate the provider');
  });
  after(async () => { await mongo.close(); });

  const command = (action: string, id: string, ...flags: string[]) => [action, '--username', 'admin', '--oid', id, ...flags];
  const snapshot = () => Promise.all([
    f.collection.find().sort({ oid: 1 }).toArray(), f.records.find().sort({ redboxOid: 1 }).toArray()
  ]);
  const json = (value: unknown) => JSON.parse(JSON.stringify(value));
  async function state(id: string) {
    const row = await f.store.get(id);
    assert.ok(row);
    return row;
  }
  async function readOnly(args: string[], expected: unknown) {
    const before = await snapshot();
    for (const flags of [[], ['--apply']]) {
      assert.deepEqual(await cli([...args, ...flags]), expected);
      assert.deepEqual(await snapshot(), before);
    }
  }
  async function refuse(args: string[], reason: RegExp) {
    const before = await snapshot();
    for (const flags of [[], ['--apply']]) {
      await assert.rejects(cli([...args, ...flags]), reason);
      assert.deepEqual(await snapshot(), before);
    }
  }
  async function preview(args: string[], extra = {}) {
    const before = await snapshot();
    assert.deepEqual(await cli(args), { dryRun: true, oid: args[4], action: args[0], retainedLocalBytes: true, ...extra });
    assert.deepEqual(await snapshot(), before);
  }
  async function repair(args: string[], extra = {}) {
    await preview(args, extra);
    const id = args[4];
    const result = await cli([...args, '--apply']);
    const saved = await state(id);
    assert.equal(saved.leaseOwner, null);
    assert.equal(saved.leaseUntil, 0);
    assert.match(result.state.leaseOwner, /^admin:/);
    assert.ok(result.state.leaseUntil > 0);
    const committed = json(saved);
    assert.notEqual(committed.corrections[0].articleId, null);
    assert.notEqual(committed.corrections[0].confirmedAttempt, null);
    // CLI serialises the commit before finally releases the lease and increments revision.
    assert.deepEqual(result, { oid: id, retainedLocalBytes: true, state: {
      ...committed, revision: saved.revision - 1, leaseOwner: result.state.leaseOwner, leaseUntil: result.state.leaseUntil
    } });
    assert.equal(saved.corrections?.length, 1);
    assert.equal(saved.corrections[0].actor, 'admin');
    assert.equal(saved.corrections[0].action, args[0]);
    return saved;
  }
  function queued(row: FigshareSyncModel) {
    assert.equal(row.status, 'queued');
    assert.equal(row.work.sync.requested, 2);
    assert.equal(row.work.sync.processed, 0);
    assert.ok(row.work.sync.dueAt);
    assert.equal(row.nextActionAt, row.work.sync.dueAt);
    assert.equal(row.work.observe.requested, 0);
  }

  it('inspect returns absence and raw attempt evidence', async () => {
    await readOnly(command('inspect', oid.noRow), { oid: oid.noRow, state: null });
    await readOnly(command('inspect', oid.publication), {
      oid: oid.publication, sourceIntent: f.intent, state: json(await state(oid.publication))
    });
    assert.deepEqual(f.requests, []);
  });
  it('inspect refuses missing role or edit access', async () => {
    const viewer = f.users.viewer;
    const record = await f.services.RecordsService.getMeta(oid.draft);
    assert.ok(record);
    assert.ok(f.services.RecordsService.hasViewAccess(f.home, viewer, viewer.roles, record));
    await refuse(['inspect', '--username', 'viewer', '--oid', oid.draft], /does not have access/);
    await refuse(['inspect', '--username', 'researcher', '--oid', oid.draft], /administrator is required/);
    await refuse(command('inspect', oid.other), /does not have access/);
    assert.deepEqual(f.requests, []);
  });
  it('refuses loginDisabled and legacy disabled accounts before provider access', async () => {
    const args = ['inspect', '--username', 'disabled', '--oid', oid.noRow];
    assert.equal(f.users.disabled.loginDisabled, true);
    await refuse(args, /administrator is required/);
    f.users.disabled.loginDisabled = false;
    f.users.disabled.disabled = true;
    await refuse(args, /administrator is required/);
    assert.deepEqual(f.requests, []);
  });
  it('requires the record brand Admin role even for an explicit editor', async () => {
    await f.records.updateOne({ redboxOid: oid.other }, { $set: { 'authorization.edit': ['admin'] } });
    await refuse(command('link', oid.other, '--article-id', '55'), /does not have access/);
    assert.deepEqual(f.requests, []);
    f.users.admin.roles.push(f.other.roles[0]);
    await readOnly(command('inspect', oid.other), { oid: oid.other, state: null });
  });

  it('reconcile preserves hidden and uniquely visible drafts', async () => {
    const args = command('reconcile', oid.draft);
    const original = json(await state(oid.draft));
    await readOnly(args, { state: original, candidates: [] });
    f.remote.hidden = false;
    await readOnly(args, { state: original, candidates: [{ articleId: 50, title: f.remote.articles.draft.title }] });
    assert.deepEqual(f.requests.map(r => [r.path, r.owner]), [
      ...Array(2).fill([['/account', null], ['/account/articles', '101']]).flat(),
      ...Array(2).fill([['/account', null], ['/account/articles', '101'], ['/account/articles/50', '101']]).flat()
    ]);
  });
  it('reconcile refuses the wrong owner', async () => {
    f.remote.hidden = false;
    Object.assign(f.remote.articles.draft, { account_id: 909 });
    await refuse(command('reconcile', oid.draft), /verify the created article ID, owner and token/);
  });
  it('abandon-create refuses a hidden draft', async () => {
    await refuse(command('abandon-create', oid.draft), /Cannot abandon a possibly submitted create/);
  });
  it('refuses malformed IDs, conflicting attestations and unsupported actions before provider reads', async () => {
    await refuse(command('link', oid.noRow, '--article-id', '0'), /numeric/);
    await refuse(command('resume', oid.draft, '--unknown'), /Unknown option/);
    await refuse(command('resume', oid.draft, 'abandon'), /CLI exited with status 1/);
    await refuse(command('resume', oid.draft, '--confirmed-return', 'wrong'), /only to reset-publish/);
    await refuse(command('link', oid.noRow, '--article-id', '55', '--settled-metadata', 'wrong'), /settlement/);
    const before = await snapshot();
    for (const action of ['unknown', 'abandon', 'confirm-metadata-settlement']) {
      await refuse(command(action, oid.draft), /CLI exited with status 1/);
      // @ts-expect-error JavaScript callers can bypass both the argument parser and the CLI action union.
      await assert.rejects(f.operations.figshareAdmin({ action, username: 'admin', oid: oid.draft, apply: true }), /Invalid command/);
    }
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(f.requests, []);
  });
  it('refuses a busy correction at preview and apply, retaining read-only inspection', async () => {
    const row = await f.store.change(oid.draft, s => {
      s.leaseOwner = 'worker';
      s.leaseUntil = Date.now() + 60000;
    });
    await refuse(command('resume', oid.draft), /active worker/);
    await readOnly(command('inspect', oid.draft), { oid: oid.draft, sourceIntent: f.intent, state: json(row) });
    assert.deepEqual(f.requests, []);
  });
  it('refuses a sync row for a different brand before inspection or correction', async () => {
    await assert.rejects(f.store.change(oid.draft, s => { s.brandId = f.other.id; }), /immutable/);
    await f.collection.updateOne({ oid: oid.draft }, { $set: { brandId: f.other.id } });
    for (const action of ['inspect', 'resume']) await refuse(command(action, oid.draft), /does not have access/);
    assert.deepEqual(f.requests, []);
  });

  for (const change of ['loginDisabled', 'role', 'policy', 'publication'] as const) {
    it(`rechecks ${change} before committing a verified correction`, async () => {
      const id = change === 'publication' ? oid.observed : oid.metadata;
      const before = await state(id);
      const getMeta = f.services.RecordsService.getMeta;
      let loads = 0;
      f.services.RecordsService.getMeta = async current => {
        if (++loads === 2) {
          if (change === 'policy') await f.store.change(id, s => { s.work.sync.policies = []; });
          if (change === 'publication') await f.store.change(id, s => { s.publish!.outcome = 'uncertain'; });
        }
        return getMeta(current);
      };
      const lookup = f.services.UsersService.getUserWithUsername;
      let lookups = 0;
      f.services.UsersService.getUserWithUsername = name => {
        if (++lookups === 2) {
          if (change === 'loginDisabled') f.users.admin.loginDisabled = true;
          if (change === 'role') f.users.admin.roles = [f.other.roles[0]];
        }
        return lookup(name);
      };
      const args = change === 'publication' ? command('relink', id, '--article-id', '55') :
        command('resume', id, '--settled-metadata', before.pendingMetadata!.attempt);
      const reason = change === 'policy' ? /No authorised/ : change === 'publication' ? /outstanding publication/ : /changed during verification/;
      await assert.rejects(cli([...args, '--apply']), reason);
      const after = await state(id);
      assert.equal(lookups, change === 'role' || change === 'loginDisabled' ? 2 : 3);
      assert.equal(after.leaseOwner, null);
      assert.equal(after.corrections, undefined);
      assert.equal(after.work.sync.requested, before.work.sync.requested);
      assert.equal(after.work.observe.requested, before.work.observe.requested);
      assert.deepEqual(after.pendingMetadata, before.pendingMetadata);
      assert.deepEqual(after.binding, before.binding);
    });
  }

  it('resume queues once and preserves unresolved evidence', async () => {
    for (const id of [oid.draft, oid.publication, oid.metadata, oid.upload]) {
      const before = await state(id);
      const saved = await repair(command('resume', id));
      queued(saved);
      for (const key of ['binding', 'create', 'publish', 'pendingMetadata', 'receipts'] as const)
        assert.deepEqual(saved[key], before[key]);
    }
    assert.deepEqual(f.requests.map(r => r.path), Array(12).fill('/account'));
  });
  it('resume without policy refuses preview and apply without initialising a row', async () => {
    await refuse(command('resume', oid.noRow), /No authorised source sync policy/);
    assert.equal(await f.store.get(oid.noRow), null);
    const row = await f.store.change(oid.metadata, s => { s.work.sync.policies = []; });
    await refuse(command('resume', oid.metadata), /No authorised source sync policy/);
    await refuse(command('resume', oid.metadata, '--settled-metadata', row.pendingMetadata!.attempt), /No authorised source sync policy/);
  });
  it('settlement clears only the current PUT and queues comparison', async () => {
    const before = await state(oid.metadata);
    const attempt = before.pendingMetadata!.attempt;
    const saved = await repair(command('resume', oid.metadata, '--settled-metadata', attempt));
    queued(saved);
    assert.equal(saved.pendingMetadata, undefined);
    assert.equal(saved.corrections![0].confirmedAttempt, attempt);
    assert.deepEqual(saved.binding, before.binding);
    assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account', '/account']);
  });
  it('settlement refuses a stale attempt or changed article', async () => {
    const args = command('resume', oid.metadata, '--settled-metadata');
    await refuse([...args, 'earlier-put'], /current metadata attempt/);
    const row = await f.store.change(oid.metadata, s => { s.pendingMetadata!.articleId = '999'; });
    await refuse([...args, row.pendingMetadata!.attempt], /current metadata attempt/);
  });

  it('reset clears one submission without queuing sync', async () => {
    const before = await state(oid.publication);
    const submittedAt = before.publish!.submittedAt;
    const saved = await repair(command('reset-publish', oid.publication, '--confirmed-return', submittedAt));
    assert.equal(saved.publish, undefined);
    assert.equal(saved.corrections![0].confirmedAttempt, submittedAt);
    assert.deepEqual(saved.work, before.work);
    assert.equal(saved.publication, 'pending');
    assert.equal(saved.status, 'repair_required');
    assert.deepEqual(f.requests.map(r => r.path), Array(3).fill(['/account', '/account/articles/51']).flat());
  });
  it('reset accepts definitive rejection without a flag', async () => {
    const before = await f.store.change(oid.publication, s => { s.publish!.outcome = 'rejected'; });
    const saved = await repair(command('reset-publish', oid.publication));
    assert.equal(saved.publish, undefined);
    assert.equal(saved.corrections![0].confirmedAttempt, before.publish!.submittedAt);
    assert.equal(saved.nextActionAt, null);
  });
  it('reset refuses a stale confirmation even for a rejected request', async () => {
    const stale = '2025-12-01T00:00:00.000Z';
    const row = await f.store.change(oid.publication, s => { s.publish!.outcome = 'rejected'; });
    assert.notEqual(row.publish!.submittedAt, stale);
    await refuse(command('reset-publish', oid.publication, '--confirmed-return', stale), /confirmed-return/);
  });
  it('reset refuses missing confirmation, curation and a newer publication', async () => {
    const args = command('reset-publish', oid.publication);
    await refuse(args, /confirmed-return/);
    await refuse([...args, '--confirmed-return', 'stale'], /confirmed-return/);
    const confirmed = [...args, '--confirmed-return', (await state(oid.publication)).publish!.submittedAt];
    const article = f.remote.articles.publication;
    article.status = 'curating';
    await refuse(confirmed, /under curation/);
    Object.assign(article, { status: 'public', is_public: true, published_date: '2026-02-01', version: 4 });
    await refuse(confirmed, /published the article/);
    await refuse(command('reset-publish', oid.observed), /No unconfirmed/);
  });
  it('reset requires the same accessible owner and version evidence as the web review', async () => {
    const args = command('reset-publish', oid.publication, '--confirmed-return', (await state(oid.publication)).publish!.submittedAt);
    const article = f.remote.articles.publication;
    const path = '/account/articles/51';
    f.remote.failures.set(path, { status: 403, body: {} });
    await refuse(args, /could not be accessed/);
    for (const [change, reason] of [
      [{ account_id: 102 }, /owner/],
      [{ id: 52 }, /identity/],
      [{ version: null }, /verify Figshare evidence/],
      [{ version: 2 }, /verify Figshare evidence/],
      [{ status: undefined }, /verify Figshare evidence/],
      [{ status: null }, /verify Figshare evidence/],
      [{ status: { value: 'curating' } }, /verify Figshare evidence/],
      [{ version: 4 }, /published the article/]
    ] as const) {
      f.remote.failures.set(path, { status: 200, body: { ...article, ...change } });
      await refuse(args, reason);
    }
  });

  const target = { articleId: 55, ownerId: '101', publication: false };
  it('link verifies the owner and schedules observation', async () => {
    f.config.impersonation.enabled = true;
    f.config.impersonation.operations.read = 'owner';
    const saved = await repair(command('link', oid.noRow, '--article-id', '55', '--owner-id', '101'), target);
    assert.deepEqual(saved.binding, { namespace: f.config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '55' });
    assert.equal(saved.publication, 'private');
    assert.equal(saved.work.observe.requested, 1);
    assert.ok(saved.work.observe.dueAt);
    assert.equal(saved.work.sync.requested, 0);
    assert.deepEqual(f.requests.map(r => r.owner), [null, '101', null, '101', null, '101']);
  });
  it('link refuses unresolved creation, missing owner and conflicting references', async () => {
    const args = command('link', oid.noRow, '--article-id', '55');
    await refuse(command('link', oid.draft, '--article-id', '55'), /original create/);
    await refuse(command('link', oid.noRow, '--article-id', '51'), /already bound/);
    f.config.impersonation.enabled = true;
    f.config.impersonation.operations.read = 'owner';
    await refuse(args, /requires --owner-id/);
    await refuse([...args, '--owner-id', '909'], /owner does not match/);
    await legacy(oid.other, '55');
    await refuse([...args, '--owner-id', '101'], /Duplicate legacy/);
  });
  it('link refuses a numeric legacy article ID in another brand', async () => {
    await legacy(oid.other, 55);
    await refuse(command('link', oid.noRow, '--article-id', '55'), /Duplicate legacy/);
  });
  it('link and relink refuse unavailable namespace checks and missing owner evidence', async () => {
    const storage = f.services.RecordsService.getFigshareIntentStorage();
    const lookup = storage.hasFigshareArticleReference;
    for (const [action, id] of [['link', oid.noRow], ['relink', oid.observed]]) {
      const args = command(action, id, '--article-id', '55');
      Reflect.deleteProperty(storage, 'hasFigshareArticleReference');
      await refuse(args, /unavailable/);
      storage.hasFigshareArticleReference = lookup;
      delete f.remote.articles.target.account_id;
      await refuse(args, /verify Figshare evidence/);
      f.remote.articles.target.account_id = 101;
    }
  });
  it('relink accepts the same ID and retains an outstanding publication', async () => {
    const before = await state(oid.publication);
    const saved = await repair(command('relink', oid.publication, '--article-id', '51'),
      { articleId: 51, ownerId: '101', publication: false });
    assert.deepEqual(saved.binding, before.binding);
    assert.deepEqual(saved.publish, before.publish);
    assert.equal(saved.work.observe.requested, 1);
  });
  it('relink replaces an observed binding and schedules observation', async () => {
    assert.equal((await state(oid.observed)).publish?.observedVersion, 4);
    const saved = await repair(command('relink', oid.observed, '--article-id', '55'), target);
    assert.equal(saved.binding?.articleId, '55');
    assert.equal(saved.articleId, '55');
    assert.equal(saved.publish, undefined);
    assert.equal(saved.work.observe.requested, 1);
    assert.ok(saved.work.observe.dueAt);
    assert.equal(saved.work.sync.dueAt, null);
  });
  it('relink verifies the replacement owner in the original token account with GET only', async () => {
    f.config.impersonation.enabled = true;
    f.config.impersonation.operations.read = 'owner';
    f.remote.articles.target.account_id = 202;
    const saved = await repair(command('relink', oid.observed, '--article-id', '55', '--owner-id', '202'),
      { ...target, ownerId: '202' });
    assert.deepEqual(saved.binding, { namespace: f.config.connection.baseUrl, articleId: '55', accountId: '1', ownerId: '202' });
    assert.deepEqual(f.requests.map(r => [r.method, r.owner]), Array(3).fill([['GET', null], ['GET', '202']]).flat());
  });
  it('relink refuses pending operations and receipts at preview and apply', async () => {
    for (const [id, reason] of [[oid.metadata, /outstanding metadata/], [oid.publication, /outstanding publication/],
      [oid.upload, /managed receipts/]] as const) {
      await refuse(command('relink', id, '--article-id', '55'), reason);
    }
  });

  const fileCommand = (action: string) => command(action, oid.upload, '--receipt', f.receipt.key, '--file-id', '91');
  it('keeps unrelated legacy CLI flags out of read and correction decisions', async () => {
    const articleFlags = ['--article-id', '999', '--owner-id', '909'];
    const fileFlags = ['--file-id', '99', '--receipt', 'unrelated'];
    const ignored = [...articleFlags, ...fileFlags];
    const readFlags = [...ignored, '--confirmed-return', 'unused', '--settled-metadata', 'unused'];
    await readOnly(command('inspect', oid.noRow, ...readFlags), { oid: oid.noRow, state: null });
    await readOnly(command('reconcile', oid.draft, ...readFlags), { state: json(await state(oid.draft)), candidates: [] });
    const resumed = await repair(command('resume', oid.metadata, ...ignored));
    queued(resumed);
    assert.ok(resumed.pendingMetadata);
    const confirmed = (await state(oid.publication)).publish!.submittedAt;
    const reset = await repair(command('reset-publish', oid.publication, '--confirmed-return', confirmed, ...ignored));
    assert.equal(reset.publish, undefined);
    const linked = await repair(command('link', oid.noRow, '--article-id', '55', ...fileFlags), target);
    assert.equal(linked.binding?.articleId, '55');
    const upload = await repair([...fileCommand('resume-upload'), ...articleFlags], { file: { id: '91', available: false } });
    assert.equal(upload.receipts[0].articleId, '54');
    assert.equal(upload.receipts[0].fileId, '91');
  });
  function completeFile() {
    Object.assign(f.remote.file, { status: 'available', computed_md5: f.receipt.md5, supplied_md5: 'ignored' });
  }

  // Compare persisted worker inputs, excluding wall-clock times and the intentionally different audit formats.
  function effects(row: FigshareSyncModel) {
    const { status, binding, articleId, namespace, create, pendingMetadata, publish, publication, receipts } = row;
    const work = Object.fromEntries(Object.entries(row.work).map(([kind, request]) =>
      [kind, { ...request, dueAt: request.dueAt !== null }]));
    return { status, binding, articleId, namespace, create, pendingMetadata, publish, publication, receipts,
      work, scheduled: row.nextActionAt !== null };
  }

  for (const [action, id, acknowledgements, cliArgs] of [
    ['resume', oid.metadata, {}, () => command('resume', oid.metadata)],
    ['confirm-publication-return', oid.publication, { permanentReturn: true },
      async () => command('reset-publish', oid.publication, '--confirmed-return', (await state(oid.publication)).publish!.submittedAt)],
    ['confirm-metadata-settlement', oid.metadata, { workerStopped: true, providerConfirmed: true },
      async () => command('resume', oid.metadata, '--settled-metadata', (await state(oid.metadata)).pendingMetadata!.attempt)],
    ['link', oid.noRow, {}, () => command('link', oid.noRow, '--article-id', '55', '--owner-id', '101')],
    ['relink', oid.observed, { changeBinding: true }, () => command('relink', oid.observed, '--article-id', '55', '--owner-id', '101')],
    ['bind-file', oid.upload, {}, () => fileCommand('bind-file')],
    ['resume-upload', oid.upload, { uploaderStopped: true }, () => fileCommand('resume-upload')]
  ] as const) {
    it(`matches the reviewed web effect for ${action} from the same initial row`, async () => {
      f.config.administrationEnabled = true;
      const previews = new MongoFigshareAdminPreviewStore(db);
      await previews.ensureIndexes();
      Object.assign(f.services.RecordsService.getFigshareIntentStorage(), { getFigshareAdminPreviewStore: () => previews });
      const principal = { user: f.users.admin, brandId: f.home.id };
      const initial = await f.collection.findOne({ oid: id });
      if (action === 'bind-file') completeFile();
      const panel = await f.operations.inspectFigshareAdmin(principal, id);
      const article = action === 'link' || action === 'relink';
      const file = action === 'bind-file' || action === 'resume-upload';
      const input = figshareAdminPreviewInput.parse({
        action, snapshot: panel.snapshot, reason: 'Parity case 20', acknowledgements,
        arguments: article ? { articleId: '55', ownerId: '101' } :
          file ? { receiptRef: panel.receipts[0].receiptRef, fileId: '91' } : {}
      });
      const review = await f.operations.reviewFigshareAdmin(principal, id, input);
      assert.equal((await f.operations.applyFigshareAdmin(principal, id, review.previewId)).state, 'applied');
      const web = await state(id);
      assert.equal(web.corrections?.length, 1);

      // Reset just this disposable target, including absence for link. Keep the same provider and namespace.
      await f.collection.deleteOne({ oid: id });
      if (initial) await f.collection.insertOne(initial);
      await cli([...await cliArgs(), '--apply']);
      const saved = await state(id);
      assert.equal(saved.corrections?.length, 1);
      assert.deepEqual(effects(saved), effects(web));
    });
  }

  it('bind-file verifies completed bytes and queues sync', async () => {
    completeFile();
    await f.store.change(oid.upload, s => { s.receipts[0].state = 'initialising'; delete s.receipts[0].fileId; });
    const saved = await repair(fileCommand('bind-file'), { file: { id: '91', available: true } });
    queued(saved);
    assert.deepEqual(saved.receipts, [{ ...f.receipt, state: 'available', resumeApproved: false }]);
    assert.deepEqual(f.requests.map(r => r.path), Array(3).fill(['/account', '/account/articles/54/files/91']).flat());
  });
  it('bind-file refuses incomplete or mismatched bytes', async () => {
    await refuse(fileCommand('bind-file'), /Use resume-upload/);
    completeFile();
    f.remote.file.computed_md5 = 'wrong';
    await refuse(fileCommand('bind-file'), /content evidence/);
  });
  it('resume-upload approves the interrupted file and queues sync', async () => {
    const saved = await repair(fileCommand('resume-upload'), { file: { id: '91', available: false } });
    queued(saved);
    assert.deepEqual(saved.receipts, [{ ...f.receipt, resumeApproved: true }]);
  });
  it('resume-upload refuses missing policy or mismatched descriptors', async () => {
    const args = fileCommand('resume-upload');
    f.remote.file.id = 92;
    await refuse(args, /different file identity/);
    f.remote.file.id = 91;
    f.remote.file.size = 0;
    await refuse(args, /content evidence/);
    f.remote.file.size = f.receipt.size;
    f.remote.file.supplied_md5 = 'wrong';
    await refuse(args, /content evidence/);
    f.remote.file.supplied_md5 = f.receipt.md5;
    await f.store.change(oid.upload, s => { s.work.sync.policies = []; });
    await refuse(args, /authorised source/);
  });
  it('retains CLI handling of completed uploads and supplied replacement IDs', async () => {
    completeFile();
    await f.store.change(oid.upload, row => { row.receipts[0].fileId = '90'; });
    const saved = await repair(fileCommand('resume-upload'), { file: { id: '91', available: true } });
    assert.deepEqual(saved.receipts, [{ ...f.receipt, state: 'available', resumeApproved: false }]);
    queued(saved);
  });
  it('retains CLI binding without an authorised sync policy', async () => {
    completeFile();
    await f.store.change(oid.upload, row => { row.work.sync.policies = []; });
    const saved = await repair(fileCommand('bind-file'), { file: { id: '91', available: true } });
    assert.equal(saved.receipts[0].state, 'available');
    queued(saved);
  });
  it('both file commands refuse a pending deletion', async () => {
    await f.store.change(oid.upload, s => { s.receipts[0].state = 'deleting'; });
    for (const action of ['bind-file', 'resume-upload']) await refuse(fileCommand(action), /unresolved deletion/);
    assert.deepEqual(f.requests.map(r => r.path), Array(4).fill('/account'));
  });
  it('both file commands refuse a receipt for another article before reading the descriptor', async () => {
    await f.store.change(oid.upload, s => { s.receipts[0].articleId = '999'; });
    for (const action of ['bind-file', 'resume-upload']) await refuse(fileCommand(action), /authoritative article/);
    assert.ok(f.requests.every(r => r.path === '/account'));
  });

  const migrate = ['migrate', '--username', 'admin'];
  async function legacy(redboxOid: string, id?: string | number) {
    const fields = id !== undefined ? { 'metadata.figshare_article_id': id } : { 'metadata.figshareSyncState': { status: 'failed' } };
    await f.records.updateOne({ redboxOid }, { $set: fields });
  }
  it('migrate verifies each legacy link as the supplied owner at dry-run and apply', async () => {
    f.config.impersonation.enabled = true;
    f.config.impersonation.operations.read = 'owner';
    await legacy(oid.noRow, 55);
    // Make both legacy articles unbound so neither read can reuse a stored owner.
    await f.collection.deleteOne({ oid: oid.observed });
    await legacy(oid.observed, '53');
    const args = [...migrate, '--owner-id', '101'];
    const before = await snapshot();
    assert.deepEqual(await cli(args), [
      { oid: oid.noRow, result: { dryRun: true, action: 'link', oid: oid.noRow, retainedLocalBytes: true, ...target } },
      { oid: oid.observed, result: { dryRun: true, action: 'link', oid: oid.observed, retainedLocalBytes: true,
        articleId: 53, ownerId: '101', publication: true } }
    ]);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await f.store.get(oid.noRow), null);
    const report = await cli([...args, '--apply']);
    for (const [index, id, articleId] of [[0, oid.noRow, '55'], [1, oid.observed, '53']] as const) {
      const saved = await state(id);
      assert.equal(report[index].result.state.binding.ownerId, '101');
      assert.equal(saved.binding?.articleId, articleId);
      assert.equal(saved.binding?.ownerId, '101');
      assert.equal(saved.work.observe.requested, 1);
      assert.equal(saved.work.sync.requested, 0);
    }
    assert.deepEqual(f.requests.filter(r => r.path !== '/account').map(r => [r.path, r.owner]), [
      ['/account/articles/55', '101'], ['/account/articles/53', '101'],
      ['/account/articles/55', '101'], ['/account/articles/55', '101'],
      ['/account/articles/53', '101'], ['/account/articles/53', '101']
    ]);
  });
  it('migrate rejects malformed owner IDs and reports mismatched owners without binding', async () => {
    await legacy(oid.noRow, 55);
    await refuse([...migrate, '--owner-id', 'bad'], /numeric/);
    assert.deepEqual(f.requests, []);
    const before = await snapshot();
    for (const flags of [[], ['--apply']]) {
      const [row] = await cli([...migrate, '--owner-id', '909', ...flags]);
      assert.equal(row.status, 'repair_required');
      assert.match(row.message, /owner does not match/);
      assert.deepEqual(await snapshot(), before);
    }
  });
  it('migrate uses scanned OIDs and article IDs, ignores file flags and reports incompatible attestations per link', async () => {
    await legacy(oid.noRow, 55);
    const before = await snapshot();
    for (const flag of ['--confirmed-return', '--settled-metadata']) {
      for (const flags of [[], ['--apply']]) {
        const [row] = await cli([...migrate, flag, 'unused', ...flags]);
        assert.equal(row.status, 'repair_required');
        assert.match(row.message, /only to reset-publish|settlement/);
        assert.deepEqual(await snapshot(), before);
      }
    }
    const args = [...migrate, '--oid', oid.metadata, '--article-id', '999', '--file-id', '99', '--receipt', 'unused'];
    assert.deepEqual(await cli(args), [{ oid: oid.noRow, result: {
      dryRun: true, action: 'link', oid: oid.noRow, retainedLocalBytes: true, ...target
    } }]);
    assert.deepEqual(await snapshot(), before);
    const [row] = await cli([...args, '--apply']);
    assert.equal(row.oid, oid.noRow);
    assert.equal((await state(oid.noRow)).binding?.articleId, '55');
  });
  it('migrate refuses a busy quarantine row at preview and apply', async () => {
    await legacy(oid.draft);
    await f.store.change(oid.draft, s => { s.leaseOwner = 'worker'; s.leaseUntil = Date.now() + 60000; });
    await refuse(migrate, /active worker/);
  });
  it('migrate imports a verified legacy ID and quarantines uncertainty', async () => {
    await legacy(oid.noRow, '55');
    await legacy(oid.draft);
    await f.store.request(oid.draft, 'observe');
    const before = await snapshot();
    const quarantine = { oid: oid.draft, status: 'uncertain_legacy_create' };
    assert.deepEqual(await cli(migrate), [quarantine, { oid: oid.noRow, result: {
      dryRun: true, action: 'link', oid: oid.noRow, retainedLocalBytes: true, ...target
    } }]);
    assert.deepEqual(await snapshot(), before);
    const [first, second] = await cli([...migrate, '--apply']);
    assert.deepEqual(first, quarantine);
    assert.equal(second.oid, oid.noRow);
    assert.equal(second.result.state.binding.articleId, '55');
    assert.equal(second.result.retainedLocalBytes, true);
    const saved = await state(oid.noRow);
    assert.equal(saved.work.observe.requested, 1);
    assert.equal(saved.work.sync.requested, 0);
    assert.equal(saved.corrections?.[0].action, 'link');
    const draft = await state(oid.draft);
    assert.equal(draft.status, 'repair_required');
    assert.equal(draft.waitingReason, quarantine.status);
    assert.equal(draft.nextActionAt, null);
    assert.ok(draft.create);
    assert.equal(draft.corrections, undefined);
  });
  it('migrate refuses duplicate links across brands but quarantines both', async () => {
    await legacy(oid.noRow, '55');
    await legacy(oid.other, '55');
    const report = [oid.noRow, oid.other].map(id => ({ oid: id, articleId: '55', status: 'duplicate_binding' }));
    const before = await snapshot();
    assert.deepEqual(await cli(migrate), report);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await cli([...migrate, '--apply']), report);
    for (const id of [oid.noRow, oid.other]) {
      const saved = await state(id);
      assert.equal(saved.binding, undefined);
      assert.equal(saved.waitingReason, 'duplicate_binding');
      assert.equal(saved.status, 'repair_required');
      assert.equal(saved.nextActionAt, null);
    }
    assert.deepEqual(f.requests, []);
  });
});
