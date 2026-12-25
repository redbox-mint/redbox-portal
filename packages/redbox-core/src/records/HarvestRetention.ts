import { isPlainObject } from 'lodash';
import { harvestRuns, type HarvestHistoryRetentionConfig } from '../config/harvestRuns.config';
import type { HarvestHistoryRetentionOptions } from '../utilities/HarvestHistoryRetention';

/** Capture maintenance inputs before resolving storage. The pruning utility validates individual fields. */
export function snapshotHarvestRetention(
  retention: Partial<HarvestHistoryRetentionConfig> | undefined,
  options: HarvestHistoryRetentionOptions
) {
  if (retention !== undefined && !isPlainObject(retention)) {
    throw new TypeError('Harvest history retention settings must be an object.');
  }
  // Options may expose dryRun through an inherited accessor.
  if (Array.isArray(options) || Object.prototype.toString.call(options) !== '[object Object]') {
    throw new TypeError('Harvest history retention options must be an object.');
  }
  const config = { ...harvestRuns.retention, ...retention };
  const { dryRun } = options;
  return { config, options: dryRun === undefined ? {} : { dryRun } };
}
