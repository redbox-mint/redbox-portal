import { Attr, Entity, toWaterlineModelDef } from '../decorators';

export type RecordPdfJobState = 'queued' | 'running' | 'retrying' | 'ready' | 'failed' | 'superseded';

export interface RecordPdfJobKey {
  brandId: string;
  oid: string;
  revision: number;
}

export interface RecordPdfJobRow extends RecordPdfJobKey {
  status: RecordPdfJobState;
  fileId?: string;
}

@Entity('recordpdfjob', { indexes: [{ attributes: { brandId: 1, oid: 1, revision: 1 }, unique: true }] })
class RecordPdfJobClass {
  @Attr({ type: 'string', required: true }) public brandId!: string;
  @Attr({ type: 'string', required: true }) public oid!: string;
  @Attr({ type: 'number', required: true }) public revision!: number;
  @Attr({ type: 'string', required: true }) public status!: RecordPdfJobState;
  @Attr({ type: 'string' }) public fileId?: string;
}

export const RecordPdfJobWLDef = toWaterlineModelDef(RecordPdfJobClass);

interface RecordPdfJobModel {
  tableName: string;
  getDatastore(): { manager: import('mongodb').Db };
  find(criteria: Partial<RecordPdfJobKey>): PromiseLike<RecordPdfJobRow[]>;
  findOrCreate(criteria: RecordPdfJobKey, initial: RecordPdfJobRow):
    PromiseLike<RecordPdfJobRow> & {
      exec(callback: (error: Error | null, row: RecordPdfJobRow, created: boolean) => void): void;
    };
  update(criteria: RecordPdfJobKey & { status: RecordPdfJobState[] }): {
    set(values: Partial<RecordPdfJobRow>): PromiseLike<unknown>;
  };
}

declare global {
  const RecordPdfJob: RecordPdfJobModel;
}
