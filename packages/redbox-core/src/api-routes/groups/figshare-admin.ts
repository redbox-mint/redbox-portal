import { figshareArticleId, figshareAdminId } from '../../services/figshare-v2/admin-decision';
import { applySchema, inspectionSchema, outcomeSchema, queueInput, queueSchema, reconciliationSchema, reviewSchema } from '../../services/figshare-v2/admin-panel';
import { defineApiRoute } from '../define';
import { responseField } from '../schemas/common';
import { z } from '../zod-openapi';

const adminError = z.object({
  errors: z.array(z.object({ code: z.string(), title: z.string() })).min(1),
  meta: z.object({ correlationId: z.string() }),
});

// Keep these patterns flag-free for the OpenAPI converter. HTTP media types ignore case.
const jsonContentType = z.string().regex(/^[aA][pP][pP][lL][iI][cC][aA][tT][iI][oO][nN]\/[jJ][sS][oO][nN](?:\s*;|$)/).optional();
const empty = z.strictObject({});
const reference = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
export const figshareAdminSnapshotInput = z.strictObject({ snapshot: reference });
export const figshareAdminPreviewIdInput = z.strictObject({ previewId: reference });
const article = z.strictObject({ articleId: figshareArticleId, ownerId: figshareAdminId.optional() });
const file = z.strictObject({ receiptRef: reference, fileId: figshareAdminId });
const review = {
  snapshot: reference,
  // oxlint-disable-next-line no-control-regex -- reject C0 and C1 controls before trimming
  reason: z.string().regex(/^[^\x00-\x1f\x7f-\x9f]+$/).trim().min(1).max(400),
};

export const figshareAdminPreviewInput = z.discriminatedUnion('action', [
  z.strictObject({ ...review, action: z.literal('resume'), arguments: empty, acknowledgements: empty }),
  z.strictObject({ ...review, action: z.literal('confirm-publication-return'), arguments: empty,
    // Only a definitive worker rejection can waive this at evidence verification.
    acknowledgements: z.strictObject({ permanentReturn: z.literal(true).optional() }) }),
  z.strictObject({ ...review, action: z.literal('confirm-metadata-settlement'), arguments: empty,
    acknowledgements: z.strictObject({ workerStopped: z.literal(true), providerConfirmed: z.literal(true) }) }),
  z.strictObject({ ...review, action: z.literal('link'), arguments: article, acknowledgements: empty }),
  z.strictObject({ ...review, action: z.literal('relink'), arguments: article,
    acknowledgements: z.strictObject({ changeBinding: z.literal(true) }) }),
  z.strictObject({ ...review, action: z.literal('bind-file'), arguments: file, acknowledgements: empty }),
  z.strictObject({ ...review, action: z.literal('resume-upload'), arguments: file,
    acknowledgements: z.strictObject({ uploaderStopped: z.literal(true) }) }),
]);
export type FigshareAdminPreviewInput = z.infer<typeof figshareAdminPreviewInput>;

const brandParams = z.strictObject({ branding: z.string().min(1), portal: z.string().min(1) });
const recordParams = brandParams.extend({
  // oxlint-disable-next-line no-control-regex -- reject C0 and C1 controls in decoded OIDs
  oid: z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f-\x9f\s/\\]+$/)
});

const results = {
  queue: queueSchema, inspect: inspectionSchema, reconcile: reconciliationSchema,
  preview: reviewSchema, apply: applySchema, outcome: outcomeSchema
};

function recordRoute(action: keyof typeof results, suffix: string, summary: string, body?: z.ZodType) {
  const queue = action === 'queue';
  const responses: Record<number, ReturnType<typeof responseField>> = {};
  responses[200] = responseField(z.object({ data: results[action], meta: z.object({}) }), summary);
  if (action === 'reconcile' || action === 'preview' || action === 'apply') {
    responses[409] = responseField(adminError, 'Stale snapshot, active lease or expired review');
    responses[422] = responseField(adminError, 'Required evidence could not be verified');
  }
  if (action === 'preview' || action === 'apply')
    responses[429] = responseField(adminError, 'Figshare request limit reached');
  return defineApiRoute({
    method: body ? 'post' : 'get',
    path: '/:branding/:portal/api/figshare-admin/records' + (queue ? '' : '/:oid' + suffix),
    controller: 'webservice/FigshareAdminController', action,
    // Sails' global CSRF hook runs before policies. figshareAdminSession spends the
    // same session token after the disabled-brand 404 and before any account lookup.
    csrf: false,
    security: [{ sessionAuth: [] }],
    extensions: { 'x-redbox-roles': ['Admin'] },
    tags: ['Figshare administration'], summary,
    description: 'Brand Admin browser session and current record view and edit rights required. All POSTs require a session CSRF header. Responses are no-store.',
    request: {
      strictInput: true,
      params: queue ? brandParams : recordParams,
      query: queue ? queueInput : empty,
      ...(body ? {
        headers: z.object({ 'content-type': jsonContentType }),
        body: { required: true, content: { 'application/json': { schema: body } } },
      } : {}),
    },
    includeDefaultResponses: false,
    responses: {
      ...responses,
      400: responseField(adminError, 'Invalid input'),
      401: responseField(adminError, 'Authenticated session required'),
      403: responseField(adminError, 'Brand Admin role or CSRF verification failed'),
      404: responseField(adminError, 'Inaccessible record. Disabled routes return the normal missing-route response.'),
      503: responseField(adminError, 'Operation unavailable'),
    },
  });
}

export const figshareAdminApiRoutes = [
  recordRoute('queue', '', 'List authorised local Figshare synchronisation records'),
  recordRoute('inspect', '', 'Inspect local Figshare synchronisation'),
  recordRoute('reconcile', '/reconcile', 'Reconcile draft evidence', figshareAdminSnapshotInput),
  recordRoute('preview', '/previews', 'Review a Figshare correction', figshareAdminPreviewInput),
  recordRoute('apply', '/apply', 'Apply a reviewed correction', figshareAdminPreviewIdInput),
  recordRoute('outcome', '/outcome', 'Look up a reviewed correction outcome', figshareAdminPreviewIdInput),
];
