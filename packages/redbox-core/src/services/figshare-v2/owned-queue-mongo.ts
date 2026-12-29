import { escapeRegExp } from 'lodash';
import type { Collection, Document } from 'mongodb';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel';
import { recordMongoPermissions } from '../../record-graphql/mongo';
import { FigshareAdminError } from './admin-decision';
import { canonicalArticleId, figshareArticleValues } from './binding-identity';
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
  scanBoundary?: true;
}

export class QueueBoundaryUnavailable extends FigshareAdminError {
  constructor() { super('service_unavailable'); }
}

export const publicationWaits = ['manual_publication', 'review', 'curation', 'publication_confirmation'];
const ready = { 'record.figshareSyncIntent.pending': true, 'record.figshareSyncIntent.readiness': 'ready' };

// Match localStatus: ready work supersedes the stored status only until
// that generation is imported. Filter it before Mongo transfers the row.
const freshIntent = { ...ready, $expr: {
  $gt: ['$record.figshareSyncIntent.generation', { $ifNull: ['$state.importedGeneration', 0] }]
} };

// Reduce sparse searches before transferring documents. Leave precedence,
// imported generations and redaction to the same projection used by inspection.
function candidateFilters({ filters, configurationError }: QueueRead): Document[] {
  const { status, operation, publication, errorCategory } = filters;
  const clauses: Document[] = [];
  if (publication) clauses.push({ 'state.publication': publication === 'unknown' ? { $in: [null, 'unknown'] } : publication });
  const repair = { $or: [{ 'state.status': { $in: ['repair_required', 'failed'] } }, { 'state.error.terminal': true }] };
  if (status === 'queued') clauses.push({ $or: [freshIntent, { 'state.status': 'queued' }] });
  else if (status === 'needs_repair' || status === 'failed' || status === 'repair_required') {
    if (!configurationError) clauses.push(repair);
  } else if (status && status !== 'configuration_error') clauses.push({ 'state.status': status, $nor: [freshIntent] });
  if (errorCategory === 'repair') clauses.push(repair);
  if (errorCategory === 'permissions') clauses.push({ 'state.error.category': { $in: ['http:401', 'http:403'] } });
  if (errorCategory === 'provider') clauses.push({ 'state.error.category': /^http:/ });
  if (errorCategory === 'configuration' && !configurationError)
    clauses.push({ 'state.error.category': 'configuration_or_operation' });
  if (operation === 'metadata') clauses.push({ 'state.pendingMetadata': { $ne: null } });
  if (operation === 'files') clauses.push({ $or: [
    { 'state.receipts': { $elemMatch: { state: { $nin: ['available', 'removed'] } } } },
    { 'state.waitingReason': 'uploads' }
  ] });
  // Keep duplicate candidates even with an article ID. Projection checks the current conflict flag.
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
      { $match: { brandId: brand.id, 'binding.articleId': { $in: figshareArticleValues(query) }, oid } },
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
  if (query && !exactOnly) {
    // Mongo's case-insensitive regex cannot reproduce Unicode normalisation
    // or case expansions. Keep non-ASCII titles for the redacted JS match.
    terms.push({ 'metadata.title': new RegExp(escapeRegExp(query.normalize('NFC')), 'i') });
    // oxlint-disable-next-line no-control-regex -- match characters outside ASCII
    terms.push({ 'metadata.title': /[^\x00-\x7f]/ });
  }
  const candidates = query && canonicalArticleId(query) ? numericCandidates(request, table, query, access) : [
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

export type QueueAccess = Pick<import('../../records/Records').Services.Records, 'hasViewAccess' | 'hasEditAccess'>;

export async function queueRecordAllowed({ brand, user }: QueueRead, record: RecordModel, records: QueueAccess) {
  const roles = user.roles.map(role => ({ ...role }));
  return await records.hasViewAccess(brand, user, roles, record) &&
    await records.hasEditAccess(brand, user, roles, record);
}

// Separate managers cannot join across databases. The budget counts candidates
// before full-record checks and redaction, independent of raw title matches.
async function splitQueue(collection: Collection, sync: Collection<FigshareSyncModel>, request: QueueRead, access: QueueAccess): Promise<AsyncIterable<QueueCandidate>> {
  const { brand, user, filters: { query, status }, exactOnly } = request;
  const article = canonicalArticleId(query);
  const scope = { 'metaMetadata.brandId': brand.id, ...recordMongoPermissions({ brand, user, roles: user.roles }, true) };
  const options = { collation: { locale: 'simple' }, maxTimeMS: 5000 };
  const batch = 100;
  const windowSize = 2000;
  const maxWindows = 5;
  const maxBatches = 10;
  // Raw title matches (including private draft tokens) must never determine
  // a scan boundary. Search only the redacted projection in listFigshareQueue.
  const range = (after: string) => ({ ...scope, redboxOid: { $type: 'string', $gt: after,
    ...(exactOnly && !article && { $eq: query }) } });
  const records = (filter: Document) => collection.find<RecordModel>(filter, { ...options, projection: { _id: 0 } })
    .sort({ redboxOid: 1 }).limit(batch).toArray();

  // Count only authorised keys, including the lookahead. Production access
  // checks use the nested or legacy flat grants selected here. The service
  // checks the hydrated record again before exposing any row or cursor.
  const keyProjection = {
    _id: 0, redboxOid: 1, 'metaMetadata.brandId': 1, authorization: 1,
    authorization_edit: 1, authorization_view: 1, authorization_editRoles: 1, authorization_viewRoles: 1,
    'figshareSyncIntent.pending': 1, 'figshareSyncIntent.readiness': 1
  };
  async function authorised(after: string, size: number, projection: Document) {
    const cursor = collection.find<RecordModel>(range(after), { ...options, batchSize: size, projection })
      .sort({ redboxOid: 1 });
    const result: RecordModel[] = [];
    for await (const record of cursor) {
      if (!await queueRecordAllowed(request, record, access)) continue;
      result.push(record);
      if (result.length === size) break;
    }
    return result;
  }
  const keys = (after: string) => authorised(after, windowSize + 1, keyProjection);

  async function* join(page: RecordModel[]): AsyncGenerator<QueueCandidate> {
    if (!page.length) return;
    const states = new Map<string, FigshareSyncModel>();
    // Read the authoritative state after record hydration, even for binding
    // hits. Never use a discovery row to redact an updated record title.
    const filter = { oid: { $in: page.map(record => record.redboxOid) } };
    for (const row of await sync.find(filter, options).limit(page.length + 1).toArray()) {
      if (!row.oid || typeof row.oid !== 'string' || states.has(row.oid))
        throw new FigshareAdminError('service_unavailable');
      states.set(row.oid, row);
    }
    for (const record of page) {
      const state = states.get(record.redboxOid) ?? null;
      const intent = record.figshareSyncIntent;
      if (state || record.redboxOid === query || (intent?.pending && intent.readiness === 'ready'))
        yield { record, state };
    }
  }

  // Eagerly start the first record search so only this read can fall back to
  // exact IDs. A short ordinary page needs just one record and one sync read.
  const first = query ? [] : await authorised(request.after, batch, { _id: 0 });
  const initial = query ? await keys(request.after) : undefined;
  async function* scan(): AsyncGenerator<QueueCandidate> {
    yield* join(first);
    if (!query && first.length < batch) return;
    let after = first.at(-1)?.redboxOid ?? request.after;
    let remaining = maxBatches;
    for (let index = 0; index < maxWindows; index++) {
      const window = index === 0 && initial ? initial : await keys(after);
      if (!window.length) return;
      const more = window.length > windowSize;
      if (more) window.pop();
      const ids = window.map(row => row.redboxOid);
      // Only these statuses require a matching raw status. Repairs and
      // queued work also depend on errors, configuration and local intent.
      const filter: Document = {
        brandId: brand.id, oid: { $in: ids },
        ...(exactOnly && article && { 'binding.articleId': { $in: figshareArticleValues(article) } }),
        ...(status && ['waiting', 'synced', 'running', 'retrying', 'cancelled'].includes(status) && { status })
      };
      const hits = await sync.find(filter, { ...options, projection: { _id: 0, oid: 1 },
        batchSize: windowSize + 1 }).limit(ids.length + 1).toArray();
      const candidates = new Set(hits.map(hit => hit.oid));
      if (hits.length !== candidates.size) throw new FigshareAdminError('service_unavailable');
      const selected = window.filter(({ redboxOid, figshareSyncIntent: intent }) =>
        (!exactOnly && intent?.pending && intent.readiness === 'ready') || redboxOid === query || candidates.has(redboxOid));
      const available = remaining * batch;
      for (let offset = 0; offset < Math.min(selected.length, available); offset += batch) {
        const group = selected.slice(offset, offset + batch);
        yield* join(await records({ ...scope, redboxOid: { $in: group.map(row => row.redboxOid) } }));
        after = group.at(-1)!.redboxOid;
        remaining--;
      }
      if (selected.length > available) break;
      if (!more) return;
      after = ids.at(-1)!;
      if (!remaining) break;
    }
    // A grant can disappear after discovery. Walk back to the nearest
    // still-readable key instead of exposing the revoked OID or an error.
    const boundary = collection.find<RecordModel>({ ...scope, redboxOid: { $gt: request.after, $lte: after } },
      { ...options, batchSize: batch, projection: { _id: 0 } }).sort({ redboxOid: -1 });
    for await (const record of boundary) yield { record, state: null, scanBoundary: true };
    // Accepting a boundary closes this iterator. Exhaustion means no key
    // survived, so the page must be discarded rather than marked complete.
    throw new QueueBoundaryUnavailable();
  }
  return scan();
}

export async function mongoQueueRecords(collection: Collection, request: QueueRead,
  sync: import('mongodb').Db, records?: QueueAccess
): Promise<AsyncIterable<QueueCandidate>> {
  if (!sync) throw new FigshareAdminError('service_unavailable');
  if (collection.db !== sync) {
    if (!records) throw new QueueBoundaryUnavailable();
    return splitQueue(collection, sync.collection<FigshareSyncModel>('figsharesync'), request, records);
  }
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
