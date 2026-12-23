import { Services as core } from '../CoreService';
import { getReferenceRepositories } from '../persistence/runtime';
import type { StorageCapabilityProvider } from '../RecordStorageConcurrency';
import { RecordTypes as Owned } from '../recordTypes/RecordTypes';
export * from '../recordTypes/RecordTypes';

export namespace Services {
  export class RecordTypes extends core.Core.Service {
    protected override _exportedMethods = [
      'bootstrap',
      'create',
      'get',
      'getAll',
      'getAllCache',
      'assertConcurrentModificationCapability',
      'resolveConcurrentModificationMode',
      'resolveConcurrentModificationPolicy',
    ];
    private readonly owner: Owned;

    constructor() {
      super();
      const service = this;
      this.owner = new Owned({
        dispatch: this,
        get repository() {
          return getReferenceRepositories().recordTypes;
        },
        get workflows() {
          return getReferenceRepositories().workflows;
        },
        get config() {
          return sails.config;
        },
        get log() {
          return service.logger;
        },
        storageCapability: () => {
          const name = String((sails.config.storage as { serviceName?: string } | undefined)?.serviceName ?? '');
          return name ? sails.services?.[name] as StorageCapabilityProvider | undefined : undefined;
        },
      });
    }

    public bootstrap(...args: Parameters<Owned['bootstrap']>): ReturnType<Owned['bootstrap']> {
      return this.owner.bootstrap(...args);
    }

    public create(...args: Parameters<Owned['create']>): ReturnType<Owned['create']> {
      return this.owner.create(...args);
    }

    public get(...args: Parameters<Owned['get']>): ReturnType<Owned['get']> {
      return this.owner.get(...args);
    }

    public getAll(...args: Parameters<Owned['getAll']>): ReturnType<Owned['getAll']> {
      return this.owner.getAll(...args);
    }

    public getAllCache(...args: Parameters<Owned['getAllCache']>): ReturnType<Owned['getAllCache']> {
      return this.owner.getAllCache(...args);
    }

    public assertConcurrentModificationCapability(
      ...args: Parameters<Owned['assertConcurrentModificationCapability']>
    ): ReturnType<Owned['assertConcurrentModificationCapability']> {
      return this.owner.assertConcurrentModificationCapability(...args);
    }

    public resolveConcurrentModificationMode(
      ...args: Parameters<Owned['resolveConcurrentModificationMode']>
    ): ReturnType<Owned['resolveConcurrentModificationMode']> {
      return this.owner.resolveConcurrentModificationMode(...args);
    }

    public resolveConcurrentModificationPolicy(
      ...args: Parameters<Owned['resolveConcurrentModificationPolicy']>
    ): ReturnType<Owned['resolveConcurrentModificationPolicy']> {
      return this.owner.resolveConcurrentModificationPolicy(...args);
    }
  }
}

declare global {
  let RecordTypesService: Services.RecordTypes;
}
