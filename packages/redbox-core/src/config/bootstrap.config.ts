/** Seed data configuration shared by owned initialization and the Sails host. */
export interface BootstrapDataConfig {
  /** Base directory used for development/test bootstrap seed data. */
  bootstrapDataPath?: string;
}

export type BootstrapFunction = (done: (err?: Error) => void) => Promise<void> | void;

/** The Sails host also accepts a pre-lift callback. */
export interface BootstrapConfig extends BootstrapDataConfig {
  bootstrap?: BootstrapFunction;
}
