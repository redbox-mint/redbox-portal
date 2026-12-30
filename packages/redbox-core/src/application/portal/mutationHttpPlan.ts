import {
  recordUploadController,
  mutationUploadController,
  recordUploadBrowserController,
  type ResumableControllerInput,
} from '../../http/controllers/UploadControllers.js';
import { combineBrowserInput } from './pageHttpPlan.js';
import * as browserControllers from '../../http/controllers/BrowserControllers.js';
import type { BrowserPageBinding } from '../../http/controllers/BrowserControllers.js';
import type { PortalApplicationContext } from './application.js';
import { bindControllerFactory } from '../../http/controllers.js';
import {
  browserFormConfigController,
  formConfigController,
  type FormConfigControllerInput,
} from '../../http/controllers/FormConfigController.js';
import * as c from '../../http/controllers/MutationControllers.js';
import { portalReadHttpInputs, combineHttpInputs } from './readHttpPlan.js';
import { portalReferenceHttpInputs } from './referenceHttpPlan.js';
import { portalHttpPlan } from './httpPlan.js';
import type { ConfiguredAction } from '../../http/actions/configuredActions.js';
import type { DatastreamControllerInput } from '../../http/controllers/webservice/DatastreamController.js';

/** Offline selections borrow initialized production owners at request time. */
export function portalMutationHttpInputs(
  portal: PortalApplicationContext,
  actions: Readonly<Record<string, ConfiguredAction>>
) {
  const { data, config, log } = portal,
    ref = data.reference;
  const audit = (actor: { id: string; username: string }, action: string, context: { brandId: string }) =>
    data.users.get().addUserAuditEvent({ ...actor }, action, context);
  const reads = portalReadHttpInputs(portal);
  return {
    records: {
      get records() {
        return data.records.get();
      },
      get recordTypes() {
        return ref.types.get();
      },
      get workflows() {
        return ref.workflows.get();
      },
      get forms() {
        return ref.forms.get();
      },
      contextVariables: reads.records.contextVariables,
      reusableFormDefinitions: config.reusableFormDefinitions,
      returnMetadataOnSave: config.record.form?.returnMetadataOnSave,
      schemaEnabled: config.recordSchema.enabled,
      rootContext: config.server.rootContext,
      publicUrl: config.server.publicUrl,
      log,
    },
    harvest: {
      get harvest() {
        return data.harvest.get();
      },
      get recordTypes() {
        return ref.types.get();
      },
      log,
    },
    configuration: {
      get appConfigs() {
        return ref.appConfigs.get();
      },
      get translations() {
        return ref.entries.get();
      },
      get dashboardConfig() {
        return ref.dashboardConfig.get();
      },
      reloadTranslations: (id: string) => ref.translation.get().reloadResources(id),
    },
    queries: {
      get queries() {
        return ref.queries.get();
      },
      get reports() {
        return ref.reports.get();
      },
      audit,
      log,
    },
    actions: { actions, audit, log },
  };
}
export function portalMutationControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  actions: Readonly<Record<string, ConfiguredAction>>,
  uploads?: DatastreamControllerInput,
  browser?: BrowserPageBinding,
  resumable?: ResumableControllerInput,
  renderDraftTemplates?: FormConfigControllerInput['renderDraftTemplates']
) {
  const input = portalMutationHttpInputs(portal, actions),
    reads = portalReadHttpInputs(portal),
    refs = portalReferenceHttpInputs(portal, renderDraftTemplates),
    metadata = portalHttpPlan(portal, {}).metadata;
  const combine = combineHttpInputs;
  const browserRecords = combine(
    combine(input.records, { downloads: reads.downloads }),
    combine(
      reads.records,
      combine(refs.form, {
        get recordTypes() {
          return refs.metadata.recordTypes;
        },
        get workflowSteps() {
          return refs.metadata.workflowSteps;
        },
        get dashboardTypes() {
          return refs.metadata.dashboardTypes;
        },
        get dashboardConfig() {
          return refs.metadata.dashboardConfig;
        },
      })
    )
  );
  const apiRecords = combine(combine(combine(combine(metadata, reads.records), input.records), input.harvest), {
    downloads: reads.downloads,
  });
  const bindings = [
    bindControllerFactory(formConfigController, refs.formConfig),
    bindControllerFactory(browserFormConfigController, refs.formConfig),
    uploads
      ? bindControllerFactory(mutationUploadController, combine(apiRecords, uploads))
      : bindControllerFactory(c.apiRecordMutationController, apiRecords),
    resumable
      ? browser
        ? bindControllerFactory(
            recordUploadBrowserController,
            combine(combineBrowserInput(browserRecords, browser), resumable)
          )
        : bindControllerFactory(recordUploadController, combine(browserRecords, resumable))
      : browser
        ? bindControllerFactory(
            browserControllers.recordMutationBrowserController,
            combineBrowserInput(browserRecords, browser)
          )
        : bindControllerFactory(c.recordMutationController, browserRecords),
    bindControllerFactory(c.apiAppConfigMutationController, combine(refs.configuration, input.configuration)),
    browser
      ? bindControllerFactory(
          browserControllers.appConfigMutationBrowserController,
          combineBrowserInput(combine(refs.configuration, input.configuration), browser)
        )
      : bindControllerFactory(c.appConfigMutationController, combine(refs.configuration, input.configuration)),
    bindControllerFactory(c.apiTranslationMutationController, combine(refs.configuration, input.configuration)),
    bindControllerFactory(c.translationMutationController, combine(refs.metadata, input.configuration)),
    bindControllerFactory(c.apiDashboardMutationController, combine(refs.metadata, input.configuration)),
    browser
      ? bindControllerFactory(
          browserControllers.dashboardMutationBrowserController,
          combineBrowserInput(combine(refs.metadata, input.configuration), browser)
        )
      : bindControllerFactory(c.dashboardMutationController, combine(refs.metadata, input.configuration)),
    bindControllerFactory(c.apiNamedQueryMutationController, combine(reads.queries, input.queries)),
    bindControllerFactory(c.apiReportMutationController, combine(reads.queries, input.queries)),
    browser
      ? bindControllerFactory(
          browserControllers.reportMutationBrowserController,
          combineBrowserInput(combine(reads.queries, input.queries), browser)
        )
      : bindControllerFactory(c.reportMutationController, combine(reads.queries, input.queries)),
    bindControllerFactory(c.actionController, input.actions),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings };
}
