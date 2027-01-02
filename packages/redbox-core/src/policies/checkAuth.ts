import * as BrandingServiceModule from '../services/BrandingService';
import * as RolesServiceModule from '../services/RolesService';
import * as PathRulesServiceModule from '../services/PathRulesService';
import { normalizePathRuleRequestPath } from '../services/PathRulesService';

declare const BrandingService: BrandingServiceModule.Services.Branding;
declare const RolesService: RolesServiceModule.Services.Roles;
declare const PathRulesService: PathRulesServiceModule.Services.PathRules;

/**
 * CheckAuth Policy
 *
 * Checks if the current user has permission to access the requested path
 * based on their roles and the path rules defined for the brand.
 *
 * Routing alignment notes:
 * - Branding scopes rule evaluation; when the matched route provides
 *   `:branding`, that parameter takes precedence over session branding.
 * - Portals within a branding share the same path rules (normalised by
 *   PathRulesService).
 * - Malformed or unnormalizable request paths are rejected with 403 rather
 *   than treated as unmatched paths.
 */
function isApiRequestPath(req: Sails.Req, normalizedPath: string | null): boolean {
    const routePath = typeof req.route?.path === 'string' ? req.route.path.toLowerCase() : undefined;
    if (routePath) {
        return /(?:^|\/)api(?:\/|$)/.test(routePath);
    }
    if (!normalizedPath) {
        return false;
    }
    const segments = normalizedPath.split('/').filter(Boolean);
    // Match either unprefixed /api/... or brand/portal-prefixed /:branding/:portal/api/...
    // without misclassifying a portal literally named "api" (segments[1]).
    return segments[0] === 'api' || (segments.length >= 3 && segments[2] === 'api');
}

export function checkAuth(req: Sails.Req, res: Sails.Res, next: Sails.NextFunction): void {
    const companionAttachmentUploadAuthorized = (req as Sails.Req & { companionAttachmentUploadAuthorized?: boolean }).companionAttachmentUploadAuthorized;
    if (companionAttachmentUploadAuthorized === true) {
        return next();
    }

    const paramBranding =
        typeof req.params?.branding === 'string' && req.params.branding.trim() !== '' ? req.params.branding : undefined;
    const sessionBranding = typeof req.session?.branding === 'string' ? req.session.branding : undefined;
    const brand = BrandingService.getBrand(paramBranding ?? sessionBranding ?? '');
    if (!brand) {
        sails.log.verbose("In checkAuth, no branding found.");
        // invalid brand
        res.status(404).json({
            branding: sails.config.auth.defaultBrand,
            portal: sails.config.auth.defaultPortal
        });
        return;
    }

    // Reject malformed request paths that cannot be normalized before rule lookup.
    const normalizedPath = normalizePathRuleRequestPath(req.path);
    if (normalizedPath == null) {
        sails.log.verbose("In checkAuth, invalid request path rejected.");
        const contentTypeHeader = req.headers?.["content-type"] == null ? "" : String(req.headers["content-type"]);
        if (!req.isAuthenticated() && (contentTypeHeader.indexOf("application/json") !== -1 || isApiRequestPath(req, null))) {
            res.status(403).json({ message: "Access Denied" });
            return;
        }
        res.status(403).send();
        return;
    }

    let roles: unknown[];
    if (req.isAuthenticated()) {
        roles = (req.user?.roles ?? []) as unknown[];
    } else {
        // assign default role if needed...
        roles = [];
        roles.push(RolesService.getDefUnathenticatedRole(brand));
    }

    // get the rules if any....
    const rules = PathRulesService.getRulesFromPath(req.path, brand);
    if (rules) {
        // populate variables if this user has a role that can read or write...
        const canRead = PathRulesService.canRead(rules, roles as unknown as Parameters<typeof PathRulesService.canRead>[1], brand.name);
        if (!canRead) {
            if (req.isAuthenticated()) {
                res.status(403).send();
                return;
            } else {
                const contentTypeHeader = req.headers["content-type"] == null ? "" : req.headers["content-type"];
                if (isApiRequestPath(req, normalizedPath) || contentTypeHeader.indexOf("application/json") !== -1) {
                    res.status(403).json({ message: "Access Denied" });
                    return;
                } else {
                    (sails.getActions()['user/redirlogin'] as (r: Sails.Req, s: Sails.Res) => void)(req, res);
                    return;
                }
            }
        }
    } else {
        sails.log.verbose("No rules for path:" + req.path);
    }

    // no rules can proceed...
    return next();
}

export default checkAuth;
