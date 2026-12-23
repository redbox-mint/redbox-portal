import { createFigshareManagedAssets } from '../../integrations/figshare/managed-assets';
import * as assets from './assets';

export type { AssetCheckpoint } from '../../integrations/figshare/managed-assets';
export const { mirrorManagedAssets, cleanupProjection } = createFigshareManagedAssets(assets);
