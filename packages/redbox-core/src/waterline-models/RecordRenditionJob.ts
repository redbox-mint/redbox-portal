import { Attr, Entity, toWaterlineModelDef } from '../decorators';

export type RecordRenditionJobState = 'queued' | 'running' | 'retrying' | 'ready' | 'failed' | 'superseded';

export interface RecordRenditionJobKey {
  brandId: string;
  oid: string;
  revision: number;
  rendition: string;
}

export interface RecordRenditionJobRow extends RecordRenditionJobKey {
  status: RecordRenditionJobState;
  fileId?: string;
  artifactId?: string;
  retiredArtifactIds?: string[];
  attempts?: number;
  renderOptions?: Record<string, unknown>;
  leaseId?: string;
  leaseUntil?: number;
}

@Entity('recordrenditionjob', { indexes: [{ attributes: { brandId: 1, oid: 1, rendition: 1, revision: 1 }, unique: true }] })
class RecordRenditionJobClass {
  @Attr({ type: 'string', required: true }) public brandId!: string;
  @Attr({ type: 'string', required: true }) public oid!: string;
  @Attr({ type: 'number', required: true }) public revision!: number;
  @Attr({ type: 'string', required: true }) public rendition!: string;
  @Attr({ type: 'string', required: true }) public status!: RecordRenditionJobState;
  @Attr({ type: 'string' }) public fileId?: string;
  @Attr({ type: 'string' }) public artifactId?: string;
  @Attr({ type: 'json' }) public retiredArtifactIds?: string[];
  @Attr({ type: 'number' }) public attempts?: number;
  @Attr({ type: 'json' }) public renderOptions?: Record<string, unknown>;
  @Attr({ type: 'string' }) public leaseId?: string;
  @Attr({ type: 'number' }) public leaseUntil?: number;
}

export const RecordRenditionJobWLDef = toWaterlineModelDef(RecordRenditionJobClass);

interface RecordRenditionJobModel {
  tableName: string;
  getDatastore(): { manager: import('mongodb').Db };
  find(criteria: Partial<RecordRenditionJobKey>): PromiseLike<RecordRenditionJobRow[]>;
  findOrCreate(criteria: RecordRenditionJobKey, initial: RecordRenditionJobRow):
    PromiseLike<RecordRenditionJobRow> & {
      exec(callback: (error: Error | null, row: RecordRenditionJobRow, created: boolean) => void): void;
    };
}

declare global {
  const RecordRenditionJob: RecordRenditionJobModel;
}
