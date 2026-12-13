/** Plain values crossing repository boundaries; BSON and driver handles stay private. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** IDs are opaque to callers. Concrete operations own their physical codecs. */
export type PersistenceId = string;
export type LogicalDatastore = 'mongodb' | 'redboxStorage';
export type PersistenceBackend = 'prisma' | 'waterline';
export type PersistenceGroup =
  | 'migration'
  | 'reference'
  | 'configuration'
  | 'progress'
  | 'harvest'
  | 'siem'
  | 'figshare'
  | 'identity'
  | 'vocabulary'
  | 'branding'
  | 'email'
  | 'generation-profile'
  | 'generation-run'
  | 'generation-provenance'
  | 'knowledge'
  | 'generation-model'
  | 'rendition-job'
  | 'export-job'
  | 'saved-grid'
  | 'storage';

/** A resource must stop accepting work and await in-flight work before pools close. */
export interface PersistenceResource {
  drain?(): Promise<void>;
  close(): Promise<void>;
}
