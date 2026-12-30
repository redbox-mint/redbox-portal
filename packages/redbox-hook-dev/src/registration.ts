import { namedQuery } from './config/related-record-examples.js';
import { dashboardtype } from './config/dashboardtype.js';
import { dashboardview } from './config/dashboardview.js';
import { workspacetype } from './config/workspacetype.js';
import { brandingConfigurationDefaults } from './config/brandingConfigurationDefaults.js';
import { auth } from './config/auth.js';
import { record } from './config/record.js';
import { routes } from './config/routes.js';
import { views } from './config/views.js';
import { jsonld } from './config/jsonld.js';
import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { getPlaywrightRegistration } from './playwright/registration.js';

/** The host consumes these demo/scenario declarations; neither path writes data. */
export function getDevelopmentRegistration(env: NodeJS.ProcessEnv = process.env) {
  const scenario = getPlaywrightRegistration(env);
  return {
    config: {
      recordtype: scenario.recordtype,
      workflow: scenario.workflow,
      ...(scenario.csp ? { csp: scenario.csp } : {}),
      namedQuery,
      dashboardtype,
      dashboardview,
      workspacetype,
      brandingConfigurationDefaults,
      auth,
      record,
      routes,
      views,
      jsonld,
    },
    forms: scenario.forms as Record<string, FormConfigFrame>,
  };
}
