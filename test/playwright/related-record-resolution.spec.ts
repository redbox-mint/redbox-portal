import { expect, test, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { createAuthenticatedContext, loginWithCsrf } from './fixtures/auth';
import { installExternalAssetStubs } from './fixtures/stubs';
import { PortalApi, ResourceLedger } from './fixtures/resources';
import { findUser, trackUser } from './helpers/users';
import { relatedPdfProof } from './related-record-pdf';

const prefix = '/default/rdmp';
const resources = new ResourceLedger();
const administrator = resources.name('related', 'admin');
const librarian = resources.name('related', 'librarian');
const password = 'Related-' + randomUUID();
const refresh = '**/record/relatedMetadata/resolve';
const aData = { title: 'Activity A', startDate: '2026-02-01', endDate: '2026-03-01' };
const bData = { title: 'Activity B', startDate: '2025-02-01', endDate: '2025-03-01' };

// Native fixture insertion mirrors RR-19. Never connect to the development datastore.
// The mounted Compose runner resolves `mongodb` on its isolated test network.
test.describe('Related record resolution (RR-20)', () => {
  // Each login owns a new session; reusing admin's cookie would change bootstrap's session.
  test.use({ storageState: { cookies: [], origins: [] } });
  test.describe.configure({ mode: 'default' });
  let mongo: MongoClient;
  let a: string, b: string, p: string;
  const ids: string[] = [];

  let administratorSession: Awaited<ReturnType<typeof createAuthenticatedContext>>;
  let pdfToken: string;
  test.beforeAll(async ({ browser }) => {
    administratorSession = await createAuthenticatedContext(browser);
    const api = new PortalApi(administratorSession.context.request, administratorSession.csrfToken);
    mongo = await new MongoClient(process.env.RR20_MONGO_URL ?? 'mongodb://mongodb:27017').connect();
    for (const [username, roles] of [
      [administrator, ['Admin', 'Librarians', 'Researcher']],
      [librarian, ['Librarians']],
    ] as const) {
      const response = await api.mutate('post', 'admin/users/newUser', {
        username,
        details: { name: username, email: username + '@example.invalid', password, roles },
      });
      expect(response.ok()).toBeTruthy();
      const user = await findUser(api.request, username);
      trackUser(api, resources, user);
      if (username === administrator) {
        const issued = await api.mutate('post', 'admin/users/genKey', { userid: user.id });
        expect(issued.ok()).toBeTruthy();
        const body = await issued.json();
        expect(body.status).toBe(true);
        pdfToken = body.message;
        resources.track({
          kind: 'pdf-user-key',
          id: user.id,
          cleanup: async () => {
            const response = await api.mutate('post', 'admin/users/revokeKey', { userid: user.id });
            expect(response.ok()).toBeTruthy();
          },
        });
      }
    }
  });

  test.beforeEach(async () => {
    const brand = await mongo.db('redbox-portal').collection('brandingconfig').findOne({ name: 'default' });
    expect(brand).toBeTruthy();
    const seed = async (type: string, metadata: object) => {
      const oid = `rr20-${type}-${Date.now()}-${ids.length}`;
      ids.push(oid);
      await mongo
        .db('redbox-storage')
        .collection('record')
        .insertOne({
          redboxOid: oid,
          revision: 0,
          harvestId: '',
          metadata,
          metaMetadata: {
            type,
            packageType: type,
            brandId: String(brand!._id),
            createdBy: administrator,
            form: `${type}-1.0-draft`,
            searchCore: 'default',
            attachmentFields: [],
          },
          workflow: { stage: 'draft', stageLabel: 'Draft' },
          authorization: {
            edit: [administrator, librarian],
            view: [administrator, librarian],
            editRoles: [],
            viewRoles: [],
            editPending: [],
            viewPending: [],
          },
        });
      return oid;
    };
    a = await seed('related-activity', aData);
    b = await seed('related-activity', bData);
    p = await seed('related-plan', {
      title: 'Example plan',
      notes: 'Local note',
      primaryActivity: a,
      activities: [{ oid: a }, { oid: b }],
    });
  });

  test.afterAll(async () => {
    try {
      if (mongo) {
        await mongo
          .db('redbox-storage')
          .collection('record')
          .deleteMany({ redboxOid: { $in: ids } });
        await mongo.close();
      }
    } finally {
      try {
        await resources.cleanup();
      } finally {
        await administratorSession?.context.close();
      }
    }
  });

  async function open(page: Page, username = administrator, mode = 'edit') {
    // Dispose the old page before switching identities so its requests cannot race the login cookie.
    await page.goto('about:blank');
    await page.context().clearCookies();
    await installExternalAssetStubs(page.context());
    await loginWithCsrf(page, { username, password });
    await page.goto(`${prefix}/record/${mode}/${p}`);
    await expect(page.locator('[data-rb-related-state]')).toHaveAttribute('data-rb-related-state', 'ready');
  }

  const title = (page: Page) => page.getByLabel(/^(Current primary activity title|Primary activity)$/);
  const reference = (page: Page) => page.getByLabel('Primary activity OID (clear to unlink)', { exact: true });
  async function populated(page: Page, activity = aData, titleControl = title(page)) {
    await expect(titleControl).toHaveValue(activity.title);
    await expect(page.getByLabel('Start date', { exact: true }).first()).toHaveValue(activity.startDate);
    await expect(page.getByLabel('End date', { exact: true }).first()).toHaveValue(activity.endDate);
    await expect(page.getByLabel('Activity title', { exact: true })).toHaveCount(2);
    await expect(page.getByLabel('Activity title', { exact: true }).nth(0)).toHaveValue(aData.title);
    await expect(page.getByLabel('Activity title', { exact: true }).nth(1)).toHaveValue(bData.title);
    for (const [index, data] of [aData, bData].entries()) {
      await expect(page.getByLabel('Start date', { exact: true }).nth(index + 1)).toHaveValue(data.startDate);
      await expect(page.getByLabel('End date', { exact: true }).nth(index + 1)).toHaveValue(data.endDate);
    }
    await expect(page.getByRole('heading', { name: 'Current activities' })).toBeVisible();
    await expect(page.getByText('Activity A: 2026-02-01', { exact: false })).toBeVisible();
    await expect(page.getByText('Activity B: 2025-02-01', { exact: false })).toBeVisible();
    const oids = page.getByLabel('Activity OID', { exact: true });
    await expect(oids).toHaveCount(2);
    await expect(oids.nth(0)).toHaveValue(a);
    await expect(oids.nth(1)).toHaveValue(b);
  }

  const viewField = (page: Page, label: string) =>
    page
      .locator('.rb-form-field-layout')
      .filter({
        has: page.locator('.rb-form-field-label').getByText(label, { exact: true }),
      })
      .locator('redbox-content .rb-form-content');

  async function readonlyView(page: Page, titleLabel: string) {
    await expect(viewField(page, titleLabel)).toHaveText(aData.title);
    await expect(viewField(page, 'Primary activity OID (clear to unlink)')).toHaveText(a);
    await expect(viewField(page, 'Additional activity references').getByRole('columnheader')).toHaveText([
      'Activity OID',
    ]);
    await expect(viewField(page, 'Additional activity references').getByRole('cell')).toHaveText([a, b]);
    await expect(page.locator('redbox-content .rb-view-group .rb-view-label')).toHaveText(['Start date', 'End date']);
    await expect(page.locator('redbox-content .rb-view-group .rb-view-value')).toHaveText([
      aData.startDate,
      aData.endDate,
    ]);
    const summaries = page.locator('redbox-content table').filter({
      has: page.getByRole('columnheader', { name: 'Activity title', exact: true }),
    });
    await expect(summaries.getByRole('columnheader')).toHaveText(['Activity title', 'Start date', 'End date']);
    await expect(summaries.getByRole('row')).toHaveCount(3);
    for (const [index, activity] of [aData, bData].entries()) {
      await expect(
        summaries
          .getByRole('row')
          .nth(index + 1)
          .getByRole('cell')
      ).toHaveText([activity.title, activity.startDate, activity.endDate]);
    }
    await expect(page.getByRole('heading', { name: 'Current activities' })).toBeVisible();
    await expect(page.getByText('Activity A: 2026-02-01', { exact: false })).toBeVisible();
    await expect(page.getByText('Activity B: 2025-02-01', { exact: false })).toBeVisible();
    await expect(
      page.locator('redbox-form input, redbox-form textarea, redbox-form select, redbox-form [contenteditable="true"]')
    ).toHaveCount(0);
    await expect(page.locator('.rb-form-repeatable-item')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /add|remove|move up|move down/i })).toHaveCount(0);
    const dirty = await page.evaluate(
      () => (window as any).ng.getComponent(document.querySelector('redbox-form')).form?.dirty ?? false
    );
    expect(dirty).toBe(false);
  }

  test('explicit same-ID refresh rereads changed source without dirtying the plan', async ({ page }) => {
    await open(page);
    const planBefore = await mongo.db('redbox-storage').collection('record').findOne({ redboxOid: p });
    await mongo
      .db('redbox-storage')
      .collection('record')
      .updateOne({ redboxOid: a }, { $set: { 'metadata.title': 'Same ID updated title' } });
    const response = page.waitForResponse(
      r => r.url().includes('/relatedMetadata/resolve') && r.request().method() === 'POST'
    );
    await page.evaluate(async () => {
      const sources = Array.from(document.querySelectorAll('redbox-related-object-data')).map(element =>
        (window as any).ng.getComponent(element)
      );
      await sources
        .find(source => source.componentDefinition.config.relationId === 'primaryActivity')
        .refreshRelatedData(true);
    });
    expect((await response).ok()).toBeTruthy();
    await expect(title(page)).toHaveValue('Same ID updated title');
    await expect(reference(page)).toHaveValue(a);
    expect(await mongo.db('redbox-storage').collection('record').findOne({ redboxOid: p })).toEqual(planBefore);
    await expect(page.getByRole('button', { name: 'Save plan', exact: true })).toBeDisabled();
    await expect(page.locator('.rb-form-conflict')).toBeHidden();
  });

  test('initial server result populates hidden-source scalar, group and repeatable targets', async ({
    page,
  }, testInfo) => {
    const posts: string[] = [];
    page.on('request', req => {
      if (req.url().includes('/relatedMetadata/resolve')) posts.push(req.url());
    });
    await open(page);
    await populated(page);
    const resolved = await page.request.get(`${prefix}/api/records/resolved/${p}?relations=primaryActivity,activities`);
    expect(resolved.ok(), await resolved.text()).toBeTruthy();
    const envelope = await resolved.json();
    const related = (envelope.data ?? envelope).relatedMetadata;
    await expect(title(page)).toHaveValue(related.primaryActivity.records[0].metadata.title);
    expect(related.activities.records.map((r: { metadata: { title: string } }) => r.metadata.title)).toEqual([
      aData.title,
      bData.title,
    ]);
    await expect(page.locator('redbox-related-object-data:visible').filter({ hasText: 'Activity A' })).toHaveCount(1);
    await expect(page.locator('redbox-related-object-data:not(:visible)')).toHaveCount(2);
    expect(posts, 'matching initial fingerprints reuse the server result').toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`initial-admin.png`), fullPage: true });
  });

  test('unsaved selection POST, unlink and source failure clear previous values', async ({ page }, testInfo) => {
    await open(page);
    const post = page.waitForResponse(
      r => r.url().includes('/relatedMetadata/resolve') && r.request().method() === 'POST'
    );
    await reference(page).fill(b);
    const response = await post;
    expect(response.ok(), `Refresh returned ${response.status()}: ${await response.text()}`).toBeTruthy();
    await populated(page, bData);
    await reference(page).fill('');
    await expect(title(page)).toHaveValue('');
    await expect(title(page)).toBeEditable();
    for (const label of ['Start date', 'End date']) {
      await expect(page.getByLabel(label, { exact: true }).first()).toHaveValue('');
      await expect(page.getByLabel(label, { exact: true }).first()).toBeEditable();
    }
    await page.screenshot({ path: testInfo.outputPath(`unlinked.png`), fullPage: true });
    await reference(page).fill(b);
    await expect(title(page)).toHaveValue(bData.title);
    await page.route(refresh, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    await reference(page).fill(a);
    await expect(title(page)).toHaveValue('');
    await expect(page.getByLabel('Start date', { exact: true }).first()).toHaveValue('');
    await expect(page.getByLabel('End date', { exact: true }).first()).toHaveValue('');
    // The visible optional source uses its configured empty/unavailable presentation.
    await page.getByLabel('Activity OID', { exact: true }).first().fill(b);
    const information = page.locator('redbox-related-object-data:visible');
    await expect(information).toContainText('No accessible activities selected.');
    await expect(information).not.toContainText('Activity A:');
    await expect(information).not.toContainText('Activity B:');
    await expect(page.locator('body')).not.toContainText('stack trace');
    await expect(page.locator('[data-rb-related-state]')).toHaveAttribute('data-rb-related-state', 'ready');
    await page.screenshot({ path: testInfo.outputPath(`source-failure.png`), fullPage: true });
  });

  test('late A response cannot overwrite B, including after reload', async ({ page }, testInfo) => {
    await open(page);
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await expect(title(page)).toHaveValue(aData.title);
      await reference(page).fill('');
      await expect(title(page)).toHaveValue('');
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      let delivered!: () => void;
      const delivery = new Promise<void>(resolve => {
        delivered = resolve;
      });
      let arrived!: () => void;
      const started = new Promise<void>(resolve => {
        arrived = resolve;
      });
      await page.route(refresh, async route => {
        const data = route.request().postDataJSON();
        if (data.references?.primaryActivity === a) {
          const response = await route.fetch();
          arrived();
          await gate;
          await route.fulfill({ response });
          delivered();
        } else await route.continue();
      });
      try {
        await reference(page).fill(a);
        await started;
        await reference(page).fill(b);
        await expect(title(page)).toHaveValue(bData.title);
      } finally {
        release();
      }
      await delivery;
      await page.evaluate(
        () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      );
      await expect(page.locator('[data-rb-related-state]')).toHaveAttribute('data-rb-related-state', 'ready');
      await expect(title(page)).toHaveValue(bData.title);
      await page.unroute(refresh);
    }
    await page.screenshot({ path: testInfo.outputPath(`race-b-wins.png`), fullPage: true });
  });

  test('role presentations share related data in edit and view modes', async ({ page }, testInfo) => {
    for (const mode of ['edit', 'view']) {
      await open(page, administrator, mode);
      await expect(page.locator('textarea')).toHaveCount(0);
      if (mode === 'edit') {
        await expect(page.locator('redbox-simpleinput input').filter({ visible: true })).not.toHaveCount(0);
        await populated(page);
      } else {
        await readonlyView(page, 'Primary activity');
        await expect(viewField(page, 'Primary activity summary (read only)')).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath(`admin-view.png`), fullPage: true });
      }
      await open(page, librarian, mode);
      if (mode === 'edit') {
        const summary = page.getByLabel('Primary activity summary (read only)', { exact: true });
        await expect(summary).toHaveValue(aData.title);
        await expect(summary).toHaveAttribute('readonly', '');
        await populated(page, aData, summary);
      } else {
        await readonlyView(page, 'Primary activity summary (read only)');
        await expect(viewField(page, 'Primary activity')).toHaveCount(0);
      }
      await expect(page.getByLabel('Current primary activity title', { exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`initial-librarian-${mode}.png`), fullPage: true });
    }
  });
  test('source-only reload stays pristine; local save excludes transient values and real concurrent edits conflict', async ({
    page,
    context,
  }) => {
    await open(page);
    const save = page.getByRole('button', { name: 'Save plan', exact: true });
    await expect(save).toBeDisabled();
    await mongo
      .db('redbox-storage')
      .collection('record')
      .updateOne({ redboxOid: a }, { $set: { 'metadata.title': 'Activity A revised' } });
    await page.reload();
    await expect(title(page)).toHaveValue('Activity A revised');
    await expect(save).toBeDisabled();
    await expect(page.locator('.rb-form-conflict')).toBeHidden();
    await page.getByLabel('Local notes (always stored on this plan)', { exact: true }).fill('Real local edit');
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes(`/recordmeta/${p}`));
    await save.click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBeTruthy();
    const payload = response.request().postDataJSON();
    expect(payload.notes).toBe('Real local edit');
    for (const key of ['activityTitle', 'activityDates', 'activitySummaries', 'relatedMetadata']) {
      expect(payload).not.toHaveProperty(key);
    }
    await expect(save).toBeDisabled();
    const stored = await mongo.db('redbox-storage').collection('record').findOne({ redboxOid: p });
    expect(stored!.metadata.notes).toBe('Real local edit');
    expect(stored!.metadata).not.toHaveProperty('activityTitle');

    const other = await context.newPage();
    try {
      await other.goto(`${prefix}/record/edit/${p}`);
      await expect(other.locator('[data-rb-related-state]')).toHaveAttribute('data-rb-related-state', 'ready');
      await page.getByLabel('Local notes (always stored on this plan)', { exact: true }).fill('First editor');
      await other.getByLabel('Local notes (always stored on this plan)', { exact: true }).fill('Second editor');
      const first = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes(`/recordmeta/${p}`));
      await save.click();
      expect((await first).ok()).toBeTruthy();
      const conflict = other.waitForResponse(
        r => r.request().method() === 'PUT' && r.url().includes(`/recordmeta/${p}`)
      );
      await other.getByRole('button', { name: 'Save plan', exact: true }).click();
      expect((await conflict).status()).toBe(412);
      await expect(other.locator('redbox-form-conflict-presenter [role="alert"]')).toBeVisible();
    } finally {
      await other.close();
    }
  });

  test('real PDFService waits for refreshed view content rendering; required failures stop printing', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(120_000);
    await open(page);
    const cookies = await page.context().cookies();
    for (const wait of [true, false]) {
      await mongo
        .db('redbox-storage')
        .collection('record')
        .updateOne({ redboxOid: a }, { $set: { metadata: aData } });
      await relatedPdfProof({
        token: pdfToken,
        outputDir: testInfo.outputPath(),
        baseURL: baseURL!,
        oid: p,
        cookies,
        wait,
        changeSource: () =>
          mongo
            .db('redbox-storage')
            .collection('record')
            .updateOne(
              { redboxOid: a },
              { $set: { metadata: { title: 'PDF final activity', startDate: '2027-02-01', endDate: '2027-03-01' } } }
            ),
      });
    }
    await mongo
      .db('redbox-storage')
      .collection('record')
      .updateOne({ redboxOid: a }, { $set: { metadata: aData } });
    await relatedPdfProof({
      token: pdfToken,
      outputDir: testInfo.outputPath(),
      baseURL: baseURL!,
      oid: p,
      cookies,
      wait: true,
      requiredError: true,
      changeSource: () => mongo.db('redbox-storage').collection('record').deleteOne({ redboxOid: a }),
    });
  });
});
