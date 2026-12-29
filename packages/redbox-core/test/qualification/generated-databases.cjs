'use strict';
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

module.exports = async function withGeneratedDatabases(input, Client, exercise) {
  assert(input, 'SR_GENERATED_APP_MONGO_URL is required');
  const uri = new URL(input);
  assert(['mongodb:', 'mongodb+srv:'].includes(uri.protocol) && uri.hostname && !uri.hash, 'Expected MongoDB URI');
  assert.equal(uri.pathname, '/sr_p8_generated_institution');
  assert(![...uri.searchParams.keys()].some(key => key.toLowerCase() === 'dbname'), 'Ambiguous database selection');
  const prefix = 'sr_p8_' + randomBytes(16).toString('hex');
  const names = ['portal', 'storage', 'agenda', 'sessions'].map(role => prefix + '_' + role);
  const urls = names.map(name => {
    const target = new URL(uri.href);
    target.pathname = '/' + name;
    return target.href;
  });
  const client = new Client(urls[0]);
  const errors = [];
  let owned = [];
  try {
    await client.connect();
    const databases = names.map(name => client.db(name));
    for (const [i, db] of databases.entries()) {
      assert.equal(db.databaseName, names[i]);
      const rows = await db.listCollections({}, { nameOnly: true }).toArray();
      assert.equal(rows.length, 0, 'Expected an empty generated database');
    }
    // No partial acquisition. A rejected or interrupted preflight owns nothing.
    owned = databases;
    await exercise(databases[0], ...urls);
  } catch (error) {
    errors.push(error);
  } finally {
    for (const db of owned) {
      try { await db.dropDatabase(); } catch (error) { errors.push(error); }
    }
    try { await client.close(); } catch (error) { errors.push(error); }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'Generated database scope failed');
};
