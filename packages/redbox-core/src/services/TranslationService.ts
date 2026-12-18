import { hostService } from './hostService';
import { getConfigurationRepositories } from '../persistence/runtime';
import _ from 'lodash';
type NextFunction = () => void;
import { Services as Owned } from '../translations/Translation';

export namespace Services {
  export class Translation extends hostService(Owned.Translation) {
    protected override _exportedMethods: string[] = [
      'getI18nextForBranding',
      'clearInstances',
      'bootstrap',
      't',
      'tInter',
      'reloadResources',
      'getAvailableLanguagesForBranding',
      'handle',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get repository() { return getConfigurationRepositories(); },
        getBrand: name => BrandingService.getBrand(name),
        getBrandById: id => BrandingService.getBrandById(id),
        get config() { return sails.config; },
        availableBrands: () => BrandingService.getAvailable(),
      });
    }

    public async handle(req: Sails.Req, res: Sails.Res, next: NextFunction) {
      let langCode: string | undefined = req.param('lng');
      const sessLangCode = req.session?.lang;
      const defaultLang = _.isArray(sails.config.i18n.next.init.fallbackLng) ? sails.config.i18n.next.init.fallbackLng[0] : sails.config.i18n.next.init.fallbackLng;
      if (_.isEmpty(langCode) && _.isEmpty(sessLangCode)) {
        // use the default
        langCode = defaultLang;
      } else if (!_.isEmpty(sessLangCode) && _.isEmpty(langCode)) {
        // use the session code if not found as request param
        langCode = sessLangCode;
      }

      // Get branding and ensure i18next instance exists
      const brandingName = BrandingService.getBrandNameFromReq(req);
      const branding = BrandingService.getBrand(brandingName);

      // Ensure i18next instance exists for this branding
      const i18nextInstance = await this.getI18nextForBranding(branding);

      // validating language - get available languages from DB for current branding
      const availableLanguages = await this.getAvailableLanguagesForBranding(branding);
      if (_.findIndex(availableLanguages, (l: string) => { return langCode == l }) == -1) {
        // unsupported language, set to default
        this.logger.warn(`Unsupported language code: ${langCode}, setting to default.`);
        langCode = defaultLang;
      }
      const resolvedLang = (langCode || defaultLang || 'en') as string;

      // save the lang in the session
      if (_.isEmpty(req.session)) {
        req.session = {} as typeof req.session;
      }
      req.session.lang = resolvedLang;
      req.options = req.options ?? {};
      req.options.locals = req.options.locals ?? {};
      // set the locals lang code
      req.options.locals.lang = resolvedLang;
      // set the cookie
      res.cookie('lng', resolvedLang);

      // Inject branding-specific i18next instance into locals
      req.options.locals.TranslationService = Object.assign(Object.create(this), {
        t: function (key: string, context?: Record<string, unknown>) {
          if (context === undefined) {
            return i18nextInstance.getFixedT(resolvedLang)(key);
          }
          return i18nextInstance.getFixedT(resolvedLang)(key, context);
        },
        tInter: function (key: string, context?: Record<string, unknown>) {
          if (context === undefined) {
            return i18nextInstance.getFixedT(resolvedLang)(key);
          }
          return i18nextInstance.getFixedT(resolvedLang)(key, context);
        }
      });

      next();
    }
  }
}

declare global {
  let TranslationService: Services.Translation;
}
