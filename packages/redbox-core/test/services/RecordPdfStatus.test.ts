import assert from 'node:assert/strict';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import { UserModel } from '../../src/model/storage/UserModel.js';
import type { RecordModel } from '../../src/model/storage/RecordModel.js';
import { recordPdfStatus, resolveRecordPdfStatus } from '../../src/queries/RecordPdfStatus.js';

describe('Versioned record PDF status', () => {
  const oid = '00112233445566778899aabbccddeeff';
  const prefix = 'rdmp-pdf';
  const base = { oid, brandId: 'brand' };
  const previousId = `${prefix}-${oid}-1733000000000.pdf`;
  const fileId = `${prefix}-${oid}-1733000100000-12345678-1234-1234-1234-123456789abc.pdf`;
  const files = [{ fileId }, { fileId: previousId }];

  function statusFixture() {
    const input = {
      brand: Object.assign(new BrandingModel(), { id: 'brand' }),
      user: Object.assign(new UserModel(), { username: 'reader' }),
      oid,
      prefix,
      revision: '3',
    };
    const record = { metaMetadata: { brandId: 'brand' }, revision: 3 } as RecordModel;
    let allowed = true;
    let reads = 0;
    const dependencies: Parameters<typeof recordPdfStatus>[0] = {
      records: {
        getMeta: async () => record,
        hasViewAccess: () => allowed,
        getAttachments: async () => files,
      },
      datastreams: {
        listDatastreams: async (recordId, id, context) => {
          assert.equal(recordId, oid);
          assert.equal(context?.username, 'reader');
          assert.equal(context?.brandId, 'brand');
          return [{ fileId: id }];
        },
      },
      storage: {
        renditions: {
          get: async key => {
            reads++;
            assert.deepEqual(key, { ...base, revision: 3, rendition: 'pdf:' + prefix });
            return { ...key, status: 'ready', fileId };
          },
          previous: async () => [],
          change: async () => assert.fail(),
          register: async () => assert.fail(),
          claim: async () => assert.fail(),
        },
      },
    };
    return {
      input,
      dependencies,
      record,
      deny: () => {
        allowed = false;
      },
      reads: () => reads,
    };
  }

  it('rejects invalid requests, cross-brand or denied reads before consulting the job store', async () => {
    const { input, dependencies, record, deny, reads } = statusFixture();
    assert.equal((await recordPdfStatus(dependencies, { ...input, prefix: 'bad/prefix' })).status, 400);
    assert.equal((await recordPdfStatus(dependencies, { ...input, revision: '1e4' })).status, 400);
    record.metaMetadata.brandId = 'other';
    assert.equal((await recordPdfStatus(dependencies, input)).status, 404);
    record.metaMetadata.brandId = 'brand';
    deny();
    assert.equal((await recordPdfStatus(dependencies, input)).status, 403);
    assert.equal(reads(), 0);
  });

  it('checks access again after checking the artifact and reports a concurrent save', async () => {
    const { input, dependencies, deny, record } = statusFixture();
    const ready = await recordPdfStatus(dependencies, input);
    assert(ready.status === 200);
    assert.equal(ready.data.pdf.file?.fileId, fileId);
    dependencies.datastreams.listDatastreams = async () => {
      record.revision = 4;
      return files;
    };
    const superseded = await recordPdfStatus(dependencies, input);
    assert(superseded.status === 200);
    assert.equal(superseded.data.pdf.status, 'superseded');
    assert.equal(superseded.data.pdf.file, undefined);
    dependencies.datastreams.listDatastreams = async () => {
      deny();
      return files;
    };
    assert.deepEqual(await recordPdfStatus(dependencies, input), { status: 403 });
  });

  it('does not use a newer verified file or an unverified file as current', () => {
    assert.deepEqual(
      resolveRecordPdfStatus([{ ...base, revision: 3, status: 'ready', fileId }], files, oid, prefix, 2, 3),
      {
        status: 'superseded',
        previous: { fileId: previousId, generatedAt: new Date(1733000000000).toISOString() },
      }
    );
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
});
