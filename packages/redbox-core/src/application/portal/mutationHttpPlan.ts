import * as pages from '../../http/controllers/BrowserControllers';
import { partyAdministrator } from '../../http/express/recordActions';
import { getCacheEntryRepository } from '../../persistence/cache/runtime';
import { Services as Parties } from '../../records/PartyImport';
import { TranslationImportError } from '../../translations/I18nEntries';
import { queryDestination } from './queryDestination';
import { RecordGraphqlDisabledError } from '../../record-graphql/RecordGraphql';
import { graphqlDiagnostic, GraphqlNamedQueryValidationError } from '../../services/named-query/owned-validation';
import { SavedGridError } from '../../queries/savedGrid';
import { Services as Reports } from '../../queries/Reports';
import type { PortalApplicationContext } from './application';
import { bindControllerFactory, defineController } from '../../http/controllers';
import * as c from '../../http/controllers/MutationControllers';
import { portalReadHttpInputs, combineHttpInputs } from './readHttpPlan';
import { portalReferenceHttpInputs } from './referenceHttpPlan';
import { portalHttpPlan } from './httpPlan';
import type { ConfiguredAction } from '../../http/actions/configuredActions';
import type { FastifyRequest, FastifyReply } from 'fastify';
import {
  DatastreamController,
  type DatastreamControllerInput,
} from '../../http/controllers/webservice/DatastreamController';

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
      routeForms: portalReferenceHttpInputs(portal).form.routeForms,
      calendarTimeZone: config.record.calendarTimeZone,
      get records() {
        return data.records.get();
      },
      get types() {
        return ref.types.get();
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
    party: {
      get parties() {
        return new Parties.PartyImport({ records: data.records.get(), types: ref.types.get() });
      },
      get tickets() {
        return getCacheEntryRepository(portal.owner);
      },
      isAdmin(brand, user) {
        return partyAdministrator(ref.roles.get(), data.users.get())(brand, user);
      },
    } satisfies c.PartyImportControllerInput,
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
      get entries() { return ref.entries.get(); },
      get pathRules() { return ref.pathRules; },
      importError: TranslationImportError,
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
      validationError: GraphqlNamedQueryValidationError,
      savedGridError: SavedGridError,
      reportConfigError: Reports.ReportConfigServiceError,
      canCreate: queryDestination(ref.pathRules),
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
type MutationUploadInput = c.ApiRecordMutationControllerInput & DatastreamControllerInput;
class MutationUploadController extends c.ApiRecordMutationController {
  private readonly uploads: DatastreamController;
  constructor(input: MutationUploadInput) {
    super(input);
    this.uploads = new DatastreamController(input);
  }
  addDataStreams(request: FastifyRequest, reply: FastifyReply) {
    return this.uploads.addDataStreams(request, reply);
  }
}
const mutationUploadController = defineController({
  name: c.apiRecordMutationController.name,
  requires: ['portal-raw-http'],
  actions: [...c.apiRecordMutationController.actions, 'addDataStreams'],
  create: (input: MutationUploadInput) => new MutationUploadController(input),
});
export interface MutationJobOwners {
  readonly exports: c.ExportMutationControllerInput['exportJobs']['service'];
  readonly generation: c.GenerationControllerInput['generation'];
  readonly lifetime: c.GenerationControllerInput['lifetime'];
}
export function portalMutationControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  actions: Readonly<Record<string, ConfiguredAction>>,
  jobs: MutationJobOwners,
  uploads?: DatastreamControllerInput,
  surface?: pages.BrowserPageBinding
) {
  const input = portalMutationHttpInputs(portal, actions),
    reads = portalReadHttpInputs(portal),
    refs = portalReferenceHttpInputs(portal),
    metadata = portalHttpPlan(portal, {}).metadata;
  const combine = combineHttpInputs;
  const browserRecords = combine(
    input.records,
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
  const apiRecords = combine(combine(combine(metadata, reads.records), input.records), input.harvest);
  // The write getters already expose the complete query and report services.
  // Select the remaining read ports explicitly so record audit never shadows user audit.
  const reportInputs = combine(input.queries, {
    queryErrors: reads.queries.queryErrors,
    fieldDescriptionError: reads.queries.fieldDescriptionError,
    graphqlReportError: reads.queries.graphqlReportError,
    graphqlDisabled: RecordGraphqlDisabledError,
    rootContext: reads.queries.rootContext,
    get pathRules() { return reads.queries.pathRules; },
  });
  const namedInputs = combine(reportInputs, {
    get editor() { return portal.data.reference.editor.get(); },
    graphqlDiagnostic,
    get explorer() { return reads.queries.explorer; },
    get explorerSources() { return reads.queries.explorerSources; },
    adminId: reads.queries.adminId,
  });
  const exportInput = combine(reads.records, {
    exportJobs: {
      get service() { return jobs.exports; },
      translate: (key: string, brand: string, language: string) =>
        portal.data.reference.translation.get().t(key, undefined, language, brand),
    },
  });
  const bindings = [
    uploads
      ? bindControllerFactory(mutationUploadController, combine(apiRecords, uploads))
      : bindControllerFactory(c.apiRecordMutationController, apiRecords),
    surface
      ? bindControllerFactory(pages.recordMutationBrowserController, combineHttpInputs(browserRecords, { browser: surface }))
      : bindControllerFactory(c.recordMutationController, browserRecords),
    bindControllerFactory(c.partyImportController, input.party),
    surface
      ? bindControllerFactory(pages.exportReadBrowserController, combineHttpInputs(exportInput, { browser: surface }))
      : bindControllerFactory(c.exportMutationController, exportInput),
    bindControllerFactory(c.generationController, {
      get generation() { return jobs.generation; },
      get lifetime() { return jobs.lifetime; },
      get pathRules() { return portal.data.reference.pathRules; },
      rootContext: portal.config.server.rootContext,
    }),
    bindControllerFactory(c.apiAppConfigMutationController, combine(refs.configuration, input.configuration)),
    bindControllerFactory(c.appConfigMutationController, combine(refs.configuration, input.configuration)),
    bindControllerFactory(c.apiTranslationMutationController, combine(refs.configuration, input.configuration)),
    bindControllerFactory(c.translationMutationController, combine(refs.metadata, input.configuration)),
    bindControllerFactory(c.apiDashboardMutationController, combine(refs.metadata, input.configuration)),
    surface
      ? bindControllerFactory(pages.dashboardMutationBrowserController, combineHttpInputs(combine(refs.metadata, input.configuration), { browser: surface }))
      : bindControllerFactory(c.dashboardMutationController, combine(refs.metadata, input.configuration)),
    bindControllerFactory(c.apiNamedQueryMutationController, namedInputs),
    bindControllerFactory(c.apiReportMutationController, reportInputs),
    surface
      ? bindControllerFactory(pages.reportMutationBrowserController, combineHttpInputs(reportInputs, { browser: surface }))
      : bindControllerFactory(c.reportMutationController, reportInputs),
    bindControllerFactory(c.actionController, input.actions),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings };
}
