export type {
  CompanionConfig,
  CompanionServerConfig,
  CompanionProviderCredentials,
  CompanionProviderOptions,
} from './companionDefaults.js';
import { resolveCompanionConfiguration } from './companionDefaults.js';

/** Temporary comparison adapter for the documented legacy UPPY environment. */
export const companion = resolveCompanionConfiguration(process.env, message => console.warn(message));
