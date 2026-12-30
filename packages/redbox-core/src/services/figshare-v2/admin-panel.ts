import { z } from 'zod';
import { figshareArticleId, figshareAdminId, type RecordCommand } from './admin-decision.js';

/** Closed wire types. Never serialize a worker document, provider response or CLI result. */
export const panelAction = z.enum([
  'inspect',
  'reconcile',
  'resume',
  'confirm-publication-return',
  'confirm-metadata-settlement',
  'link',
  'relink',
  'bind-file',
  'resume-upload',
] satisfies RecordCommand['action'][]);
const block = z
  .enum([
    'configuration_unavailable',
    'lease_active',
    'no_unresolved_create',
    'account_mismatch',
    'owner_mismatch',
    'evidence_unmet',
    'missing_sync_policy',
    'no_publication',
    'metadata_mismatch',
    'unresolved_create',
    'relink_required',
    'no_binding',
    'pending_metadata',
    'uncertain_publication',
    'active_receipts_block_relink',
    'receipt_mismatch',
    'file_identity_unknown',
    'pending_file_delete',
    'uncertain_legacy_create',
  ])
  .nullable();
export type PanelBlock = z.infer<typeof block>;
export const waitingReason = z.enum([
  'eligibility',
  'cleanup_eligibility',
  'workflow_eligibility',
  'replacement_access',
  'uploads',
  'curation',
  'newer_save',
  'newer_sync',
  'configuration_changed',
  'record_changed',
  'review',
  'manual_publication',
  'publication_confirmation',
  'uncertain_legacy_create',
  'duplicate_binding',
]);
const status = z.enum(['queued', 'running', 'waiting', 'retrying', 'synced', 'failed', 'repair_required', 'cancelled']);
const count = z.number().int().nonnegative();
const date = z.iso.datetime().nullable();
export const snapshotReference = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const receiptReference = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const fileAction = z.enum(['bind-file', 'resume-upload']);
const receipt = z.strictObject({
  receiptRef: receiptReference,
  name: z.string().nullable(),
  kind: z.enum(['hosted', 'link']),
  size: count.nullable(),
  fileId: figshareArticleId.nullable(),
  state: z.enum(['initialising', 'uploading', 'completing', 'available', 'deleting', 'removed']),
  resumeApproved: z.boolean(),
  availableActions: z.array(fileAction),
  actionBlocks: z.strictObject({ 'bind-file': block, 'resume-upload': block }),
});
export const inspectionSchema = z.strictObject({
  snapshot: snapshotReference,
  summary: z.strictObject({
    oid: z.string(),
    title: z.string().nullable(),
    hasSyncRow: z.boolean(),
    status: status.or(z.literal('no_row')).or(z.literal('configuration_error')),
    articleId: figshareArticleId.nullable(),
    ownerId: figshareAdminId.nullable(),
    ownerIdRequiredForLink: z.boolean(),
    publication: z.enum(['private', 'pending', 'published', 'unknown']),
    embargoed: z.boolean().nullable(),
    accessible: z.boolean().nullable(),
    observedAt: date,
    nextCheckAt: date,
    leaseActive: z.boolean(),
    leaseUntil: date,
    sourceIntent: z.enum(['none', 'initialising', 'queued', 'imported']),
    sourceGeneration: count.nullable(),
    blockingReason: z
      .enum([
        ...new Set([...block.unwrap().options, ...waitingReason.options]),
        'no_row',
        'interrupted_upload',
        'source_pending',
        'failed',
        'repair_required',
      ])
      .nullable(),
    nextAction: panelAction,
  }),
  publish: z
    .strictObject({
      generation: count,
      submittedAt: date,
      previousVersion: count,
      observedVersion: count.nullable(),
      outcome: z.enum(['submitted', 'accepted', 'uncertain', 'rejected', 'observed']),
      confirmationRequired: z.boolean(),
    })
    .nullable(),
  pendingMetadata: z.boolean(),
  metadata: z.strictObject({ articleId: figshareArticleId, startedAt: date, generation: count.nullable() }).nullable(),
  actionBlocks: z.strictObject({
    inspect: block,
    reconcile: block,
    resume: block,
    'confirm-publication-return': block,
    'confirm-metadata-settlement': block,
    link: block,
    relink: block,
    'bind-file': block,
    'resume-upload': block,
  }),
  availableActions: z.array(panelAction),
  receipts: z.array(receipt),
  history: z.strictObject({
    limit: count,
    corrections: z.array(
      z.strictObject({
        at: date,
        actor: z.string().nullable(),
        action: panelAction.nullable(),
        result: z.enum(['recorded', 'sync_queued', 'publication_cleared', 'article_bound']),
        correctionRef: z.string().nullable(),
        reason: z.string().nullable(),
        legacy: z.boolean(),
      })
    ),
    workerObservation: z
      .strictObject({
        observedAt: date,
        status,
        waitingReason: waitingReason.nullable(),
        errorCategory: z.enum(['repair', 'configuration_or_operation', 'permissions', 'http', 'transport']).nullable(),
      })
      .nullable(),
  }),
});
export type FigshareInspection = z.infer<typeof inspectionSchema>;
export const reconciliationSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('none') }),
  z.strictObject({ outcome: z.literal('unique'), articleId: figshareArticleId }),
  z.strictObject({ outcome: z.literal('ambiguous'), count: count.min(2) }),
]);
export type DraftReconciliation = z.infer<typeof reconciliationSchema>;

const resumeState = z.strictObject({
  status,
  syncRequested: count,
  pendingCreation: z.boolean(),
  pendingPublication: z.boolean(),
  pendingMetadata: z.boolean(),
  fileReceipts: count,
});
const previewId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const reviewTarget = {
  actor: z.string().min(1),
  target: inspectionSchema.shape.summary.pick({ oid: true, title: true, articleId: true }),
};
const resumeReview = z.strictObject({
  ...reviewTarget,
  action: z.literal('resume'),
  before: resumeState,
  after: resumeState.extend({ status: z.literal('queued') }),
  checks: z.array(z.enum(['record_access', 'sync_policy', 'account_verified'])),
  warnings: z.array(z.enum(['evidence_retained', 'repair_possible'])),
  work: z.strictObject({ kind: z.literal('sync'), increment: z.literal(1) }),
  nextStep: z.literal('await_worker'),
});
const workState = resumeState.pick({ status: true, syncRequested: true });
// OpenAPI 3.0 needs a type alongside nullable. The enum permits only a cleared operation.
const cleared = z.null().meta({ type: 'object', nullable: true, enum: [null] });
const publicationReview = z.strictObject({
  ...reviewTarget,
  action: z.literal('confirm-publication-return'),
  before: workState.extend({
    publish: inspectionSchema.shape.publish.unwrap().extend({
      submittedAt: z.iso.datetime(),
      outcome: z.enum(['submitted', 'accepted', 'uncertain', 'rejected']),
    }),
  }),
  after: workState.extend({ publish: cleared }),
  checks: z.array(
    z.enum(['record_access', 'account_verified', 'article_verified', 'no_newer_version', 'curation_unlocked'])
  ),
  warnings: z.array(z.literal('return_relies_on_confirmation')),
  work: z.strictObject({ kind: z.literal('none'), increment: z.literal(0) }),
  nextStep: z.literal('resume_separately'),
});
const settlementReview = resumeReview.extend({
  action: z.literal('confirm-metadata-settlement'),
  before: workState.extend({ metadata: inspectionSchema.shape.metadata.unwrap() }),
  after: workState.extend({ status: z.literal('queued'), metadata: cleared }),
  checks: z.array(z.enum(['record_access', 'sync_policy', 'account_verified', 'metadata_matched'])),
  warnings: z.array(z.enum(['settlement_relies_on_confirmation', 'repair_possible'])),
});
const bindingState = inspectionSchema.shape.summary
  .pick({
    status: true,
    articleId: true,
    ownerId: true,
    publication: true,
    embargoed: true,
  })
  .extend({ syncRequested: count, observeRequested: count });
const linkReview = z.strictObject({
  ...reviewTarget,
  action: z.literal('link'),
  before: bindingState,
  after: bindingState.extend({
    status: z.literal('synced'),
    articleId: figshareArticleId,
    ownerId: figshareAdminId,
    publication: z.enum(['private', 'published']),
    embargoed: z.boolean(),
  }),
  checks: z.array(z.enum(['record_access', 'account_verified', 'target_verified', 'binding_exclusive'])),
  warnings: z.array(z.enum(['binding_observation_only', 'binding_replaced'])),
  work: z.strictObject({ kind: z.literal('observe'), increment: z.union([z.literal(0), z.literal(1)]) }),
  nextStep: z.literal('await_worker'),
});
const relinkReview = linkReview.extend({ action: z.literal('relink') });
const fileState = workState.extend({
  name: z.string().nullable(),
  size: count,
  fileId: figshareArticleId,
  state: z.enum(['initialising', 'uploading']),
  resumeApproved: z.boolean(),
});
const bindReview = resumeReview.extend({
  action: z.literal('bind-file'),
  before: fileState,
  after: fileState.extend({
    status: z.literal('queued'),
    state: z.literal('available'),
    resumeApproved: z.literal(false),
  }),
  checks: z.array(
    z.enum([
      'record_access',
      'sync_policy',
      'account_verified',
      'article_verified',
      'file_id_matched',
      'file_size_matched',
      'checksum_matched',
    ])
  ),
  warnings: z.array(z.literal('repair_possible')),
});
const uploadReview = bindReview.extend({
  action: z.literal('resume-upload'),
  after: bindReview.shape.after.extend({ state: z.literal('uploading'), resumeApproved: z.literal(true) }),
  warnings: z.array(z.enum(['uploader_stop_relies_on_confirmation', 'repair_possible'])),
});
export const reviewDetails = z.discriminatedUnion('action', [
  resumeReview,
  publicationReview,
  settlementReview,
  linkReview,
  relinkReview,
  bindReview,
  uploadReview,
]);
const reviewReference = { previewId, expiresAt: z.iso.datetime() };
export const reviewSchema = z.discriminatedUnion('action', [
  resumeReview.extend(reviewReference),
  publicationReview.extend(reviewReference),
  settlementReview.extend(reviewReference),
  linkReview.extend(reviewReference),
  relinkReview.extend(reviewReference),
  bindReview.extend(reviewReference),
  uploadReview.extend(reviewReference),
]);
const applied = z.strictObject({
  state: z.literal('applied'),
  correctionRef: previewId,
  effect: z.enum(['sync_queued', 'publication_cleared', 'article_bound']),
  refresh: z.literal(true),
});
const pending = z.strictObject({ state: z.literal('pending') });
const unresolved = z.strictObject({ state: z.literal('unresolved') });
export const applySchema = z.discriminatedUnion('state', [applied, pending, unresolved]);
export const outcomeSchema = z.discriminatedUnion('state', [
  applied,
  pending,
  unresolved,
  z.strictObject({ state: z.literal('expired') }),
  z.strictObject({
    state: z.literal('rejected'),
    code: z.enum([
      'stale_snapshot',
      'lease_active',
      'missing_sync_policy',
      'metadata_mismatch',
      'unresolved_create',
      'configuration_unavailable',
      'account_mismatch',
      'owner_mismatch',
      'evidence_unmet',
      'provider_unavailable',
      'service_unavailable',
      'record_not_found',
      'forbidden_role',
      'invalid_input',
      'duplicate_binding',
      'rate_limited',
      'owner_id_required',
      'no_binding',
      'same_article',
      'relink_required',
      'pending_metadata',
      'uncertain_publication',
      'active_receipts_block_relink',
      'pending_file_delete',
      'file_identity_unknown',
      'receipt_mismatch',
      'file_descriptor_mismatch',
      'file_not_completed',
      'file_completed',
      'file_id_mismatch',
      'no_publication',
      'return_unconfirmed',
      'newer_version_visible',
      'curation_locked',
      'article_inaccessible',
      'article_mismatch',
    ]),
  }),
]);

const operation = z.enum(['publication', 'metadata', 'files', 'binding']);
const errorCategory = z.enum(['repair', 'configuration', 'provider', 'permissions']);
const cursor = z
  .string()
  .min(40)
  .max(2048)
  .regex(/^[A-Za-z0-9_-]+$/);
const summary = inspectionSchema.shape.summary;
export const queueInput = z.strictObject({
  // oxlint-disable-next-line no-control-regex -- reject controls before trimming
  query: z
    .string()
    .max(256)
    .regex(/^[\x20-\x7e\u00a0-\uffff]+$/)
    .trim()
    .min(1)
    .optional(),
  status: z.enum([...status.options, 'configuration_error', 'needs_repair']).optional(),
  operation: operation.optional(),
  publication: summary.shape.publication.optional(),
  errorCategory: errorCategory.optional(),
  cursor: cursor.optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .optional(),
});
export type QueueInput = z.infer<typeof queueInput>;
export const queueRow = summary
  .pick({
    oid: true,
    title: true,
    hasSyncRow: true,
    status: true,
    articleId: true,
    publication: true,
    observedAt: true,
  })
  .extend({
    blockingReason: z.enum([...summary.shape.blockingReason.unwrap().options, 'rejected']).nullable(),
    operation: operation.nullable(),
    errorCategory: errorCategory.nullable(),
  });
export type QueueRow = z.infer<typeof queueRow>;
export const queueSchema = z.strictObject({
  rows: z.array(queueRow).max(100),
  nextCursor: cursor.nullable(),
  partial: z
    .boolean()
    .describe(
      'Exact totals are unavailable. The scan budget can include hidden or inaccessible candidates. This flag identifies no record or match.'
    ),
  total: count.optional(),
  counts: z.strictObject({ all: count, needsRepair: count, waiting: count, synced: count }).optional(),
});
export type QueuePage = z.infer<typeof queueSchema>;
