import type { RoleModel } from './RoleModel.js';
import type { BrandingImages } from '../BrandingImages.js';
import type { BrandingTypefaceState } from '../BrandingTypeface.js';

export class BrandingModel {
  id: string = '';
  name: string = '';
  css: string = '';
  logo?: Record<string, unknown>;
  favicon?: Record<string, unknown>;
  roles: RoleModel[] = [];
  variables?: Record<string, string>;
  version?: number;
  hash?: string;
  typeface?: BrandingTypefaceState | null;
  draftTypeface?: BrandingTypefaceState | null;
  draftImages?: BrandingImages | null;
  imageCleanup?: string[];
  draftRevision?: number;
}
