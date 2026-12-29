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
