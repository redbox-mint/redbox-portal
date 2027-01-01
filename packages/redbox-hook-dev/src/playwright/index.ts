/** Pure catalogue exports. This module does not initialise Sails or load the
 * hook runtime entrypoint, so listing scenarios is safe in scripts and CI. */
export {
  playwrightScenarios,
  playwrightScenarioIds,
  getPlaywrightScenario,
  createPlaywrightScenarios,
} from './catalogue.js';
export { namesForScenario, buildScenarioForm, buildScenarioRegistration } from './builders.js';
export { getPlaywrightRegistration, getPlaywrightForms, playwrightScenariosEnabled } from './registration.js';
export type { PlaywrightScenario, ScenarioNames, ScenarioRegistration } from './types.js';
export { initialisationForm } from './scenarios/initialisation.js';
export { expressionForm } from './scenarios/expressions.js';
export { behaviourForm } from './scenarios/behaviours.js';
export { validationForm } from './scenarios/validation.js';
export { structureForm } from './scenarios/structure.js';
export { primitiveForm } from './scenarios/primitives.js';
export { integrationComponentForm } from './scenarios/components.js';
export { lifecycleForm, lifecycleRecordType } from './scenarios/lifecycle.js';
