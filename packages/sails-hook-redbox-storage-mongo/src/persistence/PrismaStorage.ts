import type { StorageOwner, StoragePorts } from './StorageProtocol';
import { PrismaStorage } from './StorageProtocol';
import { guardPrismaStorage } from './guardPrismaStorage';

export { PrismaStorage, guardPrismaStorage };
export type { StorageOwner, StoragePorts };

export async function createPrismaStorage(app: StorageOwner, ports: StoragePorts): Promise<PrismaStorage> {
  const repository = new PrismaStorage(app, ports);
  await repository.init();
  return guardPrismaStorage(app, repository);
}
