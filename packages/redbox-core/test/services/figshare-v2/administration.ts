import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Db } from 'mongodb';
import { of } from 'rxjs';
import { FigsharePublishing } from '../../../src/configmodels/FigsharePublishing';
import type { FigshareArticleScope } from '../../../src/StorageService';
import type { BrandingModel } from '../../../src/model/storage/BrandingModel';
import type { FigshareAssetReceipt, FigshareSourceIntent } from '../../../src/model/storage/FigshareSyncModel';
import type { RoleModel } from '../../../src/model/storage/RoleModel';
import { UserModel } from '../../../src/model/storage/UserModel';
import { recordHasAccess } from '../../../src/reporting/authorization';
import { provisionalTitle } from '../../../src/services/figshare-v2/identity';
import { figshareArticleReference } from '../../../src/services/figshare-v2/binding-identity';
import * as persistence from '../../../src/persistence/runtime';
import type { FigshareSyncModel } from '../../../src/model/storage/FigshareSyncModel';
import type { FigshareArticle, FigshareFile } from '../../../src/services/figshare-v2/types';
import { createDomainFixture } from '../testHelper';

import { figshareAdminIdentities, adminOids, articleReferenceLookup } from '../../fixtures/figshare-admin.fixtures';
export { figshareAdminIdentities, adminOids } from '../../fixtures/figshare-admin.fixtures';
import { initializeOwnedFigsharePersistence } from '../../../src/persistence/figshare/runtime';
import { createAdminRecords } from '../../../src/integrations/figshare/admin-record';
import { createFigshareConfiguration } from '../../../src/integrations/figshare/config';
import { createFigshareContext } from '../../../src/integrations/figshare/context';
import { createFigshareAdministration } from '../../../src/integrations/figshare/admin';
import { createInspection, contextBlock, ownerIdRequiredForLink, resolveAdminReceipt } from '../../../src/services/figshare-v2/owned-inspection';
import { createAdminCommit } from '../../../src/services/figshare-v2/owned-commit';
import { createAdminPreviews } from '../../../src/services/figshare-v2/owned-preview';
import { FigshareAdminError, type FigshareAdminPrincipal } from '../../../src/services/figshare-v2/admin-decision';
import type { FigshareAdminInput } from '../../../src/integrations/figshare/worker-input';
import { createFigshareStatusReader } from '../../../src/queries/FigshareStatus';
import { firstValueFrom } from 'rxjs';

const timestamp = '2026-01-02T03:04:05.000Z';
const hash = (algorithm: string, bytes: string) => createHash(algorithm).update(bytes).digest('hex');

export async function installFigshareAdminFixture(db: Db) {
  const { home, other, users } = figshareAdminIdentities();
  const brands = [home, other];
  const records = db.collection('records');
  const uri = new URL(process.env.FIGSHARE_TEST_MONGO_URI!);
  uri.pathname = '/' + db.databaseName;
  const app = createDomainFixture({ config: { datastores: { mongodb: { url: uri.toString(), monitorCommands: true } } } });
  const maintain = () => persistence.ensureFigsharePersistenceIndexes(app);
  const collection = db.collection<FigshareSyncModel>('figsharesync');
  const intent: FigshareSourceIntent = {
    generation: 17, pending: false, readiness: 'ready', requestedBy: users.researcher.username,
    saveToken: 'synthetic-save', requestedAt: timestamp,
    intents: [{ kind: 'sync', policyId: 'onUpdate.pre.validateFigshareRecord', condition: '<%= record.workflow.stage === "queued" %>' }]
  };
  const bytes = 'synthetic attachment';
  const size = Buffer.byteLength(bytes);
  const digest = hash('sha256', bytes);
  const receipt: FigshareAssetReceipt = {
    key: hash('sha256', `local:${digest}:${size}`), localId: 'local', name: 'sample.txt', size, digest,
    md5: hash('md5', bytes), articleId: '54', fileId: '91', kind: 'hosted', state: 'uploading', desired: true
  };
  const oid = adminOids;
  await records.insertMany(Object.values(oid).map(redboxOid => {
    const foreign = redboxOid === oid.other;
    return {
      redboxOid, recordVersion: 17, workflow: { stage: 'queued' },
      metaMetadata: { brandId: foreign ? other.id : home.id, type: 'dataPublication' },
      metadata: {
        title: `Synthetic ${redboxOid}`,
        dataLocations: redboxOid === oid.upload ? [{ type: 'attachment', fileId: 'local', name: receipt.name, selected: true }] : []
      },
      authorization: { edit: foreign ? [] : ['admin', 'researcher', 'disabled'], view: foreign ? [] : ['viewer'] },
      ...(!foreign && redboxOid !== oid.noRow ? { figshareSyncIntent: intent } : {})
    };
  }));

  const createToken = 'synthetic-hidden-draft';
  const article = (id: number): FigshareArticle => ({ id, account_id: 101, title: `Article ${id}`, version: 3, is_public: false });
  const remote = {
    account: { id: 1, user_id: 999 },
    hidden: true,
    failures: new Map<string, { status: number; body: unknown; location?: string }>(),
    articles: {
      draft: { ...article(50), title: provisionalTitle(createToken) },
      publication: { ...article(51), status: 'private' }, metadata: article(52),
      observed: { ...article(53), is_public: true, published_date: timestamp, version: 4 },
      upload: article(54), target: article(55)
    },
    file: { id: 91, name: receipt.name, size, status: 'created', supplied_md5: receipt.md5 } as FigshareFile
  };
  const requests: Array<{ method: string; path: string; owner: string | null }> = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const path = url.pathname;
    requests.push({ method: req.method!, path, owner: url.searchParams.get('impersonate') });
    const failure = remote.failures.get(path);
    if (failure) {
      if (failure.location) res.setHeader('Location', failure.location);
      res.writeHead(failure.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(failure.body));
      return;
    }
    const articles = Object.values(remote.articles).filter(a => !remote.hidden || a !== remote.articles.draft);
    let body: unknown;
    if (path === '/account') body = remote.account;
    else if (path === '/account/articles') body = url.searchParams.get('page') === '1' ? articles : [];
    else if (path === '/account/articles/54/files/91') body = remote.file;
    else body = articles.find(a => path === `/account/articles/${a.id}`);
    res.writeHead(req.method !== 'GET' ? 405 : body ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  async function close() {
    try { await persistence.cleanupPersistence(app); }
    finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }

  try {
    persistence.initializeOwnedPersistence(app);
    await maintain();
    await initializeOwnedFigsharePersistence(app);
    const store = persistence.getFigshareSyncRepository(app);
    const syncClient = (await persistence.mongoDatabase(app, 'mongodb')).client;
    const config = new FigsharePublishing();
    config.enabled = true;
    config.connection.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config.connection.token = 'synthetic-test-only';
    config.connection.retry.maxAttempts = 1;
    config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
    const binding = { accountId: '1', ownerId: '101', namespace: config.connection.baseUrl };
    for (const key of ['draft', 'publication', 'metadata', 'observed', 'upload'] as const) {
      await store.importSource(oid[key], home.id, intent);
      await store.change(oid[key], s => {
        s.work.sync.dueAt = null;
        s.status = 'repair_required';
        if (key === 'draft') {
          s.binding = binding;
          s.create = { binding, token: createToken, outcome: 'uncertain', startedAt: timestamp };
          s.createGeneration = intent.generation;
          s.createRequest = s.work.sync.requested;
          return;
        }
        s.articleId = String(remote.articles[key].id);
        s.namespace = binding.namespace;
        s.binding = { ...binding, articleId: s.articleId };
        if (key === 'publication' || key === 'observed') {
          s.publish = { generation: intent.generation, hash: 'synthetic-publication', previousVersion: 3,
            submittedAt: timestamp, outcome: 'uncertain' };
          s.publication = 'pending';
          if (key === 'observed') {
            s.publish.outcome = 'observed';
            s.publish.observedVersion = 4;
            s.publication = 'published';
            s.work.sync.processed = s.work.sync.requested;
            s.status = 'synced';
          }
        }
        if (key === 'metadata') s.pendingMetadata = { attempt: 'synthetic-put', articleId: s.articleId, hash: 'synthetic-payload' };
        if (key === 'upload') s.receipts = [receipt];
      });
    }
    const storage = {
      scanFigshareRecords: (after: string, limit: number) =>
        records.find({ redboxOid: { $gt: after } }).sort({ redboxOid: 1 }).limit(limit).toArray(),
      findFigshareArticleRecords: (path: string, id: string) =>
        records.find(figshareArticleReference(path, id)).toArray(),
      hasFigshareArticleReference: articleReferenceLookup(db)
    };
    const access = (edit: boolean) => (brand: BrandingModel, actor: UserModel, roles: RoleModel[], record: Record<string, unknown>) =>
      recordHasAccess(brand, actor.username, roles, record, edit);
    const services = {
      environment: app,
      AppConfigService: { getAppConfigurationForBrand: (_name: string) => ({ figsharePublishing: config }) },
      BrandingService: {
        getAvailable: () => brands.map(brand => brand.name),
        getBrandById: (id: string) => brands.find(b => b.id === id),
        getBrand: (name: string) => brands.find(b => b.name === name)
      },
      RolesService: { getAdminFromRoles: (roles: RoleModel[]) => roles.find(r => r.name === 'Admin') },
      UsersService: {
        getUserWithId: (id: string) => of(Object.values(users).find(u => u.id === id) ?? null),
        getUserWithUsername: (name: string) => of(Object.values(users).find(u => u.username === name) ?? null) },
      RecordsService: {
        getMeta: (redboxOid: string) => records.findOne({ redboxOid }),
        getFigshareIntentStorage: () => storage,
        hasViewAccess: access(false), hasEditAccess: access(true)
      },
    };
    const branding = services.BrandingService;
    const configuration = createFigshareConfiguration({
      configuration: name => services.AppConfigService.getAppConfigurationForBrand(name),
      brandById: id => branding.getBrandById(id), brandByName: name => branding.getBrand(name),
      environment: 'production', development: { enabled: false, mode: 'live' }, log: app.log,
    });
    const context = createFigshareContext({ branding, brandName: configuration.getBrandName });
    const deps: FigshareAdminInput = {
      brandById: id => branding.getBrandById(id), brandByName: name => branding.getBrand(name),
      availableBrands: () => branding.getAvailable(),
      brandConfiguration: name => services.AppConfigService.getAppConfigurationForBrand(name),
      administrator: roles => services.RolesService.getAdminFromRoles(roles),
      configuration: configuration.resolveFigsharePublishingConfig,
      context: context.createRunContext, store: () => store, log: app.log,
      records: services.RecordsService as unknown as FigshareAdminInput['records'],
      user: name => firstValueFrom(services.UsersService.getUserWithUsername(name)),
      work: operation => persistence.runAcceptedPersistenceWork(app, operation),
    };
    const recordPorts = createAdminRecords(deps);
    const refresh = async (principal: FigshareAdminPrincipal) => {
      const brand = branding.getBrandById(principal.brandId);
      const user = recordPorts.requireFigshareAdmin(await firstValueFrom(services.UsersService.getUserWithId(principal.user.id)));
      if (!brand || user.id !== principal.user.id || user.username !== principal.user.username ||
          user.linkedPrimaryUserId || !recordPorts.hasFigshareBrandAdmin(user, brand)) throw new FigshareAdminError('forbidden_role');
      return { user, brandId: principal.brandId };
    };
    const inspection = { ...createInspection({ ...recordPorts, ...deps, refresh }), contextBlock, ownerIdRequiredForLink, resolveAdminReceipt };
    const previewStore = () => deps.records.getFigshareIntentStorage().getFigshareAdminPreviewStore?.();
    const adminPreviews = createAdminPreviews({ ...recordPorts, inspection, previewStore });
    const commands = createAdminCommit({ ...recordPorts, inspection, refresh, store: deps.store, adminPreviews });
    const operations = {
      ...recordPorts, ...inspection, ...commands, adminPreviews,
      ...createFigshareAdministration(deps, recordPorts),
      applyFigshareAdmin: (principal: FigshareAdminPrincipal, id: string, previewId: string) =>
        deps.work(() => commands.applyAccepted(principal, id, previewId)),
      figshareLiveSummary: createFigshareStatusReader(id => store.get(id), () => ({
        processingError: record => configuration.resolveFigsharePublishingConfig(record, { requireToken: false })?.processingError,
      })),
    };
    return { operations, deps, syncDatabase: () => db, home, other, users, records, store, syncClient, collection, maintain, remote, requests, config, services, receipt, intent, close };
  } catch (error) {
    await close();
    throw error;
  }
}
