'use strict';

module.exports = {
  name: '20261226T010000-complete-core-path-rules',
  up: async ({ context: sails }) => {
    if (sails.config?.appmode?.portalUpgrade !== true) return;
    const { pathrule, role } = sails.models;
    const existing = await pathrule.find({});

    const { auth, normalizeRulePath, canIntroduceGrant } = require('@researchdatabox/redbox-core');
    const keyFor = (brand, roleId, path) => JSON.stringify([brand, roleId, normalizeRulePath(path)]);
    const keys = new Set(existing.map(row => keyFor(row.branding, row.role, row.path)));
    for (const { id, name, branding } of await role.find({})) {
      if (!branding) continue;
      const original = existing.filter(row => row.branding === branding && row.role === id);
      for (const rule of auth.rules) {
        if (rule.role !== name) continue;
        // A withdrawn record grant must not implicitly restore metadata access.
        if (
          name === 'Librarians' &&
          rule.path === '/:branding/:portal/recordmeta(/*)' &&
          existing.some(
            row =>
              row.branding === branding &&
              row.role === id &&
              (row.custom ||
                (!row.can_read && !row.can_update) ||
                (normalizeRulePath(row.path) === '/:branding/:portal/record(/*)' && !row.can_update))
          )
        )
          continue;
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
