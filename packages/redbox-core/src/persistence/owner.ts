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
