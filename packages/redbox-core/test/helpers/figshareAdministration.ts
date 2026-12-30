import assert from 'node:assert/strict';
import type { FigshareSyncRepository } from '../../src/persistence/figshare/FigshareSyncRepository.js';
import type { FigshareReview } from '../../src/services/figshare-v2/admin-preview-store.js';

export async function verifyFigshareReview(store: FigshareSyncRepository, oid: string, brandId: string) {
  const { previews } = store;
  const scope = { userId: 'a', brandId, oid };
  const review: FigshareReview = {
    syncRevision: null,
    input: { snapshot: 'abc', action: 'resume', reason: 'Authorised retry', arguments: {}, acknowledgements: {} },
  };
  const { previewId } = await previews.insert(scope, review);
  assert.equal(await previews.lookup({ ...scope, userId: 'other' }, previewId), null);
  const found = await previews.lookup(scope, previewId);
  assert.equal(found?.state, 'ready');
  assert.deepEqual(found.review, review);
  assert.ok(Object.isFrozen(found.review.input));
  assert.equal(await previews.claim(scope, previewId, { ...review, syncRevision: 1 }), false);
  const claims = await Promise.all(Array.from({ length: 8 }, () => previews.claim(scope, previewId, found.review)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal((await previews.lookup(scope, previewId))?.state, 'applying');
  assert.equal(await previews.cancel(scope, previewId), false);
  assert.equal(await previews.finish(scope, previewId, { state: 'rejected', code: 'stale_snapshot' }), true);
  assert.deepEqual(await previews.lookup(scope, previewId), { state: 'rejected', code: 'stale_snapshot' });
  const second = await previews.insert(scope, review);
  assert.equal(await previews.cancel(scope, second.previewId), true);
  assert.equal(await previews.claim(scope, second.previewId, review), false);
  assert.equal((await previews.lookup(scope, second.previewId))?.state, 'cancelled');
  const state = await store.claimAdmin(oid, brandId, null, 'operator', 30000);
  assert.ok(state);
  assert.equal(await store.claimAdmin(oid, brandId, null, 'competitor', 30000), null);
  await store.change(
    oid,
    s => {
      s.pendingMetadata = { attempt: '123', articleId: '1', hash: 'hash' };
    },
    'operator',
    state
  );
  await assert.rejects(store.change(oid, () => {}, 'operator', state));
  await store.release(oid, 'operator');
  assert.equal((await store.get(oid))?.pendingMetadata?.attempt, '123');
}
