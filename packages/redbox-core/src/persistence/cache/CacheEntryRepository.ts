import type { JsonValue } from '../types';
export type { JsonValue } from '../types';

export interface CacheEntryRecord {
  id: string;
  name: string;
  data?: JsonValue;
  /** Epoch seconds for cached data and branding previews. Lookup claims retain epoch milliseconds. */
  ts_added: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CacheEntryWrite {
  name: string;
  data?: JsonValue;
  ts_added: number;
}

/**
 * ReDBox's cache persistence seam. Every failure rejects; adapter errors retain
 * their original cause/identity unless a caller needs a normalized category.
 * Party tickets and vocabulary locks use conditional deletion.
 */
export interface CacheEntryRepository {
  expirePreviews(prefix: 'party-import:' | 'branding-preview-images:', before: number): Promise<void>;
  consumePartyTicket(token: string, hash: string): Promise<boolean>;
  releaseSourceClaim(name: string, owner: string, brandId: string): Promise<void>;
  /** Returns null on a miss. Records contain plain JSON, string IDs and optional ISO string timestamps. */
  findByName(name: string): Promise<CacheEntryRecord | null>;
  /** Omitted data creates null with the default model; no fetched row is exposed. */
  create(entry: CacheEntryWrite): Promise<void>;
  /** Missing names are a no-op. Omitted data leaves existing data unchanged. */
  updateByName(name: string, entry: CacheEntryWrite): Promise<void>;
  /** Missing IDs are a no-op. IDs are opaque strings, not necessarily ObjectId hex. */
  deleteById(id: string): Promise<void>;
}
