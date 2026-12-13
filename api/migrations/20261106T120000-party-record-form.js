'use strict';

// Upgrade only the stock read-only starting party workflow. Custom forms stay selected.
module.exports = {
  name: '20261106T120000-party-record-form',
  up: async ({ context: sails }) => {
    const { recordTypes, workflows } = require('@researchdatabox/redbox-core').getReferenceRepositories(sails);
    for (const type of await recordTypes.listPartyTypes()) {
      for (const step of await workflows.listForRecordType(type.id)) {
        if (!step.starting || step.config.form !== 'generated-view-only') continue;
        const config = { ...step.config, form: 'party-1.0-draft' };
        await sails.services.formsservice.bootstrap({ ...step, config }, String(type.branding));
        if (!await workflows.setStartingConfig(step.id, type.id, config)) throw new Error('Party workflow changed during migration');
      }
    }
  },
};
