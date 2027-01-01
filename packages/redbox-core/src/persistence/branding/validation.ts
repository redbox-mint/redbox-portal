import type { BrandingCollection } from './fields.js';
import { brandingFields } from './fields.js';
import { normalizePersistenceFields } from '../fieldNormalization.js';
import type { BrandingValues } from './BrandingRepository.js';

export const normalizeBrandingFields = (
  collection: BrandingCollection,
  values: BrandingValues,
  patch: boolean
): BrandingValues => normalizePersistenceFields(brandingFields[collection], values, patch);
