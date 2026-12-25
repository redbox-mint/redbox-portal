import { configurationUnavailable, queueSummary } from './admin-inspection';
import { queueRecordAllowed } from './admin-queue-mongo';
import { hasFigshareBrandAdmin, requireFigshareAdmin } from './admin-record';
import { resolveFigsharePublishingConfig } from './config';
import { createAdminQueue } from './owned-admin-queue';

export const listFigshareQueue = createAdminQueue({
  brandById: id => BrandingService.getBrandById(id),
  configuration: (...args) => resolveFigsharePublishingConfig(...args),
  storage: () => RecordsService.getFigshareIntentStorage(),
  allowed: (...args) => queueRecordAllowed(...args),
  requireFigshareAdmin: user => requireFigshareAdmin(user),
  hasFigshareBrandAdmin: (...args) => hasFigshareBrandAdmin(...args),
  queueSummary: view => queueSummary(view),
  configurationUnavailable: config => configurationUnavailable(config),
});
