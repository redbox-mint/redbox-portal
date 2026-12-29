import * as pages from '../../http/controllers/BrowserControllers';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { userFromActor } from '../../http/actors';
import { graphqlDenial, responseHeaders } from '../../http/actions/editorReads';
import { refusal } from '../../http/actions/queryReads';
import { validateDeletedList, recordReadFailure } from '../../http/actions/recordReads';
import { referenceValidationErrors, type ReferenceResult } from '../../http/actions/reference';
import { readAction, readRequest } from '../../http/fastify/readActions';
import { resolvedRequestContract } from '../../http/fastify/validation';
import type { RouteBinding } from '../../http/fastify/routes';
import { createQueryExplorer } from '../../queries/QueryExplorer';
import { SavedGridError, savedGridRepository } from '../../queries/savedGrid';
import { queryDestination } from './queryDestination';
import { firstValueFrom } from 'rxjs';
import { GraphqlNamedQueryExecutionError } from '../../services/named-query/owned-execution';
import { GraphqlNamedQueryValidationError } from '../../services/named-query/owned-validation';
import { GraphqlReportError } from '../../services/reports/owned';
import { FieldDescriptionError } from '../../queries/FieldDescriptions';
import { Services as Reports } from '../../queries/Reports';
import { createExplorerLinks } from '../../services/named-query/explorer-links';
import type { PortalApplicationContext } from './application';
import type { RecordReadInput } from '../../http/actions/recordReads';
import type { QueryReadInput } from '../../http/actions/queryReads';
import { ContextVariables } from '../../forms/ContextVariables';
import { RecordAuditViews } from '../../queries/RecordAuditViews';
import { SiemReads } from '../../queries/SiemReads';
import { createFigshareStatusReader } from '../../queries/FigshareStatus';
import { diffRecordValues } from '@researchdatabox/sails-ng-common';
import * as persistence from '../../persistence/runtime';
import type { FastifyRequest, FastifyReply } from 'fastify';
import {
  DatastreamController,
  type DatastreamControllerInput,
} from '../../http/controllers/webservice/DatastreamController';
import { defineController, bindControllerFactory } from '../../http/controllers';
import * as c from '../../http/controllers/ReadControllers';
import { portalHttpPlan } from './httpPlan';
import { portalReferenceHttpInputs } from './referenceHttpPlan';
/** Offline domain selection shared by Express and Fastify. Getters borrow only
 * initialized modules; no connection, controller or domain is acquired here. */
export function portalReadHttpInputs(portal: PortalApplicationContext) {
  const { data, config, log, owner } = portal,
    ref = data.reference;
  const records = {
    get records() {
      return data.records.get();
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
    calendarTimeZone: config.record.calendarTimeZone,
    maxRows: config.api.max_requests,
    maxSearchRows: config.record.search.maxRecordsPerPage,
    log,
    translate: (key, brand) => ref.translation.get().t(key, undefined, 'en', brand),
  } satisfies RecordReadInput & { records: ReturnType<typeof data.records.get>; calendarTimeZone?: string };
  const queries = {
    rootContext: config.server.rootContext,
    get pathRules() { return ref.pathRules; },
    get graphql() { return ref.graphql; },
    get explorer() {
      return createQueryExplorer({
        grids: () => savedGridRepository(owner),
        listForBrand: id => persistence.getReferenceRepositories(owner).namedQueries.listForBrand(id),
        label: type => type ? config.recordtype[type]?.labels?.name || type : null,
        graph: ref.graphql,
      });
    },
    savedGridError: SavedGridError,
    adminId(id: string, name: string) {
      const brand = ref.branding.get().getBrandById(id);
      return brand?.name === name && String(brand.id) === id ? ref.roles.get().getAdmin(brand)?.id : undefined;
    },
    get canCreate() { return queryDestination(ref.pathRules); },
    queryErrors: { execution: GraphqlNamedQueryExecutionError, validation: GraphqlNamedQueryValidationError },
    graphqlReportError: GraphqlReportError,
    fieldDescriptionError: FieldDescriptionError,
    reportConfigError: Reports.ReportConfigServiceError,
    get explorerSources() {
      return createExplorerLinks(owner, type => config.recordtype[type]?.labels?.name || type).namedQueryExplorerSources;
    },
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
        records: data.records.get(),
        forms: ref.forms.get(),
        integrations: portal.providers.audits.get(),
        role: (brand, name) => ref.roles.get().getRole(brand, name),
        recordType: (brand, name) => firstValueFrom(ref.types.get().get(brand, name)),
        compareRecords: diffRecordValues,
        canView: async (brand, user, record) =>
          data.records.get().hasViewAccess(brand, user, Array.isArray(user.roles) ? user.roles : [], record),
        configuration: name => ref.appConfigs.get().getAppConfigurationForBrand(name),
        figshareStatus: createFigshareStatusReader(
          oid => persistence.getFigshareSyncRepository(owner).get(oid),
          () => portal.providers.figshare.get()
        ),
      });
    },
    get search() {
      return data.search.get();
    },
    get recordTypes() {
      return ref.types.get();
    },
    returnFields: config.record.search.returnFields,
    siemConfig: async (id: string) => ref.appConfigs.get().getAppConfigByBrandAndKey(id, 'siem'),
  };
  const downloads = {
    get records() { return data.records.get(); },
    get datastream() { return data.datastream.get(); },
    log,
  };
  return { records, queries: queries satisfies QueryReadInput, downloads };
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
export function combineHttpInputs<A extends object, B extends object>(a: A, b: B): A & B;
export function combineHttpInputs(a: object, b: object): object {
  return Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(a), ...Object.getOwnPropertyDescriptors(b) });
}

export function portalReadControllers(
  portal: PortalApplicationContext,
  selected: ReadonlySet<string>,
  uploads?: DatastreamControllerInput,
  surface?: pages.BrowserPageBinding
) {
  const inputs = portalReadHttpInputs(portal);
  const metadata = combineHttpInputs(portalHttpPlan(portal, {}).metadata, { downloads: inputs.downloads }),
    refs = portalReferenceHttpInputs(portal);
  // Preserve lazy domain getters when combining a controller's explicit inputs.
  const combine = combineHttpInputs;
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
    bindControllerFactory(c.exportReadController, inputs.records),
    bindControllerFactory(c.apiRecordSchemaReadController, inputs.records),
    bindControllerFactory(c.apiReportReadController, inputs.queries),
    bindControllerFactory(c.reportReadController, inputs.queries),
    bindControllerFactory(c.apiRecordGraphqlReadController, inputs.queries),
    bindControllerFactory(c.apiNamedQueryReadController, inputs.queries),
    bindControllerFactory(c.apiHarvestRunReadController, inputs.queries),
    bindControllerFactory(c.apiSiemReadController, inputs.queries),
    bindControllerFactory(c.apiSearchReadController, inputs.queries),
    bindControllerFactory(c.apiIntegrationAuditReadController, inputs.queries),
    surface
      ? bindControllerFactory(pages.recordAuditReadBrowserController, combineHttpInputs(inputs.queries, { browser: surface }))
      : bindControllerFactory(c.recordAuditReadController, inputs.queries),
  ].filter(binding => selected.has(binding.factory.name));
  return { controllers: bindings.map(binding => binding.factory), bindings, downloads: inputs.downloads };
}

/** Run after native policies and before generic validation or replacement actions. */
export function portalReadGuard(portal: PortalApplicationContext) {
  const { records, queries } = portalReadHttpInputs(portal);
  return async (binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) => {
    const facts = readRequest(request);
    const contract = resolvedRequestContract(request);
    const { controller, action } = binding.route.declaration;
    const deny = (result: ReferenceResult) => readAction(request, reply, async () => result, undefined, true);
    if (controller === 'RecordController') {
      try {
        validateDeletedList(facts, contract);
      } catch (error) {
        return deny(recordReadFailure(records, facts, error));
      }
      return;
    }
    const { actor, brand: scope, portal: selected } = facts.context;
    const brand = Object.assign(new BrandingModel(), scope);
    const root = queries.rootContext;
    const path = root && facts.path.startsWith(root + '/') ? facts.path.slice(root.length) : facts.path;
    const readable = () => {
      const rules = queries.pathRules.getRulesFromPath(path, brand);
      return actor && rules?.length && queries.pathRules.canRead(rules, actor.roles, brand.name);
    };
    if (controller === 'webservice/RecordGraphqlController') {
      reply.headers(responseHeaders);
      if (!actor || !facts.verifiedCaller(brand, selected, { ...userFromActor(actor) }))
        return deny(graphqlDenial(401));
      if (!readable()) return deny(graphqlDenial(403));
      const valid = validateApiRouteRequest(facts, contract);
      if (!valid.valid) {
        const failure = referenceValidationErrors(facts, valid.issues);
        return deny({ ...failure, headers: { ...responseHeaders, ...failure.headers } });
      }
      return;
    }
    const admin = scope.name && queries.adminId(scope.id, scope.name);
    if (!actor || !admin || !facts.browserSession(actor) || scope.name !== facts.params.branding ||
        facts.sessionValue('branding') !== scope.name || selected !== facts.params.portal ||
        facts.sessionValue('portal') !== selected ||
        !actor.roles.some(role => role.brandId === scope.id && role.id === admin) || !readable())
      return deny(refusal(facts, 403, { code: 'auth-required' }));
    const post = action !== 'savedExplorations';
    const valid = validateApiRouteRequest(facts, post
      ? { ...contract, request: { ...contract.request, strictInput: true } } : contract);
    if (!valid.valid) return deny(refusal(facts, 400, { code: 'invalid-definition' }));
    if (post && !queries.canCreate(brand, selected, { ...userFromActor(actor) }))
      return deny(refusal(facts, 403, { code: 'NAMED_QUERY_CREATE_FORBIDDEN' }));
  };
}
