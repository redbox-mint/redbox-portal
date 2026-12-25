const { current, service: lookup } = require('../../helpers/portalFixture.cjs');
import { prismaDatabase, getIdentityRepositories, getBrandingRepository, getEmailRepository, mongoDatabase }
  from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
const nodemailer = require('node:module').createRequire(
  require.resolve('@researchdatabox/redbox-core/dist/integrations/Email')
)('nodemailer');
import supertest from 'supertest';
import { portalEmailTemplates } from '@researchdatabox/redbox-core/dist/application/portal/emailTemplates';
import { EmailTemplateEditor } from '@researchdatabox/redbox-core/dist/integrations/EmailTemplateEditor';

function lifecycle() {
  return portalEmailTemplates(current().owner, current().config.emailnotification);
}
function editor() {
  return new EmailTemplateEditor(Reflect.get(lifecycle(), 'lifecycle'), {
    integrationConfig: id => lookup('AppConfigService').getAppConfigByBrandAndKey(id, 'integrationNotification'),
    cleanupFailed: () => current().log.warn('Published email draft cleanup failed.'),
  });
}
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstValueFrom } from 'rxjs';

type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  const failures: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Fixture cleanup failed');
}
const observed = new WeakMap<supertest.Agent, string>();
function sessionField(response: supertest.Response) {
  const prefix = (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const matches = ([] as string[]).concat(response.headers['set-cookie'] ?? [])
    .filter(field => field.startsWith(prefix));
  if (matches.length > 1) throw new Error('Ambiguous session cookie');
  return matches[0];
}
function remember(agent: supertest.Agent, response: supertest.Response) {
  const field = sessionField(response);
  if (field !== undefined) {
    const pair = field.split(';', 1)[0];
    if (pair.indexOf('=') === pair.length - 1) throw new Error('Unexpected empty session cookie');
    observed.set(agent, pair);
    return pair;
  }
  return undefined;
}
const sessions = new Map<supertest.Agent, string>();
async function csrfToken(agent: supertest.Agent, branding = sessions.get(agent) ?? 'default') {
  const response = await agent.get('/csrfToken').query({ branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  remember(agent, response);
  const value = response.body._csrf;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing session CSRF token');
  return value;
}
type Account = { username: string; password: string; role: 'Admin' | 'Researcher'; id: string };
const identities = new WeakMap<supertest.Agent, Pick<Account, 'id' | 'username' | 'role'>>();
function selectedAdmin() {
  const defaults = current().config.brandingConfigurationDefaults.auth.local.default;
  const username = process.env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = process.env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
function verifyProfile(profile: any, account: Pick<Account, 'id' | 'username' | 'role'>) {
  if (!account.id || profile?.id !== account.id || profile.username !== account.username)
    throw new Error('Unexpected session identity');
  const brand = lookup('BrandingService').getBrand('default');
  const roles = profile.roles.filter((role: any) => String(role.branding?.id ?? role.branding) === String(brand.id));
  const ids = lookup('RolesService').getRoleIds(brand.roles, [account.role]);
  expect(roles.some((role: any) => role.name === account.role && ids.includes(role.id))).to.equal(true);
  if (account.role === 'Researcher') expect(roles.some((role: any) => role.name === 'Admin')).to.equal(false);
}
async function authenticate(agent: supertest.Agent, account: Account) {
  const { username, password, role, id } = account;
  const branding = 'default';
  const local = (current().config.brandingAware('default').auth ?? current().config.brandingConfigurationDefaults.auth).local;
  const body = { branding, portal: 'rdmp' };
  _.set(body, local.usernameField ?? 'username', username);
  _.set(body, local.passwordField ?? 'password', password);
  identities.set(agent, { username, role, id });
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send(body).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  verifyProfile(response.body.user, account);
  const profile = (await agent.get('/default/rdmp/user/info').expect(200)).body.user;
  verifyProfile(profile, account);
  return profile;
}
async function closeSessions() {
  await release(...Array.from(sessions, ([agent, branding]) => async () => {
    const token = await csrfToken(agent);
    const previous = observed.get(agent);
    // Confirm the exact cookie under test worked before the logout request.
    let recognized = false;
    if (previous) {
      try {
        const profile = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
          .set('Cookie', previous).expect(200);
        verifyProfile(profile.body.user, identities.get(agent)!);
        recognized = true;
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous) throw new Error('Missing previous cookie');
    try {
      const denied = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    if (!recognized) throw new Error('Missing authenticated session control');
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}

async function administrator(): Promise<Account> {
  const admin = selectedAdmin();
  const row = await getIdentityRepositories(current().owner).one('user', { username: admin.username });
  if (!row?.id) throw new Error('Administrator missing');
  return { ...admin, id: String(row.id) };
}

let created: { username: string; email: string } | undefined;
async function createResearcher(username: string, name: string, email: string, password: string) {
  const users = getIdentityRepositories(current().owner);
  if (await users.one('user', { username })) throw new Error('Fixture username occupied');
  created = { username, email };
  return firstValueFrom<{ id: string }>(lookup('UsersService').addLocalUser(username, name, email, password));
}

async function removeResearcher(id?: string) {
  if (!created) return;
  const users = getIdentityRepositories(current().owner);
  const row = await users.one('user', created);
  if (!row) return;
  if (id && String(row.id) !== id) throw new Error('Fixture user changed');
  await users.replaceMemberships('user', row.id, []);
  await users.remove('user', { id: row.id });
}
// Managed repository and Mongo coverage against the selected portal.
describe('EmailTemplateService persistence', function () {
  this.timeout(30000);
  const collections = ['emailtemplate', 'emailtemplatedraft', 'emailtemplatehistory',
    'emailtemplatelifecyclehead', 'emailtemplatereconciliation'];
  let brands: any[];
  let db: Awaited<ReturnType<typeof mongoDatabase>>;
  let directory: string;
  let previousSettings: any;
  let previousTemplates: any;
  let captured = false;
  const templateId = 'stage1PersistenceNotice';
  const content = (label: string) => ({ subject: `${label} {{name}}`, body: `${label} body {{name}}`, format: 'html' });
  const version = (row: any) => ({ id: row.id, revision: row.revision });
  const render = (brandId?: string) =>
    firstValueFrom(lookup('EmailService').buildFromTemplate(templateId, { name: 'Reader' }, { brandId })) as Promise<any>;

  before(async function () {
    db = await mongoDatabase(current().owner, 'mongodb');
    directory = mkdtempSync(join(tmpdir(), 'persisted-email-'));
    writeFileSync(join(directory, 'supplied.hbs'), 'Supplied body {{name}}');
    previousSettings = current().config.emailnotification.settings;
    previousTemplates = current().config.emailnotification.templates;
    captured = true;
    current().config.emailnotification.settings = { ...previousSettings, templateDir: directory };
    current().config.emailnotification.templates = {
      ...previousTemplates,
      [templateId]: { subject: 'Supplied {{name}}', template: 'supplied', format: 'text' },
    };
    brands = [];
    for (const suffix of ['a', 'b']) {
      brands.push(await getBrandingRepository(current().owner).createBrand({
        name: 'email-persistence-' + Date.now() + '-' + suffix,
      }));
    }
  });

  describe('temporary tenant templates', function () {
    beforeEach(function () {
      const mail = lookup('EmailService').input;
      const lifecycle = lookup('EmailTemplateService');
      sinon.stub(mail, 'config').value(current().config.emailnotification);
      sinon.stub(mail, 'resolveTemplate').callsFake(lifecycle.resolve.bind(lifecycle));
      sinon.stub(mail, 'templateContext').value(current().config);
      const branding = lookup('BrandingService');
      const original = branding.getBrandById.bind(branding);
      sinon.stub(branding, 'getBrandById').callsFake((id: string) =>
        brands.find(brand => brand.id === id) ?? original(id));
    });

    afterEach(async function () {
      sinon.restore();
      if (brands) {
        for (const name of collections)
          await db.collection(name).deleteMany({ brandId: { $in: brands.map(brand => brand.id) } });
        await db.collection<{ _id: string }>('emailtemplatedraftrevision')
          .deleteMany({
            _id: { $in: brands.map(brand => JSON.stringify([brand.id, templateId])) },
          });
      }
    });

    // Suite teardown is registered outside this context so HTTP retains the foreign brand.

    it('requires the unique compound index under migrate:safe bootstrap', async function () {
      await lookup('EmailTemplateService').bootstrap();
      const indexes = await db.collection('emailtemplate').indexes();
      assert.ok(indexes.some((index: any) => index.unique && index.key.brandId === 1 && index.key.templateId === 1));
      const created = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('A'), 'editor');
      assert.equal(created.revision, 1);
      assert.equal(created.updatedBy, 'editor');
      assert.ok(created.createdAt);
      assert.ok(created.updatedAt);
      await assert.rejects(lookup('EmailTemplateService').create(brands[0].id, templateId, content('Duplicate')), {
        code: 'REVISION_CONFLICT',
      });
      // Bypass the service to verify DB uniqueness rather than a service-only check.
      await assert.rejects(
        db.collection('emailtemplate').insertOne({
          ...content('Raw duplicate'),
          uid: 'different-uid',
          brandId: brands[0].id,
          templateId,
          revision: 1,
        })
      );
    });

    it('keeps two tenant overrides distinct and observes edits/reset on the next send', async function () {
      assert.equal((await render(brands[0].id)).body, 'Supplied body Reader');
      assert.equal(await db.collection('emailtemplate').countDocuments({ brandId: { $in: brands.map(brand => brand.id) } }), 0);
      const supplied = await lookup('EmailTemplateService').getDefault(brands[0].id, templateId);
      assert.equal(supplied.format, 'text');
      const createdA = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('A'));
      await lookup('EmailTemplateService').create(brands[1].id, templateId, content('B'));
      for (const index of [0, 1, 0]) {
        assert.equal((await render(brands[index].id)).subject, `${index === 0 ? 'A' : 'B'} Reader`);
      }
      assert.equal((await render()).subject, 'Supplied Reader');
      assert.equal((await lookup('EmailTemplateService').list(brands[0].id)).length, 1);
      const updated = await lookup('EmailTemplateService').update(brands[0].id, templateId, content('Edited'), version(createdA));
      assert.equal(updated.revision, 2);
      assert.equal((await render(brands[0].id)).body, 'Edited body Reader');
      await lookup('EmailTemplateService').reset(brands[0].id, templateId, version(updated));
      assert.equal(await lookup('EmailTemplateService').get(brands[0].id, templateId), null);
      assert.equal((await render(brands[0].id)).subject, 'Supplied Reader');
      assert.equal((await render(brands[1].id)).subject, 'B Reader');
    });

    it('atomically accepts just one of two concurrent edits and rejects stale reset', async function () {
      const initial = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Initial'));
      const edits = await Promise.allSettled([
        lookup('EmailTemplateService').update(brands[0].id, templateId, content('First'), version(initial)),
        lookup('EmailTemplateService').update(brands[0].id, templateId, content('Second'), version(initial)),
      ]);
      assert.equal(edits.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = edits.find(result => result.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rejected.reason.code, 'REVISION_CONFLICT');
      assert.equal((await lookup('EmailTemplateService').get(brands[0].id, templateId)).revision, 2);
      await assert.rejects(lookup('EmailTemplateService').reset(brands[0].id, templateId, version(initial)), {
        code: 'REVISION_CONFLICT',
      });
    });

    it('rejects stale tokens from a previous override lifetime after reset and recreate', async function () {
      const original = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Original'));
      await lookup('EmailTemplateService').reset(brands[0].id, templateId, version(original));
      const replacement = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Replacement'));
      assert.equal(replacement.revision, original.revision + 2);
      assert.notEqual(replacement.id, original.id);
      await assert.rejects(lookup('EmailTemplateService').update(brands[0].id, templateId, content('Stale'), version(original)), {
        code: 'REVISION_CONFLICT',
      });
      await assert.rejects(lookup('EmailTemplateService').reset(brands[0].id, templateId, version(original)), {
        code: 'REVISION_CONFLICT',
      });
      assert.equal((await render(brands[0].id)).subject, 'Replacement Reader');
    });

    it('allows only one winner when reset races an edit of the same revision', async function () {
      const initial = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Initial'));
      const writes = await Promise.allSettled([
        lookup('EmailTemplateService').update(brands[0].id, templateId, content('Edited'), version(initial)),
        lookup('EmailTemplateService').reset(brands[0].id, templateId, version(initial)),
      ]);
      assert.equal(writes.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = writes.find(result => result.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rejected.reason.code, 'REVISION_CONFLICT');
    });

    it('makes concurrent create/upsert a conflict instead of duplicating or overwriting', async function () {
      const creates = await Promise.allSettled([
        lookup('EmailTemplateService').upsert(brands[0].id, templateId, content('First'), null),
        lookup('EmailTemplateService').upsert(brands[0].id, templateId, content('Second'), null),
      ]);
      assert.equal(creates.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = creates.find(result => result.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rejected.reason.code, 'REVISION_CONFLICT');
      assert.equal(await db.collection('emailtemplate').countDocuments({ brandId: brands[0].id, templateId }), 1);
    });

    it('surfaces corrupt stored content rather than rendering the supplied default', async function () {
      await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Initial'));
      await db
        .collection('emailtemplate')
        .updateOne({ brandId: brands[0].id, templateId }, { $set: { body: '{{#if broken}}' } });
      const result = await render(brands[0].id);
      assert.equal(result.status, 500);
      assert.equal(result.ex.code, 'INVALID_TEMPLATE');
    });

    it('validates persisted expressions at save/render and reports invalid overrides per brand after configuration changes', async function () {
      await assert.rejects(
        lookup('EmailTemplateService').create(brands[0].id, templateId, { ...content('Invalid'), body: '{{unknownRoot}}' }),
        { code: 'INVALID_TEMPLATE' }
      );
      const a = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('A'));
      await lookup('EmailTemplateService').create(brands[1].id, templateId, content('B'));
      await assert.rejects(
        lookup('EmailTemplateService').update(
          brands[0].id,
          templateId,
          { ...content('Invalid'), subject: '{{unknownHelper oid}}' },
          version(a)
        ),
        { code: 'INVALID_TEMPLATE' }
      );
      const settings = current().config.emailnotification.settings;
      try {
        current().config.emailnotification.settings = { ...settings, additionalContextRoots: ['hookDisplay'] };
        const updated = await lookup('EmailTemplateService').update(
          brands[0].id,
          templateId,
          { ...content('A'), body: 'First line\n{{hookDisplay.name}}' },
          version(a)
        );
        assert.deepEqual(await lookup('EmailTemplateService').reportInvalidOverrides(brands[0].id), []);
        current().config.emailnotification.settings = { ...settings, additionalContextRoots: [] };
        const report = await lookup('EmailTemplateService').reportInvalidOverrides(brands[0].id);
        assert.equal(report.length, 1);
        assert.equal(report[0].id, updated.id);
        assert.equal(report[0].revision, updated.revision);
        assert.equal(report[0].code, 'INVALID_TEMPLATE');
        assert.deepEqual(report[0].diagnostic, { field: 'body', reason: 'UNKNOWN_CONTEXT_ROOT', line: 2, column: 3 });
        assert.ok(!Object.hasOwn(report[0], 'body'));
        assert.deepEqual(await lookup('EmailTemplateService').reportInvalidOverrides(brands[1].id), []);
        const failed = await render(brands[0].id);
        assert.equal(failed.status, 500);
        assert.equal(failed.ex.code, 'INVALID_TEMPLATE');
        assert.equal((await render(brands[1].id)).status, 200);
        // Simulate a legacy/raw writer bypassing the service's current validation.
        await db
          .collection('emailtemplate')
          .updateOne({ brandId: brands[0].id, templateId }, { $set: { body: '{{> forbiddenPartial}}' } });
        const partial = (await lookup('EmailTemplateService').reportInvalidOverrides(brands[0].id))[0];
        assert.equal(partial.diagnostic.reason, 'UNSUPPORTED_CONSTRUCT');
        assert.ok(!partial.message.includes('forbiddenPartial'));
      } finally {
        current().config.emailnotification.settings = settings;
      }
    });

    it('rejects invalid tenant IDs, unknown templates and strict render failures', async function () {
      await assert.rejects(lookup('EmailTemplateService').get('000000000000000000000000', templateId), { code: 'UNKNOWN_BRAND' });
      await assert.rejects(lookup('EmailTemplateService').create(brands[0].id, 'unknown-stage1-email', content('Initial')), {
        code: 'UNKNOWN_TEMPLATE',
      });
      await lookup('EmailTemplateService').create(brands[0].id, templateId, {
        ...content('Initial'),
        subject: '{{record.metadata.missing}}',
      });
      const result = await render(brands[0].id);
      assert.equal(result.status, 500);
      assert.equal(result.ex.code, 'RENDER_FAILED');
    });

    it('restricts config exposure through the lifted renderer and persisted body/subject overrides', async function () {
      const settings = current().config.emailnotification.settings;
      const probe = 'emailRenderContextProbe';
      const config = current().config as any;
      const previousProbe = config[probe];
      const restrictedId = 'stage2RestrictedContext';
      const attack = '{{sailsConfig.emailRenderContextProbe.secret}}';
      try {
        config[probe] = { secret: 'INTEGRATION-EMAIL-CONFIG-SECRET', label: 'Public label' };
        current().config.emailnotification.settings = { ...settings, exposedConfigPaths: [`${probe}.label`] };
        writeFileSync(join(directory, `${restrictedId}.hbs`), '{{{json sailsConfig}}}|{{portal.appUrl}}');
        current().config.emailnotification.templates[restrictedId] = { subject: '{{portal.appUrl}}', template: restrictedId };
        const data = { sailsConfig: current().config };
        const context = { brandId: brands[0].id };
        const supplied = (await firstValueFrom(lookup('EmailService').buildFromTemplate(restrictedId, data, context))) as any;
        assert.equal(supplied.status, 200);
        assert.equal(
          supplied.body,
          `${JSON.stringify({ appUrl: current().config.appUrl, [probe]: { label: 'Public label' } })}|${current().config.appUrl}`
        );
        assert.equal(supplied.subject, current().config.appUrl);
        for (const field of ['to', 'cc', 'bcc', 'from']) {
          assert.throws(() => lookup('EmailService').evaluateProperties({ [field]: attack }, {}, data, context));
        }
        const renderRestricted = () =>
          firstValueFrom(lookup('EmailService').buildFromTemplate(restrictedId, data, context)) as Promise<any>;
        const created = await lookup('EmailTemplateService').create(brands[0].id, restrictedId, {
          subject: 'Safe subject',
          body: attack,
          format: 'text',
        });
        assert.equal((await renderRestricted()).status, 500);
        await lookup('EmailTemplateService').update(
          brands[0].id,
          restrictedId,
          { subject: attack, body: 'Safe body', format: 'text' },
          version(created)
        );
        assert.equal((await renderRestricted()).status, 500);
        const callerSubject = (await firstValueFrom(
          lookup('EmailService').buildFromTemplate(restrictedId, data, { ...context, subject: attack })
        )) as any;
        assert.equal(callerSubject.status, 500);
      } finally {
        current().config.emailnotification.settings = settings;
        delete current().config.emailnotification.templates[restrictedId];
        if (previousProbe === undefined) delete config[probe];
        else config[probe] = previousProbe;
      }
    });
    describe('stage 3 draft/publication lifecycle on native Mongo', function () {
      const actor = { id: 'admin-test', name: 'Admin Test' };
      const draft = (brandId: string) =>
        lookup('EmailTemplateAdminService').saveDraft(brandId, templateId, content('Draft') as any, null, actor);
      const onlyOneWinner = (results: PromiseSettledResult<any>[]) => {
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(
          (results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code,
          'REVISION_CONFLICT'
        );
      };

      it('checks draft/history uniqueness and admits one of two concurrent publishes', async function () {
        for (const model of ['emailtemplatedraft', 'emailtemplatehistory']) {
          const indexes = await db.collection(model).indexes();
          assert.ok(indexes.some((index: any) => index.unique && index.key.brandId === 1 && index.key.templateId === 1));
        }
        const saved = await draft(brands[0].id);
        onlyOneWinner(
          await Promise.allSettled([
            lookup('EmailTemplateAdminService').publish(brands[0].id, templateId, saved.draft.draftRevision, null, actor),
            lookup('EmailTemplateAdminService').publish(brands[0].id, templateId, saved.draft.draftRevision, null, actor),
          ])
        );
        assert.equal((await lookup('EmailTemplateAdminService').listHistory(brands[0].id, templateId)).length, 1);
        assert.equal((await render(brands[0].id)).subject, 'Draft Reader');
      });

      it('checks the permanent head index and fences delayed first-use reservation after pruning/reset', async function () {
        const indexes = await db.collection('emailtemplatelifecyclehead').indexes();
        assert.ok(indexes.some((index: any) => index.unique && index.key.brandId === 1 && index.key.templateId === 1));
        const settings = current().config.emailnotification.settings;
        current().config.emailnotification.settings = { ...settings, historyMaxVersions: 1 };
        try {
          const delayed = lifecycle();
          const repository = getEmailRepository(current().owner);
          const reserve = repository.reserve.bind(repository);
          let paused = false;
          sinon.stub(repository, 'reserve').callsFake(async (...args) => {
            if (!paused) {
              paused = true;
              const winner = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Winner'));
              await lookup('EmailTemplateService').reset(brands[0].id, templateId, version(winner));
              assert.deepEqual((await lookup('EmailTemplateAdminService').listHistory(brands[0].id, templateId)).map(row => row.version), [2]);
            }
            return reserve(...args);
          });
          await assert.rejects(delayed.create(brands[0].id, templateId, content('Delayed') as any), { code: 'REVISION_CONFLICT' });
          assert.equal(await lookup('EmailTemplateService').get(brands[0].id, templateId), null);
          assert.equal((await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Next'))).revision, 3);
        } finally { current().config.emailnotification.settings = settings; }
      });

      it('protects live v2 history from the delayed v1 pruner while v3 is incomplete', async function () {
        const settings = current().config.emailnotification.settings;
        current().config.emailnotification.settings = { ...settings, historyMaxVersions: 1 };
        try {
          const service = lifecycle();
          let held = 0;
          sinon.stub(service as any, 'pruneHistory').callsFake(async (_b: string, _t: string, v: number) => { held = v; });
          const one = await service.create(brands[0].id, templateId, content('One') as any);
          const two = await lookup('EmailTemplateService').update(brands[0].id, templateId, content('Two'), version(one));
          const failing = lifecycle();
          sinon.stub(failing as any, 'applyHistory').rejects(new Error('failed live write'));
          await assert.rejects(failing.update(brands[0].id, templateId, content('Three') as any, version(two)));
          await (lifecycle() as any).pruneHistory(brands[0].id, templateId, held);
          const history = await lookup('EmailTemplateAdminService').listHistory(brands[0].id, templateId);
          assert.ok(history.some(row => row.version === 2 && row.live));
          assert.ok(history.some(row => row.version === 3 && !row.applied));
          assert.equal((await render(brands[0].id)).subject, 'Two Reader');
        } finally { current().config.emailnotification.settings = settings; }
      });

      it('reconciles Mongo create/update/reset failures and permanently consumes rolled-back versions', async function () {
        const service = lifecycle();
        const originalApply = (service as any).applyHistory.bind(service);
        const write = sinon.stub(service as any, 'applyHistory').rejects(new Error('failed create'));
        const brandId = brands[0].id;
        const recover = (expectedVersion: number, action: 'complete' | 'rollback') =>
          lookup('EmailTemplateService').reconcileTransition(brandId, templateId, { expectedVersion, action, writersQuiesced: true, actor });
        await assert.rejects(service.create(brandId, templateId, content('Create') as any));
        assert.equal((await lookup('EmailTemplateService').reconcileTransition(brandId, templateId)).pendingVersion, 1);
        assert.equal((await recover(1, 'complete')).outcome, 'completed');
        const one = await lookup('EmailTemplateService').get(brandId, templateId);
        await assert.rejects(service.update(brandId, templateId, content('Unapplied') as any, version(one)));
        assert.equal((await recover(2, 'rollback')).outcome, 'rolled-back');
        assert.equal((await lookup('EmailTemplateAdminService').getHistoryVersion(brandId, templateId, 2)).applied, false);
        const three = await lookup('EmailTemplateService').update(brandId, templateId, content('Three'), version(one));
        assert.equal(three.revision, 3);
        await assert.rejects(service.reset(brandId, templateId, version(three)));
        assert.equal((await recover(4, 'complete')).outcome, 'completed');
        assert.equal(await lookup('EmailTemplateService').get(brandId, templateId), null);
        assert.equal((await lookup('EmailTemplateService').create(brandId, templateId, content('Five'))).revision, 5);
        // A real write followed by an ambiguous acknowledgement is completed, even if rollback is requested.
        write.callsFake(async (...args: any[]) => { await originalApply(...args); throw new Error('lost acknowledgement'); });
        const five = await lookup('EmailTemplateService').get(brandId, templateId);
        await assert.rejects(service.reset(brandId, templateId, version(five)));
        assert.equal((await recover(6, 'rollback')).outcome, 'completed');
        assert.deepEqual(await lookup('EmailTemplateService').reportInconsistencies(brandId), []);
        const evidence = await db.collection('emailtemplatereconciliation').find({ brandId, templateId }).toArray();
        assert.equal(evidence.length, 4);
        assert.ok(evidence.every(row => !Object.hasOwn(row, 'subject') && !Object.hasOwn(row, 'body')));
      });

      it('recovers a real head reservation whose history insert failed without reusing its version', async function () {
        const service = lifecycle();
        const brandId = brands[0].id;
        sinon.stub(getEmailRepository(current().owner), 'appendHistory').callThrough().onFirstCall().rejects(new Error('history insert failed'));
        await assert.rejects(service.create(brandId, templateId, content('Missing history') as any), { code: 'PERSISTENCE' });
        const inspection = await lookup('EmailTemplateService').reconcileTransition(brandId, templateId);
        assert.equal(inspection.historyPresent, false);
        assert.equal((await lookup('EmailTemplateAdminService').getEditorState(brandId, templateId)).latestVersion, 1);
        const options = { expectedVersion: 1, writersQuiesced: true, actor };
        await assert.rejects(lookup('EmailTemplateService').reconcileTransition(brandId, templateId, { ...options, action: 'complete' }), { code: 'INCOMPLETE_TRANSITION' });
        await lookup('EmailTemplateService').reconcileTransition(brandId, templateId, { ...options, action: 'rollback' });
        assert.equal((await lookup('EmailTemplateService').create(brandId, templateId, content('Next'))).revision, 2);
      });

      it('finalizes an ambiguously acknowledged Mongo publication and cleans only its published draft', async function () {
        const service = editor();
        const brandId = brands[0].id;
        const saved = await draft(brandId);
        const apply = (service as any).applyHistory.bind(service);
        sinon.stub(service as any, 'applyHistory').callsFake(async (...args: any[]) => {
          await apply(...args);
          throw new Error('ambiguous live acknowledgement');
        });
        await assert.rejects(service.publish(brandId, templateId, saved.draft.draftRevision, null, actor));
        const result = await lookup('EmailTemplateService').reconcileTransition(brandId, templateId, {
          action: 'rollback', expectedVersion: 1, writersQuiesced: true, actor,
        });
        assert.equal(result.outcome, 'completed');
        assert.equal(result.draftRetained, false);
        assert.equal((await lookup('EmailTemplateAdminService').getEditorState(brandId, templateId)).draft, null);
        assert.deepEqual(await lookup('EmailTemplateService').reportInconsistencies(brandId), []);
      });

      it('derives a headless failed-create baseline from the last applied reset', async function () {
        const service = lifecycle();
        const brandId = brands[0].id;
        const one = await lookup('EmailTemplateService').create(brandId, templateId, content('One'));
        await lookup('EmailTemplateService').reset(brandId, templateId, version(one));
        sinon.stub(service as any, 'applyHistory').rejects(new Error('failed create'));
        await assert.rejects(service.create(brandId, templateId, content('Three') as any));
        await db.collection('emailtemplatelifecyclehead').deleteMany({ brandId, templateId });
        const inspection = await lookup('EmailTemplateService').reconcileTransition(brandId, templateId);
        assert.equal(inspection.committedVersion, 2);
        await lookup('EmailTemplateService').reconcileTransition(brandId, templateId, {
          action: 'rollback', expectedVersion: 3, writersQuiesced: true, actor,
        });
        assert.equal((await lookup('EmailTemplateAdminService').getHistoryVersion(brandId, templateId, 2)).live, true);
        assert.equal((await lookup('EmailTemplateService').create(brandId, templateId, content('Four'))).revision, 4);
      });

      it('bootstraps legacy live rows without history safely under concurrent first use', async function () {
        const brandId = brands[0].id;
        const { insertedId } = await db.collection('emailtemplate').insertOne({
          uid: JSON.stringify([brandId, templateId]), brandId, templateId, ...content('Legacy'), revision: 12,
          createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z',
        });
        const legacy = { id: insertedId.toHexString(), revision: 12 };
        onlyOneWinner(await Promise.allSettled([
          lookup('EmailTemplateService').update(brandId, templateId, content('First'), version(legacy)),
          lookup('EmailTemplateService').update(brandId, templateId, content('Second'), version(legacy)),
        ]));
        assert.equal((await lookup('EmailTemplateService').get(brandId, templateId)).revision, 13);
      });

      it('admits exactly one live transition when publish races reset', async function () {
        const first = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Live'));
        const saved = await draft(brands[0].id);
        onlyOneWinner(
          await Promise.allSettled([
            lookup('EmailTemplateAdminService').publish(brands[0].id, templateId, saved.draft.draftRevision, version(first), actor),
            lookup('EmailTemplateAdminService').resetToDefault(brands[0].id, templateId, version(first), actor),
          ])
        );
        assert.equal((await lookup('EmailTemplateAdminService').listHistory(brands[0].id, templateId)).length, 2);
        assert.deepEqual(await lookup('EmailTemplateService').reportInconsistencies(brands[0].id), []);
      });

      it('retains a newer draft saved after history reservation but before publication cleanup', async function () {
        const service = editor();
        const saved = await draft(brands[0].id);
        const repository = getEmailRepository(current().owner);
        const insert = repository.appendHistory.bind(repository);
        sinon.stub(repository, 'appendHistory').callsFake(async row => {
          const result = await insert(row);
          await lookup('EmailTemplateAdminService').saveDraft(
            brands[0].id,
            templateId,
            content('Autosaved') as any,
            saved.draft.draftRevision,
            actor
          );
          return result;
        });
        const result = await service.publish(brands[0].id, templateId, saved.draft.draftRevision, null, actor);
        assert.equal(result.draftRetained, true);
        assert.equal(result.state.draft.subject, 'Autosaved {{name}}');
        assert.equal((await render(brands[0].id)).subject, 'Draft Reader');
      });

      it('rejects a stale live token with the current live revision and actor', async function () {
        const first = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('First'));
        const saved = await draft(brands[0].id);
        const current = await lookup('EmailTemplateAdminService').publish(
          brands[0].id,
          templateId,
          saved.draft.draftRevision,
          version(first),
          actor
        );
        await assert.rejects(
          lookup('EmailTemplateAdminService').resetToDefault(brands[0].id, templateId, version(first), actor),
          (error: any) => {
            assert.deepEqual(error.current.live.token, current.state.live.token);
            assert.equal(error.current.live.updatedByName, actor.name);
            return error.code === 'REVISION_CONFLICT';
          }
        );
      });

      it('reports the history-first failure without changing the next send or permitting another live transition', async function () {
        const first = await lookup('EmailTemplateService').create(brands[0].id, templateId, content('Previous'));
        const saved = await draft(brands[0].id);
        const service = editor();
        sinon.stub(getEmailRepository(current().owner), 'replaceLive').rejects(new Error('Simulated after-history failure'));
        await assert.rejects(
          service.publish(brands[0].id, templateId, saved.draft.draftRevision, version(first), actor),
          { code: 'PERSISTENCE' }
        );
        assert.equal((await render(brands[0].id)).body, 'Previous body Reader');
        assert.deepEqual(await lookup('EmailTemplateService').reportInconsistencies(brands[0].id), [
          { templateId, code: 'INCOMPLETE_LIVE_TRANSITION', version: 2 },
        ]);
        await assert.rejects(
          lookup('EmailTemplateAdminService').publish(brands[0].id, templateId, saved.draft.draftRevision, version(first), actor),
          { code: 'REVISION_CONFLICT' }
        );
      });

      it('isolates live/draft/history and record preview by brand with no record existence oracle', async function () {
        const saved = await draft(brands[0].id);
        const result = await lookup('EmailTemplateAdminService').publish(
          brands[0].id,
          templateId,
          saved.draft.draftRevision,
          null,
          actor
        );
        assert.equal((await lookup('EmailTemplateAdminService').getEditorState(brands[1].id, templateId)).live, null);
        assert.deepEqual(await lookup('EmailTemplateAdminService').listHistory(brands[1].id, templateId), []);
        await assert.rejects(
          lookup('EmailTemplateAdminService').resetToDefault(brands[1].id, templateId, result.state.live.token, actor),
          { code: 'REVISION_CONFLICT' }
        );
        const get = sinon.stub(lookup('RecordsService'), 'getMeta');
        get.onFirstCall().resolves({ metadata: { title: 'Private' }, metaMetadata: { brandId: brands[1].id } } as any);
        get.onSecondCall().rejects(new Error('Missing record'));
        const failures = [];
        for (const oid of ['foreign', 'missing']) {
          try {
            await lookup('EmailTemplateAdminService').previewContextFromRecord(brands[0].id, oid, { roles: [] } as any, templateId);
          } catch (error) {
            failures.push({ code: error.code, message: error.message });
          }
        }
        assert.equal(failures.length, 2);
        assert.equal(get.callCount, 2);
        assert.deepEqual(failures[0], failures[1]);
      });

      it('never creates a mail transport from draft/validate/preview/publish/reset/history/restore', async function () {
        const transport = sinon.stub(nodemailer, 'createTransport').throws(new Error('Unexpected mail transport'));
        const saved = await draft(brands[0].id);
        await lookup('EmailTemplateAdminService').preview(brands[0].id, templateId, content('Preview') as any, '{"name":"Reader"}');
        lookup('EmailTemplateAdminService').validate(content('Valid') as any);
        const published = await lookup('EmailTemplateAdminService').publish(
          brands[0].id,
          templateId,
          saved.draft.draftRevision,
          null,
          actor
        );
        await lookup('EmailTemplateAdminService').resetToDefault(brands[0].id, templateId, published.state.live.token, actor);
        await lookup('EmailTemplateAdminService').listHistory(brands[0].id, templateId);
        await lookup('EmailTemplateAdminService').restoreToDraft(brands[0].id, templateId, 1, null, actor);
        assert.equal(transport.callCount, 0);
      });
    });

  });

  after(async function () {
    await release(
      async () => { if (captured) current().config.emailnotification.settings = previousSettings; },
      async () => { if (captured) current().config.emailnotification.templates = previousTemplates; },
      async () => {
        if (brands) await db.collection('brandingconfig').deleteMany({ name: { $in: brands.map(brand => brand.name) } });
      },
      async () => { if (directory) rmSync(directory, { recursive: true, force: true }); }
    );
  });

  describe('stage 3 HTTP/session security', function () {
    const templateId = 'test';
    let ownsTemplate = false;
    let profile: any;
    afterEach(() => { sinon.restore(); });
    let adminAgent: any;
    let researcherAgent: any;
    let anonymousAgent: any;
    let csrf: string;
    let researcherCsrf: string;
    let researcherId: string;
    const prefix = '/default/rdmp/app/email-templates';
    const recordIds = ['allowed', 'foreign', 'denied'].map(kind => `email-preview-${kind}-${Date.now()}`);
    const routeCases = [
      ['get', '/catalogue'],
      ['get', '/schema-targets'],
      ['get', '/preview-frame/missing'],
      ['get', '/context-schema?recordType=rdmp'],
      ['get', `/templates/${templateId}`],
      ['put', `/templates/${templateId}/draft`],
      ['delete', `/templates/${templateId}/draft`],
      ['post', `/templates/${templateId}/draft/from-default`],
      ['post', `/templates/${templateId}/validate`],
      ['post', `/templates/${templateId}/preview`],
      ['get', '/preview-records?q=x'],
      ['get', '/preview-records/missing/context'],
      ['post', `/templates/${templateId}/publish`],
      ['post', `/templates/${templateId}/reset`],
      ['get', `/templates/${templateId}/history`],
      ['get', `/templates/${templateId}/history/1`],
      ['post', `/templates/${templateId}/history/1/restore`],
    ];
    // The page follows the portal's normal sign-in chain (checkAuth before emailTemplateAdmin).
    const pagePath = '/default/rdmp/admin/email-templates';
    const request = (agent: any, method: string, path: string, token?: string) => {
      const target = path.startsWith('/default/') ? path : `${prefix}${path}`;
      const result = agent[method](target).set('X-Source', 'jsclient').set('Accept', 'application/json');
      if (token) result.set('X-CSRF-Token', token);
      return result;
    };
    before(async function () {
      const app = current().server;
      current().config.emailnotification.settings = previousSettings;
      current().config.emailnotification.templates = previousTemplates;
      const brandId = lookup('BrandingService').getDefault().id;
      for (const name of collections)
        assert.equal(await db.collection(name).countDocuments({ brandId, templateId }), 0, name);
      assert.equal(await db.collection<{ _id: string }>('emailtemplatedraftrevision')
        .countDocuments({ _id: JSON.stringify([brandId, templateId]) }), 0);
      ownsTemplate = true;
      adminAgent = supertest.agent(app);
      researcherAgent = supertest.agent(app);
      anonymousAgent = supertest.agent(app);
      profile = await authenticate(adminAgent, await administrator());
      csrf = await csrfToken(adminAgent);
      const brand = lookup('BrandingService').getDefault();
      const username = `email-preview-reader-${Date.now()}`;
      const user = await createResearcher(username, 'Preview Reader', `${username}@example.edu`, 'RBTest123!');
      researcherId = String(user.id);
      await firstValueFrom(lookup('UsersService').updateUserRoles(user.id, lookup('RolesService').getRoleIds(brand.roles, ['Researcher'])));
      await authenticate(researcherAgent, { username, password: 'RBTest123!', role: 'Researcher', id: researcherId });
      researcherCsrf = await csrfToken(researcherAgent);
      const records = (await prismaDatabase(current().owner, 'redboxStorage')).orm.record;
      for (const [index, redboxOid] of recordIds.entries()) {
        await records.create({
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            redboxOid,
            metadata: { title: index === 0 ? 'Accessible preview title' : 'PRIVATE RECORD TITLE' },
            metaMetadata: { brandId: index === 1 ? brands[1].id : brand.id, type: 'rdmp', secret: 'PRIVATE INTERNALS' },
            authorization: { view: index === 2 ? [] : [profile.username], edit: [], viewRoles: [], editRoles: [] },
        });
      }
    });
    after(async function () {
      await release(closeSessions, () => removeResearcher(researcherId), async () => {
        const records = (await prismaDatabase(current().owner, 'redboxStorage')).orm.record;
        const rows = await records.where(prismaModelFilter({ redboxOid: { $in: recordIds } })).all().toArray();
        for (const row of rows) await records.where(prismaModelFilter({ _id: row._id })).delete();
      }, async () => {
        if (!ownsTemplate) return;
        const brand = lookup('BrandingService').getDefault();
        for (const model of collections)
          await db.collection(model).deleteMany({ brandId: brand.id, templateId });
        await db.collection<{ _id: string }>('emailtemplatedraftrevision').deleteOne({ _id: JSON.stringify([brand.id, templateId]) });
      });
    });

    it('checks schema validation with the signed-in profile and rejects mismatched scope', async function () {
      const brand = lookup('BrandingService').getDefault();
      const caller = { brand, portal: 'rdmp', user: profile };
      const scope = { brand, portal: 'rdmp', caller };
      const body = () => ({ content: { ...content('Invalid'), body: '{{unknownRoot}}' } });
      const advice = await current().emailSchema.validate(scope, templateId, body);
      assert.equal(advice.blocking, true);
      assert.equal(advice.diagnostics[0].reason, 'UNKNOWN_CONTEXT_ROOT');
      await assert.rejects(current().emailSchema.validate({ ...scope, caller: { ...caller, brand: brands[1] } },
        templateId, body), { code: 'FORBIDDEN' });
    });
    it('serves the authorized admin page shell and expected Angular bundle names', async function () {
      const response = await adminAgent.get('/default/rdmp/admin/email-templates').set('Accept', 'text/html').expect(200);
      assert.ok(response.text.includes('<email-templates-root'));
      assert.ok(response.text.includes('/angular/email-templates/browser/main'));
      assert.ok(response.text.includes('data-base-url="/default/rdmp/app/email-templates"'));
    });

    it('returns 403 for anonymous and researcher users on every page/API route', async function () {
      for (const [agent, token] of [
        [anonymousAgent, undefined],
        [researcherAgent, researcherCsrf],
      ]) {
        // When CSRF is enabled, anonymous requests use a valid token so authorization is the rejection being tested.
        const anonymousToken = agent === anonymousAgent ? await csrfToken(agent) : token;
        for (const [method, path] of routeCases) {
          const response = await request(agent, method, path, anonymousToken).send({});
          assert.equal(response.status, 403, `${method} ${path}: ${response.status}`);
          assert.equal(response.body.error.code, 'FORBIDDEN');
        }
        const page = await request(agent, 'get', pagePath, anonymousToken).send({});
        assert.equal(page.status, 403, `page: ${page.status}`);
        assert.ok(!page.text.includes('<email-templates-root'));
      }
      const signedOut = await anonymousAgent.get(pagePath).set('Accept', 'text/html').expect(302);
      assert.match(signedOut.headers.location, /\/default\/rdmp\/user\/login$/);
    });

    it('denies a foreign route brand on every endpoint and ignores body/query brand and actor identifiers', async function () {
      for (const [method, path] of routeCases) {
        const target = path.startsWith('/default/')
          ? path.replace('/default/', `/${brands[1].name}/`)
          : `/${brands[1].name}/rdmp/app/email-templates${path}`;
        const response = await adminAgent[method](target)
          .set('X-CSRF-Token', csrf ?? '')
          .set('X-Source', 'jsclient')
          .send({});
        assert.equal(response.status, 403, `${method} ${target}`);
      }
      // A foreign brand on the page route is rejected by the standard branding policies before the admin check.
      const foreignPage = await adminAgent.get(pagePath.replace('/default/', `/${brands[1].name}/`)).set('Accept', 'text/html');
      assert.ok([403, 404].includes(foreignPage.status), `page: ${foreignPage.status}`);
      assert.ok(!foreignPage.text.includes('<email-templates-root'));
      const result = await request(adminAgent, 'put', `/templates/${templateId}/draft?brandId=${brands[1].id}`, csrf)
        .send({
          content: content('Route scoped'),
          expectedDraftRevision: null,
          brandId: brands[1].id,
          branding: brands[1].name,
          actor: { id: 'forged', name: 'Forged Actor' },
        })
        .expect(200);
      const actorName = profile.displayName ?? (typeof profile.name === 'string' ? profile.name :
        [profile.name?.givenName, profile.name?.familyName].filter(Boolean).join(' '));
      assert.ok(actorName && actorName !== 'Forged Actor');
      assert.equal(result.body.draft.updatedByName, actorName);
      const defaultBrandId = lookup('BrandingService').getDefault().id;
      assert.ok(await getEmailRepository(current().owner).draft({ brandId: defaultBrandId, templateId }));
      assert.equal(await getEmailRepository(current().owner).draft({ brandId: brands[1].id, templateId }), null);
      await request(adminAgent, 'delete', `/templates/${templateId}/draft`, csrf)
        .send({ expectedDraftRevision: result.body.draft.draftRevision })
        .expect(200);
    });

    it('returns one record-unavailable response for wrong-brand, denied, and missing records, and curates permitted context', async function () {
      const responses = [];
      for (const oid of [recordIds[1], recordIds[2], 'email-preview-does-not-exist']) {
        const response = await request(
          adminAgent,
          'get',
          `/preview-records/${oid}/context?templateId=${templateId}`,
          csrf
        ).expect(403);
        responses.push(response.body);
      }
      assert.deepEqual(responses[0], responses[1]);
      assert.deepEqual(responses[0], responses[2]);
      const response = await request(
        adminAgent,
        'get',
        `/preview-records/${recordIds[0]}/context?templateId=${templateId}`,
        csrf
      ).expect(200);
      assert.equal(response.body.context.record.metadata.title, 'Accessible preview title');
      assert.equal(response.body.context.record.authorization, undefined);
      assert.ok(!JSON.stringify(response.body).includes('PRIVATE INTERNALS'));
      const search = await request(adminAgent, 'get', `/preview-records?q=${recordIds[0]}`, csrf).expect(200);
      assert.ok(search.body.records.some((record: any) => record.oid === recordIds[0]));
      assert.ok(!JSON.stringify(search.body).includes('PRIVATE RECORD TITLE'));
    });

    it('supports drafts, preview, publish, conflict, history, reset, and restore without any transport call', async function () {
      const transport = sinon.stub(nodemailer, 'createTransport').throws(new Error('Unexpected mail transport'));
      const saved = await request(adminAgent, 'post', `/templates/${templateId}/draft/from-default`, csrf)
        .send({ expectedDraftRevision: null })
        .expect(200);
      const preview = await request(adminAgent, 'post', `/templates/${templateId}/preview`, csrf)
        .send({
          content: {
            subject: '{{name}}',
            body: '<script>PRIVATE()</script><p onclick="PRIVATE()">Safe</p>',
            format: 'html',
          },
          context: '{"name":"Reader","sails":{"secret":"PRIVATE"}}',
        })
        .expect(200);
      assert.equal(preview.body.subject, 'Reader');
      assert.equal(preview.body.html, '<p>Safe</p>');
      assert.ok(!JSON.stringify(preview.body.sanitiserRemovals).includes('PRIVATE'));
      const invalid = await request(adminAgent, 'post', `/templates/${templateId}/validate`, csrf)
        .send({ content: { ...content('Invalid'), body: 'PRIVATE\n{{unknownRoot}}' } })
        .expect(400);
      assert.equal(invalid.body.diagnostics[0].reason, 'UNKNOWN_CONTEXT_ROOT');
      assert.ok(!JSON.stringify(invalid.body).includes('PRIVATE'));
      const published = await request(adminAgent, 'post', `/templates/${templateId}/publish`, csrf)
        .send({ expectedDraftRevision: saved.body.draft.draftRevision, expectedLiveToken: null })
        .expect(200);
      const history = await request(adminAgent, 'get', `/templates/${templateId}/history`, csrf).expect(200);
      const currentVersion = published.body.state.live.token.revision;
      assert.equal(history.body.versions[0].version, currentVersion);
      const stale = await request(adminAgent, 'post', `/templates/${templateId}/publish`, csrf)
        .send({ expectedDraftRevision: saved.body.draft.draftRevision, expectedLiveToken: null })
        .expect(409);
      assert.equal(stale.body.current.live.token.revision, currentVersion);
      assert.ok(stale.body.current.live.updatedByName);
      await request(adminAgent, 'post', `/templates/${templateId}/reset`, csrf)
        .send({ expectedLiveToken: published.body.state.live.token })
        .expect(200);
      const restored = await request(
        adminAgent,
        'post',
        `/templates/${templateId}/history/${currentVersion}/restore`,
        csrf
      )
        .send({ expectedDraftRevision: null })
        .expect(200);
      await request(adminAgent, 'delete', `/templates/${templateId}/draft`, csrf)
        .send({ expectedDraftRevision: restored.body.draft.draftRevision })
        .expect(200);
      assert.equal(transport.callCount, 0);
    });

    it('rejects mutating requests without CSRF when the test deployment enables it', async function () {
      assert.ok(csrf, 'The signed-in session must have CSRF protection');
      const response = await request(adminAgent, 'post', `/templates/${templateId}/validate`)
        .send({ content: content('Valid') })
        .expect(403);
      assert.ok(!JSON.stringify(response.body).includes('Valid body'));
    });
  });
});
