import { expect } from 'chai';
import * as sinon from 'sinon';
const migration = require('../../../../api/migrations/20261106T120000-party-record-form');
describe('Party record form migration', () => {
  it('upgrades only stock read-only starting forms and keeps custom forms intact', async () => {
    const bootstrap = sinon.stub().resolves();
    const setStartingConfig = sinon.stub().resolves({});
    const stock = { id: 'stock', starting: true, config: { form: 'generated-view-only', workflow: { stage: 'draft' } } };
    const context = { services: { formsservice: { bootstrap } } };
    const runtime = require('@researchdatabox/redbox-core/dist/persistence/reference/runtime');
    const stub = sinon.stub(runtime, 'getReferenceRepositories').returns({
      recordTypes: { listPartyTypes: async () => [{ id: 'type-a', branding: 'brand-a' }] },
      workflows: { listForRecordType: async () => [stock, { ...stock, starting: false },
        { id: 'custom', starting: true, config: { form: 'custom-party' } }], setStartingConfig },
    });
    try { await migration.up({ context }); } finally { stub.restore(); }
    expect(bootstrap.calledOnce).to.equal(true);
    expect(bootstrap.firstCall.args[0].config.form).to.equal('party-1.0-draft');
    expect(bootstrap.firstCall.args[1]).to.equal('brand-a');
    expect(setStartingConfig.firstCall.args.slice(0, 2)).to.deep.equal(['stock', 'type-a']);
    expect(setStartingConfig.firstCall.args[2].workflow).to.deep.equal(stock.config.workflow);
  });
});
