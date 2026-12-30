import {
  generationController,
  generationModelAdminController,
  generationProfileAdminController,
  type GenerationHttpInput,
} from '../../http/controllers/GenerationControllers.js';
import { readFile } from 'node:fs/promises';
import { savedGridController } from '../../http/controllers/SavedGridController.js';
import { portalSavedGrids } from './savedGrids.js';
import { translationAdminController } from '../../http/controllers/TranslationAdminController.js';
import { figshareAdminController } from '../../http/controllers/FigshareAdminController.js';
import { partyImportController } from '../../http/controllers/PartyImportController.js';
import { getPartyImportStore } from '../../persistence/cache/runtime.js';
import { apiBrandingUploadController, brandingAppUploadController } from '../../http/controllers/UploadControllers.js';
import type { BrandingUploadInput } from '../../http/actions/brandingUploads.js';
import { brandingAssetController } from '../../http/controllers/AssetControllers.js';
import { combineBrowserInput } from './pageHttpPlan.js';
import * as browserControllers from '../../http/controllers/BrowserControllers.js';
import type { BrowserPageBinding } from '../../http/controllers/BrowserControllers.js';
import { emailTemplateAdminController } from '../../http/controllers/EmailTemplateAdminController.js';
import { portalEmailAdmin } from './email.js';
import { integrationDeclarations } from '../../http/integrationRoutes.js';
import { prepareReferenceRequest } from '../../http/actions/requestPreparation.js';
import { readRequest, applyPreparedReadRequest, readAction } from '../../http/fastify/readActions.js';
import type { RouteBinding } from '../../http/fastify/routes.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { PortalApplicationContext } from './application.js';
import { bindControllerFactory } from '../../http/controllers.js';
import * as c from '../../http/controllers/IntegrationControllers.js';
import { combineHttpInputs, portalReadHttpInputs } from './readHttpPlan.js';
import { portalIdentityHttpInputs } from './identityHttpPlan.js';
import type { BrandingDeliveryCache } from '../../http/brandingDeliveryCache.js';
/** Resolve concrete inputs offline; borrow initialized owners on each request. */
export function portalIntegrationHttpInputs(portal: PortalApplicationContext) {
  const { data, providers, log } = portal,
    ref = data.reference;
  const audit = (
    actor: { id: string; username: string },
    action: string,
    context: { brandId: string; vocabularyId?: string }
  ) => data.users.get().addUserAuditEvent({ ...actor }, action, context);
  return {
    vocabulary: {
      get vocabulary() {
        return ref.vocabulary.get();
      },
      audit,
      log,
    },
    rva: {
      get rva() {
        return data.rva.get();
      },
      get vocabulary() {
        return ref.vocabulary.get();
      },
      audit,
      log,
    },
    branding: {
      get branding() {
        return ref.branding.get();
      },
      audit,
      log,
    },
    parties: {
      get records() {
        return data.records.get();
      },
      get recordTypes() {
        return ref.types.get();
      },
      get store() {
        return getPartyImportStore(portal.owner);
      },
    },
    figshare: {
      get vocabulary() {
        return providers.figshareVocabulary.get();
      },
      audit,
      log,
    },
    operations: {
      get records() {
        return data.records.get();
      },
      get search() {
        return data.search.get();
      },
      get email() {
        return providers.email.get();
      },
      audit,
      log,
    },
    lookups: {
      get vocabulary() {
        return ref.vocabulary.get();
      },
      get lookups() {
        return data.lookups.get();
      },
      get users() {
        return data.users.get();
      },
      log,
    },
  };
}
export function portalIntegrationControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  cache: BrandingDeliveryCache,
  browser?: BrowserPageBinding,
  delivery?: { readonly delivery: import('../../pages/brandingDelivery.js').BrandingDelivery },
  uploads?: BrandingUploadInput,
  generationUpload?: GenerationHttpInput['upload']
) {
  const input = portalIntegrationHttpInputs(portal),
    combine = combineHttpInputs;
  const brandingApp = combine(input.branding, {
    async defaultImage(kind: 'logo' | 'favicon') {
      const assets = browser?.pages.rendering.artifacts;
      const config = portal.config.static_assets;
      const file = assets?.find(assets.assets, kind === 'logo' ? 'images/' + config.logoName : config.faviconName);
      if (!file) return null;
      return { buffer: await readFile(file), contentType: kind === 'logo' ? config.imageType : config.faviconType };
    },
  });
  const vocabulary = combine(input.vocabulary, input.rva);
  const generation: GenerationHttpInput = {
    generation: () => portal.generation(),
    brand: id => portal.data.reference.branding.get().getBrandById(id),
    upload: generationUpload,
  };
  const bindings = [
    bindControllerFactory(generationController, generation),
    bindControllerFactory(generationModelAdminController, generation),
    bindControllerFactory(generationProfileAdminController, generation),
    bindControllerFactory(c.apiVocabularyController, vocabulary),
    browser
      ? bindControllerFactory(browserControllers.vocabularyBrowserController, combineBrowserInput(vocabulary, browser))
      : bindControllerFactory(c.vocabularyController, vocabulary),
    uploads
      ? bindControllerFactory(apiBrandingUploadController, combine(input.branding, { uploads }))
      : bindControllerFactory(c.apiBrandingController, input.branding),
    uploads
      ? bindControllerFactory(brandingAppUploadController, combine(brandingApp, { uploads }))
      : bindControllerFactory(c.brandingAppController, brandingApp),
    delivery
      ? bindControllerFactory(brandingAssetController, combine(input.branding, delivery))
      : bindControllerFactory(c.brandingController, input.branding),
    bindControllerFactory(c.apiFigshareCrosswalkController, input.figshare),
    bindControllerFactory(figshareAdminController, {
      service: () => portal.providers.figshare.get().administration,
      brand: id => portal.data.reference.branding.get().getBrandById(id),
      translate: (brand, key, language) => portal.data.reference.translation.get().t(key, {}, language, brand),
      enabled: name =>
        portal.data.reference.appConfigs.get().getAppConfigurationForBrand(name).figsharePublishing
          ?.administrationEnabled === true,
    }),
    bindControllerFactory(partyImportController, input.parties),
    bindControllerFactory(savedGridController, () => portalSavedGrids(portal)),
    bindControllerFactory(translationAdminController, () => portal.data.reference.entries.get()),
    bindControllerFactory(c.apiFigshareVocabularyController, input.figshare),
    bindControllerFactory(c.apiSearchController, combine(portalReadHttpInputs(portal).queries, input.operations)),
    bindControllerFactory(c.emailController, input.operations),
    bindControllerFactory(emailTemplateAdminController, () => portalEmailAdmin(portal)),
    bindControllerFactory(c.formVocabularyController, input.lookups),
    browser
      ? bindControllerFactory(
          browserControllers.userBrowserController,
          combineBrowserInput(
            combine(portalIdentityHttpInputs(portal, () => cache.invalidate()).users, input.lookups),
            browser
          )
        )
      : bindControllerFactory(
          c.userController,
          combine(portalIdentityHttpInputs(portal, () => cache.invalidate()).users, input.lookups)
        ),
  ].filter(binding => selected.has(binding.factory.name));
  const preparations = new Map(
    integrationDeclarations.flatMap(route =>
      'preparation' in route && route.preparation
        ? [[route.controller + '\0' + route.action, route.preparation] as const]
        : []
    )
  );
  const preparationFor = (binding: RouteBinding) => {
    const { controller, action } = binding.route.declaration;
    return preparations.get(controller + '\0' + action);
  };
  return {
    hasPreparation: (binding: RouteBinding) => preparationFor(binding) !== undefined,
    controllers: bindings.map(binding => binding.factory),
    bindings,
    async prepareRequest(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
      const preparation = preparationFor(binding);
      if (!preparation) return;
      const facts = readRequest(request);
      try {
        applyPreparedReadRequest(request, await prepareReferenceRequest(input.branding, facts, preparation.request));
      } catch (error) {
        return readAction(
          request,
          reply,
          async () => {
            throw error;
          },
          facts => preparation.failure(input.branding, facts, error),
          true
        );
      }
    },
  };
}
