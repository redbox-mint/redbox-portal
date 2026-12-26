import type { Collection } from 'mongodb';

// Never pass Mongo's duplicate value or the Waterline raw error into bootstrap logs.
async function formConflict(collection: Collection, error: unknown): Promise<Error> {
  const review = new Error('Form refresh failed a uniqueness constraint. Preserve all indexes and review on a restored copy.');
  const native = (error as { raw?: unknown }).raw ?? error;
  if (!(native instanceof Error) || !('code' in native) || native.code !== 11000) return review;
  const name = / index: ([\w.-]{1,160}) dup key:/.exec(native.message)?.[1];
  if (!name || /secret|password|token|credential|(?:api|private|access)[_-]?key/i.test(name)) return review;
  try {
    const index = (await collection.indexes()).find(i => i.name === name);
    if (!index?.unique || Object.keys(index.key).length !== 1 || ![1, -1].includes(Number(index.key.name)) ||
        !Object.keys(index).every(key => ['v', 'name', 'unique', 'key', 'hidden', 'sparse'].includes(key))) return review;
    return new Error('Confirmed Form.name conflict (E11000) ' + JSON.stringify(index) +
      '. Branded and legacy forms cannot coexist. Require operator approval before removal or scoped replacement. ' +
      'Restore the pre-upgrade backup for rollback. Duplicate names prevent recreating this index.');
  } catch {
    return review;
  }
}

export function assertDefinitionRefreshDatastores(models: readonly Sails.Model<unknown>[]): void {
  for (const model of models) {
    const datastore = model.getDatastore() as (Sails.Datastore & { config?: { adapter?: string } }) | undefined;
    if (datastore?.config?.adapter !== 'sails-mongo' ||
        typeof datastore.manager?.collection !== 'function' ||
        typeof datastore.manager.collection(model.tableName).createIndex !== 'function') {
      throw new Error(`appmode.refreshConfiguredDefinitions requires a MongoDB datastore for '${model.tableName}'.`);
    }
  }
}

/**
 * Coordinate first-time creation between portal processes. The partial index
 * protects rows created by refresh without requiring deduplication of legacy
 * rows whose IDs may still be referenced.
 */
export async function createRefreshManagedDefinition<T>(
  model: Sails.Model<T>,
  identity: Record<string, string>,
  values: object
): Promise<T> {
  const collection = model.getDatastore().manager.collection(model.tableName);
  await collection.createIndex(Object.fromEntries(Object.keys(identity).map(field => [field, 1])), {
    name: 'refresh_managed_definition',
    unique: true,
    partialFilterExpression: { refreshManaged: true },
  });
  try {
    return await model.create({ ...values, ...identity, refreshManaged: true }).fetch();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code !== 'E_UNIQUE' && code !== 11000) throw error;
    const existing = await model.findOne({ ...identity, refreshManaged: true });
    if (!existing && model.tableName === 'form' && sails.config.appmode?.portalUpgrade) {
      throw await formConflict(collection as unknown as Collection, error);
    }
    if (!existing) throw error;
    return existing;
  }
}

/** Unknown creation times sort last; Mongo ObjectIds then order by creation. */
function createdTime(row: DefinitionRow): number {
  const time = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(String(row.createdAt));
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
}

interface DefinitionRow {
  id?: unknown;
  refreshManaged?: boolean;
  createdAt?: unknown;
}

/**
 * Collapse rows that share a definition identity. Releases before in-place
 * refresh recreated definitions on every lift, so an upgraded database can hold
 * legacy duplicates while runtime lookups by identity need exactly one row.
 * The refresh-managed row wins, otherwise the oldest; `repoint` moves stored
 * links to the kept row before the others are removed.
 */
export async function collapseDuplicateDefinitions<T extends DefinitionRow>(
  model: Sails.Model<unknown>,
  rows: T[],
  identityOf: (row: T) => string,
  repoint?: (kept: T, removedIds: string[]) => Promise<void>
): Promise<T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = identityOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const removed = new Set<T>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [kept, ...others] = [...group].sort((a, b) =>
      Number(b.refreshManaged === true) - Number(a.refreshManaged === true) ||
      createdTime(a) - createdTime(b) ||
      String(a.id).localeCompare(String(b.id))
    );
    const removedIds = others.map(row => String(row.id));
    if (repoint) await repoint(kept, removedIds);
    await model.destroy({ id: { in: removedIds } });
    others.forEach(row => removed.add(row));
  }
  return rows.filter(row => !removed.has(row));
}
