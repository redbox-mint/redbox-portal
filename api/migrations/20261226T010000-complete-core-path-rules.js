'use strict';

module.exports = {
  name: '20261226T010000-complete-core-path-rules',
  up: async ({ context: sails }) => {
    const { pathrule, role } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length && !sails.config?.appmode?.portalUpgrade) return;

    const { auth, normalizeRulePath } = require('@researchdatabox/redbox-core');
    const keyFor = (brand, roleId, path) => JSON.stringify([brand, roleId, normalizeRulePath(path)]);
    const keys = new Set(existing.map(row => keyFor(row.branding, row.role, row.path)));
    for (const { id, name, branding } of await role.find({})) {
      if (!branding) continue;
      for (const rule of auth.rules) {
        if (rule.role !== name) continue;
        const key = keyFor(branding, id, rule.path);
        if (keys.has(key)) continue;
        await pathrule.create({ ...rule, branding, role: id });
        keys.add(key);
      }
    }
  },
};
