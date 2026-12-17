import { randomUUID } from 'node:crypto';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle';
import { Controllers } from '../../CoreController';
import { ApiVersion } from '../../model/api/APIVersions';

const failures = {
  invalid_input: [400, 'figshare-admin-error-invalid-input'],
  unauthenticated: [401, 'figshare-admin-error-session-expired'],
  csrf_invalid: [403, 'figshare-admin-error-csrf'],
  forbidden_role: [403, 'figshare-admin-error-forbidden'],
  record_not_found: [404, 'figshare-admin-error-not-found'],
  stale_snapshot: [409, 'figshare-admin-error-stale'],
  lease_active: [409, 'figshare-admin-block-lease-active'],
  preview_expired: [409, 'figshare-admin-error-preview-expired'],
  missing_sync_policy: [422, 'figshare-admin-block-missing-sync-policy'],
  metadata_mismatch: [422, 'figshare-admin-block-metadata-mismatch'],
  unresolved_create: [422, 'figshare-admin-block-uncertain-legacy-create'],
  evidence_unmet: [422, 'figshare-admin-error-evidence-unmet'],
  account_mismatch: [422, 'figshare-admin-block-account-mismatch'],
  owner_mismatch: [422, 'figshare-admin-error-owner-account'],
  owner_id_required: [422, 'figshare-admin-block-owner-required'],
  no_binding: [422, 'figshare-admin-block-no-binding'],
  same_article: [422, 'figshare-admin-error-same-article'],
  relink_required: [422, 'figshare-admin-block-relink-required'],
  pending_metadata: [422, 'figshare-admin-block-pending-metadata'],
  uncertain_publication: [422, 'figshare-admin-block-uncertain-publication'],
  active_receipts_block_relink: [422, 'figshare-admin-block-active-receipts-block-relink'],
  pending_file_delete: [422, 'figshare-admin-block-pending-file-delete'],
  file_identity_unknown: [422, 'figshare-admin-block-file-identity-unknown'],
  receipt_mismatch: [422, 'figshare-admin-block-receipt-mismatch'],
  file_descriptor_mismatch: [422, 'figshare-admin-block-file-mismatch'],
  file_id_mismatch: [422, 'figshare-admin-block-file-id-mismatch'],
  file_not_completed: [422, 'figshare-admin-block-file-not-completed'],
  file_completed: [422, 'figshare-admin-block-file-completed'],
  duplicate_binding: [422, 'figshare-admin-block-duplicate-binding'],
  article_inaccessible: [422, 'figshare-admin-error-inaccessible'],
  article_mismatch: [422, 'figshare-admin-error-article-mismatch'],
  no_publication: [422, 'figshare-admin-block-no-publication'],
  return_unconfirmed: [422, 'figshare-admin-error-return-unconfirmed'],
  newer_version_visible: [422, 'figshare-admin-error-newer-version-visible'],
  curation_locked: [422, 'figshare-admin-block-curation'],
  rate_limited: [429, 'figshare-admin-error-rate-limited'],
  configuration_unavailable: [503, 'figshare-admin-block-config-unavailable'],
  provider_unavailable: [503, 'figshare-admin-error-provider-unavailable'],
  action_unavailable: [503, 'figshare-admin-error-action-unavailable'],
  service_unavailable: [503, 'figshare-admin-error-unavailable'],
} as const;

export function isAdminFailure(code: string): code is keyof typeof failures {
  return Object.hasOwn(failures, code);
}

/** The reference an administrator quotes to support. Reuse the request's chronicle ID when one exists. */
export function figshareAdminCorrelationId(req: Sails.Req): string {
  return RequestChronicleHelper.existing(req)?.requestId ?? randomUUID();
}

/** Policies and actions share the portal envelope. Never serialize Zod issues or upstream exceptions. */
class FigshareAdminErrors extends Controllers.Core.Controller {
  // This new surface always uses the translated v2 error envelope, including for unversioned clients.
  protected override getApiVersion() { return ApiVersion.VERSION_2_0; }

  send(req: Sails.Req, res: Sails.Res, code: keyof typeof failures, correlationId = figshareAdminCorrelationId(req)) {
    const [status, title] = failures[code];
    return this.sendResp(req, res, {
      status, displayErrors: [{ code, title }], meta: { correlationId },
      headers: { 'Cache-Control': 'private, no-store', 'X-Correlation-ID': correlationId },
    });
  }
}

export const figshareAdminErrors = new FigshareAdminErrors();
