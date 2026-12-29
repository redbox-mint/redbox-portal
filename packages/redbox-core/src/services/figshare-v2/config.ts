export type { ResolvedFigsharePublishingConfigData } from '../../integrations/figshare/config';
export { getSyncState, setSyncState, createFigshareConfiguration } from '../../integrations/figshare/config';
export { legacyDelayMs } from '../../queries/FigshareStatus';

import type { createFigshareConfiguration } from '../../integrations/figshare/config';
type Configuration = ReturnType<typeof createFigshareConfiguration>;

export function getBrandName(owner: Configuration, ...args: Parameters<Configuration['getBrandName']>) {
  return owner.getBrandName(...args);
}

export function resolveFigsharePublishingConfig(owner: Configuration, ...args: Parameters<Configuration['resolveFigsharePublishingConfig']>) {
  return owner.resolveFigsharePublishingConfig(...args);
}

export function resolveFigshareVocabularyConfig(owner: Configuration, ...args: Parameters<Configuration['resolveFigshareVocabularyConfig']>) {
  return owner.resolveFigshareVocabularyConfig(...args);
}
