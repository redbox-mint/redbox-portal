'use strict';

const {
  BRANDING_TYPEFACE_MIGRATION_NAME,
  migrateBrandingTypefaces,
} = require('@researchdatabox/redbox-core/dist/branding/typefaceMigration');

module.exports = {
  name: BRANDING_TYPEFACE_MIGRATION_NAME,
  up: async ({ context: owner } = {}) => {
    if (!owner) throw new Error('branding-typeface-backfill-models-unavailable');
    const { getBrandingRepository } = require('@researchdatabox/redbox-core/dist/persistence/branding/runtime');
    await migrateBrandingTypefaces({
      repository: getBrandingRepository(owner),
      get historyMaxVersions() {
        return owner.config?.branding?.historyMaxVersions;
      },
      log: owner.log,
    });
  },
};
