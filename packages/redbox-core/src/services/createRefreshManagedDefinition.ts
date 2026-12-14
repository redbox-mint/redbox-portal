/** Only recover a unique collision when the exact managed identity won. */
export async function createRefreshManagedDefinition<T extends DefinitionRow>(
  repository: { createDefinition(values: Record<string, unknown>): Promise<T> },
  identity: Record<string, string>,
  values: object,
  lookup: () => Promise<T | null>
): Promise<T> {
  try {
    return await repository.createDefinition({ ...values, ...identity, refreshManaged: true });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'E_UNIQUE') throw error;
    const existing = await lookup();
    if (existing?.refreshManaged !== true) throw error;
    return existing;
  }
}

/** Unknown creation times sort last; Mongo ObjectIds then order by creation. */
function createdTime(row: DefinitionRow): number {
  const time = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(String(row.createdAt));
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
}

interface DefinitionRow {
  id: string;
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
  repository: { removeDuplicate(id: string): Promise<void> },
  rows: T[],
  identityOf: (row: T) => string,
  repoint?: (kept: T, removedIds: string[]) => Promise<void>
): Promise<T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = identityOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const removed = new Set<T>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [kept, ...others] = [...group].sort((a, b) =>
      Number(b.refreshManaged === true) - Number(a.refreshManaged === true) ||
      createdTime(a) - createdTime(b) ||
      a.id.localeCompare(b.id)
    );
    const removedIds = others.map(row => row.id);
    if (repoint) await repoint(kept, removedIds);
    for (const id of removedIds) await repository.removeDuplicate(id);
    others.forEach(row => removed.add(row));
  }
  return rows.filter(row => !removed.has(row));
}
