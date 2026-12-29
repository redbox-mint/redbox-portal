/** Configuration consumed by persistence; domain and host settings remain with their owners. */
export interface PersistenceConfiguration {
  datastores?: Record<string, unknown>;
  branding?: { variableAllowList?: string[] };
  [key: string]: unknown;
}

/** Identity and resources belong to this object, with no framework or process lifecycle. */
export interface PersistenceOwner {
  readonly config: PersistenceConfiguration;
  readonly log: { warn(message: string): void };
}

/** Public lifecycle diagnostics do not depend on host or driver declarations. */
export interface PersistenceStatus {
  ready: boolean;
  cleanupPending: boolean;
  resources: string[];
  operations: number;
  prismaClients: number;
  pools: number;
}

// Non-extensible owners cannot carry new symbols. Share only their weak
// identity map across package copies, allocating it on first use.
const frozenKey = Symbol.for('@researchdatabox/redbox-core/persistence-frozen-owners/v1');

export function persistenceStateHolder(owner: PersistenceOwner, key: symbol): object {
  // An owner may have been frozen after installing one or both registries.
  if (Object.hasOwn(owner, key) || Object.isExtensible(owner)) return owner;
  const shared: typeof globalThis & { [frozenKey]?: WeakMap<PersistenceOwner, object> } = globalThis;
  const frozenOwners = (shared[frozenKey] ??= new WeakMap<PersistenceOwner, object>());
  let holder = frozenOwners.get(owner);
  if (!holder) {
    holder = {};
    frozenOwners.set(owner, holder);
  }
  return holder;
}
