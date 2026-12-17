import type { AppConfigSecretsConfig } from '../config/appConfigSecrets.config';
import { AppConfigSecrets as SecretStore } from '../configuration/AppConfigSecrets';
import { getConfigurationRepositories } from '../persistence/runtime';

export {
  isAppConfigSecretReference,
  type AppConfigBundleLease,
  type AppConfigSecretReference,
} from '../configuration/AppConfigSecrets';

/** Resolve Sails dependencies only when an operation needs them. */
export class AppConfigSecrets extends SecretStore {
  constructor(config: AppConfigSecretsConfig) {
    super(config, {
      leases: () => getConfigurationRepositories().secretLeases,
      get log() {
        return sails.log;
      },
    });
  }
}
