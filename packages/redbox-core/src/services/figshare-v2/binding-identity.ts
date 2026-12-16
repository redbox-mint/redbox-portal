import type { Document } from 'mongodb';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel';

export const articleIdPattern = /^[1-9][0-9]{0,15}$/;
export const invalidArticleReason = 'Figshare article ID must be a positive safe integer without leading zeros. Reconcile the stored reference before processing.';

/** BSON values may come from the portal's separate driver. Never coerce Decimal128 or arbitrary objects. */
export function canonicalArticleId(value: unknown): string | null {
  if (value && typeof value === 'object' && '_bsontype' in value) {
    if (!['Int32', 'Long', 'Double'].includes(String(value._bsontype))) return null;
    value = String(value);
  }
  if (typeof value === 'string' && !articleIdPattern.test(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  return Number.isSafeInteger(Number(value)) && Number(value) > 0 ? String(value) : null;
}

/** Padded IDs reserve an identity for conflict detection but cannot authorise an operation. */
export function reservedFigshareId(value: unknown) {
  return canonicalArticleId(typeof value === 'string' ? value.replace(/^0+/, '') : value);
}

export function invalidLegacyArticle(value: unknown) {
  return value != null && value !== '' && !canonicalArticleId(value);
}

/** Preserve the configured URL for requests. Only the database identity uses this spelling. */
export function canonicalNamespace(baseUrl: string | undefined) {
  const url = baseUrl && URL.parse(baseUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password)
    return null;
  return url.href.replace(/\/+$/, '');
}

type BindingKeys = Pick<FigshareSyncModel, 'namespaceKey' | 'articleKey' | 'bindingConflict'>;
export function bindingKeys(row: FigshareSyncModel): BindingKeys {
  const ids = [row.articleId, row.binding?.articleId].filter(id => id != null);
  if (!ids.length) return {};
  const namespaceKey = canonicalNamespace(row.namespace ?? row.binding?.namespace);
  if (!namespaceKey || (row.binding && canonicalNamespace(row.binding.namespace) !== namespaceKey))
    return { bindingConflict: true };
  const keys = ids.map(reservedFigshareId);
  const articleKey = keys[0];
  if (!articleKey || keys.some(key => key !== articleKey)) return { namespaceKey, bindingConflict: true };
  if (ids.some(id => !canonicalArticleId(id))) return { namespaceKey, articleKey, bindingConflict: true };
  return { namespaceKey, articleKey };
}

export function figshareArticleValues(articleId: string) {
  if (canonicalArticleId(articleId) !== articleId) throw new Error(invalidArticleReason);
  return [articleId, Number(articleId)];
}

/** Only canonical strings and safe integral BSON numbers establish a known identity.
 * Ignore missing, null and empty legacy fields. Scope ambiguous values before limiting the read.
 */
export function figshareArticleReference(path: string, articleId: string, namespace?: string): Document {
  const value = '$' + path;
  const type = { $type: value };
  return { $or: [
    { [path]: { $in: figshareArticleValues(articleId), $type: ['string', 'int', 'long', 'double'] } },
    { ...(namespace ? { namespaceKey: { $in: [namespace, null] } } : {}),
      $expr: { $switch: {
        branches: [
          { case: { $in: [type, ['missing', 'null']] }, then: false },
          { case: { $eq: [type, 'string'] }, then: { $and: [
            { $ne: [value, ''] }, { $or: [
              { $not: [{ $regexMatch: { input: value, regex: '^[1-9][0-9]{0,15}\\z' } }] },
              { $gt: [{ $convert: { input: value, to: 'long', onError: null } }, Number.MAX_SAFE_INTEGER] }
            ] }
          ] } },
          { case: { $in: [type, ['int', 'long', 'double']] }, then: { $or: [
            { $lt: [value, 1] }, { $gt: [value, Number.MAX_SAFE_INTEGER] }, { $ne: [value, { $trunc: value }] }
          ] } }
        ],
        default: true
      } }
    }
  ] };
}
