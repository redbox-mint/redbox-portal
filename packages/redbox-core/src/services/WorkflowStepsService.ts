import { ownedService } from './ownedService';
import { Services as Domain, type WorkflowStepsInput } from '../workflows/WorkflowSteps';
import { getReferenceRepositories } from '../persistence/runtime';
const Service = ownedService(Domain.WorkflowSteps, (): WorkflowStepsInput => ({
  get log() { return sails.log; },
  get config() { return sails.config; },
  get references() { return getReferenceRepositories(); },
  async initialiseDashboardSettings(recordType) {
    const branding = (recordType as { branding?: string | { id?: string } }).branding;
    const id = typeof branding === 'object' ? branding?.id : branding;
    if (id && typeof DashboardConfigService !== 'undefined' && DashboardConfigService.isReady?.()) {
      await DashboardConfigService.initialiseMissingTargets(BrandingService.getBrandById(String(id)));
    }
  },
}));

export namespace Services {
  export class WorkflowSteps extends Service {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'create',
      'get',
      'getFirst',
      'getAllForRecordType',
      'getAllForRecordTypeIncludingHidden'
    ];
  }
}

declare global {
  let WorkflowStepsService: Services.WorkflowSteps;
}
