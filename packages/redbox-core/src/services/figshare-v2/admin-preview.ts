import * as inspection from './admin-inspection';
import * as records from './admin-record';
import { createAdminPreviews } from './owned-preview';

export const adminPreviews = createAdminPreviews({
  inspection,
  previewStore: () => RecordsService.getFigshareIntentStorage().getFigshareAdminPreviewStore?.(),
  loadFigshareAdminRecord: (...args) => records.loadFigshareAdminRecord(...args),
  reviewCorrection: (...args) => records.reviewCorrection(...args),
});
