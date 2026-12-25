export * from './extension';
export { registerRedboxMigrations } from './migrations';
export { Services } from './services/MongoStorageService';
import { storage } from './config/storage';
import { record } from './config/record';

export function registerRedboxConfig() {
  return { storage, record };
}
