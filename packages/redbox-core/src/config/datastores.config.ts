/**
 * Datastores Config
 * (sails.config.datastores)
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
    /** Socket inactivity limit for all datastore operations; also releases permits held by stalled audit writes. */
    socketTimeoutMS?: number;
}

export interface DatastoresConfig {
  [datastoreName: string]: DatastoreAdapterConfig;
}

export const datastores: DatastoresConfig = {
    mongodb: {
        url: 'mongodb://localhost:27017/redbox-portal',
        socketTimeoutMS: 120000
    },
    redboxStorage: {
        url: 'mongodb://mongodb:27017/redbox-storage',
        socketTimeoutMS: 120000
    }
};
