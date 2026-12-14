import { ConfigModelRegistry, type ConfigModelInfo, type ConfigModelKey } from '../configuration/ConfigModelRegistry';

export type { ConfigModelFormAdapter, ConfigModelInfo, ConfigModelKey } from '../configuration/ConfigModelRegistry';

// Sails hooks share one registry for the lifetime of the process.
const registry = new ConfigModelRegistry();

export class ConfigModels {
  public static getModelInfo(key: ConfigModelKey): ConfigModelInfo;
  public static getModelInfo(key: string): ConfigModelInfo | undefined;
  public static getModelInfo(key: string): ConfigModelInfo | undefined {
    return registry.getModelInfo(key);
  }

  public static getConfigKeys(): ConfigModelKey[] {
    return registry.getConfigKeys() as ConfigModelKey[];
  }

  /**
   * Allow extensions/hooks to register additional config models at runtime.
   * If a key already exists, it will be overwritten unless preventOverride is true.
   */
  public static register(key: string, modelInfo: ConfigModelInfo, options?: { preventOverride?: boolean }): void {
    registry.register(key, modelInfo, options);
  }
}
