import { createHash, randomBytes } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import type { FigshareAdminPreviewInput } from '../../api-routes/groups/figshare-admin';
import type { FigshareBinding } from '../../model/storage/FigshareSyncModel';
import type { FigshareAdminReason } from './admin-decision';

const reviewMs = 10 * 60 * 1000;
const retentionMs = 24 * 60 * 60 * 1000;

export interface FigsharePreviewScope {
  readonly userId: string;
  readonly brandId: string;
  readonly oid: string;
}

export interface FigshareReview {
  readonly input: Readonly<FigshareAdminPreviewInput>;
  /** Null requires an exclusive first insert. The snapshot also covers the record, policies and configuration. */
  readonly syncRevision: number | null;
  /** Server-verified evidence, including the account for a resume with no binding yet. */
  readonly accountId?: string;
  readonly actor?: string;
  /** Private identity of the reviewed PUT. The snapshot also binds its payload and the complete binding. */
  readonly settlement?: Readonly<{ attempt: string; articleId: string }>;
  /** Private target for a file repair. Never persist a descriptor or signed URL here. */
  readonly file?: Readonly<{ articleId: string; fileId: string; receiptFingerprint: string }>;
  /** Provider evidence captured by the server for link and relink, even if the operator omitted the owner. */
  readonly binding?: Readonly<Required<Pick<FigshareBinding, 'namespace' | 'articleId' | 'accountId' | 'ownerId'>>>;
  readonly observation?: Readonly<{ publication: boolean; embargoed: boolean }>;
}

export type FigsharePreviewOutcome =
  | { state: 'applied'; correctionRef: string; effect: 'sync_queued' | 'article_bound' | 'publication_cleared' }
  | { state: 'rejected'; code: FigshareAdminReason };

export type FigsharePreview =
  | { state: 'ready'; review: FigshareReview; expiresAt: Date }
  | { state: 'applying'; action: FigshareReview['input']['action']; claimedAt: Date }
  | { state: 'expired' | 'cancelled' }
  | FigsharePreviewOutcome;

/** Internal storage contract. Only a successful claim permits proceeding to the guarded commit. */
export interface FigshareAdminPreviewStore {
  insert(scope: FigsharePreviewScope, review: FigshareReview): Promise<{ previewId: string; expiresAt: Date }>;
  lookup(scope: FigsharePreviewScope, previewId: string): Promise<FigsharePreview | null>;
  claim(scope: FigsharePreviewScope, previewId: string, expected: FigshareReview): Promise<boolean>;
  cancel(scope: FigsharePreviewScope, previewId: string): Promise<boolean>;
  finish(scope: FigsharePreviewScope, previewId: string, outcome: FigsharePreviewOutcome): Promise<boolean>;
}

interface PreviewDocument extends FigsharePreviewScope {
  _id: string;
  state: FigsharePreview['state'];
  expiresAt: Date;
  nonce?: string;
  review?: FigshareReview;
  claimedAt?: Date;
  action?: FigshareReview['input']['action'];
  outcome?: FigsharePreviewOutcome;
  retainUntil?: Date;
}

function key({ userId, brandId, oid }: FigsharePreviewScope, previewId: string) {
  if (![userId, brandId, oid, previewId].every(value => typeof value === 'string' && value.length))
    throw new Error('Invalid Figshare preview scope');
  return { _id: previewId, userId, brandId, oid };
}

// A fresh private nonce makes the ID unpredictable and binds it to the exact
// reviewed input even if the stored command changes before the first lookup.
function identifier({ userId, brandId, oid }: FigsharePreviewScope, nonce: string, review: FigshareReview) {
  return createHash('sha256').update(JSON.stringify([nonce, userId, brandId, oid, review])).digest('base64url');
}

const terminal = { $in: ['applied', 'rejected', 'cancelled', 'expired'] } as const;
const unexpired = { $expr: { $gt: ['$expiresAt', '$$NOW'] } };
const removeReview = { $unset: ['review', 'nonce'] };
const retainUntil = { $add: ['$$NOW', retentionMs] };
// A claim is never retried. Give even a crashed claimant a bounded recovery window.
const recoverable = { $expr: { $gt: ['$claimedAt', { $subtract: ['$$NOW', retentionMs] }] } };

/** Constructed by the Mongo storage adapter. No joins with records, sync state or audit history. */
export class MongoFigshareAdminPreviewStore implements FigshareAdminPreviewStore {
  private readonly collection: Collection<PreviewDocument>;

  constructor(db: Db) {
    this.collection = db.collection<PreviewDocument>('figshareadminpreview');
  }

  async ensureIndexes(): Promise<void> {
    // _id is the unique opaque reference. Only unclaimed inputs expire on the short clock.
    await this.collection.createIndexes([
      { key: { expiresAt: 1 }, expireAfterSeconds: 0, partialFilterExpression: { state: 'ready' } },
      { key: { claimedAt: 1 }, expireAfterSeconds: retentionMs / 1000, partialFilterExpression: { state: 'applying' } },
      { key: { retainUntil: 1 }, expireAfterSeconds: 0, partialFilterExpression: { state: terminal } }
    ]);
  }

  async insert(scope: FigsharePreviewScope, review: FigshareReview) {
    const nonce = randomBytes(32).toString('base64url');
    const previewId = identifier(scope, nonce, review);
    // Use the same database clock as claim and TTL. Every persisted preview has a state,
    // so an ID collision fails on the unique _id index instead of resetting a review.
    const inserted = await this.collection.findOneAndUpdate(
      { ...key(scope, previewId), state: { $exists: false } },
      [{ $set: { state: 'ready', nonce, review: { $literal: review }, expiresAt: { $add: ['$$NOW', reviewMs] } } }],
      { upsert: true, returnDocument: 'after', includeResultMetadata: false, projection: { expiresAt: 1 }, ignoreUndefined: true }
    );
    if (!inserted) throw new Error('Missing Figshare preview deadline');
    return { previewId, expiresAt: inserted.expiresAt };
  }

  async lookup(scope: FigsharePreviewScope, previewId: string): Promise<FigsharePreview | null> {
    const filter = key(scope, previewId);
    // TTL is asynchronous. A still-present expired review must never expose inputs or become claimable.
    await this.collection.updateOne({ ...filter, state: 'ready', $expr: { $lte: ['$expiresAt', '$$NOW'] } }, [
      { $set: { state: 'expired', retainUntil: { $add: ['$expiresAt', retentionMs] } } }, removeReview
    ]);
    const row = await this.collection.findOne({ ...filter, $or: [
      { state: 'ready', ...unexpired }, { state: 'applying', ...recoverable },
      { state: terminal, $expr: { $gt: ['$retainUntil', '$$NOW'] } }
    ] });
    if (!row) return null;
    switch (row.state) {
      case 'applying': {
        // Older claims retained the review. Verify its identifier before extracting the action.
        const action = row.action ?? (row.review && row.nonce && identifier(scope, row.nonce, row.review) === previewId
          ? row.review.input.action : undefined);
        return action && row.claimedAt ? { state: row.state, action, claimedAt: row.claimedAt } : null;
      }
      case 'ready': {
        if (!row.review || !row.nonce || identifier(scope, row.nonce, row.review) !== previewId) return null;
        // The closed request schema has only these two nested objects, both with scalar fields.
        Object.freeze(row.review.input.arguments);
        Object.freeze(row.review.input.acknowledgements);
        Object.freeze(row.review.input);
        if (row.review.file) Object.freeze(row.review.file);
        if (row.review.binding) Object.freeze(row.review.binding);
        if (row.review.observation) Object.freeze(row.review.observation);
        if (row.review.settlement) Object.freeze(row.review.settlement);
        return { state: row.state, review: Object.freeze(row.review), expiresAt: row.expiresAt };
      }
      case 'expired':
      case 'cancelled':
        return { state: row.state };
      case 'applied':
      case 'rejected':
        return row.outcome?.state === row.state ? row.outcome : null;
    }
  }

  async claim(scope: FigsharePreviewScope, previewId: string, expected: FigshareReview) {
    // The winner already holds the immutable review. Recovery needs only the action and scoped ID.
    const result = await this.collection.updateOne({
      ...key(scope, previewId), state: 'ready', ...unexpired, review: { $eq: expected }
    }, [{ $set: { state: 'applying', action: '$review.input.action', claimedAt: '$$NOW' } }, removeReview]);
    return result.matchedCount === 1;
  }

  async cancel(scope: FigsharePreviewScope, previewId: string) {
    const result = await this.collection.updateOne({ ...key(scope, previewId), state: 'ready', ...unexpired }, [
      { $set: { state: 'cancelled', retainUntil } }, removeReview
    ]);
    return result.matchedCount === 1;
  }

  async finish(scope: FigsharePreviewScope, previewId: string, outcome: FigsharePreviewOutcome) {
    // Project only public outcome fields. Callers may have richer internal correction objects.
    if (outcome.state !== 'applied' && outcome.state !== 'rejected') return false;
    const resultFields = outcome.state === 'applied' ?
      { state: outcome.state, correctionRef: outcome.correctionRef, effect: outcome.effect } :
      { state: outcome.state, code: outcome.code };
    const result = await this.collection.updateOne({ ...key(scope, previewId), state: 'applying', ...recoverable }, [
      { $set: { state: outcome.state, outcome: { $literal: resultFields }, retainUntil } }, removeReview
    ]);
    return result.matchedCount === 1;
  }
}
