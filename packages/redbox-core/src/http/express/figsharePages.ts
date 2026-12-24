import type { Request, RequestHandler } from 'express';
import type { BrandRoleLookup } from '../../BrandRoleAuthorization';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { WebIdentity } from '../../integrations/figshare/web-administration';
import { browserSession } from './actors';
import { requestContext } from './policies';

interface PageIdentity extends WebIdentity {
  brandById(id: string): BrandingModel | undefined;
  getRole: BrandRoleLookup;
}

/** Capture the original browser scope before page rendering updates the session. */
export function figshareScope(req: Request): boolean {
  const { brand, portal } = requestContext(req);
  return !!brand.name && !!portal && req.session?.branding === brand.name && req.session.portal === portal &&
    req.headers.authorization === undefined && req.isAuthenticated?.() === true;
}

export function createFigsharePageAccess(input: PageIdentity) {
  function hydrated(brand: { id: string; name?: string }) {
    const current = input.brandById(brand.id);
    return current?.id && current.id === brand.id && current.name === brand.name ? current : undefined;
  }

  // Visibility precedes browserActor. Never try bearer authentication for this page.
  const visibility: RequestHandler = (req, res, next) => {
    const { brand, portal } = requestContext(req);
    res.set('Cache-Control', 'private, no-store');
    try {
      const current = hydrated(brand);
      if (!current || brand.name !== req.params.branding || portal !== req.params.portal || !input.enabled(current)) {
        res.status(404).end();
        return;
      }
      if (!figshareScope(req)) {
        res.status(401).end();
        return;
      }
    } catch {
      res.status(503).end();
      return;
    }
    next();
  };

  async function status(req: Request): Promise<200 | 401 | 403 | 404 | 503> {
    try {
      const { actor, brand } = requestContext(req);
      if (!actor || !figshareScope(req) || !browserSession(req, actor)) return 401;
      const user = await input.userById(actor.id);
      if (!user || user.id !== actor.id || user.username !== actor.username) return 401;
      const current = hydrated(brand);
      if (!current || !input.enabled(current)) return 404;
      if (user.disabled || user.loginDisabled || user.effectiveLoginDisabled || user.linkedPrimaryUserId ||
          user.accountLinkState === 'linked-alias') return 403;
      const admin = input.adminId(current);
      const memberships = new Set(user.roles.filter(role => (role.branding?.id ?? role.branding) === brand.id).map(role => role.id));
      // Form access and optional role checks use the request actor. Never rely on a removed membership.
      if (!admin || !actor.roles.some(role => role.brandId === brand.id && role.id === admin) ||
          actor.roles.some(role => role.brandId !== brand.id || !memberships.has(role.id))) return 403;
      return 200;
    } catch {
      return 503;
    }
  }

  const authorize: RequestHandler = async (req, res, next) => {
    const code = await status(req);
    if (code !== 200) res.status(code).end();
    else next();
  };
  const getRole: BrandRoleLookup = (brand, name) => {
    const current = hydrated(brand);
    return current && input.getRole(current, name);
  };
  return { visibility, authorize, status, getRole };
}
