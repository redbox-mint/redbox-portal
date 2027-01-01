import type { BrandingModel } from './BrandingModel.js';

export interface AppConfigModel {
  configKey: string;
  branding: BrandingModel;
  configData?: {
    [key: string]: unknown;
  };
}
