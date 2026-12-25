'use strict';

const { PARTY_RECORD_FORM, migratePartyRecordForm } = require('@researchdatabox/redbox-core/dist/application/portal/partyMigrations');

module.exports = {
  name: PARTY_RECORD_FORM,
  up: async ({ context: owner }) => {
    const { getReferenceRepositories } = require('@researchdatabox/redbox-core');
    await migratePartyRecordForm(getReferenceRepositories(owner), owner.forms);
  },
};
