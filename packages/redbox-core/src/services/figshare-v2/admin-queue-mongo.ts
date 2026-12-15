import { escapeRegExp } from 'lodash';
import type { Collection, Document } from 'mongodb';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel';
import { recordMongoPermissions } from '../../record-graphql/mongo';
import { figshareAdminId } from './admin-decision';
import type { QueueInput } from './admin-panel';
import type { RecordModel, UserModel } from './types';

export interface QueueRead {
  brand: BrandingModel;
  user: UserModel;
  after: string;
  filters: QueueInput;
  exactOnly?: boolean;
  configurationError?: boolean;
}

export interface QueueCandidate {
  record: RecordModel;
  state: FigshareSyncModel | null;
}

export const publicationWaits = ['manual_publication', 'review', 'curation', 'publication_confirmation'];
const ready = { 'record.figshareSyncIntent.pending': true, 'record.figshareSyncIntent.readiness': 'ready' };

// Reduce sparse searches before transferring documents. Leave precedence,
// imported generations and redaction to the same projection used by inspection.
function candidateFilters({ filters, configurationError }: QueueRead): Document[] {
  const { status, operation, publication, errorCategory } = filters;
  const clauses: Document[] = [];
  if (publication) clauses.push({ 'state.publication': publication === 'unknown' ? { $in: [null, 'unknown'] } : publication });
  const repair = { $or: [{ 'state.status': { $in: ['repair_required', 'failed'] } }, { 'state.error.terminal': true }] };
  if (status === 'queued') clauses.push({ $or: [ready, { 'state.status': 'queued' }] });
  else if (status === 'needs_repair' || status === 'failed' || status === 'repair_required') {
    if (!configurationError) clauses.push(repair);
  } else if (status && status !== 'configuration_error') clauses.push({ 'state.status': status });
  if (errorCategory === 'repair') clauses.push(repair);
  if (errorCategory === 'permissions') clauses.push({ 'state.error.category': { $in: ['http:401', 'http:403'] } });
  if (errorCategory === 'provider') clauses.push({ 'state.error.category': /^http:/ });
  if (errorCategory === 'configuration' && !configurationError)
    clauses.push({ 'state.error.category': 'configuration_or_operation' });
  if (operation === 'metadata') clauses.push({ 'state.pendingMetadata': { $ne: null } });
  if (operation === 'files') clauses.push({ $or: [{ 'state.receipts.0': { $exists: true } }, { 'state.waitingReason': 'uploads' }] });
  if (operation === 'binding') clauses.push({ $or: [{ 'state.create': { $ne: null } },
    { 'state.waitingReason': { $in: ['duplicate_binding', 'uncertain_legacy_create'] } }] });
  if (operation === 'publication') clauses.push({ $or: [{ 'state.publish': { $ne: null } },
    { 'state.waitingReason': { $in: publicationWaits } }] });
  return clauses;
}

// Resolve exact IDs independently of the optional title scan. Combine only
// OIDs so a record matching several branches has one immutable position.
function numericCandidates(request: QueueRead, table: string, query: string, access: Document): Document[] {
  const { brand, after, exactOnly } = request;
  const scope = { 'metaMetadata.brandId': brand.id };
  const oid = { $type: 'string', $gt: after };
  const project = { $project: { _id: 0, redboxOid: 1 } };
  return [
    { $match: { ...scope, redboxOid: { ...oid, $eq: query } } },
    project,
    // The binding is authoritative even on older rows without the denormalised
    // uniqueness fields. The same article number can exist in several namespaces.
    { $unionWith: { coll: 'figsharesync', pipeline: [
      { $match: { brandId: brand.id, 'binding.articleId': query, oid } },
      { $project: { _id: 0, redboxOid: '$oid' } }
    ] } },
    ...(exactOnly ? [] : [{ $unionWith: { coll: table, pipeline: [
      { $match: { ...scope, redboxOid: oid, 'metadata.title': new RegExp(escapeRegExp(query), 'i') } },
      project
    ] } }]),
    { $group: { _id: '$redboxOid' } },
    { $sort: { _id: 1 } },
    { $lookup: { from: table, localField: '_id', foreignField: 'redboxOid',
      pipeline: [{ $match: { ...scope, ...access } }], as: 'record' } },
    { $unwind: '$record' },
    { $unset: '_id' }
  ];
}

/** One source document per immutable sort key. The edit predicate includes
 * canonical brand-role grants and legacy flat ACLs. Never limit before it. */
export function queuePipeline(request: QueueRead, table = 'record'): Document[] {
  const { brand, user, after, filters: { query }, exactOnly } = request;
  const access = recordMongoPermissions({ brand, user, roles: user.roles }, true);
  const scope = { 'metaMetadata.brandId': brand.id, redboxOid: { $type: 'string', $gt: after }, ...access };
  const terms: Document[] = query ? [{ redboxOid: query }] : [];
  if (query && !exactOnly) terms.push({ 'metadata.title': new RegExp(escapeRegExp(query), 'i') });
  const candidates = query && figshareAdminId.safeParse(query).success ? numericCandidates(request, table, query, access) : [
    { $match: scope },
    ...(query ? [{ $match: { $or: terms } }] : []),
    { $sort: { redboxOid: 1 } },
    { $project: { _id: 0, record: '$$ROOT' } }
  ];
  const membership = [
    { 'state.brandId': brand.id },
    { state: null, $or: [ready, ...(query ? [{ 'record.redboxOid': query }] : [])] }
  ];
  return [
    ...candidates,
    { $lookup: { from: 'figsharesync', localField: 'record.redboxOid', foreignField: 'oid', as: 'sync' } },
    { $project: { record: 1, state: { $ifNull: [{ $first: '$sync' }, null] } } },
    { $match: { $or: membership } },
    ...candidateFilters(request).map($match => ({ $match })),
    { $unset: 'record._id' }
  ];
}

export async function mongoQueueRecords(collection: Collection, request: QueueRead): Promise<AsyncIterable<QueueCandidate>> {
  const cursor = collection.aggregate<QueueCandidate>(queuePipeline(request, collection.collectionName), {
    collation: { locale: 'simple' }, batchSize: 100, maxTimeMS: 5000, allowDiskUse: false
  });
  // Start the lazy query here so a failed title search can fall back to exact IDs.
  try {
    await cursor.hasNext();
    return cursor;
  } catch (error) {
    await cursor.close();
    throw error;
  }
}
