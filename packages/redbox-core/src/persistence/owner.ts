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

// Extensible hosts share symbol-keyed registries across package copies. Frozen
// owners need an identity-scoped holder without modifying the owner itself.
const frozenOwners = new WeakMap<PersistenceOwner, object>();

export function persistenceStateHolder(owner: PersistenceOwner): object {
  if (Object.isExtensible(owner)) return owner;
  let holder = frozenOwners.get(owner);
  if (!holder) {
    holder = Object.create(owner) as object;
    frozenOwners.set(owner, holder);
  }
  return holder;
}
