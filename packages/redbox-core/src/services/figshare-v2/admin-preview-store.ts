import { createHash, randomBytes } from 'node:crypto';
import type { FigshareAdminPreviewInput } from '../../api-routes/groups/figshare-admin.js';
import type { FigshareBinding } from '../../model/storage/FigshareSyncModel.js';
import type { FigshareAdminReason } from './admin-decision.js';

export const reviewMs = 10 * 60 * 1000;
export const retentionMs = 24 * 60 * 60 * 1000;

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

export interface PreviewDocument extends FigsharePreviewScope {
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
  return createHash('sha256')
    .update(JSON.stringify([nonce, userId, brandId, oid, review]))
    .digest('base64url');
}

export type PreviewKey = ReturnType<typeof key>;
export interface FigsharePreviewDocuments {
  insert(key: PreviewKey, nonce: string, review: FigshareReview): Promise<Date>;
  read(key: PreviewKey): Promise<PreviewDocument | null>;
  transition(
    key: PreviewKey,
    next: { claim: FigshareReview } | { cancel: true } | { finish: FigsharePreviewOutcome }
  ): Promise<boolean>;
}
export function figsharePreviews(documents: FigsharePreviewDocuments): FigshareAdminPreviewStore {
  return {
    async insert(scope, review) {
      const nonce = randomBytes(32).toString('base64url');
      const previewId = identifier(scope, nonce, review);
      const expiresAt = await documents.insert(key(scope, previewId), nonce, review);
      return { previewId, expiresAt };
    },
    async lookup(scope, previewId) {
      const row = await documents.read(key(scope, previewId));
      if (!row) return null;
      switch (row.state) {
        case 'applying': {
          // Older claims retained the review. Verify its identifier before extracting the action.
          const action =
            row.action ??
            (row.review && row.nonce && identifier(scope, row.nonce, row.review) === previewId
              ? row.review.input.action
              : undefined);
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
    },
    claim: (scope, previewId, expected) => documents.transition(key(scope, previewId), { claim: expected }),
    cancel: (scope, previewId) => documents.transition(key(scope, previewId), { cancel: true }),
    finish: (scope, previewId, outcome) => documents.transition(key(scope, previewId), { finish: outcome }),
  };
}
