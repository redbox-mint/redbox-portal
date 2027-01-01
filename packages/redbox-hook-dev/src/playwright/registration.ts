import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { recordtype } from '../config/recordtype.js';
import { workflow } from '../config/workflow.js';
import { FormConfigExports } from '../form-config/index.js';
import { createPlaywrightScenarios } from './catalogue.js';
import { buildScenarioRegistration } from './builders.js';
import type { ScenarioRegistration } from './types.js';

import { playwrightScenariosEnabled } from './environment.js';
export { playwrightScenariosEnabled } from './environment.js';

export function getPlaywrightRegistration(
  env: NodeJS.ProcessEnv = process.env
): ScenarioRegistration & { csp?: { directives: Record<string, string[]> } } {
  if (!playwrightScenariosEnabled(env)) {
    return { recordtype, workflow, forms: FormConfigExports };
  }

  const scenarios = buildScenarioRegistration(createPlaywrightScenarios());
  return {
    recordtype: { ...recordtype, ...scenarios.recordtype },
    workflow: { ...workflow, ...scenarios.workflow },
    forms: { ...FormConfigExports, ...scenarios.forms },
    csp: {
      directives: {
        'img-src': [
          "'self'",
          'data:',
          new URL(env.PLAYWRIGHT_BROWSER_STUB_URL ?? 'http://playwright-stubs:8787').origin,
        ],
      },
    },
  };
}

export function getPlaywrightForms(env: NodeJS.ProcessEnv = process.env): Record<string, FormConfigFrame> {
  return getPlaywrightRegistration(env).forms as Record<string, FormConfigFrame>;
}
