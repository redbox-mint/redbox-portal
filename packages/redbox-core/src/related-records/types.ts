import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { UserModel } from '../model/storage/UserModel.js';

export interface RelatedRelationResolutionConfig {
  /** RFC 6901 pointers relative to source metadata; no implicit full projection. */
  metadataFields: string[];
}

/** Server-owned read authority. Audience never grants additional source access. */
export type RelatedRecordReadContext = {
  readonly brand: BrandingModel;
  readonly user: UserModel;
  /** Server-owned pre-save create intent; an allocated OID does not imply persistence. */
  readonly rootOperation?: 'create';
} & (
  | { readonly audience: 'browser' | 'api'; readonly serviceId?: never }
  | { readonly audience: 'service'; readonly serviceId: string }
);
