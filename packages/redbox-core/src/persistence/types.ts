/** Plain values crossing repository boundaries; BSON and driver handles stay private. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** IDs are opaque to callers. Concrete operations own their physical codecs. */
export type PersistenceId = string;
export type LogicalDatastore = 'mongodb' | 'redboxStorage';
export type PersistenceGroup =
  | 'migration'
  | 'reference'
  | 'configuration'
  | 'progress'
  | 'harvest'
  | 'emailTemplates'
  | 'exports'
  | 'siem'
  | 'figshare'
  | 'generation'
  | 'identity'
  | 'vocabulary'
  | 'branding'
  | 'storage';

/** A resource must stop accepting work and await in-flight work before pools close. */
export interface PersistenceResource {
  /** Synchronously close producer admission. Must be idempotent and must not release dependencies. */
  quiesce?(): void;
  /** Absolute stop deadline, when called by the application. Native transports may terminate at it. */
  drain?(options?: { deadline?: number }): Promise<void>;
  close(): Promise<void>;
}
