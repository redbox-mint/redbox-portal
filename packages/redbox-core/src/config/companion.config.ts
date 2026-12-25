import { resolveCompanionConfiguration } from './companionDefaults';

export type {
  CompanionConfig,
  CompanionProviderCredentials,
  CompanionProviderOptions,
  CompanionServerConfig,
} from './companionDefaults';

/** Uppy Companion middleware configuration for sails.config.companion. */
export const companion = resolveCompanionConfiguration(process.env, message => console.warn(message));
