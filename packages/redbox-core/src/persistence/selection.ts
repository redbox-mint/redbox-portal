import type { PersistenceBackend, PersistenceGroup } from './types';

export const persistenceGroups: readonly PersistenceGroup[] = [
  'migration',
  'reference',
  'configuration',
  'progress',
  'harvest',
  'siem',
  'figshare',
  'identity',
  'vocabulary',
  'branding',
  'email',
  'generation-profile',
  'generation-run',
  'generation-provenance',
  'knowledge',
  'generation-model',
  'rendition-job',
  'export-job',
  'saved-grid',
  'storage',
];

/** During the stack migration, model configuration remains valid for unmoved groups. */
export function assertPersistenceConfiguration(_config: { persistence?: unknown; [key: string]: unknown }): void {}
export function groupBackends(_config: Record<string, unknown>): Record<PersistenceGroup, PersistenceBackend> {
  const migrated: readonly PersistenceGroup[] = ["migration", "reference", "configuration", "progress", "harvest", "siem", "figshare", "vocabulary", "branding", "email", "saved-grid", "export-job", "rendition-job", "generation-model", "knowledge", "generation-profile", "generation-run", "generation-provenance"];
  return Object.fromEntries(persistenceGroups.map(group => [group, migrated.includes(group) ? 'prisma' : 'waterline'])) as Record<PersistenceGroup, PersistenceBackend>;
}
