'use strict';
const { configuration } = require('./hook/data.cjs');
const { REDBOX_PUBLIC_URL, REDBOX_ADMIN_PASSWORD, RBPORTAL_DEMO_OIDC_SECRET } = process.env;
if (!REDBOX_ADMIN_PASSWORD || !RBPORTAL_DEMO_OIDC_SECRET) throw new Error('Missing demo credentials');
const { reporting, recordtype, workflow, brandingConfigurationDefaults } =
  configuration(REDBOX_PUBLIC_URL, REDBOX_ADMIN_PASSWORD, RBPORTAL_DEMO_OIDC_SECRET, {});
module.exports = {
  reporting, recordtype, workflow, brandingConfigurationDefaults,
  server: { trustProxy: true },
  generation: { bootstrap: { enabled: false } },
  vocab: { bootstrapRvaImports: false, bootstrapFigshareImports: false },
  redboxSession: { name: 'redbox.reporting-demo.sid', cookie: { secure: true, httpOnly: true, sameSite: 'lax' } },
  csp: { extras: [] },
};
