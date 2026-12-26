'use strict';

module.exports = {
  name: '20261224T000000-core-path-rules',
  up: async ({ context: sails }, seedMigration = module.exports.name) => {
    const { pathrule, role, brandingconfig, migration } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length) return;

    const { auth, normalizeRulePath, uncoveredCorePaths, pathRuleCompletion } = require('@researchdatabox/redbox-core');
    const roles = await role.find({});
    for (const brand of await brandingconfig.find({})) {
      const branding = brand.id;
      // Both migration versions perform the same backfill. A later registration
      // must not restore a grant withdrawn after the first completed run.
      const name = 'core-path-rules:v5:backfill:' + branding;
      if (await migration.findOne({ name }) || await migration.findOne({ name: pathRuleCompletion(branding) })) continue;
      const rows = existing.filter(row => row.branding === branding);
      const prior = rows.filter(row => row.seedMigration !== seedMigration);
      const coverage = uncoveredCorePaths(prior.map(row => row.path), brand.name);
      const keyFor = (roleId, path) => JSON.stringify([roleId, normalizeRulePath(path)]);
      const keys = new Set(rows.map(row => keyFor(row.role, row.path)));
      for (const actor of roles.filter(row => row.branding === branding)) {
        for (const rule of auth.rules) {
          if (rule.role !== actor.name || !coverage.has(rule.path)) continue;
          const key = keyFor(actor.id, rule.path);
          if (keys.has(key)) continue;
          await pathrule.create({ ...rule, branding, role: actor.id, seedMigration });
          keys.add(key);
        }
      }
      await migration.create({ name, source: seedMigration, ranAt: Date.now() });
    }
  },
};
