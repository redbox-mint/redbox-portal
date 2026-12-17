import { isDeepStrictEqual } from 'node:util';
import type { AgendaQueueInput } from './AgendaQueue';
import type { PersistenceOwner } from '../persistence/owner';
import { agendaDatabase } from './indexes';
import { convertBuiltinRecordHook } from '../recordTypes/RecordHookNames';
import { validateRecordHookConfiguration, RecordHookConfigurationError } from '../services/record-hooks/coordinator';

export const QUEUED_PAYLOAD_OPERATIONS_MIGRATION_NAME = '20261025T010000-v6-persisted-queued-record-hook-operations';

/** Existing queue payloads are data, never executable service-path dispatch. */
export function convertQueuedRecordHookData(
  value: unknown,
  resolveOperation?: (name: string) => unknown
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid queued record hook data.');
  const data = value as Record<string, unknown>;
  const triggerConfiguration = convertBuiltinRecordHook(data.triggerConfiguration);
  if (resolveOperation) {
    validateRecordHookConfiguration({ hooks: { queued: { pre: [triggerConfiguration] } } }, ['queued'], hook => {
      if (!hook || typeof hook !== 'object' || !('function' in hook) || typeof hook.function !== 'string')
        throw new RecordHookConfigurationError('Invalid queued record operation');
      const operation = resolveOperation(hook.function);
      if (typeof operation !== 'function')
        throw new RecordHookConfigurationError('Unregistered queued record operation');
      return (...args: unknown[]) => operation(...args);
    });
  }
  return { ...data, triggerConfiguration };
}

/** Claims/writers must be stopped. Validate all selected Mongo jobs before writing any. */
export async function migrateQueuedRecordHooks(
  owner: PersistenceOwner,
  config: AgendaQueueInput['config'],
  resolveOperation?: (name: string) => unknown
): Promise<number> {
  const options = config.options ?? {};
  const jobs = Array.isArray(config.jobs)
    ? config.jobs
    : Object.entries(config.jobs).map(([name, job]) => ({ name, ...job }));
  const names = jobs
    .filter(
      job =>
        job.fnName === 'rdmpservice.queuedTriggerSubscriptionHandler' &&
        (job.backend ?? options.backend ?? 'mongodb') === 'mongodb'
    )
    .map(job => job.name);
  if (!names.length) return 0;
  const db = await agendaDatabase(owner, options);
  const collection = db.collection(options.collection || 'agendaJobs');
  const pending = [];
  for (const row of await collection.find({ name: { $in: names } }).toArray()) {
    try {
      const converted = convertQueuedRecordHookData(row.data, resolveOperation);
      const original = (row.data as Record<string, unknown>).triggerConfiguration;
      if (!isDeepStrictEqual(original, converted.triggerConfiguration))
        pending.push({ id: row._id, original, converted: converted.triggerConfiguration });
    } catch {
      throw new Error('Queued record hook conversion failed; convert unsupported declarations before retrying.');
    }
  }
  for (const row of pending) {
    const result = await collection.updateOne(
      { _id: row.id, 'data.triggerConfiguration': row.original },
      { $set: { 'data.triggerConfiguration': row.converted } }
    );
    if (result.matchedCount !== 1)
      throw new Error('Queued record hook changed during migration; stop other writers and retry.');
  }
  return pending.length;
}
