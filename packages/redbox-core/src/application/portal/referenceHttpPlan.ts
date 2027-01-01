import { FormProjection } from '../../forms/FormProjection.js';
import { mcpController } from './mcp.js';
import { portalRouteFormInputs } from './routeForms.js';
import type { PortalApplicationContext } from './application.js';
import { recordTypeRoutePlugin } from '../../api-routes/groups/recordtypes.js';
import { bindControllerFactory } from '../../http/controllers.js';
import * as controllers from '../../http/controllers/ReferenceControllers.js';
import {
  browserFormConfigController,
  formConfigController,
  type FormConfigControllerInput,
} from '../../http/controllers/FormConfigController.js';
import type { ConfigurationReadInput } from '../../http/actions/configurationReads.js';
import type { MetadataReadInput } from '../../http/actions/metadataReads.js';
import type { RecordTypeReadInput } from '../../http/actions/recordTypeReads.js';
import type { FormDeliveryInput } from '../../http/actions/formDelivery.js';
import { ContextVariables } from '../../forms/ContextVariables.js';
import { Services as Prehydrate } from '../../forms/FormPayloadPrehydrate.js';

/** Shared production selection for the two adapters. All domain getters borrow
 * initialized application modules; offline planning acquires no resources. */
export function portalReferenceHttpInputs(
  portal: PortalApplicationContext,
  renderDraftTemplates?: FormConfigControllerInput['renderDraftTemplates']
) {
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
  const form: FormDeliveryInput = {
    contextVariables: new ContextVariables(config.record.contextVariables, log),
    delivery: {
      projection: new FormProjection(log),
      figshareAdministrationEnabled: name =>
        ref.appConfigs.get().getAppConfigurationForBrand(name).figsharePublishing?.administrationEnabled === true,
      generation:
        config.generation?.enabled === true
          ? { bindings: () => portal.generation().bindings, warn: event => log.warn(event) }
          : undefined,
      get routeForms() {
        return portalRouteFormInputs(portal);
      },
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
    },
  };
  const formConfig = {
    get formConfig() {
      return ref.formConfig.get();
    },
    renderDraftTemplates,
  };
  return { recordTypes, metadata, configuration, form, formConfig };
}

export function portalReferenceControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  renderDraftTemplates?: FormConfigControllerInput['renderDraftTemplates']
) {
  const inputs = portalReferenceHttpInputs(portal, renderDraftTemplates);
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
    bindControllerFactory(mcpController, portal),
    bindControllerFactory(formConfigController, inputs.formConfig),
    bindControllerFactory(browserFormConfigController, inputs.formConfig),
    bindControllerFactory(recordTypeRoutePlugin.controller, inputs.recordTypes),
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
      contextVariables: inputs.form.contextVariables,
      delivery: inputs.form.delivery,
    }),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings, recordTypes: inputs.recordTypes };
}
