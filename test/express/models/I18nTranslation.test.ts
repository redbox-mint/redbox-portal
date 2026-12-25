export {};
const { current } = require('../../helpers/portalFixture.cjs');

type Disposal = () => Promise<unknown>;
const disposals: Disposal[] = [];
async function release() {
  const failures: unknown[] = [];
  for (const dispose of disposals.splice(0).reverse()) {
    try { await dispose(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Suite cleanup failed');
}

const persistence = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
async function removeRows(model: string, where: Record<string, unknown>) {
  const db = await persistence.prismaDatabase(current().owner, 'mongodb');
  await db.orm[model].where(prismaModelFilter(where)).deleteAndCount();
}

async function createTranslation(values: object) {
  const row = await persistence.getConfigurationRepositories(current().owner).translations.createEntry(values);
  disposals.push(() => removeRows('i18ntranslation', { _id: row.id }));
  return row;
}

const chai = require('chai');
const { expect } = chai;


describe('I18nTranslation Model', () => {
  afterEach(release);

  it('should create a translation with a valid string value', async () => {
    const translation = await createTranslation({
      key: 'test.valid.string',
      value: 'Valid String',
      locale: 'en',
      namespace: 'test'
    });
    expect(translation.value).to.equal('Valid String');
  });

  it('should create a translation with an empty string value', async () => {
    const translation = await createTranslation({
      key: 'test.empty.string',
      value: '',
      locale: 'en',
      namespace: 'test'
    });
    expect(translation.value).to.equal('');
  });

  it('should create a translation with a structured object value', async () => {
    const objValue = { foo: 'bar', baz: 123 };
    const translation = await createTranslation({
      key: 'test.object.value',
      value: objValue,
      locale: 'en',
      namespace: 'test'
    });
    expect(translation.value).to.deep.equal(objValue);
  });

  it('should fail to create a translation with a null value', async () => {
    try {
      await createTranslation({
        key: 'test.null.value',
        value: null,
        locale: 'en',
        namespace: 'test'
      });
      expect.fail('Should have thrown an error');
    } catch (err) {
      expect(err.code).to.equal('E_INVALID_NEW_RECORD');
    }
  });

  it('should fail to create a translation when value is missing (undefined)', async () => {
    try {
      await createTranslation({
        key: 'test.missing.value',
        // value is omitted
        locale: 'en',
        namespace: 'test'
      });
      expect.fail('Should have thrown an error');
    } catch (err) {
      expect(err.code).to.equal('E_INVALID_NEW_RECORD');
    }
  });
});
