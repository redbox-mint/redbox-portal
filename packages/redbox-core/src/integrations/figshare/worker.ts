import {
  canonicalArticleId,
  canonicalNamespace,
  invalidArticleReason,
  invalidLegacyArticle,
} from '../../services/figshare-v2/binding-identity.js';
import { scheduleFigshareDelivery } from '../../services/figshare-v2/queue.js';
import _ from 'lodash';
import { createHash, randomUUID } from 'node:crypto';
import type { FigshareSyncModel, FigshareIntentKind, FigshareBinding } from '../../model/storage/FigshareSyncModel.js';
import type {
  RecordModel,
  FigshareArticle,
  FigshareArticlePayload,
  FigsharePublicationPlan,
  FigshareJob,
} from '../../services/figshare-v2/types.js';
import { getRecordField, setRecordField } from '../../services/figshare-v2/types.js';
import { DEFAULT_FIGSHARE_PROCESSING, type FigshareOperation } from '../../configmodels/FigsharePublishing.js';
import type { ResolvedFigsharePublishingConfigData } from './config.js';
import { FigshareLeaseLost, type FigshareSyncStore } from '../../services/figshare-v2/sync-store.js';
import {
  figshareExecution,
  workerClient,
  FigshareWaiting,
  FigshareRepairRequired,
  type FigshareExecution,
} from '../../services/figshare-v2/execution.js';
import {
  apiNamespace,
  resolveCreationOwner,
  newCreateOperation,
  provisionalTitle,
  recoverCreate,
  verifyCreateContext,
  verifyCreatedArticle,
  observedPublished,
} from '../../services/figshare-v2/identity.js';
import {
  makeLiveClient,
  makeFixtureClient,
  FigshareHttpError,
  type FigshareClient,
} from '../../services/figshare-v2/http.js';
import { isCurationLocked, listArticleFiles } from './runtime.js';
import type { FigshareWorkerInput } from './worker-input.js';
import { IntegrationAuditAction } from '../../model/storage/IntegrationAuditModel.js';
import { RecordWriteConflict } from '../../RecordWriteOptions.js';

export interface QueuedFigshareService {
  makeClient(
    config: ResolvedFigsharePublishingConfigData,
    record: RecordModel,
    jobId?: string,
    triggerSource?: string
  ): FigshareClient;
  syncMetadata(record: RecordModel, plan?: FigsharePublicationPlan): Promise<FigshareArticle>;
}
export function createFigshareWorker(input: FigshareWorkerInput) {
  const resolveFigsharePublishingConfig = input.configuration;
  const currentExecutionEligible = input.eligible;
  const createRunContext = input.context;
  const { mirrorManagedAssets, cleanupProjection } = input.assets;
  const syncEmbargoPhase = input.embargo;
  const { startFigshareAudit, completeFigshareAudit, failFigshareAudit } = input.audit;
  const contentHash = (value: unknown): string => {
    const canonical = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(canonical)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, x]) => [k, canonical(x)])
            )
          : v;
    return createHash('sha256')
      .update(JSON.stringify(canonical(value)))
      .digest('hex');
  };
  function getSyncStore(): FigshareSyncStore {
    return input.store();
  }
  function projectionPaths(config: ResolvedFigsharePublishingConfigData): string[] {
    return [
      ...new Set(
        [
          config.record.articleIdPath,
          config.record.statusPath,
          config.record.errorPath,
          config.record.syncStatePath,
          config.record.dataLocationsPath,
          config.record.allFilesUploadedPath,
          config.writeBack.articleId,
          ...config.writeBack.articleUrls,
          ...config.writeBack.extraFields.map(f => f.targetPath),
        ].filter((p): p is string => !!p)
      ),
    ];
  }

  /** Source import never acknowledges before durable state exists. Queue delivery is disposable. */
  async function importRecordIntent(store: FigshareSyncStore, record: RecordModel): Promise<void> {
    const intent = record.figshareSyncIntent;
    if (!intent?.pending || intent.readiness !== 'ready') return;
    const storage = input.records.getFigshareIntentStorage();
    if (!storage.acknowledgeFigshareIntent) throw new Error('Storage adapter cannot acknowledge Figshare intent');
    await store.importSource(record.redboxOid, record.metaMetadata.brandId, intent);
    const persisted = await store.get(record.redboxOid);
    const kinds = [...new Set(intent.intents.map(policy => policy.kind))];
    if (
      !persisted ||
      persisted.brandId !== record.metaMetadata.brandId ||
      persisted.importedGeneration < intent.generation ||
      kinds.some(
        kind => persisted.work[kind].sourceGeneration < intent.generation || persisted.work[kind].requested < 1
      )
    )
      throw new Error('Figshare source intent is not durably verified; storage acknowledgment withheld');
    await storage.acknowledgeFigshareIntent(record.redboxOid, intent.generation);
  }

  // A previously public version may still be visible during a republish.
  function publicationVisible(article: FigshareArticle, publish: FigshareSyncModel['publish']): boolean {
    if (!observedPublished(article)) return false;
    if (!publish) return true;
    const version = Number(article.version);
    return Number.isSafeInteger(version) && version > publish.previousVersion;
  }

  const PAUSED_DISPATCH_BACKOFF_MS = 5 * 60 * 1000;
  // Failed saves abandon their intent explicitly, so only saves interrupted by a process stop reach this
  // threshold. It is set well beyond any synchronous post-save hook, so live saves are never promoted early.
  const STALE_INITIALISING_MS = 60 * 60 * 1000;

  function dispatchFigshare(): Promise<void> {
    return input.work(dispatchAccepted);
  }
  async function dispatchAccepted(): Promise<void> {
    const storage = input.records.getFigshareIntentStorage();
    if (!storage.pendingFigshareIntents) return;
    const store = getSyncStore();
    await store.assertReady();
    if (storage.recoverStaleFigshareIntents) {
      const recovered = await storage.recoverStaleFigshareIntents(
        new Date(Date.now() - STALE_INITIALISING_MS).toISOString()
      );
      if (recovered)
        input.log.warn(`Recovered ${recovered} Figshare intent(s) left initialising by an interrupted save`);
    }
    let afterOid = '';
    while (true) {
      const page = await storage.pendingFigshareIntents(100, afterOid);
      for (const record of page) {
        try {
          const config = resolveFigsharePublishingConfig(record, { requireToken: false });
          if (config?.processing?.enabled && !config.processingError) await importRecordIntent(store, record);
        } catch (_error) {
          input.log.error(`Figshare intent import failed for ${record.redboxOid}; pending work is retained`);
        }
      }
      if (page.length < 100) break;
      afterOid = page[page.length - 1].redboxOid;
    }
    // Exclude rows already visited this run before the page limit, so paging continues past paused records
    // even if a dispatch cooldown expires mid-run.
    const seen = new Set<string>();
    while (true) {
      const page = await store.due(100, seen);
      if (!page.length) break;
      for (const due of page) {
        seen.add(due.oid);
        if (!(await store.dispatchClaim(due.oid))) continue;
        try {
          const fresh = await input.records.getMeta(due.oid);
          const freshConfig = fresh && resolveFigsharePublishingConfig(fresh, { requireToken: false });
          // Paused or misconfigured brands back off: the worker would return without consuming the due work.
          if (fresh && (!freshConfig?.processing?.enabled || freshConfig.processingError)) {
            await store.dispatchClaim(due.oid, PAUSED_DISPATCH_BACKOFF_MS, true);
            continue;
          }
          await scheduleFigshareDelivery(input.queue, due.oid, due.brandId);
        } catch (_error) {
          input.log.error('Figshare delivery failed; durable work remains due');
        }
      }
    }
  }

  function runFigshareWorker(service: QueuedFigshareService, job: FigshareJob, store = getSyncStore()): Promise<void> {
    return input.work(() => runAccepted(service, job, store));
  }
  async function runAccepted(service: QueuedFigshareService, job: FigshareJob, store = getSyncStore()): Promise<void> {
    const { oid, brandId } = job.attrs?.data ?? {};
    if (!oid || !brandId) return;
    if ((await store.get(oid))?.bindingConflict) return;
    let record = await input.records.getMeta(oid);
    if (!record) {
      const existing = await store.get(oid);
      if (existing)
        await store.change(oid, s => {
          s.status = 'cancelled';
          for (const work of Object.values(s.work)) work.dueAt = null;
        });
      return;
    }
    if (record.metaMetadata.brandId !== brandId)
      throw new FigshareRepairRequired('Queue brand does not match the fresh record');
    const config = resolveFigsharePublishingConfig(record, { requireToken: false });
    if (!config?.processing?.enabled || config.processingError) return;
    const settings = { ...DEFAULT_FIGSHARE_PROCESSING, ...config.processing };
    if (settings.heartbeatMs <= 0 || settings.leaseMs < settings.heartbeatMs * 3)
      throw new Error('Figshare lease must cover at least three heartbeat intervals');
    await store.assertReady();
    await importRecordIntent(store, record);
    const owner = randomUUID();
    const claimed = await store.claim(oid, brandId, owner, settings.leaseMs);
    if (!claimed) return;
    let state: FigshareSyncModel = claimed;
    const startedWork = _.cloneDeep(state.work);
    const due = (k: FigshareIntentKind) => startedWork[k].dueAt != null && startedWork[k].dueAt! <= Date.now();
    // Attribute errors in the initial account/article reads to the work being polled.
    let kind: FigshareIntentKind = due('sync') ? 'sync' : due('cleanup') ? 'cleanup' : 'observe';
    const abort = new AbortController();
    let heartbeatTask: Promise<void> | undefined;
    const heartbeat = setInterval(() => {
      if (heartbeatTask) return;
      heartbeatTask = (async () => {
        await store.renew(oid, owner, settings.leaseMs);
        if (job.touch) await job.touch();
      })()
        .catch(() => abort.abort())
        .finally(() => {
          heartbeatTask = undefined;
        });
    }, settings.heartbeatMs);
    heartbeat.unref();
    const checkpoint = async (fn: (s: FigshareSyncModel) => void) => {
      if (abort.signal.aborted) throw new FigshareLeaseLost();
      state = await store.change(oid, fn, owner);
      return state;
    };
    const finish = async (k: FigshareIntentKind) =>
      checkpoint(s => {
        const w = s.work[k];
        w.processed = Math.max(w.processed, startedWork[k].requested);
        if (w.requested === startedWork[k].requested) w.dueAt = null;
      });
    const wait = async (reason: string) =>
      checkpoint(s => {
        s.status = 'waiting';
        s.waitingReason = reason;
        // Readiness is an expected wait, not a failed attempt. Clear recovered polling
        // errors, while retaining a genuine terminal failure of unfinished source sync.
        const unresolvedSyncFailure =
          s.error?.terminal &&
          (!s.error.kind || s.error.kind === 'sync') &&
          s.work.sync.requested > s.work.sync.processed;
        if (!unresolvedSyncFailure && (!s.error?.kind || s.error.kind === kind)) delete s.error;
        if (s.work[kind].requested === startedWork[kind].requested)
          s.work[kind].dueAt = Date.now() + settings.observationMs;
      });
    const rawClient =
      config.runtime.mode === 'fixture'
        ? makeFixtureClient(config)
        : makeLiveClient(config, createRunContext(record, config, owner, 'worker'), input.log);
    let article: FigshareArticle | undefined;
    let metadataChanged = false;
    const sourceGeneration = record.figshareSyncIntent?.generation ?? 0;
    const eligible = async (policies: FigshareSyncModel['work']['sync']['policies'], current: RecordModel) => {
      const brand = input.brandById(brandId);
      if (!brand) return false;
      const recordType = await input.recordType(brand, current.metaMetadata.type);
      return currentExecutionEligible(recordType, policies, oid, current);
    };
    const assertCurrent = async () => {
      await store.assertOwner(oid, owner);
      if (abort.signal.aborted) throw new FigshareLeaseLost();
      const fresh = await input.records.getMeta(oid);
      if (!fresh || fresh.metaMetadata.brandId !== brandId) throw new FigshareWaiting('record_changed');
      const latestConfig = resolveFigsharePublishingConfig(fresh, { requireToken: false });
      if (
        !latestConfig?.processing?.enabled ||
        latestConfig.processingError ||
        contentHash(latestConfig) !== contentHash(config)
      )
        throw new FigshareWaiting('configuration_changed');
      if (
        fresh.figshareSyncIntent?.readiness === 'initialising' ||
        (fresh.figshareSyncIntent?.generation ?? 0) !== sourceGeneration
      )
        throw new FigshareWaiting('newer_save');
      if (kind === 'sync' && !(await eligible(startedWork.sync.policies, fresh)))
        throw new FigshareWaiting('eligibility');
      return fresh;
    };
    let refusedMutation: unknown;
    let refusedCreate: FigshareWaiting | undefined;
    const execution: FigshareExecution = {
      signal: abort.signal,
      async guard(operation: FigshareOperation) {
        try {
          await assertCurrent();
          if (kind !== 'sync' && operation !== 'read')
            throw new Error('Observation or cleanup intent cannot authorise remote mutation');
          if (state.binding?.articleId) {
            const current = await rawClient.getArticle(state.binding.articleId);
            if (isCurationLocked(config, current)) throw new FigshareWaiting('curation');
          }
        } catch (error) {
          if (operation === 'create' && error instanceof FigshareWaiting) refusedCreate = error;
          if (operation === 'metadata' || operation === 'publish') refusedMutation = error;
          throw error;
        }
      },
      async metadata(id, payload, send) {
        const current = await rawClient.getArticle(id);
        const hash = contentHash(payload);
        // Compare only managed fields, preserving remote fields not mapped by ReDBox.
        const remoteFields: Record<string, unknown> = {};
        for (const key of Object.keys(payload)) {
          if (key === 'custom_fields') {
            const remote = Array.isArray(current.custom_fields)
              ? Object.fromEntries(
                  (current.custom_fields as Array<{ name: string; value: unknown }>).map(f => [f.name, f.value])
                )
              : ((current.custom_fields as Record<string, unknown>) ?? {});
            remoteFields[key] = Object.fromEntries(Object.keys(payload.custom_fields ?? {}).map(k => [k, remote[k]]));
          } else if (key === 'defined_type' && typeof payload[key] === 'string')
            remoteFields[key] = current.defined_type_name ?? current[key];
          else if (key === 'categories' && Array.isArray(current[key]))
            remoteFields[key] = current[key].map(value => (typeof value === 'object' && value ? value.id : value));
          else if (key === 'authors' && Array.isArray(current[key]))
            remoteFields[key] = current[key].map(value =>
              typeof value === 'object' && value ? { id: value.id } : value
            );
          else remoteFields[key] = current[key];
        }
        if (contentHash(remoteFields) === hash) {
          await checkpoint(s => {
            s.checkpoints.metadata = hash;
          });
          return current;
        }
        metadataChanged = true;
        const outgoing: FigshareArticlePayload = { ...payload };
        if (payload.custom_fields) {
          const remote = Array.isArray(current.custom_fields)
            ? Object.fromEntries(
                (current.custom_fields as Array<{ name: string; value: unknown }>).map(f => [f.name, f.value])
              )
            : ((current.custom_fields as Record<string, unknown>) ?? {});
          outgoing.custom_fields = { ...remote, ...payload.custom_fields };
        }
        const attempt = randomUUID();
        await checkpoint(s => {
          if (s.pendingMetadata) throw new FigshareRepairRequired('An earlier metadata PUT may still be in flight');
          s.pendingMetadata = {
            attempt,
            articleId: id,
            hash,
            startedAt: new Date().toISOString(),
            generation: sourceGeneration,
          };
        });
        let result: FigshareArticle;
        try {
          result = await send(outgoing);
        } catch (error) {
          // Never clear on cancellation, a lost reply or a server failure.
          const status = error instanceof FigshareHttpError ? error.statusCode : undefined;
          if (
            (refusedMutation && error === refusedMutation) ||
            (status != null && status >= 400 && status < 500 && status !== 408)
          ) {
            await checkpoint(s => {
              delete s.pendingMetadata;
            });
          }
          throw error;
        }
        await checkpoint(s => {
          if (s.pendingMetadata?.attempt !== attempt) throw new FigshareRepairRequired('Metadata attempt changed');
          delete s.pendingMetadata;
          s.checkpoints.metadata = hash;
        });
        return { ...result, id };
      },
    };
    const recovery = <T>(fn: () => Promise<T>) =>
      figshareExecution.run({ ...execution, binding: state.create?.binding ?? state.binding, recovery: true }, fn);
    try {
      await figshareExecution.run(execution, async () => {
        if (config.runtime.mode !== 'fixture' && !config.connection.token)
          throw new FigshareRepairRequired('Configure a Figshare API token before enabling processing');
        const brand = input.brandById(brandId);
        if (!brand) throw new FigshareRepairRequired('Record brand cannot be resolved');
        const username = settings.serviceUsername || config.workflow.transitionJob.username;
        const userType = settings.serviceUserType || config.workflow.transitionJob.userType;
        if (!username || !userType)
          throw new FigshareRepairRequired('Configure a per-brand Figshare local service identity');
        const user = await input.user(username);
        if (!user || user.type !== userType || user.disabled === true)
          throw new FigshareRepairRequired('Configured Figshare local service user is unavailable');
        if (
          !(await input.records.hasEditAccess(
            brand,
            user,
            (user.roles ?? []).map(role => ({ ...role })),
            record
          ))
        )
          throw new FigshareRepairRequired('Figshare service user does not have record edit access');
        if (!rawClient.getAccount)
          throw new FigshareRepairRequired('Figshare client cannot verify authenticated account');
        const account = await rawClient.getAccount();
        const accountId = String(account.id);
        if (!/^\d+$/.test(accountId))
          throw new FigshareRepairRequired('Authenticated account response has no valid account ID');
        if (
          state.binding &&
          (state.binding.namespace !== apiNamespace(config) || state.binding.accountId !== accountId)
        )
          throw new FigshareRepairRequired('Figshare API environment or token account changed');
        if (state.pendingMetadata)
          throw new FigshareRepairRequired(
            'An earlier metadata PUT may still be in flight. Confirm settlement before resuming.'
          );
        const reference = getRecordField(record, config.record.articleIdPath);
        if (
          invalidLegacyArticle(reference) ||
          [state.articleId, state.binding?.articleId].some(id => id != null && !canonicalArticleId(id))
        )
          throw new FigshareRepairRequired(invalidArticleReason);
        execution.binding = state.binding;
        if (state.binding?.articleId) {
          article = await rawClient.getArticle(state.binding.articleId);
        } else {
          const legacyId = canonicalArticleId(reference);
          if (state.create) verifyCreateContext(state.create, apiNamespace(config), accountId, state.binding);
          else if (legacyId) {
            const lookup = input.records.getFigshareIntentStorage().findFigshareArticleRecords;
            if (!lookup) throw new FigshareRepairRequired('Storage adapter cannot verify legacy binding uniqueness');
            const matching = await lookup.call(
              input.records.getFigshareIntentStorage(),
              config.record.articleIdPath,
              legacyId
            );
            if (
              matching.some(
                other =>
                  other.redboxOid !== oid &&
                  canonicalNamespace(resolveFigsharePublishingConfig(other)?.connection.baseUrl) ===
                    canonicalNamespace(apiNamespace(config))
              )
            )
              throw new FigshareRepairRequired('Duplicate legacy article bindings require repair before mutation');
            article = await rawClient.getArticle(legacyId);
            if (canonicalArticleId(article.id) !== legacyId)
              throw new FigshareRepairRequired('Figshare returned a different article ID.');
            const binding: FigshareBinding = {
              namespace: apiNamespace(config),
              accountId,
              ownerId: String(article.account_id ?? accountId),
              articleId: legacyId,
            };
            await checkpoint(s => {
              s.binding = binding;
              s.namespace = binding.namespace;
              s.articleId = binding.articleId;
            });
            execution.binding = binding;
          }
        }
        const project = async () => {
          if (!state.binding?.articleId) return;
          for (let attempt = 0; attempt < 3; attempt++) {
            const fresh = await input.records.getMeta(oid);
            const fields: Record<string, unknown> = {
              [config.record.articleIdPath]: state.binding.articleId,
              [config.writeBack.articleId]: state.binding.articleId,
              [config.record.statusPath]: state.status,
              [config.record.errorPath]: state.error?.message ?? '',
            };
            for (const path of config.writeBack.articleUrls)
              fields[path] =
                article?.url_public_html ??
                article?.url_private_html ??
                `${config.connection.frontEndUrl}/articles/${state.binding.articleId}`;
            for (const binding of config.writeBack.extraFields) {
              const source =
                binding.from === 'article' ? article : binding.from === 'publishResult' ? state.publish : undefined;
              const value: unknown = _.get(source, binding.sourcePath);
              if (value !== undefined) fields[binding.targetPath] = value;
            }
            await store.assertOwner(oid, owner);
            if (
              (
                await input.records.setRecordFields(
                  oid,
                  fields,
                  fresh.recordVersion ?? 0,
                  projectionPaths(config),
                  user
                )
              ).updated
            )
              return;
          }
          throw new FigshareWaiting('record_changed');
        };
        if (due('sync')) {
          kind = 'sync';
          await assertCurrent();
          if (!state.audit || state.auditClosed) {
            const audit = startFigshareAudit(
              oid,
              IntegrationAuditAction.syncRecordWithFigshare,
              createRunContext(record, config, owner, 'worker'),
              {
                sourceGeneration,
                requestedBy: startedWork.sync.requestedBy,
                requests: startedWork.sync.requested - startedWork.sync.processed,
              }
            );
            await checkpoint(s => {
              s.audit = audit;
              s.auditClosed = false;
            });
          }
          if (!state.binding?.articleId) {
            // A valid lease alone does not prove we are still reconciling the same attempt.
            const checkpointCreate = (change: (s: FigshareSyncModel) => void) =>
              checkpoint(s => {
                if (!_.isEqual(s.create, state.create) || !_.isEqual(s.binding, state.binding))
                  throw new FigshareRepairRequired('Create evidence changed during reconciliation. Inspect and retry.');
                change(s);
              });
            if (state.create) {
              const operation = state.create;
              const recovered = await recovery(() => recoverCreate(rawClient, operation));
              if (!recovered)
                throw new FigshareRepairRequired(
                  'Draft creation is unresolved. Reconcile under the original account or contact institutional support. Do not create another draft.'
                );
              const binding = { ...operation.binding, articleId: String(recovered.id) };
              await checkpointCreate(s => {
                s.binding = binding;
                s.namespace = binding.namespace;
                s.articleId = binding.articleId;
                s.create!.verifiedId = binding.articleId;
              });
              execution.binding = binding;
              article = recovered;
              if (
                state.create.error &&
                startedWork.sync.requested <= (state.createRequest ?? startedWork.sync.requested)
              )
                throw new Error(state.create.error);
            } else {
              if (
                (state.waitingReason === 'uncertain_legacy_create' ||
                  getRecordField(record, config.record.syncStatePath)) &&
                !state.create
              )
                throw new FigshareRepairRequired(
                  'Legacy synchronisation evidence without an article ID requires migration review'
                );
              const ownerId =
                config.impersonation?.operations.create === 'owner'
                  ? await resolveCreationOwner(rawClient, config, record, accountId)
                  : accountId;
              const binding: FigshareBinding = { namespace: apiNamespace(config), accountId, ownerId };
              const operation = newCreateOperation(binding);
              await checkpointCreate(s => {
                s.binding = binding;
                s.create = operation;
                s.createGeneration = sourceGeneration;
                s.createRequest = startedWork.sync.requested;
              });
              execution.binding = binding;
              try {
                const response = await workerClient(rawClient).createArticle({
                  title: provisionalTitle(operation.token),
                });
                if (response.id == null) throw new Error('Create response did not contain an article identity');
                if (!canonicalArticleId(response.id)) throw new FigshareRepairRequired(invalidArticleReason);
                article = await recovery(() => rawClient.getArticle(String(response.id)));
                verifyCreatedArticle(article, String(response.id), operation);
                const id = String(article.id);
                await checkpointCreate(s => {
                  s.binding!.articleId = id;
                  s.namespace = binding.namespace;
                  s.articleId = id;
                  s.create!.verifiedId = id;
                  s.create!.outcome = 'confirmed';
                });
                execution.binding = state.binding;
              } catch (error) {
                // Only the exact refusal from the pre-send guard proves that no POST was sent.
                if (refusedCreate && error === refusedCreate) {
                  await checkpointCreate(s => {
                    delete s.create;
                    delete s.createGeneration;
                    delete s.createRequest;
                    delete s.binding;
                  });
                  throw error;
                }
                await checkpointCreate(s => {
                  s.create!.outcome = error instanceof FigshareHttpError && error.statusCode ? 'failed' : 'uncertain';
                  s.create!.error = error instanceof Error ? error.message : String(error);
                });
                const recovered = await recovery(() => recoverCreate(rawClient, state.create!));
                if (recovered) {
                  const id = String(recovered.id);
                  await checkpointCreate(s => {
                    s.binding!.articleId = id;
                    s.namespace = binding.namespace;
                    s.articleId = id;
                    s.create!.verifiedId = id;
                  });
                  article = recovered;
                  await project();
                }
                throw error;
              }
            }
            await project(); // durable identity precedes replacement of the provisional title
          }
          const id = state.binding!.articleId!;
          article = await rawClient.getArticle(id);
          if (state.publish && state.publish.outcome !== 'observed') {
            if (publicationVisible(article, state.publish)) {
              await checkpoint(s => {
                s.publish!.outcome = 'observed';
                s.publish!.observedVersion = Number(article!.version);
              });
            } else if (isCurationLocked(config, article)) {
              throw new FigshareWaiting('curation');
            } else if (
              state.publish.outcome === 'rejected' &&
              startedWork.sync.sourceGeneration > state.publish.generation
            ) {
              // Only a definitive rejection permits another generation to mutate the draft.
              await checkpoint(s => {
                delete s.publish;
              });
            } else if (state.publish.outcome === 'submitted' || state.publish.outcome === 'uncertain') {
              throw new FigshareRepairRequired(
                'Publication outcome is uncertain. Resume after visibility or use reset-publish only after confirmed return.'
              );
            } else {
              throw new FigshareWaiting('publication_confirmation');
            }
          }
          if (isCurationLocked(config, article)) throw new FigshareWaiting('curation');
          const pendingFiles = (await listArticleFiles(rawClient, id)).filter(
            f => String(f.status).toLowerCase() === 'created'
          );
          if (pendingFiles.length) {
            if (
              !pendingFiles.every(file => state.receipts.some(r => r.fileId === String(file.id) && r.resumeApproved))
            ) {
              // An interrupted managed upload needs an operator decision; any other pending file belongs to another uploader.
              if (state.receipts.some(r => ['initialising', 'uploading'].includes(r.state) && !r.resumeApproved)) {
                throw new FigshareRepairRequired('Interrupted Figshare upload requires bind-file or resume-upload');
              }
              throw new FigshareWaiting('uploads');
            }
            await mirrorManagedAssets(
              service.makeClient(config, record, owner, 'resume-upload'),
              config,
              record,
              id,
              state,
              checkpoint
            );
          }
          setRecordField(record, config.record.articleIdPath, id);
          const previousAssets = state.checkpoints.assets;
          await service.syncMetadata(record, {
            action: 'update',
            articleId: id,
            sameJob: true,
            syncState: { status: 'syncing', correlationId: owner },
          });
          const client = service.makeClient(config, record, owner, 'worker');
          await mirrorManagedAssets(client, config, record, id, state, checkpoint);
          const assetsChanged = previousAssets !== state.checkpoints.assets;
          await syncEmbargoPhase(client, config, record, id);
          await checkpoint(s => {
            s.checkpoints.embargo = contentHash(config.embargo.mode === 'none' ? null : record.metadata);
          });
          await assertCurrent();
          article = await rawClient.getArticle(id);
          const publishHash = contentHash(state.checkpoints);
          const needsPublish =
            !observedPublished(article) ||
            (metadataChanged && config.article.republishOnMetadataChange) ||
            (assetsChanged && config.article.republishOnAssetChange);
          if (needsPublish && state.publish?.hash !== publishHash && config.article.publishMode !== 'manual') {
            const previousPublish = state.publish;
            await checkpoint(s => {
              s.publish = {
                generation: sourceGeneration,
                hash: publishHash,
                previousVersion: Math.max(Number(article!.version ?? 0), s.publish?.observedVersion ?? 0),
                outcome: 'submitted',
                submittedAt: new Date().toISOString(),
              };
            });
            try {
              await client.publishArticle(id);
              await checkpoint(s => {
                s.publish!.outcome = 'accepted';
              });
            } catch (error) {
              if (refusedMutation && error === refusedMutation) {
                await checkpoint(s => {
                  if (previousPublish) s.publish = previousPublish;
                  else delete s.publish;
                });
                throw error;
              }
              const body =
                error instanceof FigshareHttpError
                  ? (error.responseBody as { code?: unknown; message?: unknown } | undefined)
                  : undefined;
              const rejected =
                error instanceof FigshareHttpError &&
                error.statusCode === 400 &&
                body?.code === 'BadRequest' &&
                typeof body.message === 'string' &&
                body.message.startsWith('Missing mandatory value:');
              await checkpoint(s => {
                s.publish!.outcome = rejected ? 'rejected' : 'uncertain';
              });
              throw error;
            }
            // Immediate publication is visible now; a curated article still reads private and waits for review.
            article = await rawClient.getArticle(id);
          }
          await finish('sync');
          await checkpoint(s => {
            const visible = publicationVisible(article!, s.publish);
            s.status = visible ? 'synced' : 'waiting';
            delete s.error;
            if (visible) delete s.waitingReason;
            else s.waitingReason = config.article.publishMode === 'manual' ? 'manual_publication' : 'review';
            s.work.observe.requested++;
            s.work.observe.dueAt = Date.now() + settings.observationMs;
            if (s.receipts.some(r => r.kind === 'hosted' && r.desired)) {
              s.work.cleanup.requested++;
              s.work.cleanup.dueAt = s.work.cleanup.dueAt ?? Date.now() + settings.cleanupMs;
            }
          });
          if (!state.auditClosed) {
            await completeFigshareAudit(state.audit, {
              message: 'Figshare content synchronised; publication is observed separately.',
              responseSummary: { articleId: id, sourceGeneration, requests: startedWork.sync.requested },
            });
            await checkpoint(s => {
              s.auditClosed = true;
            });
          }
          await project();
        }
        if (!state.binding?.articleId) {
          if (due('cleanup')) await finish('cleanup');
          if (due('observe')) await finish('observe');
          return;
        }
        const id = state.binding.articleId;
        article = await rawClient.getArticle(id);
        await checkpoint(s => {
          s.publication = publicationVisible(article!, s.publish) ? 'published' : s.publish ? 'pending' : 'private';
          s.embargoed = article!.is_embargoed === true;
          s.observedAt = new Date().toISOString();
        });
        if (due('cleanup')) {
          kind = 'cleanup';
          if (state.publish && !publicationVisible(article, state.publish))
            throw new FigshareWaiting('publication_confirmation');
          if (startedWork.cleanup.policies.length && !(await eligible(startedWork.cleanup.policies, record)))
            throw new FigshareWaiting('cleanup_eligibility');
          for (let attempt = 0; attempt < 3; attempt++) {
            record = await input.records.getMeta(oid);
            const entries = await cleanupProjection(rawClient, config, record, article, state);
            await store.assertOwner(oid, owner);
            const fields: Record<string, unknown> = { [config.record.dataLocationsPath]: entries };
            if (config.record.allFilesUploadedPath) fields[config.record.allFilesUploadedPath] = 'yes';
            if (
              (
                await input.records.setRecordFields(
                  oid,
                  fields,
                  record.recordVersion ?? 0,
                  projectionPaths(config),
                  user
                )
              ).updated
            ) {
              await finish('cleanup');
              break;
            }
            if (attempt === 2) throw new FigshareWaiting('record_changed');
          }
        }
        if (due('observe')) {
          kind = 'observe';
          if (!observedPublished(article))
            throw new FigshareWaiting(config.article.publishMode === 'manual' ? 'manual_publication' : 'review');
          if (state.publish && state.publish.outcome !== 'observed') {
            if (!publicationVisible(article, state.publish)) throw new FigshareWaiting('publication_confirmation');
            await checkpoint(s => {
              s.publish!.outcome = 'observed';
              s.publish!.observedVersion = Number(article!.version);
            });
          }
          const publicationKey = `${id}:${article.version ?? article.published_date}`;
          if (state.publicationAuditKey !== publicationKey) {
            // Persist the marker first: recurring observation must not produce another event.
            await checkpoint(s => {
              s.publicationAuditKey = publicationKey;
            });
            const publicationAudit = startFigshareAudit(
              oid,
              IntegrationAuditAction.publishAfterUploadFilesJob,
              createRunContext(record, config, owner, 'observation'),
              { articleId: id }
            );
            await completeFigshareAudit(publicationAudit, {
              message: 'Figshare publication confirmed.',
              responseSummary: { articleId: id, version: article.version, publication: 'published' },
            });
          }
          record = await input.records.getMeta(oid);
          // An abandoned intent carries no work; only an unimported live save is newer content.
          const newerSource = record.figshareSyncIntent?.pending && record.figshareSyncIntent.readiness !== 'abandoned';
          if (newerSource || state.work.sync.requested > state.work.sync.processed)
            throw new FigshareWaiting('newer_sync');
          if (state.receipts.some(r => !['available', 'removed'].includes(r.state)))
            throw new FigshareWaiting('uploads');
          const transition = config.workflow.transitionJob;
          if (
            transition.enabled &&
            record.workflow.stage !== transition.targetStep &&
            article[transition.figshareTargetFieldKey] === transition.figshareTargetFieldValue
          ) {
            // Current business eligibility is still required even though the source actor is not used again.
            if (!(await eligible(state.work.sync.policies, record))) throw new FigshareWaiting('workflow_eligibility');
            const recordType = await input.recordType(brand, record.metaMetadata.type);
            if (!recordType) throw new FigshareRepairRequired('Workflow record type is missing');
            const step = await input.workflowStep(recordType, transition.targetStep);
            await store.assertOwner(oid, owner);
            const result = await input.records.updateMetaInternal({
              actor: { kind: 'service', id: 'FigshareService.observeWorkflow' },
              authorization: { kind: 'record-edit' },
              mutationClass: 'transition',
              maintenance: true,
              oid,
              record,
              brand,
              user,
              targetStep: step,
              operation: 'transition',
            });
            if (result.problems.some(problem => problem.issues.some(issue => issue.code === 'record-revision-stale')))
              throw new FigshareWaiting('record_changed');
            if (!result.isComplete())
              throw new FigshareRepairRequired('Workflow hooks failed; inspect partial transition before resuming');
          }
          await finish('observe');
          await checkpoint(s => {
            s.status = 'synced';
            delete s.waitingReason;
          });
          await project();
        }
        if (state.status === 'running')
          await checkpoint(s => {
            s.status = s.nextActionAt == null ? 'synced' : 'waiting';
          });
      });
    } catch (error) {
      if (error instanceof FigshareLeaseLost || abort.signal.aborted) return;
      if (error instanceof FigshareWaiting || error instanceof RecordWriteConflict) {
        await wait(error instanceof FigshareWaiting ? error.reason : 'record_changed');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        const category =
          error instanceof FigshareRepairRequired
            ? 'repair'
            : error instanceof FigshareHttpError
              ? `http:${error.statusCode ?? 'transport'}`
              : 'configuration_or_operation';
        await checkpoint(s => {
          const previous =
            s.error?.category === category && (!s.error.kind || s.error.kind === kind) ? s.error : undefined;
          const count = (previous?.count ?? 0) + 1;
          const terminal =
            category === 'repair' ||
            (error instanceof FigshareHttpError &&
              error.statusCode != null &&
              error.statusCode >= 400 &&
              error.statusCode < 500 &&
              ![408, 429].includes(error.statusCode)) ||
            count >= settings.maxAttempts;
          s.error = {
            kind,
            category,
            message,
            count,
            firstAt: previous?.firstAt ?? new Date().toISOString(),
            lastAt: new Date().toISOString(),
            terminal,
          };
          s.status = terminal ? (category === 'repair' ? 'repair_required' : 'failed') : 'retrying';
          if (s.work[kind].requested === startedWork[kind].requested)
            s.work[kind].dueAt = terminal ? null : Date.now() + settings.retryBaseMs * 2 ** (count - 1);
        });
        if (state.error?.terminal && !state.auditClosed && state.audit) {
          await failFigshareAudit(state.audit, error, {
            message,
            responseSummary: { articleId: state.binding?.articleId, attempts: state.error.count, category },
          });
          await checkpoint(s => {
            s.auditClosed = true;
          });
        }
      }
    } finally {
      clearInterval(heartbeat);
      abort.abort();
      await heartbeatTask;
      await store.release(oid, owner);
    }
  }

  return { contentHash, getSyncStore, projectionPaths, importRecordIntent, dispatchFigshare, runFigshareWorker };
}
