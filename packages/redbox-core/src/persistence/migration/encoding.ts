import { normalizePersistenceField } from '../scalars.js';
import { persistenceStringTimestamps } from '../timestamps.js';
import { PersistenceError } from '../errors.js';
import type { MigrationExecution } from './MigrationLedgerRepository.js';

export function migrationName(value: unknown, stored = false): string {
  if (stored && typeof value !== 'string')
    throw new PersistenceError('invalid-migration', 'Stored migration names must use nonempty strings.');
  let name: unknown;
  try {
    name = normalizePersistenceField(value, { type: 'string', required: true }, false);
  } catch {
    throw new PersistenceError('invalid-migration', 'A migration requires a nonempty string name.');
  }
  if (typeof name !== 'string' || !name.length)
    throw new PersistenceError('invalid-migration', 'A migration requires a nonempty string name.');
  return name;
}

export function migrationValues(entry: MigrationExecution) {
  const values = {
    name: migrationName(entry.name),
    ranAt: 0,
    durationMs: 0,
    source: '',
    appVersion: '',
    executedBy: '',
  };
  for (const field of ['source', 'appVersion', 'ranAt', 'durationMs', 'executedBy'] as const) {
    try {
      Reflect.set(
        values,
        field,
        normalizePersistenceField(
          entry[field],
          { type: field === 'ranAt' || field === 'durationMs' ? 'number' : 'string', required: field === 'ranAt' },
          false
        )
      );
    } catch {
      throw new PersistenceError(
        'invalid-migration',
        'Migration fields require finite numeric milliseconds and scalar string metadata.'
      );
    }
  }
  return { ...values, ...persistenceStringTimestamps({}, false) };
}
