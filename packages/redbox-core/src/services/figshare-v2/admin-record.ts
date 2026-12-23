import { firstValueFrom } from 'rxjs';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import { FigshareAdminError, type FigshareAdminPrincipal } from './admin-decision';
import { createAdminRecords } from '../../integrations/figshare/admin-record';
import { getSyncStore } from './worker';
import { resolveFigsharePublishingConfig } from './config';
import { createRunContext } from './context';
import { figshareWork } from './worker-lifecycle';

import type { FigshareAdminInput } from '../../integrations/figshare/worker-input';

export const adminInput: FigshareAdminInput = {
  get records() { return RecordsService; },
  get log() { return sails.log; },
  brandById: id => BrandingService.getBrandById(id),
  brandByName: name => BrandingService.getBrand(name),
  availableBrands: () => BrandingService.getAvailable(),
  brandConfiguration: name => AppConfigService.getAppConfigurationForBrand(name),
  administrator: roles => RolesService.getAdminFromRoles(roles),
  user: name => UsersService.getUserWithUsername(name).toPromise(),
  store: () => getSyncStore(),
  configuration: resolveFigsharePublishingConfig,
  context: createRunContext,
  work: operation => figshareWork(sails, operation),
};

export const { requireFigshareAdmin, hasFigshareBrandAdmin, loadFigshareAdminRecord, readOnly, providerId, adminClient, verifyExclusiveArticle, providerFailure, reviewCorrection, commitCorrection, runCliRecord, previewFigshareAdmin } = createAdminRecords(adminInput);

export async function currentFigshareAdmin(id: string, brand: BrandingModel): Promise<FigshareAdminPrincipal | undefined> {
  const current = await firstValueFrom(UsersService.getUserWithId(id));
  if (!current || current.id !== id) return undefined;
  const user = requireFigshareAdmin(current);
  if (!hasFigshareBrandAdmin(user, brand)) throw new FigshareAdminError('forbidden_role');
  return { user, brandId: brand.id };
}

/** Re-read the record and both permissions for every web operation, including outcome lookup. */
