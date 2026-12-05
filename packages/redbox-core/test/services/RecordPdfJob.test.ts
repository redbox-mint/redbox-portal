import assert from 'node:assert/strict';
import { recordPdfJobKey, resolveRecordPdfStatus } from '../../src/record-pdf-job';

describe('Versioned record PDF status', () => {
  const oid = '00112233445566778899aabbccddeeff';
  const prefix = 'rdmp-pdf';
  const base = { oid, brandId: 'brand' };
  const previousId = `${prefix}-${oid}-1733000000000.pdf`;
  const fileId = `${prefix}-${oid}-1733000100000-12345678-1234-1234-1234-123456789abc.pdf`;
  const files = [{ fileId }, { fileId: previousId }];

  it('does not use a newer verified file or an unverified file as current', () => {
    assert.deepEqual(resolveRecordPdfStatus([
      { ...base, revision: 3, status: 'ready', fileId },
    ], files, oid, prefix, 2, 3), {
      status: 'superseded',
      previous: { fileId: previousId, generatedAt: new Date(1733000000000).toISOString() },
    });
    assert.deepEqual(resolveRecordPdfStatus([], files, oid, prefix, 3, 3), {
      status: 'untracked',
      previous: { fileId: previousId, generatedAt: new Date(1733000000000).toISOString() },
    });
  });

  it('reports only a matching stored file as ready and leaves the previous file available', () => {
    const jobs = [{ ...base, revision: 3, status: 'ready' as const, fileId }];
    const ready = resolveRecordPdfStatus(jobs, files, oid, prefix, 3, 3);
    assert.equal(ready.file?.fileId, fileId);
    assert.equal(ready.previous?.fileId, previousId);
    assert.equal(ready.status, 'ready');
    assert.equal(resolveRecordPdfStatus(jobs, files.slice(1), oid, prefix, 3, 3).status, 'unavailable');
  });

  it('keeps queued and retrying versions pending and exposes terminal failure separately', () => {
    for (const status of ['queued', 'running', 'retrying', 'failed'] as const) {
      const result = resolveRecordPdfStatus([{ ...base, revision: 3, status }], files, oid, prefix, 3, 3);
      assert.equal(result.status, status);
      assert.equal(result.file, undefined);
      assert.equal(result.previous?.fileId, previousId);
    }
  });

  it('requires an explicit committed revision, including a new record revision of zero', () => {
    assert.deepEqual(recordPdfJobKey(oid, { revision: 0, metaMetadata: { brandId: 'brand' } }),
      { ...base, revision: 0 });
    assert.throws(() => recordPdfJobKey(oid, { metaMetadata: { brandId: 'brand' } }));
  });
});
