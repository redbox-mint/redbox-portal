import { hostService } from './hostService';
import { Services as Owned, type DashboardConfigInput } from '../dashboards/DashboardConfig';
import { readFileSync } from 'node:fs';
import { getBrandingRepository, getConfigurationRepositories, getReferenceRepositories, getMigrationLedgerRepository } from '../persistence/runtime';
export { DASHBOARD_CONFIGURATION_MIGRATION_NAME, DASHBOARD_LEGACY_OVERRIDE_KEY,
  DASHBOARD_LEGACY_SNAPSHOT_KEY, RESERVED_DASHBOARD_APP_CONFIG_KEYS } from '../dashboards/DashboardConfig';

export namespace Services {
  export type DashboardConfigErrorCode = Owned.DashboardConfigErrorCode;
  export const DashboardConfigError = Owned.DashboardConfigError;
  export type DashboardConfigError = Owned.DashboardConfigError;
  export type DashboardTargetInfo = Owned.DashboardTargetInfo;
  export type DashboardTargetCatalogue = Owned.DashboardTargetCatalogue;
  export type DashboardTargetSettingsResult = Owned.DashboardTargetSettingsResult;
  export type DashboardValidationResult = Owned.DashboardValidationResult;
  export type DashboardSaveRequest = Owned.DashboardSaveRequest;
  export type DashboardCopyRequest = Owned.DashboardCopyRequest;
  export type DashboardCopyApplyRequest = Owned.DashboardCopyApplyRequest;
  export type DashboardCopyPreview = Owned.DashboardCopyPreview;
  export type DashboardRuntimeSettings = Owned.DashboardRuntimeSettings;
  export type LegacyPreflightReport = Owned.LegacyPreflightReport;
  export type DashboardCallerOptions = Owned.DashboardCallerOptions;

  export class DashboardConfig extends hostService(Owned.DashboardConfig) {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'isReady',
      'initialiseAfterBootstrap',
      'initialiseMissingTargets',
      'getTargetCatalogue',
      'getTargetSettings',
      'validateTargetSettings',
      'saveTargetSettings',
      'previewCopy',
      'applyCopy',
      'getRuntimeSettings',
      'getRuntimeTargetSettings',
      'getDashboardContext',
      'captureLegacyInput',
      'preflightLegacyMigration',
      'migrateLegacyConfiguration',
      'isReservedAppConfigKey',
      'getFieldCatalogue'
    ];

    // Sails callers inspect the in-memory declaration, including undefined own properties.
    protected override rawLegacyDeclaration(declaration: Record<string, unknown>): Record<string, unknown> {
      return declaration;
    }

    constructor() {
      super({
        get references() { return getReferenceRepositories(); },
        get configuration() { return getConfigurationRepositories(); },
        get log() { return sails.log; },
        get recordTypes() { return RecordTypesService; },
        get brands() { return getBrandingRepository(); },
        get migrations() { return getMigrationLedgerRepository(); },
        get workflowSteps() { return WorkflowStepsService; },
        get schema() { return sails.services?.recordschemaservice as unknown as DashboardConfigInput['schema']; },
        availableBrands: () => BrandingService.getAvailable(),
        getBrand: name => BrandingService.getBrand(name),
        config: {
          get dashboardview() { return sails.config.dashboardview; },
          get dashboardtype() { return sails.config.dashboardtype; },
          get auth() { return sails.config.auth; },
          get brandingConfigurationDefaults() { return sails.config.brandingConfigurationDefaults; },
          get dashboardMigrationResolutions() {
            const file = process.env.REDBOX_DASHBOARD_MIGRATION_RESOLUTIONS;
            return file ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
          },
        },
      });
    }
  }
}

declare global {
  let DashboardConfigService: Services.DashboardConfig;
}
