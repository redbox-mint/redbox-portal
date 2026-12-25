'use strict';
const { form, formName } = require('./data.cjs');
const { fixtures, expectedResults, indexFixture } = require('./seed');
const { isDeepStrictEqual: equal } = require('node:util');

const fields = { view: 'view', edit: 'edit', viewRoles: 'view_roles', editRoles: 'edit_roles' };
function verify(ok) {
  if (!ok) throw new Error('Reporting demo data or authorization is incomplete');
}
function verifyRecord(stored, expected) {
  verify(stored?.redboxOid === expected.redboxOid);
  for (const key of ['metadata', 'metaMetadata', 'workflow', 'authorization']) {
    for (const [field, value] of Object.entries(expected[key]))
      verify(equal(stored[key]?.[field], value));
  }
  for (const field of Object.keys(fields)) {
    const flat = stored['authorization_' + field];
    if (flat !== undefined) verify(equal(flat, expected.authorization[field]));
  }
}
async function run(ports) {
  const { signal } = ports;
  signal.throwIfAborted();
  await ports.checkSchema();
  const { brand, other } = await ports.prepare();
  verify(brand && other && brand !== other);
  const records = new Map();
  const counts = { visible: 0, hidden: 0, otherBrand: 0 };
  let created = 0;
  for (const { demoVisibility, ...record } of fixtures()) {
    signal.throwIfAborted();
    const oid = record.redboxOid;
    verify(!records.has(oid) && Object.hasOwn(counts, demoVisibility));
    record.metaMetadata.brandId = demoVisibility === 'otherBrand' ? other : brand;
    const previous = await ports.read(oid);
    if (previous == null) {
      await ports.create(structuredClone(record));
      created++;
    } else verifyRecord(previous, record);
    // Validate the authoritative read immediately before indexing with the public key.
    await indexFixture(oid, { async getMeta(key) {
      const stored = await ports.read(key);
      verifyRecord(stored, record);
      return stored;
    } }, { solrAddOrUpdate: ports.index });
    records.set(oid, record);
    counts[demoVisibility]++;
  }
  verify(equal(counts, { visible: 324, hidden: 24, otherBrand: 12 }));
  const result = await ports.indexed();
  verify(result?.numFound === records.size && result.docs?.length === records.size);
  for (const doc of result.docs) {
    const record = records.get(doc.id);
    verify(record && doc.redbox_acl2_brand === record.metaMetadata.brandId && doc.redbox_acl2_version === '1');
    for (const [key, field] of Object.entries(fields))
      verify(equal(doc['redbox_acl2_' + field] ?? [], record.authorization[key]));
    records.delete(doc.id);
  }
  signal.throwIfAborted();
  verify(records.size === 0);
  ports.ready({ event: 'reporting_demo_ready', created, expected: expectedResults() });
}

exports.registerRedboxExtension = () => ({
  apiVersion: 1,
  forms: { [formName]: structuredClone({ attachmentFields: [], ...form }) },
  bootstrap: [{ name: 'reporting-demo.seed', requires: ['records', 'search', 'roles', 'forms'], run }],
});
