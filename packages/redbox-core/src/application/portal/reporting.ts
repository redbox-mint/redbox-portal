import { firstValueFrom } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { PortalConfiguration } from '../../configuration/portal';
import type { Services as Users } from '../../identity/Users';
import { FormProjection } from '../../forms/FormProjection';
import { ReportingEngine, type ReportingServiceDependencies } from '../../reporting/engine';
import { createReportingRuntime, type ReportingRuntimeInput } from '../../reporting/runtimeFactory';
import { ReportingError, type ReportingProvider } from '../../reporting/types';

interface Sources {
  config: Pick<PortalConfiguration, 'reporting' | 'auth' | 'reusableFormDefinitions' | 'recordSchema' | 'record'> &
    Pick<ReportingRuntimeInput, 'recordtype'>;
  log: ILogger;
  brand: ReportingRuntimeInput['brand'];
  contributors: ReportingRuntimeInput['contributors'];
  users(): Pick<Users.Users, 'getUserWithId' | 'getEffectiveUser'>;
  forms(): ReportingRuntimeInput['forms'];
  types(): ReportingRuntimeInput['types'];
  workflows(): ReportingRuntimeInput['workflows'];
  records(): ReportingServiceDependencies['records'];
  search: ReportingServiceDependencies['search'];
  storage(): unknown;
}

/** Construction is offline. Domain handles are resolved only within the selected application's lifetime. */
export function portalReporting(input: Sources) {
  const { config, log } = input;
  const runtime = createReportingRuntime({
    log, reporting: config.reporting, recordtype: config.recordtype, reusable: config.reusableFormDefinitions,
    portal: config.auth.defaultPortal, limits: config.recordSchema.limits,
    brand: input.brand, contributors: input.contributors,
    stored: id => firstValueFrom(input.users().getUserWithId(id)),
    effective: row => firstValueFrom(input.users().getEffectiveUser(row)),
    get forms() { return input.forms(); },
    get workflows() { return input.workflows(); },
    get types() { return input.types(); },
    projection: new FormProjection(log, config.record),
  });
  const service = new ReportingEngine({
    registry: runtime.runtimeReportingRegistry,
    project: runtime.projectReportingMetadata,
    get records() { return input.records(); },
    search: input.search,
    provider() {
      const storage = input.storage();
      if (!storage || typeof storage !== 'object' || typeof Reflect.get(storage, 'executeReporting') !== 'function')
        throw new ReportingError('UNAVAILABLE');
      return storage as ReportingProvider;
    },
  }, log);
  return { service, resolvePrincipal: runtime.resolveReportingPrincipal, registry: runtime.runtimeReportingRegistry };
}
