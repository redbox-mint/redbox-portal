'use strict';
const { defineRedboxHook, Config } = require('@researchdatabox/redbox-core');
const { seed } = require('./seed');
const { configuration, form, formName } = require('./data.cjs');
module.exports = defineRedboxHook({
  registerRedboxConfig: () => configuration(
    process.env.REDBOX_DEMO_URL,
    process.env.REDBOX_DEMO_ADMIN_PASSWORD,
    process.env.REDBOX_DEMO_OIDC_SECRET,
    Config.reporting
  ),
  registerRedboxFormConfigs: () => ({ [formName]: form }),
  additionalExports: { registerRedboxBootstrap: () => () => seed(form) },
});
