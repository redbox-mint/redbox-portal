'use strict';

module.exports = {
  name: '20261224T000000-core-path-rules',
  up: async ({ context: sails }) => {
    const { pathrule, role } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length) return;

    const { auth } = require('@researchdatabox/redbox-core');
    const keys = new Set(existing.map(row => JSON.stringify([row.branding, row.role, row.path])));
    for (const { id, name, branding } of await role.find({})) {
      if (!branding) continue;
      for (const rule of auth.rules) {
        if (rule.role !== name) continue;
        const key = JSON.stringify([branding, id, rule.path]);
        if (keys.has(key)) continue;
        await pathrule.create({ ...rule, branding, role: id });
        keys.add(key);
      }
    }
  },
};
