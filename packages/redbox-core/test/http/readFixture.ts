import { NAMED_QUERY_PREVIEW_LIMITS } from '../../src/utilities/NamedQueryPreview';
import { ensureConfigurationPersistenceIndexes } from '../../src/persistence/configuration/preflight';
import { initializeOwnedConfigurationPersistence } from '../../src/persistence/configuration/runtime';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import { GraphqlReportError } from '../../src/services/reports/graphql';
import { FieldDescriptionError } from '../../src/services/FieldDescriptionsService';
import { createExplorerLinks } from '../../src/services/named-query/explorer-links';
import { queryPorts, reportPorts, queryErrors } from '../helpers/pageQueryPorts';
import { prepareRecordReads } from './prepareRecordReads';
import { nothingLogger, diffRecordValues } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { pilotFixture } from './pilotFixture';
import { pilotPolicyChain } from '../../src/http/express/policies';
import { createHttpCsrf, mountCsrfTokenRoute } from '../../src/http/express/csrf';
import { mountQueryReadRoutes } from '../../src/http/express/queryReads';
import { Services as Queries } from '../../src/queries/NamedQueries';
import { Services as Reports } from '../../src/queries/Reports';
import { Services as Integrations } from '../../src/queries/IntegrationAudits';
import { HarvestHistory } from '../../src/queries/HarvestHistory';
import { SiemReads } from '../../src/queries/SiemReads';
import { RecordAuditReader } from '../../src/queries/RecordAuditReader';
import { RecordAuditViews } from '../../src/queries/RecordAuditViews';
import { Services as Solr } from '../../src/queries/Solr';
import { hasViewAccess, hasEditAccess } from '../../src/records/access';
import { getReferenceRepositories } from '../../src/persistence/reference/runtime';
import { executeNamedQuery, namedQueryTarget } from '../../src/persistence/reference/NamedQueryExecution';
import { ensureHarvestPersistenceIndexes } from '../../src/persistence/harvest/preflight';
import { initializeOwnedHarvestPersistence, getHarvestRepositories } from '../../src/persistence/harvest/runtime';
import { ensureSiemPersistenceIndexes } from '../../src/persistence/siem/preflight';
import { initializeOwnedSiemPersistence, getSiemRepository } from '../../src/persistence/siem/runtime';
import { initializeOwnedStoragePersistence } from '../../src/persistence/storage/runtime';
import { ensureStoragePersistenceIndexes } from '../../src/persistence/storage/preflight';
import { registerPersistenceResource } from '../../src/persistence/runtime';
import { createPrismaStorage, ensurePrismaStagedStorageIndexes } from './mongoStorage';
import type { StorageService } from '../../src/StorageService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { solr } from '../../src/config/solr.config';

export async function readFixture(options: { records?: boolean } = {}) {
  let recordDomains: Awaited<ReturnType<typeof prepareRecordReads>> | undefined;
  let storage!: StorageService;
  let reports!: Reports.Reports;
  let queries!: Queries.NamedQueryService;
  let audit!: RecordAuditViews;
  let search!: Solr.SolrSearchService;
  let failReads = false;
  let runId = '';
  let delayed:
    | {
        entered: ReturnType<typeof Promise.withResolvers<void>>;
        release: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  const f = await pilotFixture({
    prepareRoutes: async (router, f, policies, types) => {
      await ensurePrismaStagedStorageIndexes(f.owner);
      storage = await createPrismaStorage(f.owner, {
          log: nothingLogger,
          recordTypes: types,
          forms: { getFormByName: () => of(null!) },
          disks: {
            disk() {
              throw new Error('No attachment disk in read fixture');
            },
            stagingDisk() {
              throw new Error('No attachment disk in read fixture');
            },
          },
          translate: key => key,
          exportMaxRecords: 10000,
      });
      await ensureStoragePersistenceIndexes(f.owner);
      await initializeOwnedStoragePersistence(f.owner);
      await ensureHarvestPersistenceIndexes(f.owner);
      await initializeOwnedHarvestPersistence(f.owner);
      await ensureSiemPersistenceIndexes(f.owner);
      await initializeOwnedSiemPersistence(f.owner);
      await ensureConfigurationPersistenceIndexes(f.owner);
      await initializeOwnedConfigurationPersistence(f.owner);
      const refs = getReferenceRepositories(f.owner);
      const brand = Object.assign(new BrandingModel(), f.brand);
      const definition = await refs.recordTypes.findByKey(brand.id + '_dataRecord');
      await refs.recordTypes.reviseDefinition(String(definition!.id), { searchCore: 'default' });
      queries = new Queries.NamedQueryService({
        ...queryPorts(f.owner),
        queries: refs.namedQueries,
        log: nothingLogger,
        target: name => namedQueryTarget(f.owner, name),
        execute: (request, count) => executeNamedQuery(f.owner, request, count),
      });
      const searchConfig = structuredClone(solr);
      searchConfig.cores.default.options = {
        host: '127.0.0.1',
        port: Number(process.env.HTTP_READ_SOLR_PORT),
        core: 'redbox',
      };
      search = new Solr.SolrSearchService({
        config: searchConfig,
        log: nothingLogger,
        hasEditAccess,
        retainFollowup: work => work,
      });
      await search.initialize();
      reports = new Reports.Reports({
        reports: refs.reports,
        namedQueries: queries,
        search,
        ...reportPorts,
        editor: {
          ...reportPorts.editor,
          async previewDraft(scope, _portal, caller, request, budget) {
            const definition = request.definition;
            if (
              !budget || scope.id !== brand.id || caller.brand.id !== brand.id || !caller.user ||
              !definition || typeof definition !== 'object' ||
              ('source' in definition && definition.source !== undefined && definition.source !== 'database') ||
              !('name' in definition) || definition.name !== 'records' ||
              !('collectionName' in definition) || definition.collectionName !== 'record'
            ) throw new Error('Unsupported read fixture preview');

            const result = await budget.wait(
              queries.performNamedQueryFromConfig(
                definition, request.parameters ?? {}, scope, 0, NAMED_QUERY_PREVIEW_LIMITS.rows, caller.user, budget
              )
            );
            if (result.source === 'graphql') throw new Error('Unexpected preview source');
            const truncationReasons: Array<'rows' | 'bytes'> = [];
            if (result.summary.numFound > NAMED_QUERY_PREVIEW_LIMITS.rows) truncationReasons.push('rows');
            if (budget.outputTruncated) truncationReasons.push('bytes');
            return {
              valid: true,
              diagnostics: [],
              records: result.records,
              summary: { numFound: result.summary.numFound, start: 0, page: 1 },
              truncated: truncationReasons.length > 0,
              truncationReasons,
              limits: { ...NAMED_QUERY_PREVIEW_LIMITS }
            };
          }
        },
        log: nothingLogger,
        portalUrl: () => '/default/rdmp',
      });
      await queries.create(brand, 'records', {
        collectionName: 'record',
        mongoQuery: {},
        queryParams: {},
        resultObjectMapping: { oid: 'redboxOid', title: 'metadata.title' },
      });
      await reports.createConfig(brand, {
        name: 'records',
        title: 'Records',
        reportSource: 'database',
        databaseQuery: { queryName: 'records' },
        filter: [],
        columns: [{ label: 'Title', property: 'title' }],
        solrQuery: null,
        readOnly: false,
        canEdit: true,
        canDelete: true,
        canPreview: true,
      });
      for (const [oid, brandId, view] of [
        ['read-record', f.brand.id, ['pilot-admin']],
        ['private-record', f.brand.id, ['someone-else']],
        ['other-record', f.otherBrand.id, ['pilot-admin']],
      ] as const) {
        const result = await storage.create(
          brand,
          {
            redboxOid: oid,
            metadata: { title: oid },
            metaMetadata: { brandId, type: 'dataRecord', form: 'dataRecord' },
            authorization: {
              view: [...view],
              edit: oid === 'read-record' ? ['pilot-admin'] : [],
              viewRoles: [],
              editRoles: [],
            },
            workflow: { stage: 'draft', stageLabel: 'Draft' },
          },
          'dataRecord'
        );
        if (!result.success) throw new Error(result.message);
      }
      await storage.createRecordAudit!({
        redboxOid: 'read-record',
        action: 'created' as never,
        user: { username: 'pilot-admin' },
        record: { metadata: { title: 'Old' } },
        occurredAt: '2026-01-01T00:00:00Z',
      });
      await storage.createRecordAudit!({
        redboxOid: 'read-record',
        action: 'updated' as never,
        user: { username: 'pilot-admin' },
        record: { metadata: { title: 'New' } },
        occurredAt: '2026-01-02T00:00:00Z',
      });
      const reader = new RecordAuditReader({
        storage,
        log: nothingLogger,
        resolveUser: username => f.identities.one('user', { username }),
      });
      const integrations = new Integrations.IntegrationAuditService({
        storage,
        log: nothingLogger,
        environment: 'test',
        enqueue() {
          throw new Error('Read routes cannot queue');
        },
      });
      audit = new RecordAuditViews({
        role: (_brand, name) => [f.role, f.reader].find(role => role.name === name),
        recordType: async (brand, name) => {
          const row = await refs.recordTypes.findByName(brand.id, name);
          return row ? Object.assign(new RecordTypeModel(), row) : undefined;
        },
        records: {
          getMeta: storage.getMeta.bind(storage),
          getRecordAudit: reader.getRecordAudit.bind(reader),
          getResolvedPermissionsSummary: reader.getResolvedPermissionsSummary.bind(reader),
        },
        forms: { getFormByName: () => of(null!) },
        compareRecords: diffRecordValues,
        integrations,
        configuration: () => ({}),
        figshareStatus: async () => null,
        canView: async (brand, user, record) => hasViewAccess(brand, user, user.roles as object[], record),
      });
      const harvest = getHarvestRepositories(f.owner);
      const run = await harvest.runs.createRun({
        brandId: f.brand.id,
        sourceRunId: 'source-1',
        recordType: 'dataRecord',
        sourceName: 'fixture',
        status: 'completed',
        startedAt: '2026-01-01T00:00:00Z',
      });
      runId = String(run.id);
      const siem = getSiemRepository(f.owner);
      for (const brandId of [f.brand.id, f.otherBrand.id])
        await siem.capture({
          eventId: 'event-' + brandId,
          brandId,
          eventType: 'fixture',
          category: 'test',
          severity: 'info',
          occurredAt: '2026-01-01T00:00:00Z',
          source: 'fixture',
          deliveryState: 'pending',
        });
      const csrf = createHttpCsrf({
        origins: ['http://127.0.0.1'],
        authenticateBearer: token => f.identity.bearer(token),
      });
      mountCsrfTokenRoute(router, csrf);
      await f.identities.create('pathrule', {
        path: '/:branding/:portal/admin(/*)',
        role: f.role.id,
        branding: f.brand.id,
        can_update: true,
      });
      await f.identities.create('pathrule', {
        path: '/:branding/:portal/record(/*)',
        role: f.role.id,
        branding: f.brand.id,
        can_update: true,
      });
      if (options.records)
        recordDomains = await prepareRecordReads(router, f, types, storage, reader, search, policies);
      mountQueryReadRoutes(router, {
        queryErrors, graphqlReportError: GraphqlReportError, fieldDescriptionError: FieldDescriptionError,
        explorerSources: createExplorerLinks(f.owner, type => type).namedQueryExplorerSources, reportConfigError: Reports.ReportConfigServiceError,
        queries,
        reports: {
          ...reports,
          get: reports.get.bind(reports),
          getReportDto: reports.getReportDto.bind(reports),
          getResults: reports.getResults.bind(reports),
          getCSVResult: reports.getCSVResult.bind(reports),
          listConfigs: async brand => {
            if (failReads) throw new Error('synthetic backend failure');
            if (delayed) {
              delayed.entered.resolve();
              await delayed.release.promise;
            }
            return reports.listConfigs(brand);
          },
          getConfig: reports.getConfig.bind(reports),
          previewConfig: reports.previewConfig.bind(reports),
          validateConfig: reports.validateConfig.bind(reports),
        },
        harvest: new HarvestHistory(harvest),
        siem: new SiemReads(siem),
        audit,
        search,
        recordTypes: types,
        returnFields: ['id', 'metaMetadata_brandId'],
        siemConfig: async () => ({}),
        csrf,
        policies,
        policyConfiguration: { '*': [...pilotPolicyChain] },
      });
    },
  });
  await f.pathRules.loadRules();
  return {
    ...f,
    storage,
    recordDomains,
    reports,
    queries,
    audit,
    search,
    runId,
    failReads: (value: boolean) => {
      failReads = value;
    },
    delayRead: () => (delayed = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }),
  };
}
