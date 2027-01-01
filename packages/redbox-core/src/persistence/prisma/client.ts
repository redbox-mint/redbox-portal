import { readFileSync } from 'node:fs';
import { coreModuleUrl } from '../../utilities/modulePaths.mjs';
import mongo from '@prisma/orm-mongo/runtime';
import { contractFromJson } from '@prisma/orm-mongo/static';
import type { MongoClient } from 'mongodb';
import type { Contract } from './generated/contract.js';
import type { Contract as StorageContract } from './storage-generated/contract.js';

/** Offline construction over a borrowed pool. The application runtime owns its lifetime. */
export function createCorePrismaClient(client: MongoClient, dbName: string) {
  const contractJson: unknown = JSON.parse(
    readFileSync(new URL('persistence/prisma/generated/contract.json', coreModuleUrl), 'utf8')
  );
  return mongo({ contract: contractFromJson<Contract>(contractJson), mongoClient: client, dbName });
}
export function createStoragePrismaClient(client: MongoClient, dbName: string) {
  const contractJson: unknown = JSON.parse(
    readFileSync(new URL('persistence/prisma/storage-generated/contract.json', coreModuleUrl), 'utf8')
  );
  return mongo({ contract: contractFromJson<StorageContract>(contractJson), mongoClient: client, dbName });
}
export type CorePrismaClient = ReturnType<typeof createCorePrismaClient>;
export type StoragePrismaClient = ReturnType<typeof createStoragePrismaClient>;
