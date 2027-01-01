import type { PersistenceOwner } from '../owner.js';
import { PersistenceError } from '../errors.js';
import { isPostgresqlUrl } from '../postgresqlConfiguration.js';

export const postgresqlRepositoryGroups = [
  'cache',
  'migration',
  'record',
  'reference',
  'configuration',
  'counter',
  'progress',
  'recordMetadata',
  'branding',
  'identity',
  'attachment',
  'vocabulary',
  'harvest',
  'emailTemplates',
  'exports',
  'siem',
  'figshare',
  'generation',
] as const;
export type PostgresqlRepositoryGroup = (typeof postgresqlRepositoryGroups)[number];

export function postgresqlRepositoryUrl(app: PersistenceOwner, group: PostgresqlRepositoryGroup): string | undefined {
  const configuration = app.config.datastores?.postgresql;
  if (configuration === undefined) return;
  if (!configuration || typeof configuration !== 'object')
    throw new PersistenceError('configuration', 'Invalid PostgreSQL repository configuration.');
  const { url, groups } = configuration as { url?: unknown; groups?: unknown };
  if (
    !isPostgresqlUrl(url) ||
    !Array.isArray(groups) ||
    !groups.length ||
    groups.some(value => !postgresqlRepositoryGroups.some(group => group === value))
  )
    throw new PersistenceError(
      'configuration',
      'Configure datastores.postgresql with a URL and supported repository groups.'
    );
  return groups.includes(group) ? url : undefined;
}
