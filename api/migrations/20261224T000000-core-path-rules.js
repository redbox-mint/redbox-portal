'use strict';

module.exports = {
  name: '20261224T000000-core-path-rules',
  up: async ({ context: sails }) => {
    const { pathrule, role } = sails.models;
    const existing = await pathrule.find({});
    // Leave initial seeding (including hook rules) to normal bootstrap.
    if (!existing.length) return;

    const { auth, normalizeRulePath, canIntroduceGrant } = require('@researchdatabox/redbox-core');
    const keyFor = (brand, roleId, path) => JSON.stringify([brand, roleId, normalizeRulePath(path)]);
    const keys = new Set(existing.map(row => keyFor(row.branding, row.role, row.path)));
    for (const { id, name, branding } of await role.find({})) {
      if (!branding) continue;
      const original = existing.filter(row => row.branding === branding && row.role === id);
      for (const rule of auth.rules) {
        if (rule.role !== name) continue;
        // Leave all evidence used by repairLibrarianMetadataDefault untouched.
        // Even a different role's metadata grant changes the bootstrap decision.
        const path = normalizeRulePath(rule.path);
        if (path.includes('recordmeta') || (name === 'Librarians' &&
            (path === '/:branding/:portal/record(/*)' || (!rule.can_read && !rule.can_update)))) continue;
        const key = keyFor(branding, id, rule.path);
        if (keys.has(key)) continue;
        if (!canIntroduceGrant(rule.path, name, original)) {
          sails.log?.warn('Retained missing or modified legacy path grant for review.');
          continue;
        }
        await pathrule.create({ ...rule, branding, role: id });
        keys.add(key);
      }
    }
  },
};
