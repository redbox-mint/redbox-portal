import core = require('@researchdatabox/redbox-core');
import config = require('@researchdatabox/redbox-core/dist/config');
import application = require('@researchdatabox/redbox-core/application');
import extensions = require('@researchdatabox/redbox-core/extensions');
import portal = require('@researchdatabox/redbox-core/portal');

let starts = 0;
let stops = 0;

export const legacyModule = {
  name: 'packedLegacy',
  create: (): application.ApplicationModule => ({
    initialize: async () => {
      starts++;
    },
    close: async () => {
      stops++;
    },
  }),
};

export function lifecycleCounts() {
  return { starts, stops };
}

export function registerRedboxExtension(): extensions.RedboxExtensionV2 {
  return { apiVersion: 2, modules: [legacyModule] };
}

export const configuration: typeof core.Config = core.Config;
export const legacyConfiguration: typeof config.Config = config.Config;
export const createPortal: typeof portal.createPortalFastifyApplication = portal.createPortalFastifyApplication;
