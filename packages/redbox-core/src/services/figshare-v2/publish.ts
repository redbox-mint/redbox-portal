import type { FigsharePublishingConfigData } from '../../configmodels/FigsharePublishing.js';
import type { FigshareClient } from './http.js';
import type { RecordModel, FigshareSyncState, FigsharePublishResult } from './types.js';
import { setSyncState } from '../../integrations/figshare/config.js';

export async function publishIfNeededPhase(
  client: FigshareClient,
  config: FigsharePublishingConfigData,
  record: RecordModel,
  articleId: string,
  syncState: FigshareSyncState
): Promise<FigsharePublishResult> {
  if (config.article.publishMode === 'manual') {
    return {};
  }

  const attachmentCount = Number(syncState.partialProgress?.attachmentCount ?? 0);
  const uploadsComplete = syncState.partialProgress?.uploadsComplete === true;
  if (attachmentCount > 0 && config.article.publishMode === 'afterUploadsComplete') {
    syncState.status = 'awaiting_upload_completion';
    setSyncState(config, record, syncState);
    if (!uploadsComplete) {
      return {};
    }
  }

  return client.publishArticle(articleId, {});
}
