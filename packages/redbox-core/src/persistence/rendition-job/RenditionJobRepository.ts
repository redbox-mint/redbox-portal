import type { RecordRenditionJobKey as Key, RecordRenditionJobRow as Job } from '../../model/storage/RecordRenditionJob';

export const historyBatchSize = 5;
export const leaseMs = 120_000;
export const activeStatuses: Job['status'][] = ['queued', 'running', 'retrying'];

type Mutation =
  | { action: 'attempt' }
  | { action: 'reserve'; fileId: string; retired?: string }
  | { action: 'retry'; at: number }
  | { action: 'renew' }
  | { action: 'publish'; status: Job['status']; fileId?: string };

export interface RenditionJobRepository {
  register(row: Job): Promise<boolean>;
  get(key: Key): Promise<Job | undefined>;
  previous(before: Key): Promise<Job[]>;
  claim(worker: string, leaseId: string): Promise<Job | null>;
  mutate(key: Key, leaseId: string, mutation: Mutation): Promise<boolean>;
}
