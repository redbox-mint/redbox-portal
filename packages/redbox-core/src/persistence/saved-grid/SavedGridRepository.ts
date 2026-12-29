import type { ExplorerQueryAuthor } from '@researchdatabox/sails-ng-common';
import type { SavedGridDefinition, SavedGridScope, SavedGridListOptions } from '../../services/SavedGridService';

export interface StoredGrid extends SavedGridScope {
  id: string;
  definition: SavedGridDefinition;
  revision: number;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: ExplorerQueryAuthor;
}

export interface SavedGridRepository {
  read(scope: SavedGridScope, id: string): Promise<StoredGrid | null>;
  sources(scope: SavedGridScope, ids: string[]): Promise<StoredGrid[]>;
  list(scope: SavedGridScope, after: string | undefined, options: SavedGridListOptions): Promise<StoredGrid[]>;
  create(row: Omit<StoredGrid, 'id'>): Promise<StoredGrid>;
  update(
    scope: SavedGridScope,
    id: string,
    revision: number,
    changes: Pick<StoredGrid, 'definition' | 'updatedAt' | 'updatedBy'>
  ): Promise<StoredGrid | null>;
  remove(scope: SavedGridScope, id: string, revision: number): Promise<boolean>;
}
