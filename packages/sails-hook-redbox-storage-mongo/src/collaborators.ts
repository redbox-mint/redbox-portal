import type { runtimeReportingRegistry, FigshareQueueAccess, RecordTypes, StorageDisks, StorageFormReader } from '@researchdatabox/redbox-core/extensions/storage';

export interface StorageCollaborators {
  readonly reportingRegistry?: typeof runtimeReportingRegistry;
  readonly queueAccess?: FigshareQueueAccess;
  readonly log: Pick<Console, 'error'> & { verbose(...args: unknown[]): void };
  readonly recordTypes: Pick<RecordTypes, 'get'>;
  readonly forms: StorageFormReader;
  preflightRelatedBatch?(type: string, rows: readonly unknown[]): Promise<void>;
  readonly disks: StorageDisks;
  translate(key: string): string;
  exportMaxRecords(): number;
}
