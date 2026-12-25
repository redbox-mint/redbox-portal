import { storageGroup } from './owned';
export { initializeOwnedStoragePersistence } from './owned';

const group = storageGroup(client => {
  const { Services }: typeof import('./PrismaAttachmentRepository') = require('./PrismaAttachmentRepository');
  return new Services.PrismaAttachmentRepository(client);
});
export const initializeStoragePersistence = group.initialize;
export const getStorageRepositories = group.get;
