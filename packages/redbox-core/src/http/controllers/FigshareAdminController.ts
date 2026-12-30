import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle.js';
import type { BrandingModel } from '../../model/storage/BrandingModel.js';
import type { createFigshareProvider } from '../../integrations/figshare/provider.js';
import { defineController } from '../controllers.js';
import { requestContext } from '../context.js';
import { resolvedRequestContract } from '../fastify/validation.js';
import { sendSerializedJson } from '../fastify/responses.js';
import {
  figshareAdminPreviewIdInput,
  figshareAdminPreviewInput,
  figshareAdminSnapshotInput,
} from '../../api-routes/groups/figshare-admin.js';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision.js';
import { outcomeSchema } from '../../services/figshare-v2/admin-panel.js';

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

function isAdminFailure(code: string): code is keyof typeof failures {
  return Object.hasOwn(failures, code);
}

const actions = ['queue', 'inspect', 'reconcile', 'preview', 'apply', 'outcome'] as const;
interface Input {
  service(): ReturnType<typeof createFigshareProvider>['administration'];
  brand(id: string): BrandingModel | undefined;
  translate(brand: string, key: string, language?: string): string;
  enabled(name: string): boolean;
}

export class FigshareAdminController {
  constructor(private readonly input: Input) {}
  queue(request: FastifyRequest, reply: FastifyReply) {
    return this.run('queue', request, reply);
  }
  inspect(request: FastifyRequest, reply: FastifyReply) {
    return this.run('inspect', request, reply);
  }
  reconcile(request: FastifyRequest, reply: FastifyReply) {
    return this.run('reconcile', request, reply);
  }
  preview(request: FastifyRequest, reply: FastifyReply) {
    return this.run('preview', request, reply);
  }
  apply(request: FastifyRequest, reply: FastifyReply) {
    return this.run('apply', request, reply);
  }
  outcome(request: FastifyRequest, reply: FastifyReply) {
    return this.run('outcome', request, reply);
  }

  private async run(action: (typeof actions)[number], request: FastifyRequest, reply: FastifyReply) {
    const { brand, actor } = requestContext(request);
    const headers = { 'Cache-Control': 'private, no-store' };
    const fail = (code: keyof typeof failures) => {
      const [status, key] = failures[code];
      const correlationId = RequestChronicleHelper.existing(request)?.requestId ?? randomUUID();
      const title = this.input.translate(brand.name ?? '', key, request.session?.get('langCode'));
      return sendSerializedJson(request, reply, {
        status,
        headers: { ...headers, 'X-Correlation-ID': correlationId },
        json: JSON.stringify({ errors: [{ code, title }], meta: { correlationId } }),
      });
    };
    try {
      if (!brand.name || !this.input.enabled(brand.name)) return reply.code(404).send();
      if (
        !actor?.id ||
        request.headers.authorization !== undefined ||
        request.session?.get('passport')?.user !== actor.id
      )
        return fail('unauthenticated');
      const current = this.input.brand(brand.id);
      if (!current || current.id !== brand.id) return fail('forbidden_role');
      const {
        currentFigshareAdmin,
        listFigshareQueue,
        inspectFigshareAdmin,
        reconcileFigshareDraft,
        reviewFigshareAdmin,
        applyFigshareAdmin,
        figshareAdminOutcome,
        webCorrections,
      } = this.input.service();
      const principal = await currentFigshareAdmin(actor.id, current);
      if (!principal) return fail('unauthenticated');
      // Parse raw values to reject undeclared properties before projecting the reviewed command.
      const spec = resolvedRequestContract(request).request;
      const params = spec?.params?.safeParse(request.params);
      const parsedQuery = spec?.query?.safeParse(request.query);
      const body = request.body;
      if (
        !params?.success ||
        !parsedQuery?.success ||
        (request.method === 'POST' && !spec?.body?.content['application/json']?.schema?.safeParse(body).success)
      )
        return fail('invalid_input');
      const oid = String((request.params as { oid?: string }).oid ?? '');
      const query = parsedQuery.data;
      let data: unknown;
      switch (action) {
        case 'queue':
          data = await listFigshareQueue(principal, query);
          break;
        case 'inspect':
          data = await inspectFigshareAdmin(principal, oid);
          break;
        case 'reconcile':
          data = await reconcileFigshareDraft(principal, oid, figshareAdminSnapshotInput.parse(body).snapshot);
          break;
        case 'preview':
          data = await reviewFigshareAdmin(principal, oid, figshareAdminPreviewInput.parse(body));
          break;
        case 'apply':
        case 'outcome': {
          const { previewId } = figshareAdminPreviewIdInput.parse(body);
          const result =
            action === 'apply'
              ? await applyFigshareAdmin(principal, oid, previewId, webCorrections)
              : await figshareAdminOutcome(principal, oid, previewId);
          if (action === 'apply') {
            if (result.state === 'expired') return fail('preview_expired');
            if (result.state === 'rejected') throw new FigshareAdminError(result.code);
          }
          data = outcomeSchema.parse(result.state === 'applied' ? { ...result, refresh: true } : result);
          break;
        }
      }

      return sendSerializedJson(request, reply, { status: 200, headers, json: JSON.stringify({ data, meta: {} }) });
    } catch (error) {
      if (error instanceof FigshareAdminError && isAdminFailure(error.code)) return fail(error.code);
      request.log.error('FIGSHARE_ADMIN_UNAVAILABLE');
      return fail('service_unavailable');
    }
  }
}
export const figshareAdminController = defineController({
  name: 'webservice/FigshareAdminController',
  actions,
  create: (input: Input) => new FigshareAdminController(input),
});
