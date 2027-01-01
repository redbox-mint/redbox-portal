import type { FigshareAdminInput } from './worker-input.js';
import { randomUUID } from 'node:crypto';
import { getRecordField, type RecordModel } from '../../services/figshare-v2/types.js';
import { apiNamespace, provisionalTitle } from '../../services/figshare-v2/identity.js';
import {
  checkAdminState,
  FigshareAdminError,
  parseFigshareAdminCommand,
  type FigshareAdminCommand,
  type FigshareAdminReason,
} from '../../services/figshare-v2/admin-decision.js';
import type { createFigshareRecord } from './admin-record.js';

/** Legacy CLI spelling only. The shared action union lives in admin-decision. */
export type FigshareAdminAction =
  | 'inspect'
  | 'reconcile'
  | 'abandon-create'
  | 'link'
  | 'relink'
  | 'resume'
  | 'reset-publish'
  | 'migrate'
  | 'bind-file'
  | 'resume-upload';
export interface FigshareAdminOptions {
  action: FigshareAdminAction;
  oid?: string;
  username: string;
  articleId?: string;
  ownerId?: string;
  apply?: boolean;
  receipt?: string;
  fileId?: string;
  confirmedReturn?: string;
  settledMetadata?: string;
}

const messages: Record<FigshareAdminReason, string> = {
  invalid_input: 'Invalid command or arguments. Article, owner and file IDs must be positive numeric strings.',
  forbidden_role: 'A current ReDBox administrator is required',
  record_not_found: 'Record not found or administrator does not have access to this record',
  lease_active: 'Record has an active worker; pause processing and try again',
  stale_snapshot: 'Record or administrator access changed during verification; inspect and retry',
  configuration_unavailable: 'Figshare configuration is unavailable',
  provider_unavailable: 'Figshare is unavailable',
  rate_limited: 'Figshare request limit reached',
  service_unavailable: 'The administration service is unavailable',
  action_unavailable: 'This correction is not available yet',
  evidence_unmet: 'Could not verify Figshare evidence',
  article_inaccessible: 'The matching article could not be accessed',
  account_mismatch: 'Configured API environment/account differs from the persisted binding',
  unresolved_create: 'Resolve the original create first. Reconcile and resume a unique match.',
  missing_sync_policy: 'No authorised source sync policy exists; save through an eligible configured source first',
  metadata_mismatch: 'Confirm settlement of the current metadata attempt with resume',
  no_publication: 'No unconfirmed publication request exists for this record',
  newer_version_visible: 'A newer version is visible. Use resume to check whether the request published the article.',
  curation_locked: 'The article is under curation; wait for the curator before resetting publication',
  return_unconfirmed:
    'Confirm permanent rejection or curator return for this request with --confirmed-return SUBMITTED_AT',
  pending_file_delete: 'Cannot bind a file targeted by an unresolved deletion',
  file_identity_unknown: 'Inspect the record and reconcile missing or invalid file IDs before repair',
  receipt_mismatch: 'An existing receipt for the authoritative article is required',
  file_descriptor_mismatch: 'Remote file content evidence does not match the receipt',
  file_not_completed: 'Use resume-upload only after stopping the previous uploader',
  file_completed: 'Use bind-file for a completed upload',
  file_id_mismatch: 'Remote descriptor returned a different file identity',
  owner_change: 'Supplied owner differs from the verified binding; linking cannot transfer ownership',
  owner_id_required: 'Owner-based verification of an unbound or different article requires --owner-id ACCOUNT_ID',
  owner_mismatch: 'Remote article owner does not match the supplied or previously verified owner account',
  no_binding: 'There is no current article binding to change',
  same_article: 'Enter a different article ID to change the binding',
  article_mismatch: 'Remote article returned a different identity',
  duplicate_binding: 'Article is already bound to another record',
  duplicate_legacy_binding: 'Duplicate legacy bindings must be resolved first',
  relink_required: 'Use explicit relink to change an existing authoritative article ID',
  pending_metadata: 'Resolve the outstanding metadata update before relinking',
  uncertain_publication: 'Reconcile the outstanding publication before relinking',
  active_receipts_block_relink: 'Relinking with managed receipts requires reconciliation of those files first',
};

function cliCommand(options: FigshareAdminOptions): FigshareAdminCommand {
  const {
    action,
    username,
    apply,
    oid,
    articleId,
    ownerId,
    receipt,
    fileId,
    confirmedReturn,
    settledMetadata,
    ...unknown
  } = options;
  if (
    Object.keys(unknown).length ||
    typeof username !== 'string' ||
    !username.trim() ||
    (apply !== undefined && typeof apply !== 'boolean')
  )
    throw new FigshareAdminError('invalid_input');
  if (action === 'abandon-create')
    throw new Error(
      'Cannot abandon a possibly submitted create. Reconcile, then resume a unique match or contact institutional support.'
    );
  // The CLI accepts a common set of flags. Project only those used by the selected
  // command. Read-only commands ignore attestations, migration checks them per link.
  if (action === 'inspect' || action === 'reconcile') return parseFigshareAdminCommand({ action, oid });
  if (action === 'migrate') return parseFigshareAdminCommand({ action, ownerId });
  if (settledMetadata !== undefined && action !== 'resume')
    throw new Error('Confirm settlement of the current metadata attempt with resume');
  if (confirmedReturn !== undefined && action !== 'reset-publish')
    throw new Error('A confirmed return applies only to reset-publish');
  switch (action) {
    case 'resume':
      if (settledMetadata !== undefined)
        return parseFigshareAdminCommand({ action: 'confirm-metadata-settlement', oid, attempt: settledMetadata });
      return parseFigshareAdminCommand({ action, oid });
    case 'reset-publish':
      return parseFigshareAdminCommand({ action: 'confirm-publication-return', oid, submittedAt: confirmedReturn });
    case 'link':
    case 'relink':
      return parseFigshareAdminCommand({ action, oid, articleId, ownerId });
    case 'bind-file':
    case 'resume-upload':
      return parseFigshareAdminCommand({ action, oid, receipt, fileId });
    default:
      throw new FigshareAdminError('invalid_input');
  }
}

export function createFigshareAdministration(
  dependencies: FigshareAdminInput,
  record: ReturnType<typeof createFigshareRecord>
) {
  const { requireFigshareAdmin, runCliRecord } = record;
  /** CLI only. Session callers supply a refreshed principal to previewFigshareAdmin. */
  async function figshareAdmin(options: FigshareAdminOptions): Promise<unknown> {
    return dependencies.work(() => runCli(options, false));
  }

  async function runCli(options: FigshareAdminOptions, legacyBindingsCounted: boolean): Promise<unknown> {
    try {
      const request = cliCommand(options);
      const reloadUser = async () => requireFigshareAdmin(await dependencies.user(options.username));
      const user = await reloadUser();
      if (request.action === 'migrate') return await migrate({ ...options, ownerId: request.ownerId });
      const commit = options.apply ? { reloadUser, auditAction: options.action } : undefined;
      const { decision, state, sourceIntent } = await runCliRecord(user, request, commit, legacyBindingsCounted);
      const { oid } = request;
      if (decision.action === 'inspect') return { oid, sourceIntent, state };
      if (decision.action === 'reconcile') {
        const candidates =
          decision.candidateId == null || !state?.create
            ? []
            : [{ articleId: decision.candidateId, title: provisionalTitle(state.create.token) }];
        return { state, candidates };
      }
      if (commit) return { oid, state, retainedLocalBytes: true };
      const link = 'ownerId' in decision ? decision : undefined;
      return {
        dryRun: true,
        oid,
        action: options.action,
        articleId: link?.articleId,
        file: 'file' in decision ? decision.file : undefined,
        publication: link?.publication,
        ownerId: link?.ownerId,
        retainedLocalBytes: true,
      };
    } catch (error) {
      if (error instanceof FigshareAdminError) throw new Error(messages[error.code]);
      throw error;
    }
  }

  async function migrate({ username, apply, ownerId, confirmedReturn, settledMetadata }: FigshareAdminOptions) {
    const store = dependencies.store();
    const storage = dependencies.records.getFigshareIntentStorage();
    const scan = storage.scanFigshareRecords?.bind(storage);
    if (!scan) throw new Error('Storage adapter cannot scan records for migration');
    // Two paged passes hold one page at a time: the first counts legacy bindings, the second migrates.
    const pages = async function* (): AsyncGenerator<RecordModel[]> {
      for (let after = ''; ;) {
        const page = await scan(after, 100);
        yield page;
        if (page.length < 100) return;
        after = page[page.length - 1].redboxOid;
      }
    };
    const counts = new Map<string, number>();
    for await (const page of pages()) {
      for (const record of page) {
        const config = dependencies.configuration(record);
        if (!config) continue;
        const id = String(getRecordField(record, config.record.articleIdPath) ?? '');
        if (id) {
          const key = `${apiNamespace(config)}:${id}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
    const report: Array<Record<string, unknown>> = [];
    for await (const page of pages())
      for (const record of page) {
        const config = dependencies.configuration(record);
        if (!config) continue;
        const id = String(getRecordField(record, config.record.articleIdPath) ?? '');
        const legacy = getRecordField(record, config.record.syncStatePath);
        if (!id && !legacy) continue;
        const duplicate = id && (counts.get(`${apiNamespace(config)}:${id}`) ?? 0) > 1;
        if (!id || duplicate) {
          checkAdminState(await store.get(record.redboxOid), record.metaMetadata.brandId, 'migrate');
          report.push({
            oid: record.redboxOid,
            articleId: id || undefined,
            status: duplicate ? 'duplicate_binding' : 'uncertain_legacy_create',
          });
          if (apply) {
            await store.assertReady();
            await store.initialise(record.redboxOid, record.metaMetadata.brandId);
            const owner = `migration:${randomUUID()}`;
            if (!(await store.claimAdministration(record.redboxOid, owner, 120000)))
              throw new Error(`Record ${record.redboxOid} has an active worker; pause processing before migration`);
            try {
              await store.change(
                record.redboxOid,
                s => {
                  s.status = 'repair_required';
                  s.waitingReason = duplicate ? 'duplicate_binding' : 'uncertain_legacy_create';
                  for (const work of Object.values(s.work)) work.dueAt = null;
                },
                owner
              );
            } finally {
              await store.release(record.redboxOid, owner);
            }
          }
          continue;
        }
        try {
          const result = await runCli(
            {
              action: 'link',
              oid: record.redboxOid,
              articleId: id,
              username,
              apply,
              ownerId,
              confirmedReturn,
              settledMetadata,
            },
            true
          );
          report.push({ oid: record.redboxOid, result });
        } catch (e) {
          report.push({
            oid: record.redboxOid,
            status: 'repair_required',
            message: e instanceof Error ? e.message : String(e),
          });
        }
      }
    return report;
  }

  return { figshareAdmin };
}
