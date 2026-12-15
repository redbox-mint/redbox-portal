import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { firstValueFrom } from 'rxjs';
import { FigsharePublishing } from '../../configmodels/FigsharePublishing';
import type { FigshareArticleScope } from '../../StorageService';
import { assertRecordFieldPaths } from '../../RecordWriteOptions';
import type { FigshareSyncModel, FigshareBinding } from '../../model/storage/FigshareSyncModel';
import type { RecordModel, UserModel } from './types';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import { getSyncStore } from './worker';
import { resolveFigsharePublishingConfig, type ResolvedFigsharePublishingConfigData } from './config';
import { createRunContext } from './context';
import { FigshareHttpError, makeLiveClient, makeFixtureClient, type FigshareClient } from './http';
import { verifyCreateContext, recoverCreate, apiNamespace, observedPublished } from './identity';
import { figshareExecution, FigshareRepairRequired, type FigshareExecution } from './execution';
import { isCurationLocked } from './runtime';
import {
  checkAdminState, figshareAdminId, FigshareAdminError, parseFigshareAdminCommand, planCorrection,
  type Correction, type CorrectionPlan, type CorrectionEffect, type FigshareAdminDecision, type FigshareAdminPrincipal,
  type FigshareAdminResult, type RecordCommand
} from './admin-decision';

export function requireFigshareAdmin(user: UserModel | null | undefined): UserModel {
  if (!user?.id || !user.username || user.disabled || user.loginDisabled || user.effectiveLoginDisabled ||
      user.accountLinkState === 'linked-alias' || !RolesService.getAdminFromRoles(user.roles ?? []))
    throw new FigshareAdminError('forbidden_role');
  return user;
}

export function hasFigshareBrandAdmin(user: UserModel, brand: BrandingModel): boolean {
  const admin = RolesService.getAdminFromRoles(brand.roles ?? []);
  return !!admin?.id && user.roles.some(role => role.id === admin.id);
}

export async function currentFigshareAdmin(id: string, brand: BrandingModel): Promise<FigshareAdminPrincipal | undefined> {
  const current = await firstValueFrom(UsersService.getUserWithId(id));
  if (!current || current.id !== id) return undefined;
  const user = requireFigshareAdmin(current);
  if (!hasFigshareBrandAdmin(user, brand)) throw new FigshareAdminError('forbidden_role');
  return { user, brandId: brand.id };
}

/** Re-read the record and both permissions for every web operation, including outcome lookup. */
export function loadFigshareAdminRecord(principal: FigshareAdminPrincipal, oid: string): Promise<RecordModel> {
  if (!principal?.brandId) throw new FigshareAdminError('forbidden_role');
  return loadRecord(oid, principal.user, principal.brandId);
}

/** Only the CLI derives its brand from the record. Session callers supply the route brand. */
async function loadRecord(oid: string, actor: UserModel, expectedBrand: string | null): Promise<RecordModel> {
  const user = requireFigshareAdmin(actor);
  const record = await RecordsService.getMeta(oid);
  const brandId = record?.metaMetadata?.brandId;
  if (!record || record.redboxOid !== oid || !brandId || (expectedBrand !== null && expectedBrand !== brandId))
    throw new FigshareAdminError('record_not_found');
  const brand = BrandingService.getBrandById(brandId);
  const roles = user.roles.map(role => ({ ...role }));
  if (!brand || brand.id !== brandId || !hasFigshareBrandAdmin(user, brand) ||
      !await RecordsService.hasViewAccess(brand, user, roles, record) ||
      !await RecordsService.hasEditAccess(brand, user, roles, record))
    throw new FigshareAdminError('record_not_found');
  return record;
}

function configuration(record: RecordModel) {
  const config = resolveFigsharePublishingConfig(record);
  if (!config) throw new FigshareAdminError('configuration_unavailable');
  return config;
}

export function readOnly<T>(binding: FigshareBinding | undefined, read: () => Promise<T>,
  options: Pick<FigshareExecution, 'recovery' | 'rejectRedirects'> = {}) {
  const refuse = async (): Promise<never> => { throw new FigshareAdminError('invalid_input'); };
  return figshareExecution.run({ binding, ...options, signal: new AbortController().signal, guard: refuse, metadata: refuse }, read);
}

export function providerId(value: unknown): string {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !figshareAdminId.safeParse(String(value)).success)
    throw new FigshareAdminError('evidence_unmet');
  return String(value);
}

interface Verification {
  config: ResolvedFigsharePublishingConfigData;
  accountId: string;
  client: Pick<FigshareClient, 'getArticle' | 'getLocation'>;
}

export function adminClient(record: RecordModel, config: ResolvedFigsharePublishingConfigData) {
  return config.runtime.mode === 'fixture' ? makeFixtureClient(config) :
    makeLiveClient(config, createRunContext(record, config, undefined, 'admin'));
}

export async function verifyExclusiveArticle(config: ResolvedFigsharePublishingConfigData, oid: string, articleId: string,
  legacy: 'counted' | 'optional' | { brandId: string }) {
  const namespace = apiNamespace(config);
  if (typeof legacy === 'object') return verifyWebReferences(legacy.brandId, namespace, oid, articleId);
  const duplicate = await getSyncStore().collection.findOne({ namespace, articleId, oid: { $ne: oid } });
  if (duplicate) throw new FigshareAdminError('duplicate_binding');
  if (legacy === 'counted') return;
  const storage = RecordsService.getFigshareIntentStorage();
  const matches = await storage.findFigshareArticleRecords?.(config.record.articleIdPath, articleId);
  if (matches?.some(r => r.redboxOid !== oid && resolveFigsharePublishingConfig(r)?.connection.baseUrl.replace(/\/+$/, '') === namespace))
    throw new FigshareAdminError('duplicate_legacy_binding');
}

function canonicalNamespace(baseUrl: string | undefined) {
  const url = baseUrl && URL.parse(baseUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password)
    return null;
  return url.href.replace(/\/+$/, '');
}

// Disabled publishers can still hold legacy references. Match each brand only at
// its configured path, and keep unverifiable references separate from conflicts.
async function verifyWebReferences(brandId: string, namespace: string, oid: string, articleId: string) {
  const storage = RecordsService.getFigshareIntentStorage();
  const names = BrandingService.getAvailable();
  const target = canonicalNamespace(namespace);
  if (!target || !storage.hasFigshareArticleReference || !names?.length) throw new FigshareAdminError('service_unavailable');
  const defaults = new FigsharePublishing();
  const brands = new Set<string>();
  const paths = new Set<string>();
  const relevant: FigshareArticleScope[] = [];
  const uncertain: FigshareArticleScope[] = [];
  for (const name of names) {
    const brand = BrandingService.getBrand(name);
    const app = AppConfigService.getAppConfigurationForBrand(name);
    if (!brand?.id || !app || brands.has(brand.id)) throw new FigshareAdminError('service_unavailable');
    const publishing = app.figsharePublishing;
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

  // Run the same reads for every candidate. A literal namespace filter would miss
  // older spellings of the same URL. Never infer uniqueness from a truncated read.
  const limit = 2;
  const [bindings, legacy, unknown] = await Promise.all([
    getSyncStore().collection.find({ oid: { $ne: oid }, $or: [{ articleId }, { 'binding.articleId': articleId }] },
      { projection: { _id: 0, namespace: 1, 'binding.namespace': 1 }, maxTimeMS: 5000 }).limit(limit).toArray(),
    storage.hasFigshareArticleReference(articleId, oid, relevant),
    storage.hasFigshareArticleReference(articleId, oid, uncertain)
  ]);
  const apis = bindings.flatMap(row => [row.namespace, row.binding?.namespace].map(canonicalNamespace));
  if (legacy === true || apis.includes(target)) throw new FigshareAdminError('duplicate_binding');
  if (legacy !== false || unknown !== false || bindings.length === limit || apis.includes(null))
    throw new FigshareAdminError('service_unavailable');
}

async function verifyCorrection(
  plan: CorrectionPlan, binding: FigshareBinding | undefined, { config, accountId, client }: Verification,
  legacyBindingsCounted: boolean
): Promise<CorrectionEffect> {
  const namespace = apiNamespace(config);
  const { action } = plan;
  switch (action) {
    case 'resume':
      return { action, work: 'sync', policyRequired: true };
    case 'confirm-metadata-settlement':
      return { action, work: 'sync', policyRequired: true, clearPendingMetadata: true };
    case 'confirm-publication-return': {
      const { publish, articleId } = plan;
      const article = await readOnly(binding, () => client.getArticle(articleId));
      if (providerId(article.id) !== articleId) throw new FigshareAdminError('article_mismatch');
      if (observedPublished(article) && Number(article.version ?? 0) > publish.previousVersion)
        throw new FigshareAdminError('newer_version_visible');
      if (isCurationLocked(config, article)) throw new FigshareAdminError('curation_locked');
      // A private read cannot disprove a delayed success.
      const confirmationRequired = publish.outcome !== 'rejected';
      if (confirmationRequired && plan.submittedAt !== publish.submittedAt) throw new FigshareAdminError('return_unconfirmed');
      return { action, work: 'none', generation: publish.generation, clearPublication: true,
        confirmationRequired, newerVersionVisible: false, curationLocked: false };
    }
    case 'bind-file':
    case 'resume-upload': {
      const { receiptIndex, receipt, fileId, articleId } = plan;
      const url = `${namespace}/account/articles/${providerId(articleId)}/files/${fileId}`;
      const descriptor = await readOnly(binding, () => client.getLocation(url));
      const available = ['available', 'completed'].includes(String(descriptor.status).toLowerCase());
      const checksum = available ? descriptor.computed_md5 : descriptor.supplied_md5;
      if (Number(descriptor.size) !== receipt.size || !receipt.md5 || String(checksum).toLowerCase() !== receipt.md5)
        throw new FigshareAdminError('file_descriptor_mismatch');
      if (action === 'bind-file' && !available) throw new FigshareAdminError('file_not_completed');
      if (providerId(descriptor.id) !== fileId) throw new FigshareAdminError('file_id_mismatch');
      return { action, work: 'sync', policyRequired: action === 'resume-upload', receiptIndex,
        file: { id: fileId, available }, sizeMatches: true, checksumMatches: true };
    }
    case 'link':
    case 'relink': {
      const { articleId, oid, ownerId, existing } = plan;
      if (config.impersonation?.enabled && config.impersonation.operations.read === 'owner' && !ownerId)
        throw new FigshareAdminError('owner_id_required');
      const target = ownerId ? { namespace, accountId, ownerId, articleId } : undefined;
      const article = await readOnly(target, () => client.getArticle(articleId));
      if (providerId(article.id) !== articleId) throw new FigshareAdminError('article_mismatch');
      if (ownerId && String(article.account_id ?? '') !== ownerId) throw new FigshareAdminError('owner_mismatch');
      const verifiedOwner = providerId(article.account_id ?? accountId);
      if (existing && existing.ownerId !== verifiedOwner) throw new FigshareAdminError('owner_change');
      // The CLI migration's first pass has already counted the legacy references.
      await verifyExclusiveArticle(config, oid, articleId, legacyBindingsCounted ? 'counted' : 'optional');
      return { action, work: plan.observe ? 'observe' : 'none',
        clearPublication: plan.clearPublication, articleId: article.id, ownerId: verifiedOwner,
        publication: observedPublished(article), embargoed: article.is_embargoed === true };
    }
  }
}

interface Commit {
  reloadUser: () => Promise<UserModel>;
  auditAction: string;
}

function applyEffect(state: FigshareSyncModel, effect: CorrectionEffect, config: ResolvedFigsharePublishingConfigData, accountId: string) {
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
    if (state.auditClosed) { delete state.audit; state.auditClosed = false; }
  }
  if (effect.work !== 'none') {
    const work = state.work[effect.work];
    work.requested++;
    work.dueAt = Date.now();
  }
}

/** A CLI apply performs its own verification. Never accept a caller-supplied decision for commit. */
async function commitCorrection(
  principal: FigshareAdminPrincipal, request: Correction, before: FigshareSyncModel | null,
  verification: Verification, plan: CorrectionPlan, effect: CorrectionEffect, commit: Commit
): Promise<FigshareSyncModel> {
  const { oid } = request;
  const { brandId, user } = principal;
  const store = getSyncStore();
  await store.ensureIndexes();
  await store.initialise(oid, brandId);
  const owner = `admin:${randomUUID()}`;
  const lock = await store.collection.updateOne({ oid, brandId, leaseUntil: { $lte: Date.now() } },
    { $set: { leaseOwner: owner, leaseUntil: Date.now() + 120000 }, $inc: { revision: 1 } });
  if (!lock.matchedCount) throw new FigshareAdminError('lease_active');
  try {
    const current = await commit.reloadUser();
    if (current.id !== user.id || current.username !== user.username) throw new FigshareAdminError('stale_snapshot');
    const fresh = await loadRecord(oid, current, brandId);
    const latest = configuration(fresh);
    if (!isDeepStrictEqual(latest, verification.config)) throw new FigshareAdminError('stale_snapshot');
    return await store.change(oid, state => {
      const currentPlan = planCorrection(request, state);
      if (state.brandId !== brandId || !isDeepStrictEqual(state.binding, before?.binding) ||
          !isDeepStrictEqual(state.create, before?.create) || !isDeepStrictEqual(state.pendingMetadata, before?.pendingMetadata) ||
          !isDeepStrictEqual(currentPlan, plan) ||
          ('file' in effect && !isDeepStrictEqual(state.receipts, before?.receipts)))
        throw new FigshareAdminError('stale_snapshot');
      applyEffect(state, effect, latest, verification.accountId);
      const confirmedAttempt = request.action === 'confirm-metadata-settlement' ? request.attempt :
        request.action === 'confirm-publication-return' ? request.submittedAt : undefined;
      state.corrections = [...(state.corrections ?? []).slice(-49), {
        at: new Date().toISOString(), actor: current.username, action: commit.auditAction,
        articleId: state.binding?.articleId, confirmedAttempt
      }];
    }, owner);
  } catch (error) {
    if (error instanceof FigshareAdminError && ['forbidden_role', 'record_not_found'].includes(error.code))
      throw new FigshareAdminError('stale_snapshot');
    throw error;
  } finally { await store.release(oid, owner); }
}

async function runRecord(
  user: UserModel, brand: string | null, input: RecordCommand, commit?: Commit, legacyBindingsCounted = false
) {
  const request = parseFigshareAdminCommand(input);
  if (request.action === 'migrate') throw new FigshareAdminError('invalid_input');
  const { oid, action } = request;
  const record = await loadRecord(oid, user, brand);
  const { brandId } = record.metaMetadata;
  const state = await getSyncStore().get(oid);
  checkAdminState(state, brandId, action);
  const target = { oid, brandId, recordVersion: record.recordVersion, sourceGeneration: record.figshareSyncIntent?.generation,
    syncRevision: state?.revision ?? null, articleId: state?.binding?.articleId };
  const result = (decision: FigshareAdminDecision, row: FigshareSyncModel | null = state) =>
    ({ decision, state: row, sourceIntent: record.figshareSyncIntent });
  if (action === 'inspect') return result({ action, target, work: 'none' });
  const config = configuration(record);
  const client = adminClient(record, config);
  const accountId = providerId((await client.getAccount!()).id);
  const namespace = apiNamespace(config);
  if (state?.binding && (state.binding.namespace !== namespace || state.binding.accountId !== accountId))
    throw new FigshareAdminError('account_mismatch');
  if (state?.create && !state.binding?.articleId) verifyCreateContext(state.create, namespace, accountId, state.binding);
  if (action === 'reconcile') {
    const create = state?.create;
    const match = create && await readOnly(create.binding, () => recoverCreate(client, create), { recovery: true });
    if (match) providerId(match.id);
    return result({ action, target, work: 'none', candidateId: match?.id });
  }
  const verification = { config, client, accountId };
  const plan = planCorrection(request, state);
  const effect = await verifyCorrection(plan, state?.binding, verification, legacyBindingsCounted);
  const row = commit ? await commitCorrection({ user, brandId }, request, state, verification, plan, effect, commit) : state;
  return result({ target, accountVerified: true, ...effect }, row);
}

/** Private operator output, including raw local state. Never return this from an HTTP handler. */
export function runCliRecord(user: UserModel, request: RecordCommand, commit?: Commit, legacyBindingsCounted = false) {
  return runRecord(user, null, request, commit, legacyBindingsCounted);
}

/** Shared read-only boundary for a refreshed session principal. No upstream messages cross it. */
export async function previewFigshareAdmin(principal: FigshareAdminPrincipal, input: RecordCommand): Promise<FigshareAdminResult> {
  try {
    if (!principal?.brandId) throw new FigshareAdminError('forbidden_role');
    const { decision } = await runRecord(principal.user, principal.brandId, input);
    return { ok: true, decision };
  } catch (error) {
    if (error instanceof FigshareAdminError) return { ok: false, reason: error.code };
    if (error instanceof FigshareHttpError) return { ok: false, reason: 'provider_unavailable' };
    if (error instanceof FigshareRepairRequired) return { ok: false, reason: 'evidence_unmet' };
    return { ok: false, reason: 'service_unavailable' };
  }
}
