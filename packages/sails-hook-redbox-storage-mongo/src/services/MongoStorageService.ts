import type { StoragePersistence } from '../persistence/StoragePersistence';
import { storageOperations } from '../persistence/StoragePersistence';

export namespace Services {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- The constructor binds every StoragePersistence operation synchronously.
  export interface MongoStorageService extends StoragePersistence {}
  // eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- See the operation binding in the constructor.
  export class MongoStorageService implements StoragePersistence {
    constructor(private readonly storage: StoragePersistence) {}

    init(): Promise<void> {
      return this.storage.init();
    }

    exports(): StoragePersistence {
      return Object.fromEntries(storageOperations.map(name => [name, (...args: unknown[]) => Reflect.apply(this[name], this, args)])) as unknown as StoragePersistence;
    }
    // Forwarders live on the prototype so institution subclasses can override them with
    // ordinary methods or class fields, and still reach the default through super.
    static {
      for (const name of storageOperations.filter(name => name !== 'init'))
        Object.defineProperty(MongoStorageService.prototype, name, {
          configurable: true,
          writable: true,
          value(this: MongoStorageService, ...args: unknown[]) {
            const owner = this.storage;
            return Reflect.apply(owner[name], owner, args);
          },
        });
    }
  }
}
