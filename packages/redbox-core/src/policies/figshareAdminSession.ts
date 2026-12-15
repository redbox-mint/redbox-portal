import { firstValueFrom } from 'rxjs';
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

/** Only Passport's authenticated web session can establish an administration principal. */
export async function figshareAdminSession(req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
  try {
    const brand = BrandingService.getBrand(String(req.params.branding ?? ''));
    if (!brand?.id || AppConfigService.getAppConfigurationForBrand(brand.name)?.figsharePublishing?.administrationEnabled !== true)
      return res.notFound();

    const { passport } = (req.session ?? {}) as { passport?: { user?: unknown } };
    const id = passport?.user;
    if (req.isSocket || typeof id !== 'string' || !id || !req.isAuthenticated?.() || req.user?.id !== id)
      return figshareAdminErrors.send(req, res, 'unauthenticated');
    if (req.method !== 'GET') {
      const valid = await new Promise<boolean>(resolve => verifyCsrf(req, res, error => resolve(!error)));
      if (!valid) return figshareAdminErrors.send(req, res, 'csrf_invalid');
    }

    const current = await firstValueFrom(UsersService.getUserWithId(id));
    if (!current || current.id !== id) return figshareAdminErrors.send(req, res, 'unauthenticated');
    const user = requireFigshareAdmin(current);
    if (!hasFigshareBrandAdmin(user, brand)) return figshareAdminErrors.send(req, res, 'forbidden_role');
    principals.set(req, { user, brandId: brand.id });
  } catch (error) {
    return figshareAdminErrors.send(req, res,
      error instanceof FigshareAdminError && error.code === 'forbidden_role' ? error.code : 'service_unavailable');
  }
  return next();
}
