import type { DefinitionValues } from '../reference/ReferenceRepositories';
import { PersistenceError } from '../errors';

export function assertRecordQueryIdentity(
  where: DefinitionValues,
  sort: Record<string, unknown>,
  select: readonly string[] = []
): void {
  const refuse = () => {
    throw new PersistenceError(
      'named-query-compatibility',
      'Record named queries use redboxOid for identity filters, projections and ordering. Mongo id/_id access needs an explicit storage-owned query target with ID normalization; migrate the stored definition before execution.'
    );
  };
  const check = (value: Record<string, unknown>) => {
    for (const [key, item] of Object.entries(value)) {
      if (['id', '_id'].includes(key.split('.')[0])) refuse();
      if ((key === '$and' || key === '$or' || key === '$nor') && Array.isArray(item)) item.forEach(check);
    }
  };
  check(where);
  if ([...select, ...Object.keys(sort)].some(field => ['id', '_id'].includes(field.split('.')[0]))) refuse();
}
