import { apiReportingController } from '../../http/controllers/webservice/ReportingController.js';
import { portalReporting, resolveReportingPrincipal } from './reporting.js';
import { firstValueFrom } from 'rxjs';
import { portalRecordGraphql } from './recordGraphql.js';
import { apiRecordGraphqlController } from '../../http/controllers/webservice/RecordGraphqlController.js';
import { portalSavedGrids } from './savedGrids.js';
import { NamedQueryEditor } from '../../queries/NamedQueryEditor.js';
import { portalFieldDescriptions } from './fieldDescriptions.js';
import { combineBrowserInput } from './pageHttpPlan.js';
import * as browserControllers from '../../http/controllers/BrowserControllers.js';
import type { BrowserPageBinding } from '../../http/controllers/BrowserControllers.js';
import type { PortalApplicationContext } from './application.js';
import type { RecordReadInput } from '../../http/actions/recordReads.js';
import type { QueryReadInput } from '../../http/actions/queryReads.js';
import { ContextVariables } from '../../forms/ContextVariables.js';
import { recordPdfStatus } from '../../queries/RecordPdfStatus.js';
import { RecordAuditViews } from '../../queries/RecordAuditViews.js';
import { SiemReads } from '../../queries/SiemReads.js';
import { summarizeFigshareStatus } from '../../queries/FigshareStatus.js';
import { diffRecordValues } from '@researchdatabox/sails-ng-common';
import * as persistence from '../../persistence/runtime.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import {
  DatastreamController,
  type DatastreamControllerInput,
} from '../../http/controllers/webservice/DatastreamController.js';
import { defineController, bindControllerFactory } from '../../http/controllers.js';
import * as c from '../../http/controllers/ReadControllers.js';
import { portalHttpPlan } from './httpPlan.js';
import { portalReferenceHttpInputs } from './referenceHttpPlan.js';
/** Offline domain selection for the production Fastify host. Getters borrow only
 * initialized modules; no connection, controller or domain is acquired here. */
export function portalReadHttpInputs(portal: PortalApplicationContext) {
  const { data, config, log, owner } = portal,
    ref = data.reference;
  const records: RecordReadInput = {
    get related() {
      return { records: data.records.get(), workflows: ref.workflows.get() };
    },
    get schemas() {
      return ref.schema.get();
    },
    rootContext: config.server.rootContext,
    get storage() {
      return data.storage();
    },
    get audit() {
      return data.records.get();
    },
    get forms() {
      return ref.forms.get();
    },
    contextVariables: new ContextVariables(config.record.contextVariables, log),
    reusableFormDefinitions: config.reusableFormDefinitions,
    get recordTypes() {
      return ref.types.get();
    },
    get search() {
      return data.search.get();
    },
    returnFields: config.record.search.returnFields,
    maxRows: config.api.max_requests,
    maxSearchRows: config.record.search.maxRecordsPerPage,
    log,
    translate: (key, brand) => ref.translation.get().t(key, undefined, 'en', brand),
  };
  const queries: QueryReadInput = {
    get editor() {
      return new NamedQueryEditor(ref.queries.get(), portalFieldDescriptions(portal), {
        grids: portalSavedGrids(portal),
        graphql: portalRecordGraphql(portal),
        recordTypes: config.recordtype,
        canCreate(brand, name, roles) {
          const rules = ref.pathRules.getRulesFromPath(
            `${config.server.rootContext}/${brand.name}/${name}/api/named-query`,
            brand
          );
          return !!rules?.length && ref.pathRules.canWrite(rules, roles, brand.name ?? '');
        },
      });
    },
    rootContext: config.server.rootContext,
    get queries() {
      return ref.queries.get();
    },
    get reports() {
      return ref.reports.get();
    },
    get harvest() {
      return data.harvest.get();
    },
    get siem() {
      return new SiemReads(persistence.getSiemRepository(owner));
    },
    get audit() {
      return new RecordAuditViews({
        integrationScope: async (brand, name) =>
          (
            await firstValueFrom<import('../../model/storage/RecordTypeModel.js').RecordTypeModel>(
              ref.types.get().get(brand, name)
            )
          )?.integrationStatus,
        records: data.records.get(),
        forms: ref.forms.get(),
        integrations: portal.providers.audits.get(),
        compareRecords: diffRecordValues,
        canView: async (brand, user, record) =>
          data.records.get().hasViewAccess(brand, user, Array.isArray(user.roles) ? user.roles : [], record),
        configuration: name => ref.appConfigs.get().getAppConfigurationForBrand(name),
        figshareStatus: async (oid, record) =>
          summarizeFigshareStatus(oid, record, await persistence.getFigshareSyncRepository(owner).get(oid)),
      });
    },
    get search() {
      return data.search.get();
    },
    get recordTypes() {
      return ref.types.get();
    },
    returnFields: config.record.search.returnFields,
    siemConfig: async id => ref.appConfigs.get().getAppConfigByBrandAndKey(id, 'siem'),
  };
  const downloads = {
    get records() {
      return data.records.get();
    },
    get datastream() {
      return data.datastream.get();
    },
    log,
  };
  return { records, queries, downloads };
}
type ReadUploadInput = c.ApiRecordReadControllerInput & DatastreamControllerInput;
class ReadUploadController extends c.ApiRecordReadController {
  private readonly uploads: DatastreamController;
  constructor(input: ReadUploadInput) {
    super(input);
    this.uploads = new DatastreamController(input);
  }
  addDataStreams(request: FastifyRequest, reply: FastifyReply) {
    return this.uploads.addDataStreams(request, reply);
  }
}
const readUploadController = defineController({
  name: c.apiRecordReadController.name,
  requires: ['portal-raw-http'],
  actions: [...c.apiRecordReadController.actions, 'addDataStreams'],
  create: (input: ReadUploadInput) => new ReadUploadController(input),
});
export const combineHttpInputs = <A extends object, B extends object>(a: A, b: B): A & B =>
  Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(a), ...Object.getOwnPropertyDescriptors(b) }) as A &
    B;

export function portalReadControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  uploads?: DatastreamControllerInput,
  browser?: BrowserPageBinding
) {
  const inputs = portalReadHttpInputs(portal);
  const metadata = combineHttpInputs(portalHttpPlan(portal, {}).metadata, { downloads: inputs.downloads }),
    refs = portalReferenceHttpInputs(portal);
  // Preserve lazy domain getters when combining a controller's explicit inputs.
  const combine = combineHttpInputs;
  const exportInput = combine(inputs.records, {
    get exports() {
      return portal.data.exports.get();
    },
  });
  const bindings = [
    ...(uploads
      ? [bindControllerFactory(readUploadController, combine(combine(metadata, inputs.records), uploads))]
      : [bindControllerFactory(c.apiRecordReadController, combine(metadata, inputs.records))]),
    bindControllerFactory(
      c.recordReadController,
      combine(
        combine(inputs.records, { downloads: inputs.downloads }),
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
    ),
    bindControllerFactory(c.apiExportReadController, inputs.records),
    browser
      ? bindControllerFactory(browserControllers.exportReadBrowserController, combineBrowserInput(exportInput, browser))
      : bindControllerFactory(c.exportReadController, exportInput),
    bindControllerFactory(c.apiRecordSchemaReadController, inputs.records),
    bindControllerFactory(apiReportingController, {
      get reporting() {
        return portalReporting(portal);
      },
      principal: (brand, id) => resolveReportingPrincipal(portal, brand, id),
    }),
    bindControllerFactory(apiRecordGraphqlController, portalRecordGraphql(portal)),
    bindControllerFactory(c.apiReportReadController, inputs.queries),
    bindControllerFactory(c.reportReadController, inputs.queries),
    bindControllerFactory(c.apiNamedQueryReadController, inputs.queries),
    bindControllerFactory(c.apiHarvestRunReadController, inputs.queries),
    bindControllerFactory(c.apiSiemReadController, inputs.queries),
    bindControllerFactory(c.apiSearchReadController, inputs.queries),
    bindControllerFactory(c.apiIntegrationAuditReadController, inputs.queries),
    bindControllerFactory(c.pdfStatusController, request =>
      recordPdfStatus(
        {
          records: portal.data.records.get(),
          datastreams: portal.data.datastream.get(),
          storage: portal.data.storage(),
        },
        request
      )
    ),
    browser
      ? bindControllerFactory(
          browserControllers.recordAuditReadBrowserController,
          combineBrowserInput(inputs.queries, browser)
        )
      : bindControllerFactory(c.recordAuditReadController, inputs.queries),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings, downloads: inputs.downloads };
}
