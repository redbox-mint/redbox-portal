import { FigshareAdminError } from './admin-decision';
import * as records from './admin-record';
import { resolveFigsharePublishingConfig } from './config';
import { getSyncStore } from './worker';
import * as inspection from './owned-inspection';

export const { configurationUnavailable, contextBlock, ownerIdRequiredForLink, queueSummary, resolveAdminReceipt } = inspection;

export const { projectReview, loadAdminView, adminView, inspectFigshareAdmin, reconcileFigshareDraft } = inspection.createInspection({
  configuration: (...args) => resolveFigsharePublishingConfig(...args),
  store: () => getSyncStore(),
  loadFigshareAdminRecord: (...args) => records.loadFigshareAdminRecord(...args),
  adminClient: (...args) => records.adminClient(...args),
  providerId: value => records.providerId(value),
  readOnly: (...args) => records.readOnly(...args),
  verifyExclusiveArticle: (...args) => records.verifyExclusiveArticle(...args),
  async refresh(principal) {
    const brand = BrandingService.getBrandById(principal.brandId);
    if (!brand || brand.id !== principal.brandId ||
        AppConfigService.getAppConfigurationForBrand(brand.name)?.figsharePublishing?.administrationEnabled !== true)
      throw new FigshareAdminError('forbidden_role');
    const current = await records.currentFigshareAdmin(principal.user.id, brand);
    if (!current) throw new FigshareAdminError('forbidden_role');
    return current;
  },
});
