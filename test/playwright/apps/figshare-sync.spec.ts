import { expect, test } from '../fixtures/test';
import { routeForEntry } from './_routes';

test('A26 filters the Figshare synchronisation queue without changing records', async ({
  adminPage,
  adminCsrfToken,
  resources,
}) => {
  const queuePath = '/default/rdmp/api/figshare-admin/records';
  const initial = adminPage.waitForResponse(
    response => response.request().method() === 'GET' && new URL(response.url()).pathname === queuePath
  );
  const route = await routeForEntry(
    '/default/rdmp/admin/integrations/figshare/sync',
    'A26',
    adminPage,
    adminCsrfToken,
    resources
  );
  await adminPage.goto(route);
  const app = adminPage.locator('admin-figshare-sync');
  const response = await initial;
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  expect(Array.isArray(body.data.rows)).toBe(true);
  expect(typeof body.data.partial).toBe('boolean');
  const status = app.locator('#queue-status');
  await expect(status).toBeEnabled();
  const filtered = adminPage.waitForResponse(response => {
    const url = new URL(response.url());
    return (
      response.request().method() === 'GET' &&
      url.pathname === queuePath &&
      url.searchParams.get('status') === 'needs_repair'
    );
  });
  await status.selectOption('needs_repair');
  const filteredResponse = await filtered;
  expect(filteredResponse.ok()).toBeTruthy();
  const result = await filteredResponse.json();
  expect(Array.isArray(result.data.rows)).toBe(true);
  expect(result.data.rows.every((row: { status: string }) => row.status === 'needs_repair')).toBe(true);
  await expect(status).toHaveValue('needs_repair');
  await expect(status).toBeEnabled();
});
