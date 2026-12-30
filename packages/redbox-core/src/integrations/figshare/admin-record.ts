import type { FigshareAdminInput } from './worker-input.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { FigsharePublishing } from '../../configmodels/FigsharePublishing.js';
import { assertRecordFieldPaths } from '../../RecordWriteOptions.js';
import type { FigshareSyncModel, FigshareBinding } from '../../model/storage/FigshareSyncModel.js';
import { getRecordField, type RecordModel, type UserModel } from '../../services/figshare-v2/types.js';
import { canonicalNamespace, invalidLegacyArticle } from '../../services/figshare-v2/binding-identity.js';
import type { BrandingModel } from '../../model/storage/BrandingModel.js';
import type { FigshareReview } from '../../services/figshare-v2/admin-preview-store.js';
import type { ResolvedFigsharePublishingConfigData } from './config.js';
import {
  FigshareHttpError,
  makeLiveClient,
  makeFixtureClient,
  type FigshareClient,
} from '../../services/figshare-v2/http.js';
import {
  verifyCreateContext,
  recoverCreate,
  apiNamespace,
  observedPublished,
} from '../../services/figshare-v2/identity.js';
import {
  figshareExecution,
  FigshareRepairRequired,
  type FigshareExecution,
} from '../../services/figshare-v2/execution.js';
import { isCurationLocked } from './runtime.js';
import {
  checkAdminState,
  figshareAdminId,
  FigshareAdminError,
  parseFigshareAdminCommand,
  planCorrection,
  type Correction,
  type CorrectionPlan,
  type CorrectionEffect,
  type FigshareAdminDecision,
  type FigshareAdminPrincipal,
  type FigshareAdminResult,
  type RecordCommand,
} from '../../services/figshare-v2/admin-decision.js';

export interface Verification {
  config: ResolvedFigsharePublishingConfigData;
  accountId: string;
  client: Pick<FigshareClient, 'getArticle' | 'getLocation'>;
}

export interface Commit {
  reloadUser: () => Promise<UserModel>;
  auditAction: string;
}

export function createFigshareRecord(dependencies: FigshareAdminInput) {
  function requireFigshareAdmin(user: UserModel | null | undefined): UserModel {
    if (
      !user?.id ||
      !user.username ||
      user.disabled ||
      user.loginDisabled ||
      user.effectiveLoginDisabled ||
      user.accountLinkState === 'linked-alias' ||
      !dependencies.administrator(user.roles ?? [])
    )
      throw new FigshareAdminError('forbidden_role');
    return user;
  }

  function hasFigshareBrandAdmin(user: UserModel, brand: BrandingModel): boolean {
    const admin = dependencies.administrator(brand.roles ?? []) as { id?: string } | undefined;
    return !!admin?.id && user.roles.some(role => role.id === admin.id);
  }

  async function currentFigshareAdmin(id: string, brand: BrandingModel): Promise<FigshareAdminPrincipal | undefined> {
    const current = await dependencies.userById?.(id);
    if (!current || current.id !== id) return undefined;
    const user = requireFigshareAdmin(current);
    if (!hasFigshareBrandAdmin(user, brand)) throw new FigshareAdminError('forbidden_role');
    return { user, brandId: brand.id };
  }

  /** Re-read the record and both permissions for every web operation, including outcome lookup. */
  function loadFigshareAdminRecord(principal: FigshareAdminPrincipal, oid: string): Promise<RecordModel> {
    if (!principal?.brandId) throw new FigshareAdminError('forbidden_role');
    return loadRecord(oid, principal.user, principal.brandId);
  }

  /** Only the CLI derives its brand from the record. Session callers supply the route brand. */
  async function loadRecord(oid: string, actor: UserModel, expectedBrand: string | null): Promise<RecordModel> {
    const user = requireFigshareAdmin(actor);
    const record = await dependencies.records.getMeta(oid);
    const brandId = record?.metaMetadata?.brandId;
    if (!record || record.redboxOid !== oid || !brandId || (expectedBrand !== null && expectedBrand !== brandId))
      throw new FigshareAdminError('record_not_found');
    const brand = dependencies.brandById(brandId);
    const roles = user.roles.map(role => Object.assign({} as Record<string, unknown>, role));
    if (
      !brand ||
      brand.id !== brandId ||
      !hasFigshareBrandAdmin(user, brand) ||
      !(await Promise.resolve(dependencies.records.hasViewAccess(brand, user, roles, record))) ||
      !(await Promise.resolve(dependencies.records.hasEditAccess(brand, user, roles, record)))
    )
      throw new FigshareAdminError('record_not_found');
    return record;
  }

  function configuration(record: RecordModel) {
    const config = dependencies.configuration(record);
    if (!config) throw new FigshareAdminError('configuration_unavailable');
    return config;
  }

  function readOnly<T>(
    binding: FigshareBinding | undefined,
    read: () => Promise<T>,
    options: Partial<Pick<FigshareExecution, 'recovery' | 'rejectRedirects' | 'signal'>> = {}
  ) {
    const refuse = async (): Promise<never> => {
      throw new FigshareAdminError('invalid_input');
    };
    return figshareExecution.run(
      { binding, signal: new AbortController().signal, ...options, guard: refuse, metadata: refuse },
      read
    );
  }

  function providerId(value: unknown): string {
    if (
      (typeof value !== 'string' && !Number.isSafeInteger(value)) ||
      !figshareAdminId.safeParse(String(value)).success
    )
      throw new FigshareAdminError('evidence_unmet');
    return String(value);
  }

  function adminClient(record: RecordModel, config: ResolvedFigsharePublishingConfigData) {
    return config.runtime.mode === 'fixture'
      ? makeFixtureClient(config)
      : makeLiveClient(config, dependencies.context(record, config, undefined, 'admin'));
  }

  type FigshareArticleScope = { path: string; brandId: string } | { path: string; excludeBrandIds: string[] };
  type ReferenceCheck = 'counted' | { brandId: string; cli?: boolean };

  async function verifyExclusiveArticle(
    config: ResolvedFigsharePublishingConfigData,
    oid: string,
    articleId: string,
    legacy: ReferenceCheck
  ) {
    const namespace = apiNamespace(config);
    if (legacy === 'counted') {
      // The CLI migration's first pass has already counted the legacy references.
      const duplicate = await dependencies.store().findOtherBinding(namespace, articleId, oid);
      if (duplicate) throw new FigshareAdminError('duplicate_binding');
      return;
    }
    try {
      await verifyReferences(legacy, namespace, oid, articleId);
    } catch (error) {
      // This is a read failure before the CAS, never an ambiguous commit.
      if (error instanceof FigshareAdminError) throw error;
      throw new FigshareAdminError('service_unavailable');
    }
  }

  // Disabled publishers can still hold legacy references. Match each brand only at
  // its configured path, and keep unverifiable references separate from conflicts.
  async function verifyReferences(
    { brandId, cli }: Exclude<ReferenceCheck, 'counted'>,
    namespace: string,
    oid: string,
    articleId: string
  ) {
    const storage = dependencies.records.getFigshareIntentStorage();
    const names = dependencies.brands?.();
    const target = canonicalNamespace(namespace);
    if (!target || !storage.scanFigshareRecords || !names?.length) throw new FigshareAdminError('service_unavailable');
    const defaults = new FigsharePublishing();
    const brands = new Set<string>();
    const paths = new Set<string>();
    const relevant: FigshareArticleScope[] = [];
    const uncertain: FigshareArticleScope[] = [];
    for (const name of names) {
      const brand = dependencies.brandByName?.(name);
      const app = dependencies.publishing?.(name);
      if (!brand?.id || !app || brands.has(brand.id)) throw new FigshareAdminError('service_unavailable');
      const publishing = app;
      const path = publishing?.record?.articleIdPath ?? defaults.record.articleIdPath;
      assertRecordFieldPaths({ [path]: articleId }, [path]);
      brands.add(brand.id);
      paths.add(path);
      const api = canonicalNamespace(publishing?.connection?.baseUrl);
      if (api === target) relevant.push({ path, brandId: brand.id });
      else if (!api) uncertain.push({ path, brandId: brand.id });
    }
    if (!relevant.some(scope => 'brandId' in scope && scope.brandId === brandId))
      throw new FigshareAdminError('service_unavailable');
    const excludeBrandIds = [...brands];
    for (const path of paths) uncertain.push({ path, excludeBrandIds });

    if (await dependencies.store().findOtherBinding(target, articleId, oid))
      throw new FigshareAdminError('duplicate_binding');
    // Both providers expose a stable OID cursor. A truncated scan cannot prove exclusivity.
    for (let after = ''; ;) {
      const rows = await storage.scanFigshareRecords(after, 100);
      for (const row of rows) {
        if (!row.redboxOid || row.redboxOid <= after) throw new FigshareAdminError('service_unavailable');
        after = row.redboxOid;
        if (after === oid) continue;
        for (const scope of [...relevant, ...uncertain]) {
          if (
            'brandId' in scope
              ? row.metaMetadata.brandId !== scope.brandId
              : scope.excludeBrandIds.includes(row.metaMetadata.brandId)
          )
            continue;
          const value = getRecordField(row, scope.path);
          if (invalidLegacyArticle(value) || String(value) === articleId) {
            if (uncertain.includes(scope)) throw new FigshareAdminError('service_unavailable');
            throw new FigshareAdminError(cli ? 'duplicate_legacy_binding' : 'duplicate_binding');
          }
        }
      }
      if (rows.length < 100) break;
    }
  }

  function usableCurationValue(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.trim() === value && !/\p{Cc}/u.test(value);
  }

  async function verifyCorrection(
    plan: CorrectionPlan,
    binding: FigshareBinding | undefined,
    { config, accountId, client }: Verification,
    legacy: ReferenceCheck,
    signal?: AbortSignal,
    beforeArticle?: () => Promise<unknown>
  ): Promise<CorrectionEffect> {
    const namespace = apiNamespace(config);
    const { action } = plan;
    const read = <T>(target: FigshareBinding | undefined, get: () => Promise<T>) =>
      readOnly(target, get, signal ? { signal } : {});
    async function readArticle(target: FigshareBinding | undefined, articleId: string) {
      const article = await read(target, () => client.getArticle(articleId)).catch(error => {
        if (error instanceof FigshareHttpError && [401, 403, 404].includes(error.statusCode ?? 0))
          throw new FigshareAdminError('article_inaccessible');
        throw error;
      });
      if (providerId(article?.id) !== articleId) throw new FigshareAdminError('article_mismatch');
      return article;
    }
    switch (action) {
      case 'resume':
        return { action, work: 'sync', policyRequired: true };
      case 'confirm-metadata-settlement':
        return { action, work: 'sync', policyRequired: true, clearPendingMetadata: true };
      case 'confirm-publication-return': {
        const { publish, articleId } = plan;
        const article = await readArticle(binding, articleId);
        if (providerId(article.account_id) !== binding?.ownerId) throw new FigshareAdminError('owner_mismatch');
        // An absent or malformed status cannot establish that a protected article is unlocked.
        const lock = config.article.curationLock;
        if (
          lock?.enabled &&
          (!usableCurationValue(lock.statusField) ||
            !usableCurationValue(lock.targetValue) ||
            !usableCurationValue(article[lock.statusField]))
        )
          throw new FigshareAdminError('evidence_unmet');
        if (isCurationLocked(config, article)) throw new FigshareAdminError('curation_locked');
        // A stale read must not erase the version floor and let an old publication confirm a later request.
        const version =
          typeof article.version === 'string' && /^\d+$/.test(article.version)
            ? Number(article.version)
            : article.version;
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < publish.previousVersion)
          throw new FigshareAdminError('evidence_unmet');
        if (version > publish.previousVersion) throw new FigshareAdminError('newer_version_visible');
        // A private read cannot disprove a delayed success.
        const confirmationRequired = publish.outcome !== 'rejected';
        if ((confirmationRequired || plan.submittedAt !== undefined) && plan.submittedAt !== publish.submittedAt)
          throw new FigshareAdminError('return_unconfirmed');
        return {
          action,
          work: 'none',
          generation: publish.generation,
          clearPublication: true,
          confirmationRequired,
          newerVersionVisible: false,
          curationLocked: false,
        };
      }
      case 'bind-file':
      case 'resume-upload': {
        const { receiptIndex, receipt, fileId, articleId } = plan;
        const web = plan.adapter === 'web';
        if (web) {
          await beforeArticle?.();
          const article = await readArticle(binding, articleId);
          if (providerId(article.account_id) !== binding?.ownerId) throw new FigshareAdminError('owner_mismatch');
          await beforeArticle?.();
        }
        const url = `${namespace}/account/articles/${providerId(articleId)}/files/${fileId}`;
        const descriptor = await read(binding, () => client.getLocation(url));
        const status = typeof descriptor?.status === 'string' ? descriptor.status.toLowerCase() : '';
        const available = status === 'available' || status === 'completed';
        const checksum = available ? descriptor?.computed_md5 : descriptor?.supplied_md5;
        if (web) {
          if (
            !descriptor ||
            (descriptor.is_link_only != null && descriptor.is_link_only !== false) ||
            (descriptor.article_id != null && providerId(descriptor.article_id) !== articleId) ||
            (!available && status !== 'created')
          )
            throw new FigshareAdminError('file_descriptor_mismatch');
          if (providerId(descriptor.id) !== fileId) throw new FigshareAdminError('file_id_mismatch');
          if (action === 'resume-upload' && available) throw new FigshareAdminError('file_completed');
          if (action === 'bind-file' && !available) throw new FigshareAdminError('file_not_completed');
          if (
            (descriptor.size !== receipt.size && descriptor.size !== String(receipt.size)) ||
            typeof checksum !== 'string' ||
            checksum.toLowerCase() !== receipt.md5?.toLowerCase()
          )
            throw new FigshareAdminError('file_descriptor_mismatch');
        } else {
          if (
            Number(descriptor.size) !== receipt.size ||
            !receipt.md5 ||
            String(checksum).toLowerCase() !== receipt.md5
          )
            throw new FigshareAdminError('file_descriptor_mismatch');
          if (action === 'bind-file' && !available) throw new FigshareAdminError('file_not_completed');
          if (providerId(descriptor.id) !== fileId) throw new FigshareAdminError('file_id_mismatch');
        }
        return {
          action,
          work: 'sync',
          policyRequired: web || action === 'resume-upload',
          receiptIndex,
          file: { id: fileId, available },
          sizeMatches: true,
          checksumMatches: true,
        };
      }
      case 'link':
      case 'relink': {
        const { articleId, oid, ownerId, existing } = plan;
        if (config.impersonation?.enabled && config.impersonation.operations.read === 'owner' && !ownerId)
          throw new FigshareAdminError('owner_id_required');
        // Never let a guessed owner change the response or the reads for a hidden conflict.
        await verifyExclusiveArticle(config, oid, articleId, legacy);
        await beforeArticle?.();
        const target = ownerId ? { namespace, accountId, ownerId, articleId } : undefined;
        const article = await readArticle(target, articleId);
        if (ownerId && String(article.account_id) !== ownerId) throw new FigshareAdminError('owner_mismatch');
        const verifiedOwner = providerId(article.account_id);
        if (existing && existing.ownerId !== verifiedOwner) throw new FigshareAdminError('owner_change');
        return {
          action,
          work: plan.observe ? 'observe' : 'none',
          clearPublication: plan.clearPublication,
          articleId: article.id,
          ownerId: verifiedOwner,
          publication: observedPublished(article),
          embargoed: article.is_embargoed === true,
        };
      }
    }
  }

  function applyEffect(
    state: FigshareSyncModel,
    effect: CorrectionEffect,
    config: ResolvedFigsharePublishingConfigData,
    accountId: string
  ) {
    switch (effect.action) {
      case 'confirm-publication-return':
        delete state.publish;
        break;
      case 'confirm-metadata-settlement':
        delete state.pendingMetadata;
        break;
      case 'bind-file':
      case 'resume-upload': {
        const receipt = state.receipts[effect.receiptIndex];
        receipt.fileId = effect.file.id;
        receipt.state = effect.file.available ? 'available' : 'uploading';
        receipt.resumeApproved = !effect.file.available;
        break;
      }
      case 'link':
      case 'relink':
        if (effect.clearPublication) delete state.publish;
        state.namespace = apiNamespace(config);
        state.articleId = String(effect.articleId);
        state.binding = { namespace: state.namespace, accountId, ownerId: effect.ownerId, articleId: state.articleId };
        state.publication = effect.publication ? 'published' : 'private';
        state.embargoed = effect.embargoed;
        state.status = 'synced';
        state.observedAt = new Date().toISOString();
        break;
      case 'resume':
        break; // Preserve all unresolved evidence.
    }
    if (effect.work === 'sync') {
      state.status = 'queued';
      delete state.error;
      if (state.auditClosed) {
        delete state.audit;
        state.auditClosed = false;
      }
    }
    if (effect.work !== 'none') {
      const work = state.work[effect.work];
      work.requested++;
      work.dueAt = Date.now();
    }
  }

  async function verifyAccount(
    record: RecordModel,
    config: ResolvedFigsharePublishingConfigData,
    state: FigshareSyncModel | null,
    signal?: AbortSignal
  ) {
    const client = adminClient(record, config);
    const account = await readOnly(undefined, () => client.getAccount!(), {
      recovery: true,
      ...(signal ? { signal } : {}),
    });
    const accountId = providerId(account?.id);
    const namespace = apiNamespace(config);
    if (state?.binding && (state.binding.namespace !== namespace || state.binding.accountId !== accountId))
      throw new FigshareAdminError('account_mismatch');
    if (state?.create && !state.binding?.articleId)
      verifyCreateContext(state.create, namespace, accountId, state.binding);
    return { client, accountId, config };
  }

  function fileEvidence(plan: CorrectionPlan): FigshareReview['file'] {
    if (plan.action !== 'bind-file' && plan.action !== 'resume-upload') return undefined;
    return {
      articleId: plan.articleId,
      fileId: plan.fileId,
      receiptFingerprint: createHash('sha256').update(JSON.stringify(plan.receipt)).digest('base64url'),
    };
  }

  function bindingEvidence(effect: CorrectionEffect, verified: Verification): NonNullable<FigshareReview['binding']> {
    if (effect.action !== 'link' && effect.action !== 'relink') throw new FigshareAdminError('invalid_input');
    return {
      namespace: apiNamespace(verified.config),
      accountId: verified.accountId,
      articleId: providerId(effect.articleId),
      ownerId: effect.ownerId,
    };
  }

  function providerFailure(error: FigshareHttpError) {
    return error.statusCode === 429 ? 'rate_limited' : 'provider_unavailable';
  }

  /** The same account, owner and article checks run when creating the review and under the lease. */
  async function reviewCorrection(
    record: RecordModel,
    state: FigshareSyncModel | null,
    request: Correction,
    beforeArticle?: () => Promise<unknown>
  ) {
    const brandId = record.metaMetadata.brandId;
    checkAdminState(state, brandId, request.action);
    const plan = planCorrection(request, state);
    try {
      const config = configuration(record);
      if (invalidLegacyArticle(getRecordField(record, config.record.articleIdPath)))
        throw new FigshareAdminError('evidence_unmet');
      const verified = await verifyAccount(record, config, state);
      const effect = await verifyCorrection(plan, state?.binding, verified, { brandId }, undefined, beforeArticle);
      const binding =
        effect.action === 'link' || effect.action === 'relink' ? bindingEvidence(effect, verified) : undefined;
      return { effect, accountId: verified.accountId, binding, file: fileEvidence(plan) };
    } catch (error) {
      if (error instanceof FigshareHttpError) throw new FigshareAdminError(providerFailure(error));
      if (error instanceof FigshareRepairRequired) throw new FigshareAdminError('evidence_unmet');
      throw error;
    }
  }

  type GuardedCommit = Commit &
    (
      | { cli: { verification: Verification; effect: CorrectionEffect; legacy: ReferenceCheck; record: RecordModel } }
      | { previewId: string; review: FigshareReview; checkRecord: (record: RecordModel) => void }
    );

  /** Both adapters re-derive the effect under the lease. A review authorises only its original target. */
  async function commitCorrection(
    principal: FigshareAdminPrincipal,
    request: Correction,
    before: FigshareSyncModel | null,
    commit: GuardedCommit
  ): Promise<FigshareSyncModel> {
    const { oid } = request;
    const { brandId, user } = principal;
    const store = dependencies.store();
    await store.assertReady();
    const owner = `admin:${randomUUID()}`;
    const revision = 'cli' in commit ? (before?.revision ?? null) : commit.review.syncRevision;
    const locked = await store.claimAdmin(oid, brandId, revision, owner, 120000);
    if (!locked) throw new FigshareAdminError('stale_snapshot');
    try {
      if (
        before &&
        !isDeepStrictEqual(locked, {
          ...before,
          revision: before.revision + 1,
          leaseOwner: owner,
          leaseUntil: locked.leaseUntil,
        })
      )
        throw new FigshareAdminError('stale_snapshot');

      async function reload() {
        const current = await commit.reloadUser();
        if (current.id !== user.id || current.username !== user.username)
          throw new FigshareAdminError('stale_snapshot');
        const fresh = await loadRecord(oid, current, brandId);
        if ('cli' in commit) {
          const { record, verification } = commit.cli;
          if (
            fresh.recordVersion !== record.recordVersion ||
            fresh.incarnationId !== record.incarnationId ||
            !isDeepStrictEqual(fresh.figshareSyncIntent, record.figshareSyncIntent) ||
            !isDeepStrictEqual(configuration(fresh), verification.config)
          )
            throw new FigshareAdminError('stale_snapshot');
        } else commit.checkRecord(fresh);
        return fresh;
      }

      return await store.change(
        oid,
        async state => {
          if (!isDeepStrictEqual(state, locked)) {
            // Preserve the CLI's action-specific refusal when a prerequisite was removed.
            if ('cli' in commit) planCorrection(request, state, 'cli');
            throw new FigshareAdminError('stale_snapshot');
          }
          const plan = planCorrection(request, state, 'cli' in commit ? 'cli' : 'web');
          if (
            !('cli' in commit) &&
            plan.action === 'confirm-metadata-settlement' &&
            (commit.review.settlement?.attempt !== plan.attempt ||
              commit.review.settlement.articleId !== state.binding?.articleId)
          )
            throw new FigshareAdminError('stale_snapshot');
          if (!('cli' in commit) && !isDeepStrictEqual(commit.review.file, fileEvidence(plan)))
            throw new FigshareAdminError('stale_snapshot');
          const fresh = await reload();
          const remaining = locked.leaseUntil - Date.now();
          if (remaining <= 0) throw new FigshareAdminError('stale_snapshot');
          const signal = AbortSignal.timeout(remaining);
          let verified: Verification;
          let effect: CorrectionEffect;
          try {
            verified = await verifyAccount(fresh, configuration(fresh), state, signal);
            // An unbound row has no persisted account. Compare the reviewed account before any target GET.
            if (
              !('cli' in commit) &&
              ['resume', 'link', 'relink'].includes(request.action) &&
              verified.accountId !== commit.review.accountId
            )
              throw new FigshareAdminError('account_mismatch');
            if (request.action === 'confirm-publication-return') await reload();
            effect = await verifyCorrection(
              plan,
              state.binding,
              verified,
              'cli' in commit ? commit.cli.legacy : { brandId },
              signal,
              'cli' in commit ? undefined : reload
            );
          } finally {
            // Authority must also take precedence over a failed provider or exclusivity check.
            await reload();
          }
          if ('cli' in commit) {
            if (
              verified.accountId !== commit.cli.verification.accountId ||
              !isDeepStrictEqual(effect, commit.cli.effect)
            )
              throw new FigshareAdminError('stale_snapshot');
          } else if (effect.action === 'link' || effect.action === 'relink') {
            if (
              !isDeepStrictEqual(commit.review.binding, bindingEvidence(effect, verified)) ||
              commit.review.observation?.publication !== effect.publication ||
              commit.review.observation.embargoed !== effect.embargoed
            )
              throw new FigshareAdminError('stale_snapshot');
          }
          applyEffect(state, effect, verified.config, verified.accountId);
          const confirmedAttempt =
            request.action === 'confirm-metadata-settlement'
              ? request.attempt
              : plan.action === 'confirm-publication-return'
                ? plan.publish.submittedAt
                : undefined;
          state.corrections = [
            ...(state.corrections ?? []).slice(-49),
            {
              at: new Date().toISOString(),
              actor: user.username,
              action: commit.auditAction,
              ...(state.binding?.articleId ? { articleId: state.binding.articleId } : {}),
              ...(confirmedAttempt ? { confirmedAttempt } : {}),
              ...('cli' in commit
                ? {}
                : {
                    correctionRef: commit.previewId,
                    actorId: user.id,
                    reason: commit.review.input.reason,
                    attestations: Object.keys(commit.review.input.acknowledgements),
                    ...('fileId' in request ? { fileId: request.fileId, receiptKey: request.receipt } : {}),
                  }),
            },
          ];
        },
        owner,
        locked
      );
    } catch (error) {
      if (
        'cli' in commit &&
        error instanceof FigshareAdminError &&
        ['forbidden_role', 'record_not_found'].includes(error.code)
      )
        throw new FigshareAdminError('stale_snapshot');
      throw error;
    } finally {
      await store.release(oid, owner);
    }
  }

  async function runRecord(
    user: UserModel,
    brand: string | null,
    input: RecordCommand,
    commit?: Commit,
    legacyBindingsCounted = false
  ) {
    const request = parseFigshareAdminCommand(input);
    if (request.action === 'migrate') throw new FigshareAdminError('invalid_input');
    const { oid, action } = request;
    const record = await loadRecord(oid, user, brand);
    const { brandId } = record.metaMetadata;
    const state = await dependencies.store().get(oid);
    checkAdminState(state, brandId, action);
    const target = {
      oid,
      brandId,
      recordVersion: record.recordVersion,
      sourceGeneration: record.figshareSyncIntent?.generation,
      syncRevision: state?.revision ?? null,
      articleId: state?.binding?.articleId,
    };
    const result = (decision: FigshareAdminDecision, row: FigshareSyncModel | null = state) => ({
      decision,
      state: row,
      sourceIntent: record.figshareSyncIntent,
    });
    if (action === 'inspect') return result({ action, target, work: 'none' });
    if (brand !== null && (action === 'link' || action === 'relink')) {
      const { effect } = await reviewCorrection(record, state, request);
      return result({ target, accountVerified: true, ...effect });
    }
    const config = configuration(record);
    if (invalidLegacyArticle(getRecordField(record, config.record.articleIdPath)))
      throw new FigshareAdminError('evidence_unmet');
    const verification = await verifyAccount(record, config, state);
    const { client } = verification;
    if (action === 'reconcile') {
      const create = state?.create;
      const match = create && (await readOnly(create.binding, () => recoverCreate(client, create), { recovery: true }));
      if (match) providerId(match.id);
      return result({ action, target, work: 'none', candidateId: match?.id });
    }
    const legacy = legacyBindingsCounted ? 'counted' : { brandId, cli: brand === null };
    const plan = planCorrection(request, state, brand === null ? 'cli' : 'web');
    const effect = await verifyCorrection(plan, state?.binding, verification, legacy);
    const row = commit
      ? await commitCorrection({ user, brandId }, request, state, {
          ...commit,
          cli: { verification, effect, legacy, record },
        })
      : state;
    return result({ target, accountVerified: true, ...effect }, row);
  }

  /** Private operator output, including raw local state. Never return this from an HTTP handler. */
  function runCliRecord(user: UserModel, request: RecordCommand, commit?: Commit, legacyBindingsCounted = false) {
    return runRecord(user, null, request, commit, legacyBindingsCounted);
  }

  /** Shared read-only boundary for a refreshed session principal. No upstream messages cross it. */
  async function previewFigshareAdmin(
    principal: FigshareAdminPrincipal,
    input: RecordCommand
  ): Promise<FigshareAdminResult> {
    try {
      if (!principal?.brandId) throw new FigshareAdminError('forbidden_role');
      const { decision } = await runRecord(principal.user, principal.brandId, input);
      return { ok: true, decision };
    } catch (error) {
      if (error instanceof FigshareAdminError) return { ok: false, reason: error.code };
      if (error instanceof FigshareHttpError) return { ok: false, reason: providerFailure(error) };
      if (error instanceof FigshareRepairRequired) return { ok: false, reason: 'evidence_unmet' };
      return { ok: false, reason: 'service_unavailable' };
    }
  }

  return {
    requireFigshareAdmin,
    hasFigshareBrandAdmin,
    currentFigshareAdmin,
    loadFigshareAdminRecord,
    readOnly,
    providerId,
    adminClient,
    verifyExclusiveArticle,
    providerFailure,
    reviewCorrection,
    commitCorrection,
    runCliRecord,
    previewFigshareAdmin,
  };
}
