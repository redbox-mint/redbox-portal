import { figshareWork } from './worker-lifecycle';
import { FigshareAdminError, type Correction, type FigshareAdminPrincipal } from './admin-decision';
import * as inspection from './admin-inspection';
import { adminPreviews } from './admin-preview';
import { commitCorrection, currentFigshareAdmin, loadFigshareAdminRecord, providerFailure, reviewCorrection } from './admin-record';
import { getSyncStore } from './worker';
import { createAdminCommit } from './owned-commit';

export { webCorrections } from './owned-commit';

async function refresh(principal: FigshareAdminPrincipal) {
  const brand = BrandingService.getBrandById(principal.brandId);
  if (!brand || brand.id !== principal.brandId ||
      AppConfigService.getAppConfigurationForBrand(brand.name)?.figsharePublishing?.administrationEnabled !== true)
    throw new FigshareAdminError('forbidden_role');
  const current = await currentFigshareAdmin(principal.user.id, brand);
  if (!current) throw new FigshareAdminError('forbidden_role');
  return current;
}

const operations = createAdminCommit({
  inspection, refresh,
  store: () => getSyncStore(),
  adminPreviews: (...args) => adminPreviews(...args),
  loadFigshareAdminRecord: (...args) => loadFigshareAdminRecord(...args),
  reviewCorrection: (...args) => reviewCorrection(...args),
  commitCorrection: (...args) => commitCorrection(...args),
  providerFailure: error => providerFailure(error),
});

export const { reviewFigshareAdmin, figshareAdminOutcome } = operations;

export async function applyFigshareAdmin(principal: FigshareAdminPrincipal, oid: string, previewId: string,
  enabledActions?: readonly Correction['action'][]) {
  return figshareWork(sails, () => operations.applyAccepted(principal, oid, previewId, enabledActions));
}
