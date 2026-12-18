import { hostService } from './hostService';
import { canShowFigshareAdministration } from '../policies/figshareAdminSession';
import { Services as Owned } from '../navigation/Navigation';

export namespace Services {
  export class Navigation extends hostService(Owned.Navigation) {
    protected override _exportedMethods: string[] = [
      'resolveMenu',
      'resolveHomePanels',
      'resolveAdminSidebar',
      'getDefaultMenuConfig',
      'getDefaultHomePanelConfig',
      'getDefaultAdminSidebarConfig',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        context(request) {
          const req = request as Sails.Req;
          return {
            request,
            brand: BrandingService.getBrand(BrandingService.getBrandNameFromReq(req)) || null,
            brandPortalPath: BrandingService.getBrandAndPortalPath(req),
            isAuthenticated: req.isAuthenticated ? req.isAuthenticated() : false,
            user: req.user,
            currentPath: req.path || '',
          };
        },
        configuration: {},
        forBrand: request => sails.config.brandingAware?.(BrandingService.getBrandNameFromReq(request as Sails.Req)),
        get appmode() { return sails.config.appmode; },
        get appUrl() { return sails.config.appUrl; },
        translate: key => TranslationService.t(key),
        hasRole(user, brand, name) {
          const role = RolesService.getRoleByName(brand, name);
          return !!role && !!UsersService.hasRole(user, role);
        },
        showMcp(brand) {
          const branded = brand?.name && sails.config.brandingAware?.(brand.name);
          const settings = branded && Reflect.get(branded, 'mcp');
          return process.env.REDBOX_MCP_ENABLED?.trim().toLowerCase() === 'true' &&
            !!settings && typeof settings === 'object' && Reflect.get(settings, 'enabled') === true &&
            Reflect.get(settings, 'brand') === brand?.name;
        },
        showFigshare: context => canShowFigshareAdministration(context.request as Sails.Req, context.brand),
      });
    }
  }
}

declare global {
  let NavigationService: Services.Navigation;
}
