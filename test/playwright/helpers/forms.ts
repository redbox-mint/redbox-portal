import { expect, type Locator, type Page } from '@playwright/test';
import { ResponseGate } from './response-gate';

export function field(page: Page | Locator, label: string): Locator {
  const labelled = page.getByLabel(label, { exact: true }).first();
  // Older form renderers expose the label text without a matching `for`/id pair.
  // Keep the semantic query first, then resolve the control in that field's group.
  return page
    .locator('label')
    .filter({ hasText: label })
    .first()
    .locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " rb-form-field-layout ")][1]')
    .locator('input, textarea, select')
    .first()
    .or(labelled)
    .first();
}

export async function fillField(page: Page, label: string, value: string): Promise<void> {
  const control = field(page, label);
  await expect(control, `Missing form field '${label}'.`).toBeVisible();
  await control.fill(value);
}

export async function saveForm(page: Page): Promise<void> {
  const save = page.getByRole('button', { name: /save/i }).first();
  await expect(save).toBeEnabled();
  const saved = page.waitForResponse(response =>
    ['POST', 'PUT'].includes(response.request().method()) &&
    new URL(response.url()).pathname.includes('/recordmeta/')
  );
  await save.click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  expect(await response.finished()).toBeNull();
  await expect(page.locator('redbox-form-save-status [role="status"]')).toContainText(/saved|success/i);
}

export async function preloadSaveFeedbackFont(page: Page): Promise<void> {
  // A save can briefly render semibold feedback just before leaving the editor.
  // Load the face before clicking so the browser can finish that request.
  await page.evaluate(async () => {
    const family = getComputedStyle(document.body).fontFamily;
    await document.fonts.load(`600 1em ${family}`);
  });
}

export async function waitForFormReload(page: Page, ready: Locator): Promise<void> {
  await page.waitForEvent('domcontentloaded');
  await page.waitForLoadState('load');
  await expect(ready).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

export async function saveAndReload(
  page: Page,
  button: Locator,
  method: 'POST' | 'PUT',
  url: RegExp,
  ready: Locator,
) {
  await preloadSaveFeedbackFont(page);
  const gate = new ResponseGate(page, { method, url });
  await gate.install();
  try {
    await button.click();
    const response = await gate.waitForCapture();
    expect(response.ok()).toBeTruthy();
    // Capture the body before the browser processes the response and reloads.
    const body = await response.json();
    await Promise.all([waitForFormReload(page, ready), gate.release()]);
    return body;
  } finally {
    await gate.dispose();
  }
}
