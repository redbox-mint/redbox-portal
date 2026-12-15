import { z } from 'zod';
import { figshareAdminId, type FigshareAdminAction } from './admin-decision';

/** Closed wire types. Never serialize a worker document, provider response or CLI result. */
export const panelAction = z.enum([
  'inspect', 'reconcile', 'resume', 'confirm-publication-return', 'confirm-metadata-settlement',
  'link', 'relink', 'bind-file', 'resume-upload', 'migrate'
] satisfies FigshareAdminAction[]);
const block = z.enum([
  'configuration_unavailable', 'lease_active', 'no_unresolved_create', 'account_mismatch', 'owner_mismatch',
  'evidence_unmet', 'missing_sync_policy', 'no_publication', 'metadata_mismatch', 'unresolved_create',
  'relink_required', 'no_binding', 'pending_metadata', 'uncertain_publication', 'active_receipts_block_relink',
  'receipt_mismatch', 'pending_file_delete', 'migration_disabled', 'uncertain_legacy_create'
]).nullable();
export type PanelBlock = z.infer<typeof block>;
export const waitingReason = z.enum([
  'eligibility', 'cleanup_eligibility', 'workflow_eligibility', 'replacement_access', 'uploads', 'curation',
  'newer_save', 'newer_sync', 'configuration_changed', 'record_changed', 'review', 'manual_publication',
  'publication_confirmation', 'uncertain_legacy_create', 'duplicate_binding'
]);
const status = z.enum(['queued', 'running', 'waiting', 'retrying', 'synced', 'failed', 'repair_required', 'cancelled']);
const count = z.number().int().nonnegative();
const date = z.iso.datetime().nullable();
export const snapshotReference = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const receiptReference = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const receipt = z.strictObject({
  receiptRef: receiptReference, name: z.string().nullable(), kind: z.enum(['hosted', 'link']),
  size: count.nullable(), fileId: figshareAdminId.nullable(),
  state: z.enum(['initialising', 'uploading', 'completing', 'available', 'deleting', 'removed']),
  actionBlocks: z.strictObject({ 'bind-file': block, 'resume-upload': block })
});
export const inspectionSchema = z.strictObject({
  snapshot: snapshotReference,
  summary: z.strictObject({
    oid: z.string(), title: z.string().nullable(), hasSyncRow: z.boolean(),
    status: status.or(z.literal('no_row')).or(z.literal('configuration_error')),
    articleId: figshareAdminId.nullable(), ownerId: figshareAdminId.nullable(),
    publication: z.enum(['private', 'pending', 'published', 'unknown']),
    embargoed: z.boolean().nullable(), accessible: z.boolean().nullable(),
    observedAt: date, nextCheckAt: date, leaseActive: z.boolean(), leaseUntil: date,
    sourceIntent: z.enum(['none', 'initialising', 'queued', 'imported']), sourceGeneration: count.nullable(),
    blockingReason: z.enum([...new Set([...block.unwrap().options, ...waitingReason.options]),
      'no_row', 'interrupted_upload', 'source_pending', 'failed', 'repair_required']).nullable(),
    nextAction: panelAction
  }),
  publish: z.strictObject({
    generation: count, submittedAt: date, previousVersion: count, observedVersion: count.nullable(),
    outcome: z.enum(['submitted', 'accepted', 'uncertain', 'rejected', 'observed'])
  }).nullable(),
  pendingMetadata: z.boolean(),
  actionBlocks: z.strictObject({
    inspect: block, reconcile: block, resume: block, 'confirm-publication-return': block,
    'confirm-metadata-settlement': block, link: block, relink: block, 'bind-file': block,
    'resume-upload': block, migrate: block
  }),
  availableActions: z.array(panelAction),
  receipts: z.array(receipt),
  history: z.strictObject({
    limit: count,
    corrections: z.array(z.strictObject({
      at: date, actor: z.string().nullable(), action: panelAction.nullable(),
      result: z.enum(['recorded', 'sync_queued', 'publication_cleared', 'article_bound']),
      correctionRef: z.string().nullable(), reason: z.string().nullable(), legacy: z.boolean()
    })),
    workerObservation: z.strictObject({
      observedAt: date, status, waitingReason: waitingReason.nullable(),
      errorCategory: z.enum(['repair', 'configuration_or_operation', 'http', 'transport']).nullable()
    }).nullable()
  })
});
export type FigshareInspection = z.infer<typeof inspectionSchema>;
export const reconciliationSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('none') }),
  z.strictObject({ outcome: z.literal('unique'), articleId: figshareAdminId }),
  z.strictObject({ outcome: z.literal('ambiguous'), count: count.min(2) })
]);
export type DraftReconciliation = z.infer<typeof reconciliationSchema>;
