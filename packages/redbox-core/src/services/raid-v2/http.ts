import {
  makeHttpLayer as createHttpLayer,
  invalidateToken as invalidateCachedToken,
  type RaidTokenEntry,
} from '../../integrations/raid/http';

const tokenCache = new Map<string, RaidTokenEntry>();

export function makeHttpLayer() {
  return createHttpLayer(tokenCache);
}

export function invalidateToken(configBrandKey: string): void {
  invalidateCachedToken(tokenCache, configBrandKey);
}
