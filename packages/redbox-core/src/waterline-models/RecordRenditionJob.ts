import { Attr, Entity, toWaterlineModelDef } from '../decorators';

import type { RecordRenditionJobState } from '../model/storage/RecordRenditionJob';
export type { RecordRenditionJobKey, RecordRenditionJobRow, RecordRenditionJobState } from '../model/storage/RecordRenditionJob';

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
