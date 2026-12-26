'use strict';

const backfill = require('./20261224T000000-core-path-rules');

module.exports = {
  name: '20261226T010000-complete-core-path-rules',
  up: async params => {
    if (params.context.config?.appmode?.portalUpgrade !== true) return;
    await backfill.up(params, module.exports.name);
  },
};
