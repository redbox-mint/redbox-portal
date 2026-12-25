import { RECORD_VALIDATION_REFERENCE_PATTERN } from '@researchdatabox/sails-ng-common';
import { escapeRegExp } from 'lodash';
import type { UserAdministrationInput } from './Users';

type Fields = Record<string, unknown>;

function fields(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function entries(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !Array.from(value).every(item => typeof item === 'string'))
    throw new Error('Invalid record permissions');
  return value;
}

export async function prepareLinkedRecords(
  { recordAccess, log }: UserAdministrationInput,
  brandId: string,
  actor: string,
  primary: string,
  secondary: string,
  email: string
) {
  if (
    typeof recordAccess?.storage?.records?.find !== 'function' ||
    typeof recordAccess.records?.mutateMetaInternal !== 'function'
  )
    throw new Error('Account linking requires record storage and a mutation provider.');
  const pending = { $regex: '^' + escapeRegExp(email) + '$', $options: 'i' };
  const matches = await recordAccess.storage.records.find({
    'metaMetadata.brandId': brandId,
    $or: [
      { 'authorization.edit': secondary },
      { 'authorization.view': secondary },
      { 'authorization.editPending': pending },
      { 'authorization.viewPending': pending },
    ],
  });

  function rewrite(row: Fields, oid: string) {
    if (row.redboxOid !== oid || !fields(row.metaMetadata) || row.metaMetadata.brandId !== brandId)
      throw new Error('Record identity changed during account linking');
    const current = row.authorization;
    if (current === undefined) return row;
    if (!fields(current)) throw new Error('Invalid record permissions');
    const next = { ...current };
    let changed = false;
    for (const side of ['edit', 'view']) {
      const key = side + 'Pending';
      const names = entries(current[side]);
      const addresses = entries(current[key] ?? []);
      const retained = addresses.filter(address => address.toLowerCase() !== email.toLowerCase());
      const grant = retained.length !== addresses.length;
      if (!grant && !names.includes(secondary)) continue;
      changed = true;
      if (grant) next[key] = retained;
      const result: string[] = [];
      let assigned = names.includes(primary);
      for (const name of names) {
        if (name !== secondary) result.push(name);
        else if (!assigned) {
          result.push(primary);
          assigned = true;
        }
      }
      if (!assigned) result.push(primary);
      next[side] = result;
    }
    return changed ? { ...row, authorization: next } : row;
  }

  // Visit sparse entries and validate the entire search result before claiming the alias.
  const targets = new Set<string>();
  if (!Array.isArray(matches)) throw new Error('Invalid record search result');
  for (const row of matches) {
    const oid = row?.redboxOid;
    if (typeof oid !== 'string' || oid !== oid.trim() || !RECORD_VALIDATION_REFERENCE_PATTERN.test(oid))
      throw new Error('Invalid record identifier');
    if (rewrite(row, oid) !== row) targets.add(oid);
  }
  return async () => {
    for (const oid of targets) {
      const response = await recordAccess.records.mutateMetaInternal({
        actor: { kind: 'service', id: 'UsersService.rewriteLinkedRecordAuthorizations' },
        authorization: { kind: 'service' },
        oid,
        user: { username: actor },
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
        mutate: snapshot => rewrite(snapshot, oid),
        retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
      });
      if (!response.wasPersisted() || (response.outcome !== 'saved' && response.outcome !== 'saved-with-warnings'))
        throw new Error('Account permission rewrite failed');
      if (response.outcome === 'saved-with-warnings') {
        try {
          await log.warn('Account permission rewrite persisted with warnings');
        } catch {
          // Diagnostics cannot reverse a saved record.
        }
      }
    }
    return targets.size;
  };
}
