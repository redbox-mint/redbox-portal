function hasControlChar(value) {
  for (var i = 0; i < value.length; i++) {
    var code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function stripTrailingSlashes(value) {
  var end = value.length;
  while (end > 1 && value.charCodeAt(end - 1) === 47) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function normalizeRequestPath(path) {
  if (typeof PathRulesService !== 'undefined' && typeof PathRulesService.normalizeRequestPath === 'function') {
    return PathRulesService.normalizeRequestPath(path);
  }
  if (typeof path !== 'string') {
    return null;
  }
  var withoutQuery = path.split('?')[0];
  if (!withoutQuery || !withoutQuery.startsWith('/') || hasControlChar(withoutQuery)) {
    return null;
  }
  return stripTrailingSlashes(withoutQuery).toLowerCase();
}

/**
 * CheckAuth Policy
 *
 * Routing alignment notes:
 * - Branding scopes rule evaluation; when the matched route provides
 *   `:branding`, that parameter takes precedence over session branding.
 * - Portals within a branding share the same path rules (normalised by
 *   PathRulesService).
 * - Malformed or unnormalizable request paths are rejected with 403 rather
 *   than treated as unmatched paths.
 */
module.exports = function(req, res, next) {
  var paramBranding = req.params && typeof req.params.branding === 'string' && req.params.branding.trim() !== ''
    ? req.params.branding
    : undefined;
  var sessionBranding = req.session && typeof req.session.branding === 'string' ? req.session.branding : undefined;
  var brand = BrandingService.getBrand(paramBranding !== undefined ? paramBranding : sessionBranding);
  if (!brand) {
    sails.log.verbose("In checkAuth, no branding found.");
    // invalid brand
    return res.notFound({
      branding: sails.config.auth.defaultBrand,
      portal: sails.config.auth.defaultPortal
    });
  }

  var normalizedPath = normalizeRequestPath(req.path);
  if (normalizedPath == null) {
    sails.log.verbose("In checkAuth, invalid request path rejected.");
    var invalidContentType = req.headers && req.headers["content-type"] != null ? String(req.headers["content-type"]) : "";
    if (!req.isAuthenticated() && (invalidContentType.indexOf("application/json") !== -1 || /(?:^|\/)api(?:\/|$)/.test(String(req.path || "")))) {
      return res.status(403).json({message: "Access Denied"});
    }
    return res.forbidden();
  }

  var roles;
  // sails.log.verbose("User is....");
  // sails.log.verbose(req.user);
  if (req.isAuthenticated()) {
    roles = req.user && req.user.roles ? req.user.roles : [];
  } else {
    // assign default role if needed...
    roles = [];
    roles.push(RolesService.getDefUnathenticatedRole(brand));
  }
  // get the rules if any....
  var rules = PathRulesService.getRulesFromPath(req.path, brand);
  if (rules) {
    // populate variables if this user has a role that can read or write...
    // sails.log.verbose("Has rules for path:" + req.path);
    // sails.log.verbose(roles);
    var canRead = PathRulesService.canRead(rules, roles, brand.name);
    // TODO: add assertions...
    if (!canRead) {
      if (req.isAuthenticated()) {
        return res.forbidden();
      } else {
        var contentTypeHeader = req.headers["content-type"] == null ? "" : req.headers["content-type"];
        if (/(?:^|\/)api(?:\/|$)/.test(normalizedPath) || contentTypeHeader.indexOf("application/json") != -1) {
          return res.status(403).json({message: "Access Denied"});
        } else {
          return sails.getActions()['user/redirlogin'](req, res);
        }
      }
    }
  } else {
    sails.log.verbose("No rules for path:" + req.path);
  }
  // no rules can proceed...
  return next();
}
