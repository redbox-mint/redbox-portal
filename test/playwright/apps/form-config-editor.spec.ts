import { expect, test } from '../fixtures/test';

test('A27 reviews form configuration JSON without changing the selected form', async ({ adminPage }) => {
  await adminPage.goto('/default/rdmp/admin/form-config');
  const editor = adminPage.locator('form-config-editor');
  const form = editor.locator('#fc-form');
  await expect(form).toBeEnabled();
  await editor.getByRole('button', { name: 'Open JSON' }).click();
  const selected = await form.inputValue();
  expect(selected).not.toBe('');
  const source = editor.locator('#fc-source');
  await expect(source).toBeVisible();
  const config = JSON.parse(await source.inputValue());
  expect(config).toHaveProperty('componentDefinitions');
  await editor.getByRole('button', { name: 'Close JSON' }).click();
  await expect(source).toBeHidden();
  await expect(form).toHaveValue(selected);
});
