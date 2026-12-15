import { firstValueFrom } from 'rxjs';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { figshareAdminErrors } from '../controllers/webservice/figshare-admin-errors';
import { FigshareAdminError, type FigshareAdminPrincipal } from '../services/figshare-v2/admin-decision';
import { hasFigshareBrandAdmin, requireFigshareAdmin } from '../services/figshare-v2/admin-record';

const verifyCsrf: (req: Sails.Req, res: Sails.Res, done: (error?: unknown) => void) => void =
  require('@sailshq/csurf')({ ignoreMethods: [] });
const principals = new WeakMap<Sails.Req, FigshareAdminPrincipal>();

export function getFigshareAdminPrincipal(req: Sails.Req): FigshareAdminPrincipal {
  const principal = principals.get(req);
  if (!principal) throw new FigshareAdminError('forbidden_role');
  return principal;
}

function administrationEnabled(brand: BrandingModel): boolean {
  return AppConfigService.getAppConfigurationForBrand(brand.name)?.figsharePublishing?.administrationEnabled === true;
}

function sessionUserId(req: Sails.Req): string | undefined {
  const { passport } = (req.session ?? {}) as { passport?: { user?: unknown } };
  const id = passport?.user;
  if (!req.isSocket && typeof id === 'string' && id && req.isAuthenticated?.() && req.user?.id === id) return id;
  return undefined;
}

async function currentAdmin(id: string, brand: BrandingModel): Promise<FigshareAdminPrincipal | undefined> {
  const current = await firstValueFrom(UsersService.getUserWithId(id));
  if (!current || current.id !== id) return undefined;
  const user = requireFigshareAdmin(current);
  if (!hasFigshareBrandAdmin(user, brand)) throw new FigshareAdminError('forbidden_role');
  return { user, brandId: brand.id };
}

/** Navigation may reuse an authorised request, but never grants authority to a controller. */
export async function canShowFigshareAdministration(req: Sails.Req, brand: BrandingModel | null): Promise<boolean> {
  try {
    const id = sessionUserId(req);
    if (!id || !brand?.id || !administrationEnabled(brand)) return false;
    const principal = principals.get(req);
    if (principal) return principal.brandId === brand.id && principal.user.id === id;
    return !!await currentAdmin(id, brand);
  } catch {
    return false;
  }
}

/** Only Passport's authenticated web session can establish an administration principal. */
export async function figshareAdminSession(req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
  try {
    const brand = BrandingService.getBrand(String(req.params.branding ?? ''));
    if (!brand?.id || !administrationEnabled(brand)) return res.notFound();

    const id = sessionUserId(req);
    if (!id) return figshareAdminErrors.send(req, res, 'unauthenticated');
    if (req.method !== 'GET') {
      const valid = await new Promise<boolean>(resolve => verifyCsrf(req, res, error => resolve(!error)));
      if (!valid) return figshareAdminErrors.send(req, res, 'csrf_invalid');
    }

    const principal = await currentAdmin(id, brand);
    if (!principal) return figshareAdminErrors.send(req, res, 'unauthenticated');
    principals.set(req, principal);
  } catch (error) {
    return figshareAdminErrors.send(req, res,
      error instanceof FigshareAdminError && error.code === 'forbidden_role' ? error.code : 'service_unavailable');
  }
  return next();
}
