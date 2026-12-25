import { firstValueFrom } from 'rxjs';
import { getIdentityRepositories } from '../persistence/runtime';
import { configuredRecordSchemaContributorRegistry } from '../record-catalogue/contributor-state';
import { createReportingRuntime } from './runtimeFactory';

// Comparison callers replace service and configuration bindings during lift.
export const { resolveReportingPrincipal, runtimeReportingRegistry, projectReportingMetadata } = createReportingRuntime({
  identityErrors: 'propagate',
  get log() { return sails.log; },
  get reporting() { return sails.config.reporting; },
  get recordtype() { return sails.config.recordtype; },
  get portal() { return sails.config.auth?.defaultPortal ?? 'default'; },
  get reusable() { return sails.config.reusableFormDefinitions; },
  get forms() { return FormsService; },
  get workflows() { return WorkflowStepsService; },
  get types() { return RecordTypesService; },
  get projection() { return FormRecordConsistencyService; },
  contributors: configuredRecordSchemaContributorRegistry,
  brand: name => BrandingService.getBrand(name),
  stored: id => getIdentityRepositories().one('user', { id }, { populate: ['roles'] }),
  effective: row => firstValueFrom(UsersService.getEffectiveUser(row)),
});
