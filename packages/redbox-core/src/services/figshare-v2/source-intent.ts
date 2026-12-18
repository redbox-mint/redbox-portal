import type { RecordModel } from '../../model/storage/RecordModel';
import type { RecordWriteOptions } from '../../RecordWriteOptions';
import type { FigshareSourceRequest } from '../../model/storage/FigshareSyncModel';
import { FigshareSourceIntents } from '../../records/FigshareSourceIntents';
import { resolveFigsharePublishingConfig } from './config';

export { evaluateSourceCondition } from '../../records/FigshareSourceIntents';

// Share warning history across saves and workers, but resolve the host only when needed.
const sourceIntents = new FigshareSourceIntents({
  config: record => resolveFigsharePublishingConfig(record, { requireToken: false }),
  get log() { return sails.log; },
});

export function prepareSourceIntent(
  record: Record<string, unknown>,
  recordType: unknown,
  events: string[],
  user: Record<string, unknown>,
  initialising: boolean,
  maintenance = false
): RecordWriteOptions['figshareIntent'] {
  return sourceIntents.prepareSourceIntent(record, recordType, events, user, initialising, maintenance);
}

export function currentExecutionEligible(
  recordType: unknown,
  policies: FigshareSourceRequest[],
  oid: string,
  record: RecordModel
): boolean {
  return sourceIntents.currentExecutionEligible(recordType, policies, oid, record);
}
