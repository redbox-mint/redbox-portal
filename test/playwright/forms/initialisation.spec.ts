import { expect, test } from '../fixtures/test';
import { openScenario } from './_scenario';
import { ResponseGate } from '../helpers/response-gate';
import { field, saveAndReload, saveForm } from '../helpers/forms';
import { trackRecord } from '../helpers/records';

test('A13 create and update a form through its configured save action', async ({ adminPage, adminCsrfToken, resources }) => {
  await openScenario(adminPage, 'initialisation-modes');
  const title = field(adminPage, 'Title');
  await title.fill('Created in the browser');
  const body = await saveAndReload(adminPage, adminPage.getByRole('button', { name: 'Save', exact: true }),
    'POST', /\/recordmeta\/e2e-initialisation-modes(?:\?|$)/, title);
  const oid = body.meta.oid;
  expect(oid).toEqual(expect.any(String));
  trackRecord(adminPage.context().request, adminCsrfToken, resources, oid);
  await expect(adminPage).toHaveURL(new RegExp(`/record/edit/${oid}$`));
  await expect(title).toHaveValue('Created in the browser');
  await title.fill('Updated in the browser');
  await saveForm(adminPage);
  await adminPage.reload();
  await expect(title).toHaveValue('Updated in the browser');
  await expect(field(adminPage, 'Calculated description')).toHaveValue('Updated in the browser / calculated');
});

test('F01 initialisation modes hydrate defaults, stored values and a read-only form', async ({ adminPage, records }) => {
  await openScenario(adminPage, 'initialisation-modes');
  await expect(field(adminPage, 'Title')).toHaveValue('Initial title');
  await expect(field(adminPage, 'Calculated description')).toHaveValue('Initial title / calculated');
  await expect(field(adminPage, 'RDMP')).toHaveValue('Translated field');
  const owned = await records.create('e2e-initialisation-modes', { title: 'Stored title', translated: 'Stored translated field' });
  const origin = new URL(adminPage.url()).origin;
  const record = '/default/rdmp/record';
  const oid = encodeURIComponent(owned.oid);
  // The fields can be visible while the saved form is still loading provenance.
  const openSaved = async (navigate: () => Promise<unknown>) => {
    const [response] = await Promise.all([
      adminPage.waitForResponse(async response => {
        const url = new URL(response.url());
        if (response.request().method() !== 'GET' || url.origin !== origin) return false;
        if (url.pathname === `${record}/form/auto/${oid}`) {
          return !response.ok() || (await response.json()).meta.generationEnabled === false;
        }
        return url.pathname === `${record}/${oid}/generation-provenance`;
      }),
      navigate(),
    ]);
    if (!response.ok()) throw new Error(`Saved form request failed: HTTP ${response.status()}`);
    expect(await response.finished()).toBeNull();
    await response.body();
  };
  await openSaved(() => adminPage.goto(`/default/rdmp/record/edit/${owned.oid}`));
  await expect(field(adminPage, 'Title')).toHaveValue('Stored title');
  await expect(field(adminPage, 'Calculated description')).toHaveValue('Stored title / calculated');
  await openSaved(() => adminPage.reload());
  await expect(field(adminPage, 'Title')).toHaveValue('Stored title');
  await openSaved(() => adminPage.goto(`/default/rdmp/record/view/${owned.oid}`));
  const form = adminPage.locator('redbox-form');
  await expect(form).toContainText('Stored title');
  await expect(form).toContainText('Stored translated field');
  await expect(form.locator('input, textarea, select')).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await openSaved(() => adminPage.reload());
  await expect(form).toContainText('Stored title');
  await expect(form.locator('input, textarea, select')).toHaveCount(0);
});

for (const [dependency, url] of [
  ['client configuration', /\/dynamic\/apiClientConfig(?:\?|$)/],
  ['translations', /\/locales\/en\/translation\.json(?:\?|$)/],
  ['form configuration', /\/record\/form\/e2e-initialisation-dependencies(?:\?|$)/],
  ['compiled expressions', /\/dynamicAsset\/formCompiledItems\/e2e-initialisation-dependencies(?:\?|$)/],
] as const) {
  test(`F02 initialisation dependencies complete passively after delayed ${dependency}`, async ({ adminPage }) => {
    for (const reload of [false, true]) {
      const gate = new ResponseGate(adminPage, { url, method: 'GET' });
      await gate.install();
      try {
        const navigation = reload ? adminPage.reload({ waitUntil: 'domcontentloaded' }) : adminPage.goto('/default/rdmp/record/e2e-initialisation-dependencies/edit', { waitUntil: 'domcontentloaded' });
        const response = await gate.waitForCapture();
        expect(response.ok()).toBeTruthy();
        const calculated = field(adminPage, 'Calculated description');
        await expect.poll(async () => (await calculated.count()) > 0 &&
          (await calculated.inputValue()) === 'Initial title / calculated').toBe(false);
        await gate.release();
        await navigation;
        await expect(field(adminPage, 'RDMP')).toHaveValue('Translated field');
        await expect(field(adminPage, 'Calculated description')).toHaveValue('Initial title / calculated');
      } finally {
        await gate.dispose();
      }
    }
  });
}
