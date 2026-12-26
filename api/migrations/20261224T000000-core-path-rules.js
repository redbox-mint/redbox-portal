'use strict';

module.exports = {
  name: '20261224T000000-core-path-rules',
  up: async ({ context: sails }, seedMigration = module.exports.name) => {
    const { pathrule, role, brandingconfig } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length) return;

    const { backfillBrandPaths } = require('@researchdatabox/redbox-core');
    const roles = await role.find({});
    for (const brand of await brandingconfig.find({})) {
      await backfillBrandPaths(sails.models, brand, roles.filter(row => row.branding === brand.id),
        existing.filter(row => row.branding === brand.id), seedMigration);
    }
  },
};
