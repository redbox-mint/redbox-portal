import { Services as services } from '../CoreService';
import { ConfigModels } from '../configmodels/ConfigModels';
import { getConfigurationRepositories } from '../persistence/runtime';
import { AppConfigs as Application } from '../configuration/AppConfigs';
import { testIntegrationConnection } from './IntegrationConnectionTest';

export {
  APP_CONFIG_SECRET_MASK,
  APP_CONFIG_SECRET_CLEAR,
  APP_CONFIG_SECRET_RETAIN_PREFIX,
} from '../configuration/AppConfigs';

export namespace Services {
  export class AppConfigs extends services.Core.Service {
    private readonly application: Application = new Application(
      {
        get config() {
          return sails.config;
        },
        get log() {
          return sails.log;
        },
        get repository() {
          return getConfigurationRepositories();
        },
        models: ConfigModels,
        availableBrands: () => BrandingService.getAvailable(),
        getBrand: name => BrandingService.getBrand(name),
        getBrandById: id => BrandingService.getBrandById(id),
        testIntegrationConnection,
      },
      this
    );

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'getAllConfigurationForBrand',
      'loadAppConfigurationModel',
      'getAppConfigurationForBrand',
      'getMaskedAppConfigurationForBrand',
      'createOrUpdateConfig',
      'resetConfig',
      'testConnection',
      'getAppConfigForm',
      'getAppConfigByBrandAndKey',
      'hasConfigOverride',
      'resetConfigOverride',
      'createConfig',
      'registerConfigModel',
      'setGenerationProviderKey',
      'getGenerationProviderKey',
    ];

    get brandingAppConfigMap() {
      return this.application.brandingAppConfigMap;
    }
    set brandingAppConfigMap(value: Application['brandingAppConfigMap']) {
      this.application.brandingAppConfigMap = value;
    }

    get modelSchemaMap() {
      return this.application.modelSchemaMap;
    }
    set modelSchemaMap(value: Application['modelSchemaMap']) {
      this.application.modelSchemaMap = value;
    }

    public bootstrap: Application['bootstrap'] = (...args) => this.application.bootstrap(...args);

    public initAllConfigFormSchemas(...args: Parameters<Application['initAllConfigFormSchemas']>) {
      return this.application.initAllConfigFormSchemas(...args);
    }

    public getAppConfigurationForBrand(...args: Parameters<Application['getAppConfigurationForBrand']>) {
      return this.application.getAppConfigurationForBrand(...args);
    }

    public getMaskedAppConfigurationForBrand(...args: Parameters<Application['getMaskedAppConfigurationForBrand']>) {
      return this.application.getMaskedAppConfigurationForBrand(...args);
    }

    public getAllConfigurationForBrand: Application['getAllConfigurationForBrand'] = (...args) =>
      this.application.getAllConfigurationForBrand(...args);

    public loadAppConfigurationModel(...args: Parameters<Application['loadAppConfigurationModel']>) {
      return this.application.loadAppConfigurationModel(...args);
    }

    public getAppConfigByBrandAndKey(...args: Parameters<Application['getAppConfigByBrandAndKey']>) {
      return this.application.getAppConfigByBrandAndKey(...args);
    }

    public hasConfigOverride(...args: Parameters<Application['hasConfigOverride']>) {
      return this.application.hasConfigOverride(...args);
    }

    public resetConfigOverride(...args: Parameters<Application['resetConfigOverride']>) {
      return this.application.resetConfigOverride(...args);
    }

    public getGenerationProviderKey(...args: Parameters<Application['getGenerationProviderKey']>) {
      return this.application.getGenerationProviderKey(...args);
    }

    public setGenerationProviderKey(...args: Parameters<Application['setGenerationProviderKey']>) {
      return this.application.setGenerationProviderKey(...args);
    }

    public createOrUpdateConfig(...args: Parameters<Application['createOrUpdateConfig']>) {
      return this.application.createOrUpdateConfig(...args);
    }

    public createConfig(...args: Parameters<Application['createConfig']>) {
      return this.application.createConfig(...args);
    }

    public resetConfig(...args: Parameters<Application['resetConfig']>) {
      return this.application.resetConfig(...args);
    }

    public testConnection(...args: Parameters<Application['testConnection']>) {
      return this.application.testConnection(...args);
    }

    public getAppConfigForm(...args: Parameters<Application['getAppConfigForm']>) {
      return this.application.getAppConfigForm(...args);
    }

    public registerConfigModel(...args: Parameters<Application['registerConfigModel']>) {
      return this.application.registerConfigModel(...args);
    }
  }
}

declare global {
  let AppConfigService: Services.AppConfigs;
}
