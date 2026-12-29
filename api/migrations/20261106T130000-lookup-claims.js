'use strict';

const { LOOKUP_CLAIMS, migrateLookupClaims } = require('@researchdatabox/redbox-core/dist/application/portal/partyMigrations');

module.exports = {
  name: LOOKUP_CLAIMS,
  up: async ({ context: owner }) => {
    const { mongoDatabase } = require('@researchdatabox/redbox-core');
    await migrateLookupClaims(await mongoDatabase(owner, 'mongodb'));
  },
};
