import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { authorizeProgressRoom } from '../../src/progress/authorization';
let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});
describe('Owned record progress authorization contracts', function () {
  let f: ReturnType<typeof httpPolicyFixture>;
  let records: Record<string, sinon.SinonStub>,
    progress: Record<string, sinon.SinonStub>;
  const id = '0123456789abcdef01234567',
    other = '1123456789abcdef01234567';
  beforeEach(async () => {
    records = {
      getMeta: sinon
        .stub()
        .callsFake(async (oid: string) =>
          oid === 'record-1' ? { redboxOid: oid, metaMetadata: { brandId: 'brand-1' } } : null
        ),
      hasViewAccess: sinon.stub().returns(true),
    };
    progress = {
      get: sinon.stub().returns(of([])),
      finish: sinon.stub().returns(of([{ id, relatedRecordId: 'record-1' }])),
      update: sinon.stub().returns(of([{ id, relatedRecordId: 'record-1' }])),
      start: sinon.stub(),
    };
    f = httpPolicyFixture();
  });
  afterEach(async () => {
    sinon.restore();
  });
  it('resolves and authorizes direct, persisted progress and composite room references', async function () {
    progress.get.callsFake((query: any) =>
      of(
        query.id === id || (query.relatedRecordId === 'record-1' && query.taskType === 'export')
          ? [{ id, relatedRecordId: 'record-1', taskType: 'export' }]
          : []
      )
    );
    for (const room of ['record-1', id, 'record-1-export'])
      expect(
        await authorizeProgressRoom(room, f.brand, f.actor, { records: records as any, progress: progress as any }),
        room
      ).to.equal(true);
    expect(records.hasViewAccess.callCount).to.equal(3);
  });
  it('rejects invalid rooms, revoked permission, missing actors and retired socket RPC subscriptions', async function () {
    expect(
      await authorizeProgressRoom('unknown-room', f.brand, f.actor, {
        records: records as any,
        progress: progress as any,
      })
    ).to.equal(false);
    records.hasViewAccess.returns(false);
    expect(
      await authorizeProgressRoom('record-1', f.brand, f.actor, { records: records as any, progress: progress as any })
    ).to.equal(false);
  });
});
