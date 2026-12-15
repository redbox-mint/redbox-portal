import { Services as services } from '../CoreService';
import type { DatastreamService } from '../DatastreamService';
import type { AttachmentMetadataServiceContract } from '../persistence/storage/StorageRepositories';
import { Services as Storage } from '../storage/StandardDatastream';

type Domain = Storage.StandardDatastream;

export namespace Services {
  export class StandardDatastream extends services.Core.Service implements DatastreamService {
    protected override _exportedMethods: string[] = [
      'addDatastreams',
      'updateDatastream',
      'removeDatastream',
      'removeStagedDatastream',
      'stagingDatastreamExists',
      'addDatastream',
      'addAndRemoveDatastreams',
      'getDatastream',
      'listDatastreams',
      'getDatastreamFingerprint',
    ];

    protected override logHeader: string = 'StandardDatastreamService::';

    private readonly domain: Domain;

    public constructor() {
      super();
      const service = this;
      class HostDatastream extends Storage.StandardDatastream {
        protected override get host(): DatastreamService {
          return service;
        }
      }
      this.domain = new HostDatastream({
        get disks() {
          return StorageManagerService;
        },
        get forms() {
          return FormsService;
        },
        get attachments() {
          return sails.services.attachmentmetadataservice as unknown as AttachmentMetadataServiceContract | undefined;
        },
        get log() {
          return service.logger;
        },
      });
    }

    public addDatastreams(...args: Parameters<Domain['addDatastreams']>) {
      return this.domain.addDatastreams(...args);
    }

    public updateDatastream(...args: Parameters<Domain['updateDatastream']>) {
      return this.domain.updateDatastream(...args);
    }

    public removeDatastream(...args: Parameters<Domain['removeDatastream']>) {
      return this.domain.removeDatastream(...args);
    }

    public removeStagedDatastream(...args: Parameters<Domain['removeStagedDatastream']>) {
      return this.domain.removeStagedDatastream(...args);
    }

    public stagingDatastreamExists(...args: Parameters<Domain['stagingDatastreamExists']>) {
      return this.domain.stagingDatastreamExists(...args);
    }

    public addDatastream(...args: Parameters<Domain['addDatastream']>) {
      return this.domain.addDatastream(...args);
    }

    public addAndRemoveDatastreams(...args: Parameters<Domain['addAndRemoveDatastreams']>) {
      return this.domain.addAndRemoveDatastreams(...args);
    }

    public getDatastream(...args: Parameters<Domain['getDatastream']>) {
      return this.domain.getDatastream(...args);
    }

    public listDatastreams(...args: Parameters<Domain['listDatastreams']>) {
      return this.domain.listDatastreams(...args);
    }

    public getDatastreamFingerprint(...args: Parameters<Domain['getDatastreamFingerprint']>) {
      return this.domain.getDatastreamFingerprint(...args);
    }
  }
}
