import { hostService } from './hostService';
import { Services as Owned, type DashboardTypesInput } from '../dashboards/DashboardTypes';
import { getConfigurationRepositories, getReferenceRepositories } from '../persistence/runtime';

export namespace Services {
  export type DashboardRowConfig = Owned.DashboardRowConfig;
  export type DashboardTableConfig = Owned.DashboardTableConfig;
  export type RecordTypeDashboardConfig = Owned.RecordTypeDashboardConfig;
  export type DashboardRule = Owned.DashboardRule;
  export type DashboardRuleSet = Owned.DashboardRuleSet;
  export type DashboardViewConfig = Owned.DashboardViewConfig;
  export type DashboardViewStepConfig = Owned.DashboardViewStepConfig;
  export type DashboardTypeConfig = Owned.DashboardTypeConfig;

  export class DashboardTypes extends hostService(Owned.DashboardTypes) {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'create',
      'createDashboardType',
      'get',
      'getAll',
      'getAllDashboardTypeDefinitions',
      'getDashboardTypeDefinition',
      'updateDashboardType',
      'deleteDashboardType',
      'getDashboardTableConfig',
      'getRecordTypeDashboardConfig',
      'extractDashboardTemplates',
      'getDashboardView',
      'getDashboardViewStep',
      'extractDashboardViewTemplates',
      'buildDashboardTemplateKeyPrefix'
    ];

    constructor() {
      super({
        get references() { return getReferenceRepositories(); },
        get configuration() { return getConfigurationRepositories(); },
        get log() { return sails.log; },
        get recordTypes() { return RecordTypesService; },
        get dashboardConfig() { return DashboardConfigService; },
        get config() { return sails.config as DashboardTypesInput['config']; },
      });
    }
  }
}

declare global {
  let DashboardTypesService: Services.DashboardTypes;
}
