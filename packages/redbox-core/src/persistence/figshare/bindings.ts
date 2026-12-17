import type { JsonValue } from '../types';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel';
import { canonicalArticleId, invalidArticleReason } from '../../services/figshare-v2/binding-identity';
import { FigshareBindingConflict } from '../../services/figshare-v2/sync-store';

// Sails and core may have different MongoDB drivers. Only the two binding indexes prove a conflict.
export function bindingDuplicate(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 11000 || !('keyPattern' in error))
    return false;
  const keys = error.keyPattern;
  return (
    keys &&
    typeof keys === 'object' &&
    Object.keys(keys).length === 2 &&
    (('namespaceKey' in keys && 'articleKey' in keys) || ('namespace' in keys && 'articleId' in keys))
  );
}

export function blockedBinding(duplicate = false) {
  const now = new Date().toISOString();
  return {
    bindingConflict: true,
    status: 'repair_required' as const,
    waitingReason: duplicate ? 'duplicate_binding' : 'invalid_article_id',
    error: {
      category: 'repair',
      message: duplicate ? new FigshareBindingConflict().message : invalidArticleReason,
      count: 1,
      firstAt: now,
      lastAt: now,
      terminal: true,
    },
  };
}

/** Present safe historical numbers to the worker and admin as canonical strings. */
export function readState<T extends FigshareSyncModel | null>(row: T): T {
  if (row?.articleId != null) row.articleId = canonicalArticleId(row.articleId) ?? row.articleId;
  if (row?.binding?.articleId != null)
    row.binding.articleId = canonicalArticleId(row.binding.articleId) ?? row.binding.articleId;
  return row;
}

/** Restore the exact BSON values for unchanged IDs, including the admin's full-document CAS. */
export function storedState(row: FigshareSyncModel, original: FigshareSyncModel | null) {
  if (!original) return row;
  const stored = { ...row };
  if (row.articleId && canonicalArticleId(original.articleId) === row.articleId) stored.articleId = original.articleId;
  if (row.binding?.articleId && canonicalArticleId(original.binding?.articleId) === row.binding.articleId)
    stored.binding = { ...row.binding, articleId: original.binding?.articleId };
  return stored;
}
export const usable = { bindingConflict: { $ne: true } };
export const unindexed: Record<string, JsonValue> = {
  namespaceKey: null,
  bindingConflict: null,
  $or: [{ articleId: { $exists: true } }, { 'binding.articleId': { $exists: true } }],
};
export const conflictMessage =
  'Figshare binding conflict. Processing blocked. Inspect figsharesync rows with bindingConflict=true and reconcile under a maintenance pause.';
