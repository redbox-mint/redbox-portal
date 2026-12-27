import type { GenerationAdminInput } from '../../http/actions/generationModels';
import { TranslationImportError } from '../../translations/I18nEntries';
import { combineHttpInputs } from './readHttpPlan';
import { getIdentityRepositories } from '../../persistence/runtime';
import type { PortalApplicationContext } from './application';
import { bindControllerFactory } from '../../http/controllers';
import * as c from '../../http/controllers/IdentityAdministrationControllers';
import { portalReadHttpInputs } from './readHttpPlan';
import type { BrandingDeliveryCache } from '../../http/brandingDeliveryCache';
/** Offline, concrete domain inputs shared with the preceding Express bindings. */
export function portalIdentityHttpInputs(portal: PortalApplicationContext, invalidateAssets: () => void) {
  const { data, config, log, providers } = portal;
  const users = {
    rootContext: config.server.rootContext,
    adminId: (id: string, name: string) => {
      const brand = data.reference.branding.get().getBrandById(id);
      return brand?.name === name && String(brand.id) === id ? data.reference.roles.get().getAdmin(brand)?.id : undefined;
    },
    get repository() { return getIdentityRepositories(portal.owner); },
    get pathRules() { return data.reference.pathRules; },
    brandById: (id: string) => data.reference.branding.get().getBrandById(id),
    get users() {
      return data.users.get();
    },
    get roles() {
      return data.reference.roles.get();
    },
    hiddenRoles: config.auth.hiddenRoles,
    hiddenUsers: config.auth.hiddenUsers,
    log,
  };
  const administration = {
    get settings() {
      return data.reference.appConfigs.get();
    },
    get forwarding() {
      return providers.siem.get();
    },
    reloadTranslations: () => data.reference.translation.get().bootstrap(),
    invalidateAssets,
    audit: (
      actor: { id: string; username: string },
      action: string,
      context: { brandId: string; configKey?: string }
    ) => data.users.get().addUserAuditEvent({ ...actor }, action, context),
    log,
  };
  return { users, administration };
}
export function portalIdentityControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  cache: BrandingDeliveryCache,
  generation: GenerationAdminInput,
  sessionActor: import('../../http/fastify/adminPolicies').NativeAdminInput['sessionActor']
) {
  const inputs = portalIdentityHttpInputs(portal, () => cache.invalidate());
  const reads = portalReadHttpInputs(portal).queries;
  const siem: c.ApiSiemAdministrationControllerInput = {
    log: inputs.administration.log,
    audit: inputs.administration.audit,
    get settings() {
      return inputs.administration.settings;
    },
    get forwarding() {
      return inputs.administration.forwarding;
    },
    get siem() {
      return reads.siem;
    },
    siemConfig: reads.siemConfig,
  };
  const browser = {
    adminId: inputs.users.adminId,
    rootContext: inputs.users.rootContext,
    get pathRules() { return inputs.users.pathRules; },
    sessionActor,
  };
  const configuration = {
    get appConfigs() { return portal.data.reference.appConfigs.get(); },
    get entries() { return portal.data.reference.entries.get(); },
    get translations() { return portal.data.reference.entries.get(); },
    reloadTranslations: (id: string) => portal.data.reference.translation.get().reloadResources(id),
    importError: TranslationImportError,
  };
  const bindings = [
    bindControllerFactory(c.browserSettingsController, combineHttpInputs(inputs.administration, {
      get appConfigs() { return configuration.appConfigs; },
    })),
    bindControllerFactory(c.translationAdminController, combineHttpInputs(configuration, browser)),
    bindControllerFactory(c.generationModelAdminController, combineHttpInputs(generation, browser)),
    bindControllerFactory(c.generationProfileAdminController, combineHttpInputs(generation, browser)),
    bindControllerFactory(c.apiUserManagementController, inputs.users),
    bindControllerFactory(c.adminIdentityController, combineHttpInputs(inputs.users, { sessionActor })),
    bindControllerFactory(c.userIdentityController, inputs.users),
    bindControllerFactory(c.apiAdminOperationsController, inputs.administration),
    bindControllerFactory(c.apiSiemAdministrationController, siem),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings };
}
