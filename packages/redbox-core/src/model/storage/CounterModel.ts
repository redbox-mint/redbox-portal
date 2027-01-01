import type { BrandingModel } from './BrandingModel.js';

export interface CounterModel {
  name: string;
  branding: BrandingModel;
  value: number;
}
