import { firstValueFrom } from 'rxjs';
import { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordModel } from '../model/storage/RecordModel';
import type { Services as Progress } from './Asynchs';

interface Lookup {
  records: { getMeta(oid: string): Promise<RecordModel | null | undefined> };
  progress: Pick<Progress.Asynchs, 'get'>;
}

interface Actor {
  readonly id: string;
  readonly username: string;
  readonly roles: readonly { id: string; brandId: string; name?: string }[];
}

interface Access extends Lookup {
  records: Lookup['records'] & {
    hasViewAccess(brand: BrandingModel, user: Record<string, unknown>, roles: object[], record: RecordModel): boolean;
  };
}

function valid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !!value.trim() && !value.includes('\0');
}

/** Follow one unambiguous binding at each hop. Even a direct record must have no competing binding. */
export async function resolveProgressRecord(
  roomId: string,
  brandId: string,
  input: Lookup,
  visited: ReadonlySet<string> = new Set()
): Promise<RecordModel | null> {
  if (!valid(brandId) || visited.size >= 20) return null;
  const seen = new Set(visited);
  // Bound total reads across all hyphen splits and chained references.
  let remaining = 64;
  try {
    while (valid(roomId) && !seen.has(roomId) && seen.size < 20) {
      seen.add(roomId);
      const record = await input.records.getMeta(roomId);
      if (record && (record.redboxOid !== roomId || record.metaMetadata?.brandId !== brandId)) return null;

      let reference: unknown;
      if (/^[a-f0-9]{24}$/.test(roomId)) {
        if (--remaining < 0) return null;
        const rows = await firstValueFrom(input.progress.get({ id: roomId, branding: brandId, limit: 2 }));
        if (rows.length) {
          const row = rows[0];
          if (
            record ||
            rows.length !== 1 ||
            row.id !== roomId ||
            (row.branding !== undefined && row.branding !== brandId)
          )
            return null;
          reference = row.relatedRecordId;
        }
      }
      for (let split = roomId.lastIndexOf('-'); split > 0; split = roomId.lastIndexOf('-', split - 1)) {
        const relatedRecordId = roomId.slice(0, split);
        const taskType = roomId.slice(split + 1);
        if (!valid(taskType) || !valid(relatedRecordId)) continue;
        if (--remaining < 0) return null;
        const rows = await firstValueFrom(
          input.progress.get({ relatedRecordId, taskType, branding: brandId, limit: 1 })
        );
        if (!rows.length) continue;
        if (
          record ||
          reference ||
          rows.some(
            row =>
              row.relatedRecordId !== relatedRecordId ||
              row.taskType !== taskType ||
              (row.branding !== undefined && row.branding !== brandId)
          )
        )
          return null;
        reference = relatedRecordId;
      }
      if (record) return record;
      if (!valid(reference)) return null;
      roomId = reference;
    }
  } catch {
    // A failed read cannot establish that another binding is absent.
  }
  return null;
}

export async function authorizeProgressRoom(
  room: string,
  brand: { id: string; name?: string },
  actor: Actor,
  input: Access
): Promise<boolean> {
  if (!valid(brand?.id) || !valid(actor?.id) || !valid(actor.username) || !Array.isArray(actor.roles)) return false;
  const roles = actor.roles
    .filter(role => role?.brandId === brand.id && valid(role.id))
    .map(({ id, name }) => ({ id, name, branding: { id: brand.id } }));
  if (!roles.length) return false;
  const record = await resolveProgressRecord(room, brand.id, input);
  if (!record) return false;
  return (
    input.records.hasViewAccess(Object.assign(new BrandingModel(), brand), { ...actor, roles }, roles, record) === true
  );
}
