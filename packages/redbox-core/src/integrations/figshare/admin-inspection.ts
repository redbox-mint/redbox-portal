import type { FigshareAdminInput } from './worker-input.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { RecordModel } from '../../services/figshare-v2/types.js';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel.js';
import {
  bindingBlock,
  fileRepairBlock,
  checkAdminState,
  FigshareAdminError,
  figshareAdminId,
  hasSyncPolicy,
  returnablePublication,
  settleableMetadata,
  type CorrectionEffect,
  type RecordCommand,
  type FigshareAdminPrincipal,
} from '../../services/figshare-v2/admin-decision.js';
import {
  inspectionSchema,
  reviewDetails,
  snapshotReference,
  panelAction,
  waitingReason,
  type FigshareInspection,
  type PanelBlock,
  type DraftReconciliation,
} from '../../services/figshare-v2/admin-panel.js';
import type { createFigshareRecord } from './admin-record.js';
import { sanitizeFigshareText } from '../../services/figshare-v2/diagnostics.js';
import { FigshareRepairRequired } from '../../services/figshare-v2/execution.js';
import { FigshareHttpError } from '../../services/figshare-v2/http.js';
import {
  apiNamespace,
  findCreatedArticles,
  provisionalTitle,
  verifyCreateContext,
} from '../../services/figshare-v2/identity.js';
import { canonicalArticleId, invalidLegacyArticle } from '../../services/figshare-v2/binding-identity.js';
import { getRecordField } from '../../services/figshare-v2/types.js';

export function createFigshareInspection(
  dependencies: FigshareAdminInput,
  record: ReturnType<typeof createFigshareRecord>
) {
  const { adminClient, currentFigshareAdmin, loadFigshareAdminRecord, providerId, readOnly, verifyExclusiveArticle } =
    record;

  // References compare evidence only. The caller always has to re-authorise and reload
  // it. Keep the intermediate digest private so a receipt cannot be derived from a
  // public snapshot and a guessed index or tested against a guessed receipt key.
  function reference(evidence: Buffer, kind: 'snapshot' | 'receipt', index?: number) {
    return createHash('sha256')
      .update(kind)
      .update(evidence)
      .update(String(index ?? ''))
      .digest('base64url');
  }

  function checkedReference(actual: string, expected: string) {
    return Buffer.byteLength(actual) === expected.length && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  }

  /** Re-authorise before comparing references. The digest covers absence and the complete operation evidence. */
  async function loadAdminView(principal: FigshareAdminPrincipal, oid: string, expected?: string) {
    const record = await loadFigshareAdminRecord(principal, oid);
    const state = await dependencies.store().get(oid);
    return adminView(principal, oid, record, state, expected);
  }

  /** Commit reuses the reviewed, pre-lease row after checking the exact leased row separately. */
  function adminView(
    principal: FigshareAdminPrincipal,
    oid: string,
    record: RecordModel,
    state: FigshareSyncModel | null,
    expected?: string
  ) {
    checkAdminState(state, principal.brandId, 'inspect');
    const config = dependencies.configuration(record, { requireToken: false, includeDisabled: true });
    if (expected !== undefined && !snapshotReference.safeParse(expected).success)
      throw new FigshareAdminError('stale_snapshot');
    const nonce = expected?.slice(0, 43) ?? randomBytes(32).toString('base64url');
    const evidence = createHash('sha256')
      .update('figshare-admin-v2')
      .update(nonce)
      .update(
        JSON.stringify([
          principal.user.id,
          principal.brandId,
          oid,
          record.incarnationId,
          record.recordVersion,
          record.revision,
          record.lastSaveDate,
          record.figshareSyncIntent,
          state,
          config,
          config && getRecordField(record, config.record.syncStatePath),
          config && getRecordField(record, config.record.articleIdPath),
        ])
      )
      .digest();
    const snapshot = nonce + reference(evidence, 'snapshot');
    if (expected !== undefined && !checkedReference(expected, snapshot)) throw new FigshareAdminError('stale_snapshot');
    return { record, state, config, snapshot, evidence };
  }

  type View = Awaited<ReturnType<typeof loadAdminView>>;
  function receiptReference(view: View, index: number) {
    return reference(view.evidence, 'receipt', index);
  }

  function resolveAdminReceipt(view: View, receiptRef: string) {
    const index =
      view.state?.receipts.findIndex((_, i) => checkedReference(receiptRef, receiptReference(view, i))) ?? -1;
    if (index < 0) throw new FigshareAdminError('receipt_mismatch');
    return view.state!.receipts[index];
  }

  type LocalView = Pick<View, 'record' | 'state' | 'config'>;

  function configurationUnavailable(config: View['config']) {
    return (
      !config?.enabled ||
      !!config.processingError ||
      (config.runtime.mode === 'live' && (!config.connection.token || !config.connection.baseUrl))
    );
  }

  function contextBlock({ record, config, state }: LocalView) {
    if (
      state?.bindingConflict ||
      [state?.articleId, state?.binding?.articleId].some(id => id != null && !canonicalArticleId(id)) ||
      (config && invalidLegacyArticle(getRecordField(record, config.record.articleIdPath)))
    )
      return 'evidence_unmet';
    if (!config || configurationUnavailable(config)) return 'configuration_unavailable';
    const binding = state?.binding;
    if (binding && binding.namespace !== apiNamespace(config)) return 'account_mismatch';
    if (state?.create && !binding?.articleId) {
      const original = state.create.binding;
      if (
        !original ||
        original.namespace !== apiNamespace(config) ||
        (binding && binding.accountId !== original.accountId)
      )
        return 'account_mismatch';
      if (binding && binding.ownerId !== original.ownerId) return 'owner_mismatch';
      if (
        !state.create.token ||
        !figshareAdminId.safeParse(original.accountId).success ||
        !figshareAdminId.safeParse(original.ownerId).success
      )
        return 'evidence_unmet';
    }
    return null;
  }

  function credentials({ state, config }: LocalView) {
    return [config?.connection.token, state?.create?.token].filter((value): value is string => !!value);
  }

  // Text is redacted in place below. Fail closed on a collision in any remaining
  // projected field (for example an OID or provider-supplied numeric identifier).
  function safeResult<T>(view: LocalView, result: T): T {
    const secrets = credentials(view);
    function check(value: unknown): void {
      if (value && typeof value === 'object') Object.values(value).forEach(check);
      else if (typeof value === 'string' && secrets.some(secret => value.includes(secret)))
        throw new FigshareAdminError('evidence_unmet');
    }
    check(result);
    return result;
  }

  const compactJwt = /eyJ[\w-]*\.[\w-]+\.[\w-]+/;

  function displayText(view: LocalView) {
    const { state, record } = view;
    const intent = record.figshareSyncIntent;
    const secrets = [
      ...credentials(view),
      state?.pendingMetadata?.attempt,
      state?.pendingMetadata?.hash,
      state?.publish?.hash,
      state?.leaseOwner,
      state?.error?.message,
      state?.create?.error,
      intent?.saveToken,
      ...(intent?.saves ?? []).flatMap(save => [save.saveToken, ...save.intents.map(policy => policy.condition)]),
      ...(intent?.intents ?? []).map(policy => policy.condition),
      ...Object.values(state?.work ?? {}).flatMap(work => work.policies.map(policy => policy.condition)),
      ...(state?.corrections ?? []).map(entry => entry.confirmedAttempt),
      ...(state?.receipts ?? []).flatMap(r => [
        r.key,
        r.localId,
        r.fingerprint,
        r.digest,
        r.md5,
        r.downloadUrl,
        r.link,
      ]),
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    return (value: unknown, field: 'text' | 'filename' | 'actor' = 'text') => {
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        /ReDBox draft |:\/\/|\p{Cc}|<%|[a-f0-9]{32,}/iu.test(value) ||
        secrets.some(secret => value.includes(secret)) ||
        compactJwt.test(value)
      )
        return null;
      // Compound filenames and dotted usernames can resemble a JWT. The encoded
      // header and private evidence checks above still apply to both.
      if (field !== 'text' && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value.trim())) return value;
      return sanitizeFigshareText(value, value.length) === value.trim() ? value : null;
    };
  }

  function publicationDetails(publish: FigshareSyncModel['publish']) {
    return publish
      ? {
          generation: publish.generation,
          submittedAt: instant(publish.submittedAt),
          previousVersion: publish.previousVersion,
          observedVersion: publish.observedVersion ?? null,
          outcome: publish.outcome,
          confirmationRequired: publish.outcome !== 'rejected' && publish.outcome !== 'observed',
        }
      : null;
  }

  function metadataDetails(state: FigshareSyncModel | null) {
    const pending = settleableMetadata(state);
    if (!pending) return null;
    const { articleId, startedAt, generation } = pending;
    return {
      articleId,
      startedAt: instant(startedAt),
      generation: generation != null && Number.isSafeInteger(generation) && generation >= 0 ? generation : null,
    };
  }

  function ownerIdRequiredForLink(config: View['config']) {
    return config?.impersonation?.enabled === true && config.impersonation.operations.read === 'owner';
  }

  function receiptName(text: ReturnType<typeof displayText>, value: string) {
    const name = text(value, 'filename');
    return name && !/[\\/?#]/.test(name) ? name : null;
  }

  function projectReview(view: View, username: string, effect: CorrectionEffect) {
    const { record, state } = view;
    const text = displayText(view);
    const actor = text(username, 'actor');
    if (!actor) throw new FigshareAdminError('evidence_unmet');
    const target = {
      oid: record.redboxOid,
      title: text(record.metadata?.title),
      articleId: state?.binding?.articleId ?? null,
    };
    const current = { status: localStatus(view).status, syncRequested: state?.work.sync.requested ?? 0 };
    if (effect.action === 'link' || effect.action === 'relink') {
      const observeRequested = state?.work.observe.requested ?? 0;
      const increment = effect.work === 'observe' ? 1 : 0;
      return safeResult(
        view,
        reviewDetails.parse({
          action: effect.action,
          actor,
          target,
          before: {
            ...current,
            observeRequested,
            articleId: target.articleId,
            ownerId: target.articleId ? state?.binding?.ownerId : null,
            publication: state?.publication ?? 'unknown',
            embargoed: state?.embargoed ?? null,
          },
          after: {
            status: 'synced',
            syncRequested: current.syncRequested,
            observeRequested: observeRequested + increment,
            articleId: providerId(effect.articleId),
            ownerId: effect.ownerId,
            publication: effect.publication ? 'published' : 'private',
            embargoed: effect.embargoed,
          },
          checks: ['record_access', 'account_verified', 'target_verified', 'binding_exclusive'],
          warnings:
            effect.action === 'relink'
              ? ['binding_replaced', 'binding_observation_only']
              : ['binding_observation_only'],
          work: { kind: 'observe', increment },
          nextStep: 'await_worker',
        })
      );
    }
    if (!state) throw new FigshareAdminError('action_unavailable');
    if (effect.action === 'confirm-publication-return') {
      return safeResult(
        view,
        reviewDetails.parse({
          action: effect.action,
          actor,
          target,
          before: { ...current, publish: publicationDetails(state.publish) },
          after: { ...current, publish: null },
          checks: ['record_access', 'account_verified', 'article_verified', 'no_newer_version', 'curation_unlocked'],
          warnings: effect.confirmationRequired ? ['return_relies_on_confirmation'] : [],
          work: { kind: effect.work, increment: 0 },
          nextStep: 'resume_separately',
        })
      );
    }
    if (effect.action === 'confirm-metadata-settlement') {
      return safeResult(
        view,
        reviewDetails.parse({
          action: effect.action,
          actor,
          target,
          before: { ...current, metadata: metadataDetails(state) },
          after: { status: 'queued', syncRequested: current.syncRequested + 1, metadata: null },
          checks: ['record_access', 'sync_policy', 'account_verified', 'metadata_matched'],
          warnings: ['settlement_relies_on_confirmation', 'repair_possible'],
          work: { kind: effect.work, increment: 1 },
          nextStep: 'await_worker',
        })
      );
    }
    if (effect.action === 'bind-file' || effect.action === 'resume-upload') {
      const receipt = state.receipts[effect.receiptIndex];
      const file = { name: receiptName(text, receipt.name), size: receipt.size };
      return safeResult(
        view,
        reviewDetails.parse({
          action: effect.action,
          actor,
          target,
          before: {
            ...current,
            ...file,
            fileId: canonicalArticleId(receipt.fileId),
            state: receipt.state,
            resumeApproved: receipt.resumeApproved === true,
          },
          after: {
            status: 'queued',
            syncRequested: current.syncRequested + 1,
            ...file,
            fileId: effect.file.id,
            state: effect.file.available ? 'available' : 'uploading',
            resumeApproved: !effect.file.available,
          },
          checks: [
            'record_access',
            'sync_policy',
            'account_verified',
            'article_verified',
            'file_id_matched',
            'file_size_matched',
            'checksum_matched',
          ],
          warnings:
            effect.action === 'resume-upload'
              ? ['uploader_stop_relies_on_confirmation', 'repair_possible']
              : ['repair_possible'],
          work: { kind: effect.work, increment: 1 },
          nextStep: 'await_worker',
        })
      );
    }
    if (effect.action !== 'resume') throw new FigshareAdminError('action_unavailable');
    const before = {
      ...current,
      pendingCreation: !!state.create && !state.binding?.articleId,
      pendingPublication: !!state.publish && state.publish.outcome !== 'observed',
      pendingMetadata: !!state.pendingMetadata,
      fileReceipts: state.receipts.length,
    };
    return safeResult(
      view,
      reviewDetails.parse({
        action: effect.action,
        actor,
        target,
        before,
        after: { ...before, status: 'queued', syncRequested: before.syncRequested + 1 },
        checks: ['record_access', 'sync_policy', 'account_verified'],
        warnings: ['evidence_retained', 'repair_possible'],
        work: { kind: effect.work, increment: 1 },
        nextStep: 'await_worker',
      })
    );
  }

  function instant(value: unknown) {
    if (typeof value === 'string' && !/^\d{4}-\d\d-\d\dT/.test(value)) return null;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  function history(
    state: FigshareSyncModel | null,
    text: ReturnType<typeof displayText>
  ): FigshareInspection['history'] {
    const limit = 50;
    const error = state?.error?.category;
    const errorCategory =
      error === 'repair' || error === 'configuration_or_operation'
        ? error
        : error === 'http:401' || error === 'http:403'
          ? 'permissions'
          : error === 'http:transport'
            ? 'transport'
            : /^http:\d{3}$/.test(error ?? '')
              ? 'http'
              : null;
    return {
      limit,
      corrections: (state?.corrections ?? [])
        .slice(-limit)
        .reverse()
        .map(entry => {
          const mapped =
            entry.action === 'reset-publish'
              ? 'confirm-publication-return'
              : entry.action === 'resume' && entry.confirmedAttempt
                ? 'confirm-metadata-settlement'
                : entry.action;
          const action = panelAction.safeParse(mapped).data ?? null;
          const storedReason = entry.reason;
          const legacy = typeof storedReason !== 'string' || !storedReason.trim();
          const reason = text(storedReason);
          const correctionRef = text(entry.correctionRef);
          return {
            at: instant(entry.at),
            actor: text(entry.actor, 'actor'),
            action,
            reason,
            correctionRef,
            legacy,
            result:
              action === 'confirm-publication-return'
                ? 'publication_cleared'
                : action === 'link' || action === 'relink'
                  ? 'article_bound'
                  : action === 'resume' ||
                      action === 'confirm-metadata-settlement' ||
                      action === 'bind-file' ||
                      action === 'resume-upload'
                    ? 'sync_queued'
                    : 'recorded',
          };
        }),
      workerObservation: state
        ? {
            observedAt: instant(state.observedAt),
            status: state.status,
            waitingReason: waitingReason.safeParse(state.waitingReason).data ?? null,
            errorCategory,
          }
        : null,
    };
  }

  function receiptChoices(view: View, text: ReturnType<typeof displayText>, blocked: PanelBlock) {
    const { state } = view;
    const articleId = state?.binding?.articleId;
    if (!state || !articleId) return [];
    const fileBlock = fileRepairBlock(state);
    return state.receipts.flatMap((r, index) => {
      if (r.articleId !== articleId) return [];
      const local = fileBlock(r);
      const block = local === 'pending_file_delete' ? local : (blocked ?? local);
      return [
        {
          receiptRef: receiptReference(view, index),
          name: receiptName(text, r.name),
          kind: r.kind,
          size: r.kind === 'hosted' && Number.isSafeInteger(r.size) && r.size >= 0 ? r.size : null,
          state: r.state,
          fileId: canonicalArticleId(r.fileId),
          resumeApproved: r.resumeApproved === true,
          availableActions: block ? [] : ['bind-file', 'resume-upload'],
          actionBlocks: { 'bind-file': block, 'resume-upload': block },
        },
      ];
    });
  }

  function effectiveStatus(
    state: FigshareSyncModel | null,
    queued: boolean,
    context: PanelBlock
  ): FigshareInspection['summary']['status'] {
    if (!state && !queued) return 'no_row';
    if (context === 'configuration_unavailable') return 'configuration_error';
    if (queued || !state) return 'queued';
    if (
      state.error?.terminal &&
      (!state.error.kind || state.error.kind === 'sync') &&
      state.work.sync.requested > state.work.sync.processed
    )
      return state.error.category === 'repair' ? 'repair_required' : 'failed';
    return state.status;
  }

  function localStatus(view: LocalView) {
    const { record, state } = view;
    const intent = record.figshareSyncIntent;
    const pending = intent?.pending && intent.generation > (state?.importedGeneration ?? 0);
    const queued = pending && intent.readiness === 'ready';
    const leaseActive = !!state && (!Number.isFinite(state.leaseUntil) || state.leaseUntil > Date.now());
    const context: PanelBlock = contextBlock(view);
    const blocked: PanelBlock = leaseActive ? 'lease_active' : context;
    const articleId = canonicalArticleId(state?.binding?.articleId);
    const status = effectiveStatus(state, !!queued, context);
    // A conflict alone can also mean an invalid ID. Refine the advice only, never the action guards.
    const duplicate = state?.bindingConflict === true && state.waitingReason === 'duplicate_binding';
    return { pending, queued, leaseActive, context, blocked, articleId, status, duplicate };
  }

  /** Same status precedence and redaction as inspection, without snapshots, history or receipt choices. */
  function queueSummary(view: LocalView) {
    const { record, state } = view;
    const { status, blocked, articleId, queued, duplicate } = localStatus(view);
    return safeResult(view, {
      oid: record.redboxOid,
      title: displayText(view)(record.metadata?.title),
      hasSyncRow: !!state,
      status,
      articleId,
      publication: state?.publication ?? 'unknown',
      observedAt: instant(state?.observedAt),
      blocked,
      queued,
      duplicate,
    });
  }

  async function inspectFigshareAdmin(principal: FigshareAdminPrincipal, oid: string): Promise<FigshareInspection> {
    const view = await loadAdminView(principal, oid);
    const { record, state, snapshot } = view;
    const { pending, queued, leaseActive, context, blocked, articleId, status, duplicate } = localStatus(view);
    const intent = record.figshareSyncIntent;
    const unresolved = !!state?.create && !articleId;
    const legacy = view.config?.record;
    const legacyCreate =
      !articleId &&
      !unresolved &&
      (state?.waitingReason === 'uncertain_legacy_create' ||
        (legacy &&
          !!getRecordField(record, legacy.syncStatePath) &&
          !figshareAdminId.safeParse(String(getRecordField(record, legacy.articleIdPath))).success));
    const policy = hasSyncPolicy(state) ? null : 'missing_sync_policy';
    const publish = state?.publish;
    const unobserved = publish && publish.outcome !== 'observed';
    const metadata = state?.pendingMetadata;
    const details = metadataDetails(state);
    const text = displayText(view);
    const receipts = receiptChoices(view, text, blocked);
    const fileBlock = (action: 'bind-file' | 'resume-upload') =>
      receipts.some(r => !r.actionBlocks[action]) ? null : (receipts[0]?.actionBlocks[action] ?? 'receipt_mismatch');
    const binding = blocked ?? (legacyCreate ? 'uncertain_legacy_create' : null);
    const actionBlocks: Record<RecordCommand['action'], PanelBlock> = {
      inspect: null,
      reconcile: context ?? (unresolved ? null : 'no_unresolved_create'),
      resume: blocked ?? (legacyCreate ? 'uncertain_legacy_create' : policy),
      'confirm-publication-return': blocked ?? (returnablePublication(state) ? null : 'no_publication'),
      'confirm-metadata-settlement': blocked ?? (details ? policy : 'metadata_mismatch'),
      link: binding ?? bindingBlock(state, 'link'),
      relink: binding ?? bindingBlock(state, 'relink'),
      'bind-file': blocked ?? fileBlock('bind-file'),
      'resume-upload': blocked ?? fileBlock('resume-upload'),
    };
    const availableActions = panelAction.options.filter(action => !actionBlocks[action]);
    const recent = history(state, text);
    const waiting = recent.workerObservation?.waitingReason;
    // Prioritise unsettled operations over generic worker status. Never recommend a blocked command.
    function guidance(): Pick<FigshareInspection['summary'], 'blockingReason' | 'nextAction'> {
      function suggest(
        blockingReason: FigshareInspection['summary']['blockingReason'],
        action: RecordCommand['action'] = 'inspect'
      ) {
        return { blockingReason, nextAction: actionBlocks[action] ? ('inspect' as const) : action };
      }
      if (duplicate) return suggest('duplicate_binding');
      if (blocked) return suggest(blocked);
      if (legacyCreate) return suggest('uncertain_legacy_create');
      if (unresolved) return suggest('unresolved_create', 'reconcile');
      if (metadata) return suggest('pending_metadata', 'confirm-metadata-settlement');
      if (unobserved)
        return suggest(
          'uncertain_publication',
          publish?.outcome === 'rejected' ? 'confirm-publication-return' : 'resume'
        );
      if (queued) return suggest('source_pending');
      if (!state) return suggest('no_row', 'link');
      if (receipts.some(r => r.state === 'deleting')) return suggest('pending_file_delete');
      if (receipts.some(r => r.kind === 'hosted' && ['initialising', 'uploading'].includes(r.state)))
        return suggest('interrupted_upload', 'bind-file');
      if (waiting && (!articleId || waiting !== 'duplicate_binding') && ['waiting', 'repair_required'].includes(status))
        return suggest(waiting);
      if (status === 'failed' || status === 'repair_required')
        return suggest(policy ?? status, status === 'failed' ? 'resume' : 'inspect');
      return suggest(null);
    }
    return safeResult(
      view,
      inspectionSchema.parse({
        snapshot,
        actionBlocks,
        availableActions,
        receipts,
        history: recent,
        summary: {
          oid,
          title: text(record.metadata?.title),
          hasSyncRow: !!state,
          articleId,
          status,
          ownerId: articleId ? (figshareAdminId.safeParse(state?.binding?.ownerId).data ?? null) : null,
          ownerIdRequiredForLink: ownerIdRequiredForLink(view.config),
          publication: state?.publication ?? 'unknown',
          embargoed: state?.embargoed ?? null,
          accessible: state?.accessible ?? null,
          observedAt: instant(state?.observedAt),
          nextCheckAt: instant(state?.nextActionAt),
          leaseActive,
          leaseUntil: leaseActive ? instant(state?.leaseUntil) : null,
          sourceIntent: queued
            ? 'queued'
            : pending && intent?.readiness === 'initialising'
              ? 'initialising'
              : intent && intent.readiness !== 'abandoned'
                ? 'imported'
                : 'none',
          sourceGeneration: intent?.generation ?? null,
          ...guidance(),
        },
        publish: publicationDetails(publish),
        pendingMetadata: !!metadata,
        metadata: details,
      })
    );
  }

  async function reconcileFigshareDraft(
    principal: FigshareAdminPrincipal,
    oid: string,
    snapshot: string
  ): Promise<DraftReconciliation> {
    const view = await loadAdminView(principal, oid, snapshot);
    const { record, state, config } = view;
    const context = contextBlock(view);
    if (context) throw new FigshareAdminError(context);
    const create = state?.create;
    if (!config || !create || state.binding?.articleId) throw new FigshareAdminError('evidence_unmet');
    try {
      return safeResult(view, await readDraft(record, state, config, create, oid));
    } finally {
      await verifyCurrentAccess();
    }
    async function verifyCurrentAccess() {
      // Re-read account, brand and record access after the listing and exclusivity reads.
      const brand = dependencies.brandById(principal.brandId);
      if (
        !brand ||
        brand.id !== principal.brandId ||
        dependencies.publishing?.(brand.name)?.administrationEnabled !== true
      )
        throw new FigshareAdminError('forbidden_role');
      const current = await currentFigshareAdmin(principal.user.id, brand);
      if (!current) throw new FigshareAdminError('forbidden_role');
      await loadAdminView(current, oid, snapshot);
    }
  }

  async function readDraft(
    record: View['record'],
    state: FigshareSyncModel,
    config: NonNullable<View['config']>,
    create: NonNullable<FigshareSyncModel['create']>,
    oid: string
  ): Promise<DraftReconciliation> {
    const client = adminClient(record, config);
    let matches;
    try {
      matches = await readOnly(
        create.binding,
        async () => {
          const account = providerId((await client.getAccount!()).id);
          if (account !== create.binding.accountId) throw new FigshareAdminError('account_mismatch');
          verifyCreateContext(create, apiNamespace(config), account, state.binding);
          return findCreatedArticles(
            {
              async listArticles(page, pageSize) {
                const articles = await client.listArticles!(page, pageSize);
                if (!Array.isArray(articles)) throw new FigshareAdminError('provider_unavailable');
                for (const candidate of articles) {
                  if (candidate.title !== provisionalTitle(create.token)) continue;
                  providerId(candidate.id);
                  if (candidate.account_id != null && providerId(candidate.account_id) !== create.binding.ownerId)
                    throw new FigshareAdminError('owner_mismatch');
                }
                return articles;
              },
              async getArticle(id) {
                const article = await client.getArticle(providerId(id));
                if (providerId(article.account_id) !== create.binding.ownerId)
                  throw new FigshareAdminError('owner_mismatch');
                if (providerId(article.id) !== id) throw new FigshareAdminError('evidence_unmet');
                return article;
              },
            },
            create
          );
        },
        { recovery: true, rejectRedirects: true }
      );
    } catch (error) {
      if (error instanceof FigshareAdminError) throw error;
      if (error instanceof FigshareRepairRequired) throw new FigshareAdminError('evidence_unmet');
      if (error instanceof FigshareHttpError && [401, 403, 404].includes(error.statusCode ?? 0))
        throw new FigshareAdminError('article_inaccessible');
      throw new FigshareAdminError('provider_unavailable');
    }
    if (!matches.length) return { outcome: 'none' };
    if (matches.length > 1) return { outcome: 'ambiguous', count: matches.length };
    const articleId = providerId(matches[0].id);
    if (create.verifiedId && create.verifiedId !== articleId) throw new FigshareAdminError('evidence_unmet');
    await verifyExclusiveArticle(config, oid, articleId, { brandId: state.brandId });
    return { outcome: 'unique', articleId };
  }

  return {
    loadAdminView,
    adminView,
    resolveAdminReceipt,
    configurationUnavailable,
    contextBlock,
    ownerIdRequiredForLink,
    projectReview,
    queueSummary,
    inspectFigshareAdmin,
    reconcileFigshareDraft,
  };
}
