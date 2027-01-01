import type DatastreamServiceResponse from './DatastreamServiceResponse.js';
import type Datastream from './Datastream.js';
import type { Observable } from 'rxjs';
import type { Services as StorageManagerServices } from './storage/StorageManager.js';

type DatastreamContent = {
  readstream?: NodeJS.ReadableStream;
  body?: Buffer | string;
} & Record<string, unknown>;

export type DatastreamRequestContext = {
  username?: string;
  actorId?: string;
  brandId?: string;
};

export interface DatastreamService {
  addDatastreams(oid: string, datastreams: Datastream[]): Promise<DatastreamServiceResponse>;
  updateDatastream(
    oid: string,
    record: unknown,
    newMetadata: unknown,
    stagingDisk: StorageManagerServices.IDisk,
    fileIdsAdded: Datastream[]
  ): Observable<Promise<unknown>[]>;
  /** Remove a file; lifecycle purges supply its known brand after the active record is gone. */
  removeDatastream(oid: string, datastream: Datastream, brandId?: string): Promise<unknown>;
  /** Delete an abandoned upload from staging without touching primary data. */
  removeStagedDatastream?(fileId: string, context?: DatastreamRequestContext & { oid: string }): Promise<void>;
  /** Probe all final/TUS objects for one normalized staging identity. */
  stagingDatastreamExists?(fileId: string): Promise<boolean>;
  addDatastream(
    oid: string,
    datastream: Datastream,
    stagingDisk?: StorageManagerServices.IDisk,
    requestContext?: DatastreamRequestContext
  ): Promise<unknown>;
  addAndRemoveDatastreams(
    oid: string,
    addDatastreams: Datastream[],
    removeDatastreams: Datastream[],
    stagingDisk?: StorageManagerServices.IDisk
  ): Promise<unknown>;
  getDatastream(oid: string, fileId: string, requestContext?: DatastreamRequestContext): Promise<DatastreamContent>;
  listDatastreams(
    oid: string,
    fileId: string,
    requestContext?: DatastreamRequestContext
  ): Promise<Record<string, unknown>[]>;
  /** Identifies stored bytes without reading them; changes whenever they are rewritten. */
  getDatastreamFingerprint?(oid: string, fileId: string): Promise<string | undefined>;
}
