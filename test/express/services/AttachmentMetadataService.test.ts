const { current } = require('../../helpers/portalFixture.cjs');
import { escapeRegExp } from 'lodash';
import { prismaDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';
import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { inspect } from 'node:util';
import type { AttachmentMetadataServiceContract } from '@researchdatabox/redbox-core/dist/persistence/storage/StorageRepositories';
import { getStorageRepositories } from '@researchdatabox/redbox-core/dist/persistence/storage/owned';
import type { AttachmentAccessAuditAttributes } from '@researchdatabox/redbox-core/dist/persistence/rows/index';

async function model(name: string): Promise<any> {
  const client = await prismaDatabase(current().owner, 'mongodb');
  return (client.orm as any)[name.toLowerCase()];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) await entity.where(prismaModelFilter({ _id: row.id })).delete();
  return rows;
}

describe('AttachmentMetadataService integration', function () {
  let service: AttachmentMetadataServiceContract;

  before(function () {
    service = current().services.AttachmentMetadataService;
  });

  beforeEach(async function () {
    expect(await fixtureRows('AttachmentAccessAudit', {})).to.deep.equal([]);
    expect(await fixtureRows('AttachmentMetadata', {})).to.deep.equal([]);
    ownsRows = true;
  });

  let ownsRows = false;
  afterEach(async function () {
    if (!ownsRows) return;
    ownsRows = false;
    try {
      await fixtureRemove('AttachmentAccessAudit', { oid: 'oid-1' });
    } finally {
      await fixtureRemove('AttachmentMetadata', { or: [
        { oid: 'oid-1' }, { storageKey: ['attachments/oid-1/file-1', 'attachments/invalid'] },
      ] });
    }
  });

  it('upserts insert and update paths and can query by oid', async function () {
    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      filename: 'Initial.txt',
      contentLength: 1,
      accessCount: 7,
    });

    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      filename: 'Updated.txt',
      contentLength: 2,
    });

    const rows = await service.findByOid('oid-1');
    expect(rows).to.have.length(1);
    expect(rows[0].filename).to.equal('Updated.txt');
    expect(rows[0].contentLength).to.equal(2);
    expect(rows[0].accessCount).to.equal(7);
  });

  it('deletes by storage key idempotently', async function () {
    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
    });

    await service.deleteByStorageKey('attachments/oid-1/file-1');
    await service.deleteByStorageKey('attachments/oid-1/file-1');

    const row = await service.findOneByStorageKey('attachments/oid-1/file-1');
    expect(row).to.equal(undefined);
  });

  it('records list and file access events and updates summary fields', async function () {
    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      accessCount: 0,
    });

    await service.recordAccess({ oid: 'oid-1', action: 'list', itemCount: 1, accessedBy: 'alice' });
    await service.recordAccess({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      action: 'download',
      accessedBy: 'alice',
    });

    const audits = await fixtureRows("AttachmentAccessAudit", { oid: 'oid-1' }, {sort: [{ createdAt: 'ASC' }]}) as AttachmentAccessAuditAttributes[];
    const row = await service.findOneByStorageKey('attachments/oid-1/file-1');

    expect(audits).to.have.length(2);
    expect(audits[0].action).to.equal('list');
    expect(audits[0].itemCount).to.equal(1);
    expect(audits[1].action).to.equal('download');
    expect(row?.accessCount).to.equal(1);
    expect(row?.lastAccessedBy).to.equal('alice');
    expect(row?.lastAccessedAt).to.exist;
  });

  it('does not increment accessCount for upload events', async function () {
    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      accessCount: 1,
    });

    await service.recordAccess({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      action: 'upload',
      accessedBy: 'alice',
    });

    const row = await service.findOneByStorageKey('attachments/oid-1/file-1');

    expect(row?.accessCount).to.equal(1);
    expect(row?.lastAccessedBy).to.equal('alice');
    expect(row?.lastAccessedAt).to.exist;
  });

  it('does not append an audit when the baseline metadata update fails', async function () {
    const baselineService = getStorageRepositories(current().owner).attachments;
    await service.upsert({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'attachments/oid-1/file-1',
      accessCount: 0,
    });
    const originalRow = await service.findOneByStorageKey('attachments/oid-1/file-1');

    const model = (await prismaDatabase(current().owner, 'mongodb')).orm.attachmentmetadata;
    const where = model.where.bind(model);
    const sandbox = sinon.createSandbox();
    sandbox.stub(model, 'where').callsFake((criteria: any) => {
      const query = where(criteria);
      sandbox.stub(query, 'update').rejects(new Error('metadata update failed'));
      return query;
    });

    try {
      await baselineService.recordAccess({
        oid: 'oid-1',
        fileId: 'file-1',
        storageKey: 'attachments/oid-1/file-1',
        action: 'download',
        accessedBy: 'alice',
      });
      expect.fail('Expected recordAccess to reject');
    } catch (err) {
      expect(err).to.have.property('code', 'storage-unknown');
      expect((err as Error).message).to.include('unknown outcome');
      expect(inspect(err, { depth: 10 })).not.to.include('metadata update failed');
    } finally {
      sandbox.restore();
    }

    const audits = await fixtureRows("AttachmentAccessAudit", { oid: 'oid-1' }) as AttachmentAccessAuditAttributes[];
    const row = await service.findOneByStorageKey('attachments/oid-1/file-1');

    expect(audits).to.have.length(0);
    expect(row?.accessCount).to.equal(originalRow?.accessCount);
    expect(row?.lastAccessedAt).to.equal(originalRow?.lastAccessedAt);
    expect(row?.lastAccessedBy).to.equal(originalRow?.lastAccessedBy);
  });

  it('propagates failures during baseline recordAccess audit creation', async function () {
    const baselineService = getStorageRepositories(current().owner).attachments;
    const failure = Object.assign(new Error('private audit payload'), {
      code: 121,
      errInfo: { document: 'private audit document' },
      cause: new Error('private audit credentials'),
    });
    const createStub = sinon.stub((await prismaDatabase(current().owner, 'mongodb')).orm.attachmentaccessaudit, 'create').throws(failure);

    try {
      await baselineService.recordAccess({ oid: 'oid-1', action: 'list' });
      expect.fail('Expected recordAccess to reject');
    } catch (err) {
      expect(err).to.have.property('code', 'storage-unknown');
      expect((err as Error).message).to.include('unknown outcome');
      expect(inspect(new Error('Caller failed', { cause: err }), { depth: 10 })).not.to.include('private audit');
    } finally {
      createStub.restore();
    }
    expect(await fixtureCount("AttachmentAccessAudit", { oid: 'oid-1' })).to.equal(0);
  });

  for (const existing of [false, true]) {
    for (const field of ['oid', 'fileId', 'storageKey'] as const) {
      it(`rejects blank ${field} with ${existing ? 'existing' : 'empty'} metadata without changing metadata or audits`, async () => {
        const input = { oid: 'oid-1', fileId: 'file-1', storageKey: 'attachments/oid-1/file-1' };
        if (existing) {
          await service.upsert({ ...input, filename: 'original.txt' });
          await service.recordAccess({ ...input, action: 'download', accessedBy: 'alice' });
        }

        const metadata = await fixtureRows('AttachmentMetadata', {});
        const audits = await fixtureRows('AttachmentAccessAudit', {});
        expect(metadata).to.have.length(existing ? 1 : 0);
        expect(audits).to.have.length(existing ? 1 : 0);

        await rejects(service.upsert({ ...input, [field]: '   ', filename: 'changed.txt' }), {
          code: 'storage-validation',
        });

        expect(await fixtureRows('AttachmentMetadata', {})).to.deep.equal(metadata);
        expect(await fixtureRows('AttachmentAccessAudit', {})).to.deep.equal(audits);
      });
    }
  }
  it('rejects blank attachment identifiers through the service', async () => {
    try { await service.upsert({ oid: '   ', fileId: 'file-1', storageKey: 'attachments/invalid' }); expect.fail('Expected rejection'); }
    catch (error) { expect(error).to.have.property('code', 'storage-validation'); }
  });
});
