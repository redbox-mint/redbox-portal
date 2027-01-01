import { expect, test } from '../fixtures/test';
import { field, saveFormWithSchemaWarnings } from '../helpers/forms';
import { verifyDatePickerRoundTrips } from '../helpers/date-picker';

test('F19 components-basic preserve text, numeric-input strings, booleans and choices including empty, false and zero', async ({
  adminPage,
  records,
}) => {
  const record = await records.create('e2e-components-basic', {
    title: 'Primitives',
    text: 'Original',
    number: '7',
    description: 'Original paragraph',
    enabled: false,
    radio: 'alpha',
    choice: 'one',
  });
  await adminPage.goto(`/default/rdmp/record/edit/${record.oid}`);
  await field(adminPage, 'Text value').fill('Changed text');
  await field(adminPage, 'Number value').fill('42');
  await field(adminPage, 'Description').fill('First paragraph\nSecond paragraph');
  await adminPage.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
  await adminPage.getByRole('radio', { name: 'Beta', exact: true }).check();
  await field(adminPage, 'Choice').selectOption({ label: 'Two' });
  await saveFormWithSchemaWarnings(adminPage, [
    { code: 'record-schema.type', pointer: '/number', expected: { type: 'number' } },
  ]);
  expect((await records.read(record.oid)).body).toMatchObject({
    text: 'Changed text',
    number: '42',
    description: 'First paragraph\nSecond paragraph',
    enabled: true,
    radio: 'beta',
    choice: 'two',
  });
  await adminPage.reload();
  await expect(adminPage.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeChecked();
  await expect(adminPage.getByRole('radio', { name: 'Beta', exact: true })).toBeChecked();
  await expect(field(adminPage, 'Choice').locator('option:checked')).toHaveText('Two');
  await expect(field(adminPage, 'Description')).toHaveValue('First paragraph\nSecond paragraph');
  await field(adminPage, 'Text value').clear();
  await field(adminPage, 'Description').clear();
  await field(adminPage, 'Number value').fill('0');
  await adminPage.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck();
  await saveFormWithSchemaWarnings(adminPage, [
    { code: 'record-schema.type', pointer: '/number', expected: { type: 'number' } },
  ]);
  await adminPage.reload();
  await expect(field(adminPage, 'Text value')).toHaveValue('');
  await expect(field(adminPage, 'Number value')).toHaveValue('0');
  await expect(field(adminPage, 'Description')).toHaveValue('');
  await expect(adminPage.getByRole('checkbox', { name: 'Enabled', exact: true })).not.toBeChecked();
  expect((await records.read(record.oid)).body).toMatchObject({
    text: '',
    number: '0',
    description: '',
    enabled: false,
    radio: 'beta',
    choice: 'two',
  });
});

test('F20 components-date picker and typed entry preserve the selected calendar day across reload', async ({
  adminPage,
  records,
}) => {
  test.setTimeout(120_000);
  const record = await records.create('e2e-components-date', { title: 'Calendar', date: '2026-10-03T00:00:00.000Z' });
  await adminPage.goto(`/default/rdmp/record/edit/${record.oid}`);
  await verifyDatePickerRoundTrips(adminPage, record.oid, records.read);
});
