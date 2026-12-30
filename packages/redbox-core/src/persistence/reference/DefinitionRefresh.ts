import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { formEditorOverride, type Definition, type DefinitionValues } from './ReferenceRepositories.js';

type Kind = 'form' | 'recordtype' | 'workflowstep';

/** Use the providers' existing unique primary keys to arbitrate simultaneous first lifts.
 * Existing IDs are never replaced. Only new refresh-managed rows receive this stable ID.
 */
export async function createRefreshManagedDefinition<T extends Definition>(
  kind: Kind,
  owner: string,
  name: string,
  values: DefinitionValues,
  create: (values: DefinitionValues) => Promise<T>,
  reload: () => Promise<T | null>
): Promise<T> {
  const id = createHash('sha256')
    .update(JSON.stringify([kind, owner, name]))
    .digest('hex')
    .slice(0, 24);
  try {
    return await create({ ...values, name, id, refreshManaged: true });
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'E_UNIQUE') throw error;
    const winner = await reload();
    if (!winner || winner.id !== id || winner.refreshManaged !== true) throw error;
    return winner;
  }
}

export async function reviseIfChanged<T extends Definition>(
  row: T,
  values: DefinitionValues,
  revise: (id: string, values: DefinitionValues) => Promise<T | null>
): Promise<T> {
  if (Object.entries(values).every(([key, value]) => isDeepStrictEqual(row[key], value))) return row;
  const updated = await revise(row.id, values);
  if (!updated) throw new Error("Definition '" + row.name + "' disappeared during bootstrap.");
  return updated;
}

function createdTime(row: Definition): number {
  const time = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(String(row.createdAt));
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
}

/** Repoint links before removing legacy duplicates, leaving independent historical names intact. */
export async function collapseDuplicateDefinitions<T extends Definition>(
  rows: readonly T[],
  identity: (row: T) => string,
  consolidate: (kept: string, removed: string[]) => Promise<void>
): Promise<T[]> {
  const groups = Map.groupBy(rows, identity);
  const result: T[] = [];
  for (const group of groups.values()) {
    const [kept, ...duplicates] = group.sort(
      (a, b) =>
        Number(!!Reflect.get(b, formEditorOverride)) - Number(!!Reflect.get(a, formEditorOverride)) ||
        Number(b.refreshManaged === true) - Number(a.refreshManaged === true) ||
        createdTime(a) - createdTime(b) ||
        a.id.localeCompare(b.id)
    );
    if (duplicates.length)
      await consolidate(
        kept.id,
        duplicates.map(row => row.id)
      );
    result.push(kept);
  }
  return result;
}
