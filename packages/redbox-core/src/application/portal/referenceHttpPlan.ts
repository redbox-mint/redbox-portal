import { firstValueFrom } from 'rxjs';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { UserModel } from '../../model/storage/UserModel';
import { hasBrandRole } from '../../BrandRoleAuthorization';
import { userFromActor } from '../../http/actors';
import type { HttpRequestContext } from '../../http/context';
import type { RouteFormPorts } from '../../http/express/routeFormGrants';
import { GenerationError } from '../../model/generation';
import type { PortalApplicationContext } from './application';
import { bindControllerFactory } from '../../http/controllers';
import * as controllers from '../../http/controllers/ReferenceControllers';
import type { ConfigurationReadInput } from '../../http/actions/configurationReads';
import type { MetadataReadInput } from '../../http/actions/metadataReads';
import type { RecordTypeReadInput } from '../../http/actions/recordTypeReads';
import type { FormDeliveryInput } from '../../http/actions/formDelivery';
import { ContextVariables } from '../../forms/ContextVariables';
import { Services as Prehydrate } from '../../forms/FormPayloadPrehydrate';

/** Shared production selection for the two adapters. All domain getters borrow
 * initialized application modules; offline planning acquires no resources. */
export function portalReferenceHttpInputs(portal: PortalApplicationContext & {
  readonly generationLaunch?: ReturnType<typeof import('./generationLaunch').portalGenerationLaunch>;
}) {
  const { data, config, log } = portal;
  const ref = data.reference;
  const recordTypes: RecordTypeReadInput = {
    get recordTypes() {
      return ref.types.get();
    },
    recordSchema: config.recordSchema,
    rootContext: config.server.rootContext,
  };
  const metadata: MetadataReadInput = {
    get recordTypes() {
      return ref.types.get();
    },
    get workflowSteps() {
      return ref.workflows.get();
    },
    get workspaceTypes() {
      return ref.workspaceTypes.get();
    },
    get dashboardTypes() {
      return ref.dashboards.get();
    },
    get dashboardConfig() {
      return ref.dashboardConfig.get();
    },
    get translations() {
      return ref.entries.get();
    },
  };
  const configuration: ConfigurationReadInput = {
    get appConfigs() {
      return ref.appConfigs.get();
    },
    get translations() {
      return ref.entries.get();
    },
    get forms() {
      return ref.forms.get();
    },
    loadRecord: oid => data.records.get().getMeta(oid),
  };
  const routeForms: RouteFormPorts = {
    providers: {
      get branding() { return ref.branding.get(); },
      get recordTypes() { return ref.types.get(); },
      get workflows() { return ref.workflows.get(); },
      get forms() { return ref.forms.get(); },
      config, log,
    },
    canTransition: (step, { actor, brand }) => data.records.get().hasTransitionRoleAuthorization(
      step, actor ? { ...actor } : undefined, Object.assign(new BrandingModel(), brand)
    ),
  };
  const formAccess = {
    // Callers supply a live transport check for the authenticated browser and original tenant scope.
    async figshare({ actor, brand }: HttpRequestContext, browser: boolean, roles?: readonly string[]) {
      if (!actor || !browser) return false;
      try {
        const account = await firstValueFrom(data.users.get().getUserWithId(actor.id));
        if (!account || account.id !== actor.id || account.username !== actor.username) return false;
        const user: UserModel = Object.assign(new UserModel(), account);
        const current = ref.branding.get().getBrandById(brand.id);
        if (!current?.id || current.id !== brand.id || current.name !== brand.name ||
            ref.appConfigs.get().getAppConfigurationForBrand(current.name)?.figsharePublishing?.administrationEnabled !== true ||
            user.disabled || user.loginDisabled || user.effectiveLoginDisabled || user.linkedPrimaryUserId ||
            user.accountLinkState === 'linked-alias') return false;
        const admin = ref.roles.get().getAdmin(current)?.id;
        const ids = new Set(user.roles.filter(role => (role.branding?.id ?? role.branding) === brand.id).map(role => role.id));
        return !!admin && actor.roles.some(role => role.id === admin) &&
          actor.roles.every(role => role.brandId === brand.id && ids.has(role.id)) &&
          hasBrandRole(current, userFromActor(actor), roles, (b, name) => ref.roles.get().getRole(b, name));
      } catch {
        return false;
      }
    },
    generation: config.generation.enabled ? (context: HttpRequestContext, signal: AbortSignal, browser: () => boolean) => {
      const { actor, brand, portal: slug } = context;
      const service = (id?: string) => {
        if (id !== undefined && (!id || id.length > 200 || id.trim() !== id || /[/?#\\]/.test(id)))
          throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid generation parameters');
        const check = () => {
          const rules = ref.pathRules;
          const path = '/' + brand.name + '/' + slug + '/generation/' + (id ? 'runs/' + encodeURIComponent(id) : 'launch');
          const matched = rules.getRulesFromPath(path, brand);
          if (!actor?.roles.length || actor.roles.some(role => role.brandId !== brand.id) || !browser() ||
              !brand.name || !matched?.length || !(id ? rules.canRead(matched, actor.roles, brand.name) :
                rules.canWrite(matched, actor.roles, brand.name)))
            throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Access denied');
        };
        check();
        if (!portal.generationLaunch) throw new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Generation unavailable');
        return portal.generationLaunch(context, signal, check);
      };
      type Controls = ReturnType<typeof service>;
      return {
        resolveActions: (...args: Parameters<Controls['resolveActions']>) => service().resolveActions(...args),
        resolveCreateLaunches: (...args: Parameters<Controls['resolveCreateLaunches']>) => service().resolveCreateLaunches(...args),
        resolveTargetSession: (...args: Parameters<Controls['resolveTargetSession']>) =>
          service(args[1]).resolveTargetSession(...args),
      };
    } : undefined,
  };
  const form = {
    routeForms, formAccess, log, calendarTimeZone: config.record.calendarTimeZone,
    translateFormError: (brand: string, language: string | undefined, key: string) =>
      ref.translation.get().t(key, undefined, language ?? 'en', brand),
    contextVariables: new ContextVariables(config.record.contextVariables, log),
    delivery: {
      get forms() {
        return ref.forms.get();
      },
      get recordTypes() {
        return ref.types.get();
      },
      get workflowSteps() {
        return ref.workflows.get();
      },
      get prehydrate() {
        return new Prehydrate.FormPayloadPrehydrateService({
          config: { form: config.form },
          vocabulary: ref.vocabulary.get(),
          log,
        });
      },
      loadRecord: oid => data.records.get().getMeta(oid),
      canView: async (brand, user, record) =>
        !!user &&
        data.records.get().hasViewAccess(
          brand,
          user,
          user.roles.map(role => ({ ...role })),
          record
        ),
      canEdit: async (brand, user, record) =>
        !!user &&
        data.records.get().hasEditAccess(
          brand,
          user,
          user.roles.map(role => ({ ...role })),
          record
        ),
      fingerprint: (...args) => data.records.get().getRecordFormFingerprint(...args),
      reusableFormDefinitions: config.reusableFormDefinitions,
    } satisfies FormDeliveryInput['delivery'],
  };
  return { recordTypes, metadata, configuration, form: form satisfies FormDeliveryInput };
}

export type PortalFormAccess = ReturnType<typeof portalReferenceHttpInputs>['form']['formAccess'];

export type PortalRouteForms = RouteFormPorts;

export function portalReferenceControllers(portal: PortalApplicationContext, selected: ReadonlySet<string>) {
  const inputs = portalReferenceHttpInputs(portal);
  const dashboard: controllers.DashboardConfigControllerInput = {
    get dashboardConfig() {
      return inputs.metadata.dashboardConfig;
    },
  };
  const appConfig: controllers.AppConfigControllerInput = {
    get appConfigs() {
      return inputs.configuration.appConfigs;
    },
  };
  const translation: controllers.TranslationControllerInput = {
    get translations() {
      return inputs.configuration.translations;
    },
  };
  const bindings = [
    bindControllerFactory(controllers.recordTypeController, inputs.recordTypes),
    bindControllerFactory(controllers.appConfigController, appConfig),
    bindControllerFactory(controllers.appConfigFormController, appConfig),
    bindControllerFactory(controllers.translationController, translation),
    bindControllerFactory(controllers.formManagementController, {
      get forms() {
        return inputs.configuration.forms;
      },
      loadRecord: inputs.configuration.loadRecord,
    }),
    bindControllerFactory(controllers.workspaceTypesController, {
      get workspaceTypes() {
        return inputs.metadata.workspaceTypes;
      },
    }),
    bindControllerFactory(controllers.browserTranslationController, {
      get translations() {
        return inputs.metadata.translations;
      },
    }),
    bindControllerFactory(controllers.dashboardConfigController, dashboard),
    bindControllerFactory(controllers.browserDashboardConfigController, dashboard),
    bindControllerFactory(controllers.recordReferenceController, {
      get recordTypes() {
        return inputs.metadata.recordTypes;
      },
      get workflowSteps() {
        return inputs.metadata.workflowSteps;
      },
      get dashboardTypes() {
        return inputs.metadata.dashboardTypes;
      },
      get dashboardConfig() {
        return inputs.metadata.dashboardConfig;
      },
      ...inputs.form,
    }),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings };
}
