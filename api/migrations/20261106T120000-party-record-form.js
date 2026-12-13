'use strict';

// Upgrade only the stock read-only starting party workflow. Custom forms stay selected.
module.exports = {
  name: '20261106T120000-party-record-form',
  up: async ({ context: sails }) => {
    const { forms, recordTypes, workflows } = require('@researchdatabox/redbox-core').getReferenceRepositories(sails);
    for (const type of await recordTypes.listPartyTypes()) {
      for (const step of await workflows.listForRecordType(type.id)) {
        if (!step.starting || step.config.form !== 'generated-view-only') continue;
        const branding = String(type.branding);
        const name = 'party-1.0-draft';
        let draft;
        if (step.form) {
          const [linked] = await forms.findByIds([step.form]);
          if (!linked || linked.branding !== branding) continue;
          // An interrupted older bootstrap may already have attached the draft.
          if (linked.name === name) draft = linked;
          else if (linked.name !== step.config.form) continue;
        }
        draft ??= await forms.findByName(name, branding);
        if (!draft) {
          // Create only the definition. A retry can reuse it if the guarded link write fails.
          await sails.services.formsservice.bootstrap({
            id: step.id, config: { ...step.config, form: name }, definitionOnly: true,
          }, branding);
          draft = await forms.findByName(name, branding);
        }
        if (!draft || draft.branding !== branding) throw new Error(`Missing ${name} for Party workflow ${step.id}`);
        if (!await workflows.setStartingConfig(step, draft)) throw new Error('Party workflow changed during migration');
      }
    }
  },
};
