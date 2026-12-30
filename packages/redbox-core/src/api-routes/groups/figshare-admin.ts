import { figshareArticleId, figshareAdminId } from '../../services/figshare-v2/admin-decision.js';
import {
  applySchema,
  inspectionSchema,
  outcomeSchema,
  queueInput,
  queueSchema,
  reconciliationSchema,
  reviewSchema,
} from '../../services/figshare-v2/admin-panel.js';
import { defineApiRoute } from '../define.js';
import { responseField } from '../schemas/common.js';
import { z } from '../zod-openapi.js';

const adminError = z.object({
  errors: z.array(z.object({ code: z.string(), title: z.string() })).min(1),
  meta: z.object({ correlationId: z.string() }),
});

// Keep these patterns flag-free for the OpenAPI converter. HTTP media types ignore case.
const jsonContentType = z
  .string()
  .regex(/^[aA][pP][pP][lL][iI][cC][aA][tT][iI][oO][nN]\/[jJ][sS][oO][nN](?:\s*;|$)/)
  .optional();
const empty = z.strictObject({});
const reference = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/);
export const figshareAdminSnapshotInput = z.strictObject({ snapshot: reference });
export const figshareAdminPreviewIdInput = z.strictObject({ previewId: reference });
const article = z.strictObject({ articleId: figshareArticleId, ownerId: figshareAdminId.optional() });
const file = z.strictObject({ receiptRef: reference, fileId: figshareAdminId });
const review = {
  snapshot: reference,
  // oxlint-disable-next-line no-control-regex -- reject C0 and C1 controls before trimming
  reason: z
    .string()
    .regex(/^[\x20-\x7e\u00a0-\uffff]+$/)
    .trim()
    .min(1)
    .max(400),
};

export const figshareAdminPreviewInput = z.discriminatedUnion('action', [
  z.strictObject({ ...review, action: z.literal('resume'), arguments: empty, acknowledgements: empty }),
  z.strictObject({
    ...review,
    action: z.literal('confirm-publication-return'),
    arguments: empty,
    // Only a definitive worker rejection can waive this at evidence verification.
    acknowledgements: z.strictObject({ permanentReturn: z.literal(true).optional() }),
  }),
  z.strictObject({
    ...review,
    action: z.literal('confirm-metadata-settlement'),
    arguments: empty,
    acknowledgements: z.strictObject({ workerStopped: z.literal(true), providerConfirmed: z.literal(true) }),
  }),
  z.strictObject({ ...review, action: z.literal('link'), arguments: article, acknowledgements: empty }),
  z.strictObject({
    ...review,
    action: z.literal('relink'),
    arguments: article,
    acknowledgements: z.strictObject({ changeBinding: z.literal(true) }),
  }),
  z.strictObject({ ...review, action: z.literal('bind-file'), arguments: file, acknowledgements: empty }),
  z.strictObject({
    ...review,
    action: z.literal('resume-upload'),
    arguments: file,
    acknowledgements: z.strictObject({ uploaderStopped: z.literal(true) }),
  }),
]);
export type FigshareAdminPreviewInput = z.infer<typeof figshareAdminPreviewInput>;

const brandParams = z.strictObject({ branding: z.string().min(1), portal: z.string().min(1) });
const recordParams = brandParams.extend({
  // oxlint-disable-next-line no-control-regex -- reject C0 and C1 controls in decoded OIDs
  oid: z
    .string()
    .min(1)
    .max(256)
    .regex(/^(?!.*[\s/\\])[\x20-\x7e\u00a0-\uffff]+$/),
});

const results = {
  queue: queueSchema,
  inspect: inspectionSchema,
  reconcile: reconciliationSchema,
  preview: reviewSchema,
  apply: applySchema,
  outcome: outcomeSchema,
};

const guidance = {
  queue:
    'Search by exact OID, exact article ID or redacted title substring. Pages follow OID order (default 25, maximum 100). partial means exact totals are unavailable, even on an empty or final page. Only nextCursor indicates continuation. Pass it as cursor with the same user, brand, filters and limit until null.',
  inspect:
    'Read the saved record and local sync evidence without contacting Figshare. Use the returned snapshot and receipt references for this inspection only. Each receipt includes resumeApproved. An approved upload with queued sync is awaiting the worker. History covers up to 50 recent corrections.',
  reconcile:
    'Send the inspection snapshot to check the original draft with Figshare. Only a unique match returns an article ID. No result authorises a new draft. Resume is a separate correction.',
  preview:
    'Send the snapshot, action, arguments, acknowledgements and restricted reason. Review the checks, before and after values, warnings, work and next step. The ten-minute preview queues no work and holds no lease.',
  apply:
    'Send only the reviewed previewId. The server rechecks permissions and evidence under a record lease before committing a local correction. An applied effect does not confirm publication. For pending, unresolved or a lost reply, check Outcome with the same ID before any further action.',
  outcome:
    'Send only the original previewId as the same operator on the same record. Lookup never resubmits work. Check pending again later. Refresh after applied, rejected or expired. Investigate unresolved against correction history before any retry.',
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
    controller: 'webservice/FigshareAdminController',
    action,
    csrf: true,
    policy: ['noCache', 'brandingAndPortal', 'browserActor', 'brandActor', 'checkAuth'],
    security: [{ sessionAuth: [] }],
    extensions: { 'x-redbox-roles': ['Admin'] },
    tags: ['Figshare administration'],
    summary,
    description: [
      'Requires figsharePublishing.administrationEnabled, a brand Admin browser session and current record view and edit rights. Send X-CSRF-Token on every POST. Responses are private, no-store.',
      guidance[action],
      'See the [Figshare administration API](https://github.com/redbox-mint/redbox-portal/wiki/Figshare-Administration-API) for error codes and recovery.',
    ].join(' '),
    request: {
      params: queue ? brandParams : recordParams,
      query: queue ? queueInput : empty,
      ...(body
        ? {
            headers: z.object({ 'content-type': jsonContentType }),
            body: { required: true, content: { 'application/json': { schema: body } } },
          }
        : {}),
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
