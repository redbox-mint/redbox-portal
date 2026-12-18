import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { authorizeProgressRoom, resolveProgressRecord } from '../../src/progress/authorization';
import { progressCriteria } from '../../src/persistence/progress/PrismaProgressRepositories';
import { recordHasAccess } from '../../src/reporting/authorization';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RoleModel } from '../../src/model/storage/RoleModel';

describe('Progress room authorization', () => {
  const branding = 'a'.repeat(24),
    foreign = 'b'.repeat(24),
    id = 'c'.repeat(24),
    next = 'd'.repeat(24);
  const reader = Object.assign(new RoleModel(), { id: 'reader', name: 'Reader' });
  const brand = Object.assign(new BrandingModel(), { id: branding, roles: [reader] });
  const local = { id: reader.id, brandId: branding };
  const actor = { id: 'user', username: 'alice', roles: [local] };

  function fixture() {
    const records = {
      getMeta: sinon.stub().callsFake(async (oid: string) =>
        oid === 'record-1'
          ? {
              redboxOid: oid,
              metaMetadata: { brandId: branding },
              authorization: { viewRoles: ['Reader'] },
            }
          : null
      ),
      hasViewAccess: sinon.spy(
        (
          brand: BrandingModel,
          user: Record<string, unknown>,
          roles: { id: string }[],
          record: Record<string, unknown>
        ) => {
          assert.deepEqual(user.roles, roles);
          return recordHasAccess(brand, String(user.username), roles, record);
        }
      ),
    };
    const rows = [
      { id, branding, relatedRecordId: 'record-1', taskType: 'export-csv' },
      { id: next, branding, relatedRecordId: id, taskType: 'second' },
    ];
    const get = sinon.stub().callsFake(({ limit, ...query }: Record<string, unknown>) => {
      const criteria = progressCriteria(query);
      assert.equal(String(criteria.branding), branding);
      if (query.id) assert.equal(String(criteria._id), query.id);
      return of(
        rows
          .filter(row => Object.entries(query).every(([key, value]) => Reflect.get(row, key) === value))
          .slice(0, Number(limit))
      );
    });
    return { records, progress: { get }, rows };
  }

  it('requires current view access for records, exact persisted tasks and progress chains', async () => {
    const input = fixture();
    for (const room of ['record-1', 'record-1-export-csv', id, next, id + '-second'])
      assert.equal(await authorizeProgressRoom(room, brand, actor, input), true, room);
    for (const room of ['record-1-export', id.toUpperCase(), '', 'x'.repeat(513)])
      assert.equal(await authorizeProgressRoom(room, brand, actor, input), false, room);
    const roles = [
      { ...local, id: 'member' },
      { ...local, brandId: foreign },
    ];
    assert.equal(await authorizeProgressRoom(id, brand, { ...actor, roles }, input), false);
    assert.deepEqual(
      input.records.hasViewAccess.lastCall.args[2].map(role => role.id),
      ['member']
    );
    assert.equal(await authorizeProgressRoom(id, brand, { ...actor, roles: [] }, input), false);
  });

  it('denies foreign records, wrong pairs, foreign rows and failed reads', async () => {
    const input = fixture();
    input.records.getMeta.resolves({ redboxOid: 'record-1', metaMetadata: { brandId: foreign } });
    assert.equal(await resolveProgressRecord('record-1', branding, input), null);
    input.records.getMeta.resetBehavior();
    input.records.getMeta.withArgs('record-1').resolves({ redboxOid: 'record-1', metaMetadata: { brandId: branding } });
    input.progress.get.returns(of([{ ...input.rows[0], branding: foreign }]));
    assert.equal(await resolveProgressRecord(id, branding, input), null);
    input.progress.get.callsFake(({ taskType }) => of(taskType === 'other' ? [input.rows[0]] : []));
    assert.equal(await resolveProgressRecord('record-1-other', branding, input), null);
    input.progress.get.throws(new Error('read failed'));
    assert.equal(await resolveProgressRecord('record-1', branding, input), null);
  });

  it('rejects competing bindings even below a chain or alongside a direct candidate', async () => {
    const input = fixture();
    input.rows[1].relatedRecordId = 'record-1-export-csv';
    input.rows.push({ id: 'e'.repeat(24), branding, relatedRecordId: 'record', taskType: '1-export-csv' });
    assert.equal(await authorizeProgressRoom(next, brand, actor, input), false);
    input.records.getMeta.withArgs(next).resolves({ redboxOid: next, metaMetadata: { brandId: branding } });
    assert.equal(await resolveProgressRecord(next, branding, input), null);
    assert.equal(input.records.hasViewAccess.callCount, 0);
  });

  it('bounds cycles, depth and separator work without trusting partial results', async () => {
    const input = fixture();
    input.rows[0].relatedRecordId = next;
    assert.equal(await resolveProgressRecord(next, branding, input), null);
    assert.equal(input.progress.get.callCount, 2);
    input.progress.get.resetHistory();
    const room = 'x-'.repeat(200) + 'x';
    input.records.getMeta.resolves({ redboxOid: room, metaMetadata: { brandId: branding } });
    assert.equal(await resolveProgressRecord(room, branding, input), null);
    assert.equal(input.progress.get.callCount, 64);
    assert.equal(
      await resolveProgressRecord(room, branding, input, new Set(Array.from({ length: 20 }, (_, i) => String(i)))),
      null
    );
    assert.equal(input.progress.get.callCount, 64);
  });
});
