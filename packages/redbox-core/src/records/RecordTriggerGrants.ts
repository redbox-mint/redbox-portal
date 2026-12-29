import clone from 'lodash/clone';

type Authorization = Record<string, unknown>;
const channels = ['view', 'edit', 'viewPending', 'editPending'] as const;

function own(source: Authorization, key: string): unknown {
  return Object.hasOwn(source, key) ? source[key] : undefined;
}

function entries(value: unknown): unknown[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];

  // Array iteration and slice can read inherited values through sparse slots.
  const grants: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    if (Object.hasOwn(value, index)) grants.push(value[index]);
  }
  return grants;
}

export function mergeSubmittedGrants(auth: Authorization, submitted: Authorization): void {
  for (const key of channels) {
    auth[key] = [...new Set([...entries(own(submitted, key)), ...entries(own(auth, key))])];
  }
}

function storedGrants(auth: Authorization): Authorization {
  const stored = own(auth, 'stored');
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored as Authorization;
  return auth.stored = {};
}

export function stripUserGrants(auth: Authorization, permissionTypes: unknown): void {
  const mode = permissionTypes ?? 'edit';
  const stored = storedGrants(auth);
  for (const kind of ['edit', 'view']) {
    if (mode != kind && mode != 'view&edit') continue;
    const active = own(auth, kind);
    if (kind === 'edit' || active != null) stored[kind] = entries(active);
    auth[kind] = [];

    const pendingKey = kind + 'Pending';
    const pending = own(auth, pendingKey);
    if (pending != null) {
      stored[pendingKey] = entries(pending);
      auth[pendingKey] = [];
    }
  }
}

export function restoreUserGrants(auth: Authorization): void {
  const stored = storedGrants(auth);
  if (Object.keys(stored).length === 0) return;
  for (const key of channels) {
    const value = own(stored, key);
    if (value != null) auth[key] = entries(value).map(entry => clone(entry));
  }
  delete auth.stored;
}
