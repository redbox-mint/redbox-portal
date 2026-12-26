'use strict';

module.exports = {
  name: '20261224T000000-core-path-rules',
  up: async ({ context: sails }) => {
    const { pathrule, role } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length) return;

    const { auth, normalizeRulePath, uncoveredCorePaths } = require('@researchdatabox/redbox-core');
    const seedMigration = module.exports.name;
    const coverage = new Map();
    const brands = new Map((await sails.models.brandingconfig.find({})).map(b => [b.id, b.name]));
    const keyFor = (brand, roleId, path) => JSON.stringify([brand, roleId, normalizeRulePath(path)]);
    const keys = new Set(existing.map(row => keyFor(row.branding, row.role, row.path)));
    for (const { id, name, branding } of await role.find({})) {
      if (!branding) continue;
      if (!coverage.has(branding)) {
        const prior = existing.filter(row => row.branding === branding && row.seedMigration !== seedMigration);
        if (!brands.has(branding)) {
          sails.log?.warn('Skipped path migration for a role with an unknown brand. Review the role association.');
          continue;
        }
        coverage.set(branding, uncoveredCorePaths(prior.map(row => row.path), brands.get(branding)));
      }
      for (const rule of auth.rules) {
        if (rule.role !== name || !coverage.get(branding).has(rule.path)) continue;
        const key = keyFor(branding, id, rule.path);
        if (keys.has(key)) continue;
        await pathrule.create({ ...rule, branding, role: id, seedMigration });
        keys.add(key);
      }
    }
  },
};
