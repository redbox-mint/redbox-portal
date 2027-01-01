import { ResponseGate } from './response-gate';
import { expect, type Locator, type Page } from '@playwright/test';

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
  const saved = page.waitForResponse(
    response =>
      ['POST', 'PUT'].includes(response.request().method()) && new URL(response.url()).pathname.includes('/recordmeta/')
  );
  await save.click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  expect(await response.finished()).toBeNull();
  await expect(page.locator('redbox-form-save-status [role="status"]')).toContainText(/saved|success/i);
}

/** Legacy component values may intentionally disagree with the inferred schema.
 * Keep those warnings explicit while requiring a completed, persisted save. */
export async function saveFormWithSchemaWarnings(
  page: Page,
  issues: { code: string; pointer: string; expected?: { type: string } }[]
): Promise<void> {
  const response = page.waitForResponse(
    response => response.request().method() === 'PUT' && /\/recordmeta\/[^/]+$/.test(new URL(response.url()).pathname)
  );
  const save = page.getByRole('button', { name: /save/i }).first();
  await expect(save).toBeEnabled();
  await save.click();
  const saved = await response;
  expect(saved.ok()).toBeTruthy();
  const { meta } = await saved.json();
  expect(meta.success).toBe(true);
  expect(meta.outcome).toBe('saved-with-warnings');
  expect(meta.schemaOutcome.enforcement).toBe('shadow');
  expect(meta.problems).toEqual([
    {
      kind: 'validation',
      source: 'schema',
      phase: 'schema',
      issues: issues.map(issue => expect.objectContaining(issue)),
    },
  ]);
  expect(meta.completion.attachments).toEqual({ status: 'not-required', items: [] });
  await expect(page.locator('redbox-form-save-status [role="alert"]')).toContainText(
    'Saved, but the record schema check reported a problem.'
  );
}

export async function preloadSaveFeedback(page: Page, method: 'POST' | 'PUT'): Promise<void> {
  // A save can briefly render semibold feedback just before leaving the editor.
  // Load the face before clicking so the browser can finish that request.
  await page.evaluate(async creating => {
    const family = getComputedStyle(document.body).fontFamily;
    await document.fonts.load(`600 1em ${family}`);
    if (!creating) return;

    // The create redirect renders the spinner just as the old document unloads.
    // A preload lets Chromium reuse the image even with Playwright routing enabled.
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'image';
      link.href = '/images/loading.svg';
      link.onload = () => resolve();
      link.onerror = () => reject(new Error(`Failed to preload ${link.href}`));
      document.head.append(link);
    });
  }, method === 'POST');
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
  trackCreated?: (oid: string) => void
) {
  await preloadSaveFeedback(page, method);
  const gate = new ResponseGate(page, { method, url });
  await gate.install();
  try {
    await button.click();
    const response = await gate.waitForCapture();
    expect(response.ok()).toBeTruthy();
    // Capture the body before the browser processes the response and reloads.
    const body = await response.json();
    // Register cleanup even if the new document fails to load.
    if (method === 'POST' && body.meta?.oid) trackCreated?.(body.meta.oid);
    await Promise.all([waitForFormReload(page, ready), gate.release()]);
    return body;
  } finally {
    await gate.dispose();
  }
}
