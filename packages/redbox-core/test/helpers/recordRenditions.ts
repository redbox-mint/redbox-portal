import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { claimRecordRenditionJob, type RecordRenditionRepository } from '../../src/record-rendition-job.js';

/** Run the same lease and publication contract against both selected record stores. */
export async function verifyRecordRenditions(jobs: RecordRenditionRepository) {
  const worker = randomUUID();
  const key = { oid: randomUUID(), brandId: 'brand', rendition: worker + ':plan', revision: 0 };
  const register = () => jobs.register(key, { pdfPrefix: 'plan' });
  assert.equal((await Promise.all([register(), register()])).filter(Boolean).length, 1);
  const claim = () => claimRecordRenditionJob(jobs, worker);
  const contenders = await Promise.all([claim(), claim()]);
  assert.equal(contenders.filter(Boolean).length, 1);
  const first = contenders.find(Boolean);
  assert(first);
  assert(await first.startAttempt());
  assert(await first.reserveArtifact('first.pdf'));
  assert(await first.renew());
  assert.equal(await first.update('ready', 'unreserved.pdf'), false);
  assert(await first.retryAt(0));
  const replacement = await claim();
  assert(replacement);
  assert.equal(await first.renew(), false);
  assert.equal(await first.update('failed'), false);
  assert.equal(replacement.attempts, 1);
  assert.equal(replacement.artifactId, 'first.pdf');
  assert(await replacement.reserveArtifact('second.pdf'));
  assert.deepEqual(replacement.retiredArtifactIds, ['first.pdf']);
  assert(await replacement.update('ready', 'second.pdf'));
  assert.equal(await claim(), undefined);
  const current = await jobs.get(key);
  assert.equal(current?.fileId, 'second.pdf');
  assert.equal(current?.renderOptions, undefined);
  assert.equal((await jobs.previous({ ...key, revision: 1 }))[0]?.revision, 0);
  assert.deepEqual(await jobs.previous({ ...key, revision: 1, brandId: 'other' }), []);
  return key;
}
