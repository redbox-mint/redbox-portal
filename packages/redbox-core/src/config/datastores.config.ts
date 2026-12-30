/**
 * Datastores Config
 * (configuration.datastores)
 *
 * Application-owned MongoDB connection configuration.
 */

export interface DatastoreAdapterConfig {
  url: string;
  // Optional connection properties
  user?: string;
  password?: string;
  host?: string;
  port?: number;
  database?: string;
  /** Socket inactivity limit for datastore operations, including timed-out audit writes. */
  socketTimeoutMS?: number;
}

export interface DatastoresConfig {
  [datastoreName: string]: DatastoreAdapterConfig;
}

export const datastores: DatastoresConfig = {
  mongodb: {
    socketTimeoutMS: 120000,
    url: 'mongodb://localhost:27017/redbox-portal',
  },
  redboxStorage: {
    socketTimeoutMS: 120000,
    url: 'mongodb://mongodb:27017/redbox-storage',
  },
};
